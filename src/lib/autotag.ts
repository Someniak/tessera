import type { Slide, SlideVersion, Tag, TagSignal } from './types.ts';
import { resolveCurrentVersion } from './selection.ts';
import { analyzeTokens, tokenize } from './text.ts';
import {
  clampScore,
  findTagByName,
  normalizeTag,
  normalizeTagKey,
  normalizeTagTitle,
  signalPriority,
  tagAliasesOf,
  tagIdFromTitle,
  type TagCandidate,
} from './tags.ts';

export { findTagByName, normalizeTagKey, tagIdFromTitle } from './tags.ts';

/**
 * Offline, deterministic auto-tagging signals.
 *
 * Every signal produces confidence scores in [0, 1]. Signals are combined by
 * tag id, keeping the highest score (ties prefer section > divider >
 * vocabulary > topic > similarity). A combined score at or above AUTO_APPLY_THRESHOLD
 * is applied automatically; scores at or above SUGGESTION_THRESHOLD but below
 * the apply threshold are stored as suggestions. Suggestion scores are capped
 * below AUTO_APPLY_THRESHOLD so a suggestion can never be mistaken for an
 * applied tag.
 *
 * Signals:
 * - section: an existing matching library tag applies with score 1.0. Import
 *   creates or reuses the section's library tag through `ensureSectionTag`
 *   before running the signals for meaningful section names when section
 *   auto-tagging is enabled (the default), so every slide in a PowerPoint
 *   section gets that tag automatically. Ignored/placeholder names (the
 *   configurable ignored list plus blank, numeric-only and generic numbered
 *   names such as `Section 1` or `Slide 1`) are dropped entirely: no tag and
 *   no suggestion. With section auto-tagging disabled, meaningful names stay
 *   non-applied suggestions.
 * - divider: a conservative body-less short title after the deck cover
 *   propagates its title to following slides until the next divider. Existing
 *   tags apply at 0.8; an unmatched title only produces a suggestion (0.45)
 *   and never auto-creates a tag.
 * - vocabulary: tag titles and aliases matched against weighted title/body
 *   tokens. Title hits are strong (0.8 single token, 1.0 multi-token phrase);
 *   body hits are weaker (0.45 single token suggestion, 0.7 phrase). Partial
 *   multi-token matches are capped as suggestions. Cover-slide and deck
 *   filename tokens are suggestion-only (capped at 0.55 / 0.5).
 * - similarity: TF-IDF cosine over weighted title+body tokens against slides
 *   already carrying tags. The dominant tag auto-applies only when its cosine
 *   is >= SIMILARITY_AUTO_THRESHOLD (0.6) and its lead over the runner-up is
 *   >= SIMILARITY_MARGIN (0.12); otherwise a low-confidence suggestion is
 *   emitted (capped at 0.55). Ties break on tag declaration order then id.
 *
 * Outside section names, automatic signals never create a new tag in the
 * library vocabulary. Import normalises PowerPoint section names into tags;
 * all other new labels are only created by the user or by accepting a
 * suggestion.
 */

export const AUTO_APPLY_THRESHOLD = 0.6;
export const SUGGESTION_THRESHOLD = 0.25;
export const MAX_SUGGESTION_SCORE = AUTO_APPLY_THRESHOLD - 0.01;

export const SECTION_SIGNAL_SCORE = 1;
export const SECTION_SUGGESTION_SCORE = 0.5;
export const DIVIDER_TAG_SCORE = 0.8;
export const DIVIDER_SUGGESTION_SCORE = 0.45;
export const DIVIDER_MAX_WORDS = 8;

export const VOCABULARY_TITLE_WEIGHT = 0.8;
export const VOCABULARY_BODY_WEIGHT = 0.45;
export const VOCABULARY_WEAK_CAP = 0.55;
export const COVER_SUGGESTION_CAP = 0.55;
export const FILENAME_SUGGESTION_CAP = 0.5;

export const SIMILARITY_TITLE_WEIGHT = 3;
export const SIMILARITY_BODY_WEIGHT = 1;
export const SIMILARITY_AUTO_THRESHOLD = 0.6;
export const SIMILARITY_SUGGESTION_THRESHOLD = 0.25;
export const SIMILARITY_MARGIN = 0.12;
export const SIMILARITY_SUGGESTION_CAP = 0.55;

