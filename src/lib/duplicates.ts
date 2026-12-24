import type {
  ClassificationOverrides,
  DuplicatePair,
  Slide,
  SlideRepository,
  SlideVersion,
  TagLink,
  TagSuggestion,
} from './types.ts';
import { analyzeTokens, tokenize } from './text.ts';
import {
  isBoilerplateRole,
  normalizeClassificationOverrides,
  resolvedRole,
} from './classify.ts';
import { normalizeSourceContext } from './source.ts';
import {
  dismissedTagIdsOf,
  normalizeSlideTagFields,
  signalPriority,
  tagLinksOf,
  tagSuggestionsOf,
} from './tags.ts';
import { activeLibrary, updateActive, type LibraryCollection } from './libraries.ts';
import { resolveCurrentVersion } from './selection.ts';

/**
 * Offline, deterministic near-duplicate detection, clustering and merge helpers.
 *
 * Similarity combines two set-overlap (Dice) scores, weighting the title
 * above the body:
 *
 *   similarity = 0.6 * titleDice + 0.4 * bodyDice
 *
 * Titles and bodies are tokenized with the shared `text.ts` primitives
 * (lowercased, stopword-free, lightly stemmed). Body Dice keeps the exact
 * semantics of the original ingest matcher; title Dice lets slightly reworded
 * titles ("Q3 Roadmap" vs "Q3 Product Roadmap") still match. A title token is
 * deliberately decisive: identical titles with completely different bodies
 * score only 0.6 and stay below every duplicate threshold.
 *
 * Thresholds are conservative and deck-aware, because within one deck two
 * related content slides are more likely to share template language:
 * - cross-deck pairs qualify at >= CROSS_DECK_THRESHOLD (0.62);
 * - pairs with unknown deck context qualify at >= UNKNOWN_DECK_THRESHOLD (0.65);
 * - same-deck pairs require >= SAME_DECK_THRESHOLD (0.72).
 *
 * A qualifying pair is "high confidence" at >= HIGH_CONFIDENCE_THRESHOLD
 * (0.72), which is what ingest may auto-version when the candidate is
 * unambiguous. Medium-confidence pairs are shown for manual review only.
 *
 * Boilerplate roles (`title`, `agenda`, `divider`, `closing`, `legal`, via
 * `resolvedRole`) are excluded from duplicate clusters by default so generic
 * "Thank you"/agenda slides do not flood suggestions; callers can opt in with
 * `includeBoilerplate`. Ingest still uses the same matcher for versioning.
 */

export const TITLE_SIMILARITY_WEIGHT = 0.6;
export const BODY_SIMILARITY_WEIGHT = 0.4;
export const CROSS_DECK_THRESHOLD = 0.62;
export const UNKNOWN_DECK_THRESHOLD = 0.65;
export const SAME_DECK_THRESHOLD = 0.72;
export const HIGH_CONFIDENCE_THRESHOLD = 0.72;

export interface SimilarityInput {
  title: string;
  body: readonly string[];
  deckId?: string | undefined;
  deckName?: string | undefined;
}

export interface DuplicateSignal {
  id: string;
  detail: string;
}

export interface SlideMatch {
  similarity: number;
  titleSimilarity: number;
  bodySimilarity: number;
  sameDeck: boolean;
  crossDeck: boolean;
  /** Threshold that applies to this pair given its deck relationship. */
  threshold: number;
  /** True when the similarity clears the applicable threshold. */
  nearDuplicate: boolean;
  /** True for a near-duplicate at >= HIGH_CONFIDENCE_THRESHOLD. */
  highConfidence: boolean;
  sharedTitleTerms: string[];
  sharedBodyTerms: string[];
  signals: DuplicateSignal[];
}

export interface SlideMatchPair extends SlideMatch {
  aId: string;
  bId: string;
}

export interface DuplicateCluster {
  id: string;
  /** Pool slide ids in deterministic pool order. */
  slideIds: string[];
  /** Strongest pair similarity in the cluster. */
  score: number;
  /** Weakest pair similarity in the cluster. */
  minScore: number;
  confidence: 'high' | 'medium';
  crossDeck: boolean;
  sameDeck: boolean;
  deckCount: number;
  versionCount: number;
  sharedTitleTerms: string[];
  sharedBodyTerms: string[];
  signals: DuplicateSignal[];
  pairs: SlideMatchPair[];
}