export const DEFAULT_IGNORED_SECTION_NAMES: readonly string[] = [
  'Untitled',
  'Untitled Section',
  'Default Section',
];

export interface AutoTagSettings {
  /** Auto-create and apply tags from PowerPoint sections on import. */
  sectionAutoTag: boolean;
  /** Section names dropped entirely (no tag and no suggestion). */
  ignoredSectionNames: string[];
}

export const DEFAULT_AUTO_TAG_SETTINGS: AutoTagSettings = {
  sectionAutoTag: true,
  ignoredSectionNames: [...DEFAULT_IGNORED_SECTION_NAMES],
};

export function normalizeIgnoredSectionNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const display = normalizeTagTitle(raw);
    if (display === '') continue;
    const key = display.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(display);
  }
  return out;
}

/** Normalizes optional app-level auto-tag settings from persistence/workspace data. */
export function normalizeAutoTagSettings(value: unknown): AutoTagSettings {
  if (typeof value !== 'object' || value === null) {
    return {
      sectionAutoTag: DEFAULT_AUTO_TAG_SETTINGS.sectionAutoTag,
      ignoredSectionNames: [...DEFAULT_AUTO_TAG_SETTINGS.ignoredSectionNames],
    };
  }
  const raw = value as Record<string, unknown>;
  return {
    sectionAutoTag:
      typeof raw.sectionAutoTag === 'boolean'
        ? raw.sectionAutoTag
        : DEFAULT_AUTO_TAG_SETTINGS.sectionAutoTag,
    ignoredSectionNames: Array.isArray(raw.ignoredSectionNames)
      ? normalizeIgnoredSectionNames(raw.ignoredSectionNames)
      : [...DEFAULT_AUTO_TAG_SETTINGS.ignoredSectionNames],
  };
}

export function autoTagSettingsEqual(a: AutoTagSettings, b: AutoTagSettings): boolean {
  return (
    a.sectionAutoTag === b.sectionAutoTag &&
    a.ignoredSectionNames.length === b.ignoredSectionNames.length &&
    a.ignoredSectionNames.every((name, index) => name === b.ignoredSectionNames[index])
  );
}

let activeAutoTagSettings: AutoTagSettings = normalizeAutoTagSettings(
  DEFAULT_AUTO_TAG_SETTINGS,
);

/** Updates the app-level settings used by synchronous import and auto-tag helpers. */
export function setActiveAutoTagSettings(settings: AutoTagSettings): void {
  activeAutoTagSettings = normalizeAutoTagSettings(settings);
}

function ignoredSectionKey(name: string): string {
  return normalizeTagTitle(name).toLowerCase();
}

/**
 * True when a PowerPoint section name should be dropped entirely: blank or
 * stopword-only, numeric-only, a generic numbered placeholder (`Section 1`,
 * `Slide 2`, `Part 3`) or a name on the configured ignored list.
 */
export function isIgnoredSectionName(
  sectionName: string,
  settings: Pick<AutoTagSettings, 'ignoredSectionNames'> = activeAutoTagSettings,
): boolean {
  const display = normalizeTagTitle(sectionName);
  if (display === '' || analyzeTokens(display).length === 0) return true;
  const tokens = tokenize(display);
  if (tokens.every((token) => /^\d+$/.test(token))) return true;
  if (/^(?:section|slide|part|chapter)(?:\s+\d+)?$/i.test(display)) return true;
  const key = ignoredSectionKey(display);
  return settings.ignoredSectionNames.some(
    (ignored) => ignoredSectionKey(ignored) === key,
  );
}

export function shouldAutoCreateSectionTag(
  sectionName: string,
  settings: AutoTagSettings = activeAutoTagSettings,
): boolean {
  return settings.sectionAutoTag && !isIgnoredSectionName(sectionName, settings);
}

export interface EnsureSectionTagResult {
  tags: Tag[];
  tag: Tag | undefined;
  created: boolean;
}

/**
 * Ensures a PowerPoint section has a library tag. Existing tags are matched by
 * normalized title or alias (never duplicated); otherwise a new tag is created
 * with a deterministic id and the section's display title preserved.
 */
export function ensureSectionTag(
  tags: readonly Tag[],
  sectionName: string,
): EnsureSectionTagResult {
  const displayTitle = sectionName.trim().replace(/\s+/g, ' ');
  if (displayTitle === '' || normalizeTagKey(displayTitle) === '') {
    return { tags: [...tags], tag: undefined, created: false };
  }
  const existing = findTagByName(tags, displayTitle);
  if (existing) return { tags: [...tags], tag: existing, created: false };
  const tag: Tag = {
    id: tagIdFromTitle(displayTitle, tags),
    title: displayTitle,
  };
  return { tags: [...tags, normalizeTag(tag)], tag, created: true };
}

export interface DividerSlideLike {
  title: string;
  body: readonly string[];
}

/**
 * Conservative section-divider recognition: after the cover, a slide with a
 * short non-empty title and no non-empty body lines. Long titles and slides
 * with any body content are left to the other signals.
 */
export function isSectionDivider(
  slide: DividerSlideLike,
  index: number,
): boolean {
  if (index === 0) return false;
  const title = slide.title.trim();
  if (title === '' || title.toLowerCase() === 'untitled slide') return false;
  if (slide.body.some((line) => line.trim() !== '')) return false;
  const tokens = tokenize(title);
  if (tokens.length === 0 || tokens.length > DIVIDER_MAX_WORDS) return false;
  if (title.length > 80) return false;
  return true;
}

/**
 * For each slide in presentation order, the active divider title propagated
 * from the most recent prior divider (the divider slide itself is excluded,
 * and the cover never acts as a divider).
 */
export function dividerTitlesForDeck(
  slides: readonly DividerSlideLike[],
): (string | undefined)[] {
  let current: string | undefined;
  return slides.map((slide, index) => {
    if (isSectionDivider(slide, index)) {
      current = slide.title.trim().replace(/\s+/g, ' ');
      return undefined;
    }
    return index === 0 ? undefined : current;
  });
}

function roundScore(value: number): number {
  return clampScore(value) ?? 0;
}

interface ScoredCandidate {
  tagId: string;
  signal: TagSignal;
  score: number;
  label?: string | undefined;
}

function sequenceCount(
  haystack: readonly string[],
  needle: readonly string[],
): number {
  if (needle.length === 0 || needle.length > haystack.length) return 0;
  let count = 0;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) count += 1;
  }
  return count;
}

interface PreparedVocabularyName {
  readonly terms: readonly string[];
  readonly unique: readonly string[];
}

const tagNamesCache = new WeakMap<Tag, readonly PreparedVocabularyName[]>();

function preparedTagNames(tag: Tag): readonly PreparedVocabularyName[] {
  let cached = tagNamesCache.get(tag);
  if (!cached) {
    cached = [tag.title, ...tagAliasesOf(tag)].map((name) => {
      const terms = analyzeTokens(name);
      return { terms, unique: [...new Set(terms)] };
    });
    tagNamesCache.set(tag, cached);
  }
  return cached;
}

function vocabularyNameScore(
  prepared: PreparedVocabularyName,
  titleTokens: readonly string[],
  titleSet: ReadonlySet<string>,
  bodyTokens: readonly string[],
  bodySet: ReadonlySet<string>,
): number {
  const { terms, unique } = prepared;
  if (terms.length === 0) return 0;
  const titleMatched = unique.filter((term) => titleSet.has(term)).length;
  const bodyMatched = unique.filter((term) => bodySet.has(term)).length;
  const titleCoverage = titleMatched / unique.length;
  const bodyCoverage = bodyMatched / unique.length;
  if (titleCoverage === 0 && bodyCoverage === 0) return 0;

  const titlePhrase = sequenceCount(titleTokens, terms);
  const bodyPhrase = sequenceCount(bodyTokens, terms);
  if (terms.length > 1 && titlePhrase > 0) {
    return Math.min(1, 1 + 0.02 * Math.max(0, titlePhrase - 1));
  }
  if (terms.length > 1 && bodyPhrase > 0) {
    return Math.min(
      AUTO_APPLY_THRESHOLD + 0.2,
      0.7 + 0.02 * Math.max(0, bodyPhrase - 1),
    );
  }

  const base =
    VOCABULARY_TITLE_WEIGHT * titleCoverage +
    VOCABULARY_BODY_WEIGHT * bodyCoverage;
  const allMatched = titleCoverage === 1 || bodyCoverage === 1;
  if (!allMatched) return Math.min(VOCABULARY_WEAK_CAP, base);
  return Math.min(1, base + 0.02 * Math.max(0, bodyPhrase - 1));
}