export interface DuplicateDetectionOptions {
  /** Include boilerplate roles in clusters (default false). */
  includeBoilerplate?: boolean | undefined;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Normalise a title to stemmed, stopword-free content tokens. */
export function normalizeTitle(title: string): string {
  const analyzed = analyzeTokens(title);
  if (analyzed.length > 0) return analyzed.join(' ');
  // Keep a key for titles made only of stopwords, but never treat an empty
  // title as a matchable identity.
  return tokenize(title).join(' ');
}

/** Precomputed, immutable text/deck profile used for cheap pairwise comparison. */
export interface SlideSimilarityProfile {
  readonly titleSet: ReadonlySet<string>;
  readonly bodySet: ReadonlySet<string>;
  /** Same normalized title key as `normalizeTitle`. */
  readonly normalizedTitle: string;
  readonly deckIds: readonly string[];
  readonly deckNames: readonly string[];
  readonly hasDeckIdentity: boolean;
  readonly hasAnyTerms: boolean;
}

const versionProfileCache = new WeakMap<SlideVersion, SlideSimilarityProfile>();

const EMPTY_PROFILE: SlideSimilarityProfile = {
  titleSet: new Set<string>(),
  bodySet: new Set<string>(),
  normalizedTitle: '',
  deckIds: [],
  deckNames: [],
  hasDeckIdentity: false,
  hasAnyTerms: false,
};

/** Precomputes the normalized title/body token sets and deck context once. */
export function prepareSimilarityProfile(input: SimilarityInput): SlideSimilarityProfile {
  // "Untitled slide" is a parser fallback, not a real slide identity; treating
  // it as a title would make unrelated text-less slides look like versions or
  // duplicates of one another.
  const rawTitle =
    input.title.trim().toLowerCase() === 'untitled slide' ? '' : input.title;
  const analyzedTitle = analyzeTokens(rawTitle);
  const titleTerms = analyzedTitle.length > 0 ? analyzedTitle : tokenize(rawTitle);
  const titleSet = new Set(titleTerms);
  const bodySet = bodyTermSet(input.body);
  const deck = deckIdentityOf(input);
  return {
    titleSet,
    bodySet,
    normalizedTitle: titleTerms.join(' '),
    deckIds: deck.ids,
    deckNames: deck.names,
    hasDeckIdentity: hasDeckIdentity(deck),
    hasAnyTerms: titleSet.size + bodySet.size > 0,
  };
}

/** Profile for one slide version, memoized by immutable version object. */
export function similarityProfileOfVersion(version: SlideVersion): SlideSimilarityProfile {
  let profile = versionProfileCache.get(version);
  if (!profile) {
    profile = prepareSimilarityProfile(similarityInputOfVersion(version));
    versionProfileCache.set(version, profile);
  }
  return profile;
}

/** Profile for a slide's current version, memoized by version object. */
export function similarityProfileOfSlide(
  slide: Pick<Slide, 'versions' | 'currentVersionNumber'>,
): SlideSimilarityProfile {
  const version = resolveCurrentVersion(slide);
  return version ? similarityProfileOfVersion(version) : EMPTY_PROFILE;
}

/** True when two profiles share at least one normalized title token. */
export function profilesShareTitleToken(
  a: SlideSimilarityProfile,
  b: SlideSimilarityProfile,
): boolean {
  if (a.titleSet.size === 0 || b.titleSet.size === 0) return false;
  const [small, large] = a.titleSet.size <= b.titleSet.size
    ? [a.titleSet, b.titleSet]
    : [b.titleSet, a.titleSet];
  for (const token of small) {
    if (large.has(token)) return true;
  }
  return false;
}

/**
 * Inverted index from normalized title token to profile indices. Two profiles
 * with no shared title token can never be near-duplicates: title Dice is 0 and
 * the combined score is capped at BODY_SIMILARITY_WEIGHT (0.4), below every
 * duplicate threshold.
 */
export function buildTitleTokenIndex(
  profiles: readonly SlideSimilarityProfile[],
): Map<string, number[]> {
  const index = new Map<string, number[]>();
  profiles.forEach((profile, profileIndex) => {
    for (const token of profile.titleSet) {
      const list = index.get(token);
      if (list) list.push(profileIndex);
      else index.set(token, [profileIndex]);
    }
  });
  return index;
}

/** Previous profile indices that share a title token with `profile`. */
export function previousTitleCandidates(
  profile: SlideSimilarityProfile,
  profileIndex: number,
  titleIndex: ReadonlyMap<string, readonly number[]>,
): Set<number> {
  const candidates = new Set<number>();
  for (const token of profile.titleSet) {
    const list = titleIndex.get(token);
    if (!list) continue;
    for (const other of list) {
      if (other >= profileIndex) break;
      candidates.add(other);
    }
  }
  return candidates;
}

function bodyTermSet(body: readonly string[]): Set<string> {
  return new Set(analyzeTokens(body.join('\n')));
}

function diceSets(a: ReadonlySet<string>, b: ReadonlySet<string>, bothEmpty: number): number {
  if (a.size === 0 && b.size === 0) return bothEmpty;
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) {
    if (large.has(token)) shared += 1;
  }
  return (2 * shared) / (a.size + b.size);
}

/** Dice similarity over unique normalised body tokens, in [0, 1]. */
export function bodySimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  return diceSets(a, b, 1);
}

function sharedSetTerms(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  const shared = [];
  for (const term of a) {
    if (b.has(term)) shared.push(term);
  }
  return shared.sort(compareStrings);
}

interface DeckIdentity {
  ids: readonly string[];
  names: readonly string[];
}

function deckIdentityOf(input: SimilarityInput): DeckIdentity {
  const ids = [];
  const names = [];
  const id = input.deckId?.trim();
  if (id !== undefined && id !== '') ids.push(id);
  const name = input.deckName?.trim().toLowerCase();
  if (name !== undefined && name !== '') names.push(name);
  return { ids, names };
}

function hasDeckIdentity(identity: DeckIdentity): boolean {
  return identity.ids.length > 0 || identity.names.length > 0;
}

function intersects(a: readonly string[], b: readonly string[]): boolean {
  for (const value of a) {
    if (b.includes(value)) return true;
  }
  return false;
}

function thresholdFor(sameDeck: boolean, crossDeck: boolean): number {
  if (sameDeck) return SAME_DECK_THRESHOLD;
  if (crossDeck) return CROSS_DECK_THRESHOLD;
  return UNKNOWN_DECK_THRESHOLD;
}

/** Raw current-version text and deck context for one slide. */
export function similarityInputOfVersion(version: SlideVersion): SimilarityInput {
  const context = normalizeSourceContext(version.sourceContext);
  const deckId = version.source?.deckId?.trim();
  const deckName = context?.deckName;
  return {
    title: version.title,
    body: version.body,
    ...(deckId !== undefined && deckId !== '' ? { deckId } : {}),
    ...(deckName !== undefined ? { deckName } : {}),
  };
}

/** Current-version text and deck context for one slide. */
export function similarityInputOfSlide(
  slide: Pick<Slide, 'versions' | 'currentVersionNumber'>,
): SimilarityInput {
  const version = resolveCurrentVersion(slide);
  return version
    ? similarityInputOfVersion(version)
    : { title: '', body: [] };
}

function profileDeckRelation(
  a: SlideSimilarityProfile,
  b: SlideSimilarityProfile,
): { sameDeck: boolean; crossDeck: boolean } {
  const sameDeck = intersects(a.deckIds, b.deckIds) || intersects(a.deckNames, b.deckNames);
  const crossDeck = !sameDeck && a.hasDeckIdentity && b.hasDeckIdentity;
  return { sameDeck, crossDeck };
}

/**
 * Cheap qualification check used during clustering: returns the rounded
 * combined similarity when the pair is a near-duplicate, or undefined when it
 * does not clear its deck-aware threshold. Produces the same score as
 * `compareSlideProfiles` without allocating shared-term/signal arrays.
 */
export function nearDuplicateSimilarity(
  a: SlideSimilarityProfile,
  b: SlideSimilarityProfile,
): number | undefined {
  const titleSimilarity = diceSets(a.titleSet, b.titleSet, 0);
  const bodyScore = bodySimilarity(a.bodySet, b.bodySet);
  const eitherHasTerms = a.hasAnyTerms || b.hasAnyTerms;
  const bothBodiesEmpty = a.bodySet.size === 0 && b.bodySet.size === 0;
  const similarity = round4(
    !eitherHasTerms
      ? 0
      : bothBodiesEmpty
        ? titleSimilarity
        : TITLE_SIMILARITY_WEIGHT * titleSimilarity + BODY_SIMILARITY_WEIGHT * bodyScore,
  );
  const relation = profileDeckRelation(a, b);
  const threshold = thresholdFor(relation.sameDeck, relation.crossDeck);
  return similarity >= threshold ? similarity : undefined;
}

/**
 * Deterministic comparison of two prepared profiles. Produces the same match
 * as `compareSlideContents` without re-tokenizing either slide.
 */