function vocabularyScore(
  tag: Tag,
  titleTokens: readonly string[],
  titleSet: ReadonlySet<string>,
  bodyTokens: readonly string[],
  bodySet: ReadonlySet<string>,
): number {
  let best = 0;
  let matchedNames = 0;
  for (const prepared of preparedTagNames(tag)) {
    const score = vocabularyNameScore(
      prepared,
      titleTokens,
      titleSet,
      bodyTokens,
      bodySet,
    );
    if (score > 0) matchedNames += 1;
    if (score > best) best = score;
  }
  if (best === 0) return 0;
  if (matchedNames > 1) best = Math.min(1, best + 0.05 * (matchedNames - 1));
  return best;
}

const EMPTY_TOKENS: readonly string[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set<string>();

function vocabularyCandidates(
  tags: readonly Tag[],
  content: { title: string; body: readonly string[] },
  fileName: string | undefined,
  isCover: boolean,
): ScoredCandidate[] {
  const titleTokens = analyzeTokens(content.title);
  const bodyTokens = content.body.flatMap((line) => analyzeTokens(line));
  const titleSet = new Set(titleTokens);
  const bodySet = new Set(bodyTokens);
  const fileBase = (fileName ?? '').replace(/\.[^.]+$/, '');
  const fileTokens = analyzeTokens(fileBase);
  const fileSet = new Set(fileTokens);
  const out: ScoredCandidate[] = [];

  for (const tag of tags) {
    const score = vocabularyScore(tag, titleTokens, titleSet, bodyTokens, bodySet);
    if (score > 0) {
      const capped = isCover ? Math.min(score, COVER_SUGGESTION_CAP) : score;
      out.push({ tagId: tag.id, signal: 'vocabulary', score: capped });
    }
    if (fileTokens.length > 0) {
      const fileScore = Math.min(
        vocabularyScore(tag, fileTokens, fileSet, EMPTY_TOKENS, EMPTY_SET),
        FILENAME_SUGGESTION_CAP,
        MAX_SUGGESTION_SCORE,
      );
      if (fileScore > 0) {
        out.push({ tagId: tag.id, signal: 'vocabulary', score: fileScore });
      }
    }
  }
  return out;
}

function dividerCandidates(
  tags: readonly Tag[],
  dividerTitle: string,
): ScoredCandidate[] {
  const key = normalizeTagKey(dividerTitle);
  if (key === '') return [];
  const matched = findTagByName(tags, dividerTitle);
  if (matched) {
    return [
      {
        tagId: matched.id,
        signal: 'divider',
        score: DIVIDER_TAG_SCORE,
      },
    ];
  }
  const displayTitle = dividerTitle.trim().replace(/\s+/g, ' ');
  return [
    {
      tagId: tagIdFromTitle(displayTitle, tags),
      signal: 'divider',
      score: Math.min(DIVIDER_SUGGESTION_SCORE, MAX_SUGGESTION_SCORE),
      label: displayTitle,
    },
  ];
}

function sectionCandidates(
  tags: readonly Tag[],
  section: string,
): ScoredCandidate[] {
  const settings = activeAutoTagSettings;
  if (isIgnoredSectionName(section, settings)) return [];
  const displayTitle = normalizeTagTitle(section);
  const matched = findTagByName(tags, section);
  if (settings.sectionAutoTag && matched) {
    return [
      {
        tagId: matched.id,
        signal: 'section',
        score: SECTION_SIGNAL_SCORE,
      },
    ];
  }
  return [
    {
      tagId: matched ? matched.id : tagIdFromTitle(displayTitle, tags),
      signal: 'section',
      score: Math.min(SECTION_SUGGESTION_SCORE, MAX_SUGGESTION_SCORE),
      ...(matched ? {} : { label: displayTitle }),
    },
  ];
}

interface WeightedDoc {
  tags: string[];
  counts: ReadonlyMap<string, number>;
}

const versionCountsCache = new WeakMap<SlideVersion, ReadonlyMap<string, number>>();

function weightedCounts(
  title: string,
  body: readonly string[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (tokens: readonly string[], weight: number) => {
    for (const token of tokens) {
      counts.set(token, (counts.get(token) ?? 0) + weight);
    }
  };
  add(analyzeTokens(title), SIMILARITY_TITLE_WEIGHT);
  for (const line of body) add(analyzeTokens(line), SIMILARITY_BODY_WEIGHT);
  return counts;
}

function weightedCountsOfVersion(version: SlideVersion): ReadonlyMap<string, number> {
  let counts = versionCountsCache.get(version);
  if (!counts) {
    counts = weightedCounts(version.title, version.body);
    versionCountsCache.set(version, counts);
  }
  return counts;
}

export interface AutoTagSimilarityCorpusDocument {
  readonly slideId: string;
  readonly tags: readonly string[];
  readonly vector: ReadonlyMap<string, number>;
  readonly norm: number;
}

export interface AutoTagSimilarityCorpus {
  readonly documents: readonly AutoTagSimilarityCorpusDocument[];
  readonly documentFrequency: ReadonlyMap<string, number>;
  readonly documentCount: number;
}

function corpusIdf(corpus: Pick<AutoTagSimilarityCorpus, 'documentFrequency' | 'documentCount'>, term: string): number {
  const df = corpus.documentFrequency.get(term) ?? 0;
  return Math.log(1 + (corpus.documentCount + 1) / (df + 1)) + 1;
}

function buildSimilarityCorpus(
  tags: readonly Tag[],
  slides: readonly Slide[],
  excludeSlideId?: string,
): AutoTagSimilarityCorpus {
  const knownTagIds = new Set(tags.map((tag) => tag.id));
  const docs: WeightedDoc[] = [];
  const slideIds: string[] = [];

  for (const slide of slides) {
    if (slide.id === excludeSlideId) continue;
    const slideTags = slide.tagIds.filter((tagId) => knownTagIds.has(tagId));
    if (slideTags.length === 0) continue;
    const version = resolveCurrentVersion(slide);
    if (!version) continue;
    const counts = weightedCountsOfVersion(version);
    if (counts.size === 0) continue;
    slideIds.push(slide.id);
    docs.push({ tags: [...new Set(slideTags)], counts });
  }
  if (docs.length === 0) {
    return { documents: [], documentFrequency: new Map(), documentCount: 0 };
  }

  const documentFrequency = new Map<string, number>();
  for (const doc of docs) {
    for (const term of doc.counts.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const seed = { documentFrequency, documentCount: docs.length };
  const documents = docs.map((doc, index) => {
    const vector = new Map<string, number>();
    let normSquared = 0;
    for (const [term, count] of doc.counts) {
      const weight = count * corpusIdf(seed, term);
      vector.set(term, weight);
      normSquared += weight * weight;
    }
    return {
      slideId: slideIds[index]!,
      tags: doc.tags,
      vector,
      norm: Math.sqrt(normSquared),
    };
  });
  return { documents, documentFrequency, documentCount: docs.length };
}

/**
 * Precomputes TF-IDF document vectors for a stable slide/tag snapshot so a
 * batch of similarity tags reuses one corpus pass. Results match the
 * uncached path exactly; the caller must pass the same tags and slides.
 */
export function prepareAutoTagSimilarityCorpus(
  tags: readonly Tag[],
  slides: readonly Slide[],
): AutoTagSimilarityCorpus {
  return buildSimilarityCorpus(tags, slides);
}

function cosineSimilarity(
  a: ReadonlyMap<string, number>,
  aNorm: number,
  b: ReadonlyMap<string, number>,
  bNorm: number,
): number {
  if (aNorm === 0 || bNorm === 0) return 0;
  let dot = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [term, weight] of small) {
    const other = large.get(term);
    if (other !== undefined) dot += weight * other;
  }
  return Math.max(0, Math.min(1, dot / (aNorm * bNorm)));
}

function similarityCandidates(
  tags: readonly Tag[],
  content: { title: string; body: readonly string[] },
  slides: readonly Slide[],
  excludeSlideId: string | undefined,
  preparedCorpus: AutoTagSimilarityCorpus | undefined,
): ScoredCandidate[] {
  const tagOrder = new Map(tags.map((tag, index) => [tag.id, index]));
  const queryCounts = weightedCounts(content.title, content.body);
  if (queryCounts.size === 0) return [];

  const canUsePrepared =
    preparedCorpus !== undefined &&
    !(
      excludeSlideId !== undefined &&
      preparedCorpus.documents.some((doc) => doc.slideId === excludeSlideId)
    );
  const corpus =
    canUsePrepared && preparedCorpus
      ? preparedCorpus
      : buildSimilarityCorpus(tags, slides, excludeSlideId);
  if (corpus.documents.length === 0) return [];

  const queryVector = new Map<string, number>();
  let queryNormSquared = 0;
  for (const [term, count] of queryCounts) {
    const weight = count * corpusIdf(corpus, term);
    queryVector.set(term, weight);
    queryNormSquared += weight * weight;
  }
  const queryNorm = Math.sqrt(queryNormSquared);
  if (queryNorm === 0) return [];

  const byTag = new Map<string, number>();
  for (const doc of corpus.documents) {
    const similarity = cosineSimilarity(queryVector, queryNorm, doc.vector, doc.norm);
    if (similarity <= 0) continue;
    for (const tagId of doc.tags) {
      const existing = byTag.get(tagId) ?? 0;
      if (similarity > existing) byTag.set(tagId, similarity);
    }
  }
  if (byTag.size === 0) return [];

  const ranked = [...byTag.entries()]
    .map(([tagId, score]) => ({ tagId, score }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        (tagOrder.get(a.tagId) ?? Infinity) - (tagOrder.get(b.tagId) ?? Infinity) ||
        a.tagId.localeCompare(b.tagId),
    );
  const best = ranked[0]!;
  const runnerUp = ranked[1];
  const margin = best.score - (runnerUp?.score ?? 0);
  const clearlyDominant =
    best.score >= SIMILARITY_AUTO_THRESHOLD &&
    (runnerUp === undefined || margin >= SIMILARITY_MARGIN);

  if (clearlyDominant) {
    return [
      {
        tagId: best.tagId,
        signal: 'similarity',
        score: roundScore(best.score),
      },
    ];
  }
  if (best.score >= SIMILARITY_SUGGESTION_THRESHOLD) {
    return [
      {
        tagId: best.tagId,
        signal: 'similarity',
        score: roundScore(
          Math.min(best.score, SIMILARITY_SUGGESTION_CAP, MAX_SUGGESTION_SCORE),
        ),
      },
    ];
  }
  return [];
}

export interface AutoTagContent {
  title: string;
  body: readonly string[];
}

export interface AutoTagContext {
  tags: readonly Tag[];
  slides: readonly Slide[];
  /** Id of the slide being tagged, excluded from similarity candidates. */
  slideId?: string | undefined;
  fileName?: string | undefined;
  /** Zero-based deck order index; index 0 is the cover (suggestion-only). */
  index?: number | undefined;
  section?: string | undefined;
  /** Divider title propagated from the most recent prior divider. */
  dividerTitle?: string | undefined;
  /** Optional precomputed corpus matching `tags` and `slides`. */
  similarityCorpus?: AutoTagSimilarityCorpus | undefined;
}

/**
 * Runs all offline signals for one imported slide and merges them into
 * deterministic, deduplicated decisions ordered by confidence.
 */
export function computeAutoTags(
  content: AutoTagContent,
  context: AutoTagContext,
): TagCandidate[] {
  const candidates: ScoredCandidate[] = [];
  if (context.section) {
    candidates.push(...sectionCandidates(context.tags, context.section));
  }
  if (context.dividerTitle) {
    candidates.push(...dividerCandidates(context.tags, context.dividerTitle));
  }
  const isCover = context.index === 0;
  candidates.push(
    ...vocabularyCandidates(
      context.tags,
      content,
      context.fileName,
      isCover,
    ),
  );
  candidates.push(
    ...similarityCandidates(
      context.tags,
      content,
      context.slides,
      context.slideId,
      context.similarityCorpus,
    ),
  );

  const merged = new Map<string, ScoredCandidate>();
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.score)) continue;
    const score = roundScore(candidate.score);
    if (score < SUGGESTION_THRESHOLD) continue;
    const existing = merged.get(candidate.tagId);
    if (
      !existing ||
      score > existing.score ||
      (score === existing.score &&
        signalPriority(candidate.signal) < signalPriority(existing.signal))
    ) {
      merged.set(candidate.tagId, { ...candidate, score });
    }
  }

  return [...merged.values()]
    .map((candidate): TagCandidate => ({
      tagId: candidate.tagId,
      signal: candidate.signal,
      score: candidate.score,
      decision:
        candidate.score >= AUTO_APPLY_THRESHOLD ? 'apply' : 'suggest',
      ...(candidate.label !== undefined ? { label: candidate.label } : {}),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        signalPriority(a.signal) - signalPriority(b.signal) ||
        a.tagId.localeCompare(b.tagId),
    );
}