export function compareSlideProfiles(
  a: SlideSimilarityProfile,
  b: SlideSimilarityProfile,
): SlideMatch {
  const titleA = a.titleSet;
  const titleB = b.titleSet;
  const bodyA = a.bodySet;
  const bodyB = b.bodySet;
  // Empty titles never match as a title signal.
  const titleSimilarity = diceSets(titleA, titleB, 0);
  const bodyScore = bodySimilarity(bodyA, bodyB);
  // When both bodies are empty, bodySimilarity(1) only means "both empty";
  // do not let empty bodies make unrelated titles look 60% similar. Blank
  // slides also never match each other.
  const eitherHasTerms = a.hasAnyTerms || b.hasAnyTerms;
  const bothBodiesEmpty = bodyA.size === 0 && bodyB.size === 0;
  const similarity = round4(
    !eitherHasTerms
      ? 0
      : bothBodiesEmpty
        ? titleSimilarity
        : TITLE_SIMILARITY_WEIGHT * titleSimilarity + BODY_SIMILARITY_WEIGHT * bodyScore,
  );
  const titleRounded = round4(titleSimilarity);
  const bodyRounded = round4(bodyScore);
  const sharedTitleTerms = sharedSetTerms(titleA, titleB);
  const sharedBodyTerms = sharedSetTerms(bodyA, bodyB);
  const { sameDeck, crossDeck } = profileDeckRelation(a, b);
  const threshold = thresholdFor(sameDeck, crossDeck);
  const nearDuplicate = similarity >= threshold;
  const highConfidence = nearDuplicate && similarity >= HIGH_CONFIDENCE_THRESHOLD;

  const signals: DuplicateSignal[] = [];
  if (titleSimilarity === 1 && titleA.size > 0) {
    signals.push({ id: 'title:exact', detail: `title matches: ${sharedTitleTerms.join(' ')}` });
  } else if (titleSimilarity >= 0.5) {
    signals.push({
      id: 'title:reworded',
      detail: `${Math.round(titleSimilarity * 100)}% title overlap: ${sharedTitleTerms.join(' ')}`,
    });
  }
  if (bodyScore === 1 && bodyA.size > 0) {
    signals.push({ id: 'body:identical', detail: 'body tokens match' });
  } else if (bodyScore >= 0.5) {
    signals.push({
      id: 'body:similar',
      detail: `${Math.round(bodyScore * 100)}% body overlap`,
    });
  }
  if (sameDeck) signals.push({ id: 'deck:same', detail: 'same source deck' });
  else if (crossDeck) signals.push({ id: 'deck:cross', detail: 'across source decks' });
  else signals.push({ id: 'deck:unknown', detail: 'deck context unavailable' });

  return {
    similarity,
    titleSimilarity: titleRounded,
    bodySimilarity: bodyRounded,
    sameDeck,
    crossDeck,
    threshold,
    nearDuplicate,
    highConfidence,
    sharedTitleTerms,
    sharedBodyTerms,
    signals,
  };
}

/**
 * Deterministic comparison of two slide texts. Returns the combined score,
 * component scores, shared normalized terms, deck relationship, applicable
 * threshold and human-readable signals.
 */
export function compareSlideContents(a: SimilarityInput, b: SimilarityInput): SlideMatch {
  return compareSlideProfiles(prepareSimilarityProfile(a), prepareSimilarityProfile(b));
}

/** Compare two pool slides by their current versions. */
export function compareSlides(a: Slide, b: Slide): SlideMatch {
  return compareSlideProfiles(similarityProfileOfSlide(a), similarityProfileOfSlide(b));
}

function versionDeckKey(version: SlideVersion): string | undefined {
  const context = normalizeSourceContext(version.sourceContext);
  const name = context?.deckName?.trim().toLowerCase();
  // Prefer the filename so re-uploading the same deck does not count as a
  // second deck just because it received a fresh upload id.
  if (name !== undefined && name !== '') return `name:${name}`;
  const deckId = version.source?.deckId?.trim();
  return deckId !== undefined && deckId !== '' ? `id:${deckId}` : undefined;
}

function provenanceOfSlides(slides: readonly Slide[]): { deckCount: number; versionCount: number } {
  const decks = new Set<string>();
  let versionCount = 0;
  for (const slide of slides) {
    versionCount += slide.versions.length;
    for (const version of slide.versions) {
      const key = versionDeckKey(version);
      if (key !== undefined) decks.add(key);
    }
  }
  return {
    deckCount: decks.size > 0 ? decks.size : slides.length > 0 ? 1 : 0,
    versionCount,
  };
}

/**
 * Finds deterministic near-duplicate clusters in a library.
 *
 * Clustering is greedy complete-link in pool order: a slide joins an existing
 * cluster only when every pair to that cluster clears its deck-aware threshold
 * and no pair is marked keep-separate. This avoids transitive chains pulling
 * merely related slides into one cluster. Boilerplate roles are skipped unless
 * `includeBoilerplate` is true.
 */
export function findDuplicateClusters(
  repository: Pick<SlideRepository, 'slides' | 'duplicateExclusions'>,
  options: DuplicateDetectionOptions = {},
): DuplicateCluster[] {
  const includeBoilerplate = options.includeBoilerplate === true;
  const exclusions = normalizeDuplicateExclusions(repository.duplicateExclusions);
  const slides = repository.slides
    .filter((slide) => includeBoilerplate || !isBoilerplateRole(resolvedRole(slide)))
    .toSorted(
      (a, b) => a.number - b.number || compareStrings(a.id, b.id),
    );
  const profiles = slides.map((slide) => similarityProfileOfSlide(slide));
  const titleIndex = buildTitleTokenIndex(profiles);

  const clusters: number[][] = [];
  for (let slideIndex = 0; slideIndex < slides.length; slideIndex += 1) {
    const slide = slides[slideIndex]!;
    // Pairs with no shared title token score at most 0.4 and can never clear
    // any duplicate threshold, so only title-token neighbours are candidates.
    const candidates = previousTitleCandidates(
      profiles[slideIndex]!,
      slideIndex,
      titleIndex,
    );
    let bestIndex = -1;
    let bestMinScore = -1;
    for (let index = 0; index < clusters.length; index += 1) {
      const members = clusters[index]!;
      let minScore = 1;
      let compatible = true;
      for (const memberIndex of members) {
        if (!candidates.has(memberIndex)) {
          compatible = false;
          break;
        }
        const member = slides[memberIndex]!;
        if (isPairExcluded(exclusions, slide.id, member.id)) {
          compatible = false;
          break;
        }
        const score = nearDuplicateSimilarity(
          profiles[slideIndex]!,
          profiles[memberIndex]!,
        );
        if (score === undefined) {
          compatible = false;
          break;
        }
        minScore = Math.min(minScore, score);
      }
      if (!compatible) continue;
      if (minScore > bestMinScore) {
        bestMinScore = minScore;
        bestIndex = index;
      }
    }
    if (bestIndex === -1) clusters.push([slideIndex]);
    else clusters[bestIndex]!.push(slideIndex);
  }

  const detected: DuplicateCluster[] = [];
  for (const memberIndices of clusters) {
    if (memberIndices.length < 2) continue;
    const members = memberIndices.map((index) => slides[index]!);
    const pairs: SlideMatchPair[] = [];
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const a = members[i]!;
        const b = members[j]!;
        const match = compareSlideProfiles(
          profiles[memberIndices[i]!]!,
          profiles[memberIndices[j]!]!,
        );
        pairs.push({ ...match, aId: a.id, bId: b.id });
      }
    }
    if (pairs.length === 0) continue;
    let strongest = pairs[0]!;
    let score = strongest.similarity;
    let minScore = strongest.similarity;
    for (const pair of pairs) {
      if (pair.similarity > score) score = pair.similarity;
      if (pair.similarity < minScore) minScore = pair.similarity;
      if (
        pair.similarity > strongest.similarity ||
        (pair.similarity === strongest.similarity &&
          (compareStrings(pair.aId, strongest.aId) < 0 ||
            (pair.aId === strongest.aId &&
              compareStrings(pair.bId, strongest.bId) < 0)))
      ) {
        strongest = pair;
      }
    }
    const provenance = provenanceOfSlides(members);
    const slideIds = members.map((slide) => slide.id);
    detected.push({
      id: `duplicate-${[...slideIds].sort(compareStrings).join('+')}`,
      slideIds,
      score,
      minScore,
      confidence: pairs.every((pair) => pair.highConfidence) ? 'high' : 'medium',
      crossDeck: pairs.some((pair) => pair.crossDeck),
      sameDeck: pairs.every((pair) => pair.sameDeck),
      deckCount: provenance.deckCount,
      versionCount: provenance.versionCount,
      sharedTitleTerms: [...strongest.sharedTitleTerms],
      sharedBodyTerms: [...strongest.sharedBodyTerms],
      signals: strongest.signals.map((signal) => ({ ...signal })),
      pairs,
    });
  }

  return detected.toSorted(
    (a, b) =>
      b.score - a.score ||
      firstNumber(repository.slides, a.slideIds) - firstNumber(repository.slides, b.slideIds) ||
      compareStrings(a.id, b.id),
  );
}

function firstNumber(slides: readonly Slide[], ids: readonly string[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const id of ids) {
    const slide = slides.find((entry) => entry.id === id);
    if (slide && slide.number < best) best = slide.number;
  }
  return best;
}

/* --------------------------------------------------------------------------
 * Keep-separate pairs and normalization
 * ------------------------------------------------------------------------ */

/** Canonical symmetric pair with lexicographically ordered ids. */
export function canonicalDuplicatePair(a: string, b: string): DuplicatePair | undefined {
  const left = a.trim();
  const right = b.trim();
  if (left === '' || right === '' || left === right) return undefined;
  return left < right ? { a: left, b: right } : { a: right, b: left };
}

/**
 * Normalizes persisted keep-separate pairs: trims ids, drops self-pairs and
 * malformed entries, canonicalizes symmetry, dedupes and optionally prunes ids
 * that no longer exist.
 */
export function normalizeDuplicateExclusions(
  value: unknown,
  validSlideIds?: ReadonlySet<string>,
): DuplicatePair[] {
  if (!Array.isArray(value)) return [];
  const unique = new Map<string, DuplicatePair>();
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const candidate = raw as Record<string, unknown>;
    const a = typeof candidate.a === 'string' ? candidate.a : '';
    const b = typeof candidate.b === 'string' ? candidate.b : '';
    const pair = canonicalDuplicatePair(a, b);
    if (!pair) continue;
    if (validSlideIds && (!validSlideIds.has(pair.a) || !validSlideIds.has(pair.b))) {
      continue;
    }
    unique.set(`${pair.a}\u0000${pair.b}`, pair);
  }
  return [...unique.values()].sort(
    (left, right) => compareStrings(left.a, right.a) || compareStrings(left.b, right.b),
  );
}

export function isPairExcluded(
  exclusions: readonly DuplicatePair[],
  a: string,
  b: string,
): boolean {
  const pair = canonicalDuplicatePair(a, b);
  if (!pair) return false;
  return exclusions.some((entry) => entry.a === pair.a && entry.b === pair.b);
}

/** Remaps pair references through a slide-id map, dropping unmapped slides. */
export function remapDuplicateExclusions(
  value: unknown,
  idMap: ReadonlyMap<string, string>,
): DuplicatePair[] {
  const mapped: DuplicatePair[] = [];
  for (const pair of normalizeDuplicateExclusions(value)) {
    const a = idMap.get(pair.a);
    const b = idMap.get(pair.b);
    if (a === undefined || b === undefined) continue;
    const remapped = canonicalDuplicatePair(a, b);
    if (remapped) mapped.push(remapped);
  }
  return normalizeDuplicateExclusions(mapped);
}

function samePairList(a: readonly DuplicatePair[], b: readonly DuplicatePair[]): boolean {
  return (
    a.length === b.length &&
    a.every((pair, index) => pair.a === b[index]?.a && pair.b === b[index]?.b)
  );
}

function withExclusions(
  repository: SlideRepository,
  exclusions: DuplicatePair[],
  now: Date,
): SlideRepository {
  const { duplicateExclusions: _previous, ...rest } = repository;
  return {
    ...rest,
    updatedAt: now.toISOString(),
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };
}

/** Records one symmetric keep-separate pair. */
export function keepSlidesSeparate(
  repository: SlideRepository,
  a: string,
  b: string,
  now: Date = new Date(),
): SlideRepository {
  const validIds = new Set(repository.slides.map((slide) => slide.id));
  const pair = canonicalDuplicatePair(a, b);
  if (!pair || !validIds.has(pair.a) || !validIds.has(pair.b)) return repository;
  const existing = normalizeDuplicateExclusions(repository.duplicateExclusions, validIds);
  if (isPairExcluded(existing, pair.a, pair.b)) return repository;
  const next = normalizeDuplicateExclusions([...existing, pair], validIds);
  return withExclusions(repository, next, now);
}

/** Marks every pair in a group keep-separate in one mutation. */
export function keepSlidesSeparateGroup(
  repository: SlideRepository,
  slideIds: readonly string[],
  now: Date = new Date(),
): SlideRepository {
  const validIds = new Set(repository.slides.map((slide) => slide.id));
  const ids: string[] = [];
  for (const raw of slideIds) {
    const id = raw.trim();
    if (id !== '' && validIds.has(id) && !ids.includes(id)) ids.push(id);
  }
  if (ids.length < 2) return repository;
  const existing = normalizeDuplicateExclusions(repository.duplicateExclusions, validIds);
  const additions: DuplicatePair[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const pair = canonicalDuplicatePair(ids[i]!, ids[j]!);
      if (pair && !isPairExcluded(existing, pair.a, pair.b)) additions.push(pair);
    }
  }
  if (additions.length === 0) return repository;
  const next = normalizeDuplicateExclusions([...existing, ...additions], validIds);
  if (samePairList(existing, next)) return repository;
  return withExclusions(repository, next, now);
}

/* --------------------------------------------------------------------------
 * Manual merge
 * ------------------------------------------------------------------------ */

export interface MergeSlidesResult {
  repository: SlideRepository;
  /** Ids of slides removed by the merge (in source input order). */
  removedIds: string[];
  changed: boolean;
}

export interface MergeCollectionResult {
  collection: LibraryCollection;
  removedIds: string[];
  changed: boolean;
}

function versionTime(version: SlideVersion): number {
  const parsed = Date.parse(version.updatedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Merges version histories into one chronological, sequential list. Target
 * versions win timestamp ties (so the chosen main/target stays current when
 * timestamps are equal); otherwise the newest updatedAt is the current version
 * and is visible as the final sequential version.
 */
function mergeVersions(target: Slide, sources: readonly Slide[]): SlideVersion[] {
  interface Entry {
    version: SlideVersion;
    /** Sources sort first on timestamp ties so the target stays current. */
    tieGroup: number;
    order: number;
  }
  const entries: Entry[] = [];
  sources.forEach((source, sourceIndex) => {
    source.versions.forEach((version, versionIndex) => {
      entries.push({
        version,
        tieGroup: 0,
        order: sourceIndex * 10_000 + versionIndex,
      });
    });
  });
  target.versions.forEach((version, versionIndex) => {
    entries.push({ version, tieGroup: 1, order: versionIndex });
  });
  entries.sort(
    (a, b) =>
      versionTime(a.version) - versionTime(b.version) ||
      a.tieGroup - b.tieGroup ||
      a.order - b.order,
  );
  return entries.map((entry, index) => ({
    ...entry.version,
    version: index + 1,
    body: [...entry.version.body],
  }));
}

function mergeTagData(target: Slide, sources: readonly Slide[]): {
  tagIds: string[];
  tagLinks: TagLink[];
  tagSuggestions: TagSuggestion[];
  dismissedTagIds: string[];
} {
  const ordered: Slide[] = [target, ...sources];
  const tagIds: string[] = [];
  const links = new Map<string, TagLink>();
  const dismissed: string[] = [];
  const suggestions = new Map<string, TagSuggestion>();

  for (const slide of ordered) {
    for (const tagId of slide.tagIds) {
      if (!tagIds.includes(tagId)) tagIds.push(tagId);
    }
    for (const link of tagLinksOf(slide)) {
      const existing = links.get(link.tagId);
      if (!existing) {
        links.set(link.tagId, link.source === 'manual'
          ? { tagId: link.tagId, source: 'manual' }
          : { ...link });
        continue;
      }
      if (link.source === 'manual') {
        links.set(link.tagId, { tagId: link.tagId, source: 'manual' });
        continue;
      }
      if (existing.source === 'auto') {
        const existingScore = existing.score ?? -1;
        const nextScore = link.score ?? -1;
        if (
          nextScore > existingScore ||
          (nextScore === existingScore &&
            signalPriority(link.signal ?? 'similarity') <
              signalPriority(existing.signal ?? 'similarity'))
        ) {
          links.set(link.tagId, { ...link });
        }
      }
    }
    for (const tagId of dismissedTagIdsOf(slide)) {
      if (!dismissed.includes(tagId)) dismissed.push(tagId);
    }
    for (const suggestion of tagSuggestionsOf(slide)) {
      const existing = suggestions.get(suggestion.tagId);
      if (
        !existing ||
        suggestion.score > existing.score ||
        (suggestion.score === existing.score &&
          signalPriority(suggestion.signal) < signalPriority(existing.signal))
      ) {
        suggestions.set(suggestion.tagId, { ...suggestion });
      }
    }
  }

  const tagLinks = tagIds.map(
    (tagId) => links.get(tagId) ?? { tagId, source: 'manual' as const },
  );
  const applied = new Set(tagIds);
  const dismissedSet = new Set(dismissed);
  const finalSuggestions = [...suggestions.values()].filter(
    (suggestion) => !applied.has(suggestion.tagId) && !dismissedSet.has(suggestion.tagId),
  );
  return {
    tagIds,
    tagLinks,
    tagSuggestions: finalSuggestions,
    dismissedTagIds: dismissed,
  };
}

/**
 * Override inheritance: target overrides win; missing fields inherit from the
 * first source slide that has a manual override, so a manual override is never
 * silently dropped by a merge. Conflicting source overrides resolve by source
 * merge order.
 */
function mergeOverrides(slides: readonly Slide[]): ClassificationOverrides | undefined {
  let role: ClassificationOverrides['role'];
  let contentType: ClassificationOverrides['contentType'];
  for (const slide of slides) {
    const overrides = normalizeClassificationOverrides(slide.classificationOverrides);
    if (!overrides) continue;
    if (role === undefined && overrides.role !== undefined) role = overrides.role;
    if (contentType === undefined && overrides.contentType !== undefined) {
      contentType = overrides.contentType;
    }
  }
  return normalizeClassificationOverrides({
    ...(role !== undefined ? { role } : {}),
    ...(contentType !== undefined ? { contentType } : {}),
  });
}

/**
 * Merges duplicate slides into a chosen target main slide.
 *
 * - The target keeps its id (identity) and stays in the pool; source slides are
 *   removed and the remaining pool is renumbered contiguously.
 * - Versions from target and sources are assembled chronologically with fresh
 *   sequential numbers, preserving updatedAt/source/sourceContext/classification.
 *   The newest updatedAt is current; timestamp ties keep the target current.
 * - Tags merge with manual provenance winning over automatic; suggestions and
 *   dismissals merge and dedupe. Classification overrides inherit from sources
 *   only where the target has no override.
 * - Keep-separate pairs referencing removed slides are pruned.
 */
export function mergeSlidesInto(
  repository: SlideRepository,
  targetId: string,
  sourceIds: readonly string[],
  now: Date = new Date(),
): MergeSlidesResult {
  const target = repository.slides.find((slide) => slide.id === targetId);
  if (!target) return { repository, removedIds: [], changed: false };

  const byId = new Map(repository.slides.map((slide) => [slide.id, slide]));
  const previousExclusions = normalizeDuplicateExclusions(repository.duplicateExclusions);
  const sources: Slide[] = [];
  const removedIds: string[] = [];
  const seen = new Set<string>([targetId]);
  for (const raw of sourceIds) {
    const id = raw.trim();
    if (id === '' || seen.has(id)) continue;
    const slide = byId.get(id);
    if (!slide) continue;
    if (isPairExcluded(previousExclusions, targetId, id)) continue;
    seen.add(id);
    sources.push(slide);
    removedIds.push(id);
  }
  if (sources.length === 0) {
    return { repository, removedIds: [], changed: false };
  }

  const tagData = mergeTagData(target, sources);
  const versions = mergeVersions(target, sources);
  const overrides = mergeOverrides([target, ...sources]);
  const imageLabel =
    target.imageLabel ?? sources.find((slide) => slide.imageLabel !== undefined)?.imageLabel;
  const {
    classificationOverrides: _oldOverrides,
    imageLabel: _oldImageLabel,
    tagIds: _oldTagIds,
    tagLinks: _oldTagLinks,
    tagSuggestions: _oldTagSuggestions,
    dismissedTagIds: _oldDismissed,
    versions: _oldVersions,
    currentVersionNumber: _oldCurrentVersion,
    ...targetRest
  } = target;

  const mergedTarget = normalizeSlideTagFields({
    ...targetRest,
    tagIds: tagData.tagIds,
    ...(tagData.tagLinks.length > 0 ? { tagLinks: tagData.tagLinks } : {}),
    ...(tagData.tagSuggestions.length > 0
      ? { tagSuggestions: tagData.tagSuggestions }
      : {}),
    ...(tagData.dismissedTagIds.length > 0
      ? { dismissedTagIds: tagData.dismissedTagIds }
      : {}),
    ...(overrides ? { classificationOverrides: overrides } : {}),
    ...(imageLabel !== undefined ? { imageLabel } : {}),
    versions,
  });

  const removed = new Set(removedIds);
  const remaining = repository.slides
    .filter((slide) => !removed.has(slide.id))
    .map((slide) => (slide.id === targetId ? mergedTarget : slide))
    .map((slide, index) => ({ ...slide, number: index + 1 }));
  const validIds = new Set(remaining.map((slide) => slide.id));
  const exclusions = normalizeDuplicateExclusions(repository.duplicateExclusions, validIds);
  const { duplicateExclusions: _oldExclusions, ...rest } = repository;

  return {
    repository: {
      ...rest,
      updatedAt: now.toISOString(),
      slides: remaining,
      ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
    },
    removedIds,
    changed: true,
  };
}

/** Applies a merge to the active library in a collection without snapshots. */
export function mergeSlidesInCollection(
  collection: LibraryCollection,
  targetId: string,
  sourceIds: readonly string[],
  now: Date = new Date(),
): MergeCollectionResult {
  const library = activeLibrary(collection);
  const result = mergeSlidesInto(library, targetId, sourceIds, now);
  if (!result.changed) {
    return { collection, removedIds: [], changed: false };
  }
  return {
    collection: updateActive(collection, () => result.repository),
    removedIds: result.removedIds,
    changed: true,
  };
}
