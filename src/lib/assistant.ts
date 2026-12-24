import type {
  Slide,
  SlideRepository,
  SlideRole,
  SlideVersion,
  Tag,
} from './types.ts';
import {
  buildTitleTokenIndex,
  compareSlideProfiles,
  nearDuplicateSimilarity,
  previousTitleCandidates,
  similarityProfileOfSlide,
  type SlideMatch,
} from './duplicates.ts';
import {
  ROLE_LABELS,
  isBoilerplateRole,
  resolvedRole,
} from './classify.ts';
import { extractTopics, type Topic } from './topics.ts';
import {
  collectSlideTagSuggestions,
  normalizeTagKey,
  type TagSuggestionGroup,
} from './tags.ts';
import { needsReview } from './grouping.ts';
import { resolveCurrentVersion } from './selection.ts';

/**
 * Ephemeral selection assistant, shortlist and composition helpers.
 *
 * Nothing in this module mutates a library or persists state. Shortlist order
 * is a temporary assembly order: slides keep their pool `number` and the
 * repository object is never changed.
 */

/* --------------------------------------------------------------------------
 * "More like this"
 * ------------------------------------------------------------------------ */

/**
 * Similarity combines the shared-text score with tag overlap:
 *
 *   score = 0.75 * textSimilarity + 0.25 * tagJaccard
 *
 * `textSimilarity` is the best pair match between the candidate and any
 * selected slide using the same deterministic title/body Dice comparison as
 * duplicate detection (`compareSlides`). `tagJaccard` is the Jaccard overlap
 * between the candidate's tags and the union of tags on the selection.
 *
 * Candidates must be unselected, have current-version text, and clear
 * `MORE_LIKE_MIN_SCORE`. Boilerplate-role candidates are skipped by default so
 * generic title/agenda/closing slides do not crowd recommendations. Ties break
 * by score, shared tag count, shared term count, pool number, then id.
 */
export const MORE_LIKE_TEXT_WEIGHT = 0.75;
export const MORE_LIKE_TAG_WEIGHT = 0.25;
export const MORE_LIKE_MIN_SCORE = 0.05;
export const MORE_LIKE_LIMIT = 5;

export interface MoreLikeThisOptions {
  limit?: number | undefined;
  minScore?: number | undefined;
  /** Include boilerplate-role candidates (default false). */
  includeBoilerplate?: boolean | undefined;
}

export interface LikeCandidate {
  slide: Slide;
  slideId: string;
  title: string;
  score: number;
  textScore: number;
  tagScore: number;
  /** Normalized shared title/body terms with the closest selected slide. */
  sharedTerms: string[];
  /** Shared tag ids, in the candidate's tag order. */
  sharedTags: string[];
  sharedTagTitles: string[];
  /** Closest selected slide id, or null when only tags matched. */
  matchedSlideId: string | null;
  reason: string;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function poolOrder(a: Slide, b: Slide): number {
  return a.number - b.number || compareStrings(a.id, b.id);
}

function slideTitle(slide: Pick<Slide, 'versions'>): string {
  const title = resolveCurrentVersion(slide)?.title.trim() ?? '';
  return title === '' ? 'Untitled slide' : title;
}

/** Deterministic pool order for a set of slide ids. */
function selectedSlidesInPoolOrder(
  slides: readonly Slide[],
  selected: Iterable<string>,
): Slide[] {
  const ids = new Set(selected);
  if (ids.size === 0) return [];
  return slides.filter((slide) => ids.has(slide.id)).toSorted(poolOrder);
}

function tagSetOfSlide(slide: Slide): Set<string> {
  return new Set(slide.tagIds.filter((tagId) => tagId.trim() !== ''));
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const value of small) {
    if (large.has(value)) shared += 1;
  }
  return shared / (a.size + b.size - shared);
}

/** Finds unselected slides that are most similar to the current selection. */
export function moreLikeThis(
  repository: Pick<SlideRepository, 'slides' | 'tags'>,
  selected: Iterable<string>,
  options: MoreLikeThisOptions = {},
): LikeCandidate[] {
  const selectedIds = new Set(selected);
  const selectedSlides = selectedSlidesInPoolOrder(repository.slides, selectedIds);
  if (selectedSlides.length === 0) return [];

  const limit = Math.max(0, options.limit ?? MORE_LIKE_LIMIT);
  if (limit === 0) return [];
  const minScore = options.minScore ?? MORE_LIKE_MIN_SCORE;
  const includeBoilerplate = options.includeBoilerplate === true;

  const selectedTagUnion = new Set<string>();
  for (const slide of selectedSlides) {
    for (const tagId of tagSetOfSlide(slide)) selectedTagUnion.add(tagId);
  }
  const tagTitleById = new Map(repository.tags.map((tag) => [tag.id, tag.title]));

  const selectedProfiles = selectedSlides.map((slide) => similarityProfileOfSlide(slide));
  const candidates: LikeCandidate[] = [];
  for (const slide of repository.slides.toSorted(poolOrder)) {
    if (selectedIds.has(slide.id)) continue;
    if (!includeBoilerplate && isBoilerplateRole(resolvedRole(slide))) continue;
    if (slide.versions.length === 0) continue;

    const candidateProfile = similarityProfileOfSlide(slide);
    let bestMatch: SlideMatch | undefined;
    let bestSlide: Slide | undefined;
    for (let chosenIndex = 0; chosenIndex < selectedSlides.length; chosenIndex += 1) {
      const chosen = selectedSlides[chosenIndex]!;
      const match = compareSlideProfiles(candidateProfile, selectedProfiles[chosenIndex]!);
      if (
        bestMatch === undefined ||
        match.similarity > bestMatch.similarity ||
        (match.similarity === bestMatch.similarity &&
          bestSlide !== undefined &&
          poolOrder(chosen, bestSlide) < 0)
      ) {
        bestMatch = match;
        bestSlide = chosen;
      }
    }

    const textScore = bestMatch?.similarity ?? 0;
    const candidateTags = tagSetOfSlide(slide);
    const tagScore = round4(jaccard(candidateTags, selectedTagUnion));
    const score = round4(
      MORE_LIKE_TEXT_WEIGHT * textScore + MORE_LIKE_TAG_WEIGHT * tagScore,
    );
    if (score < minScore || score <= 0) continue;

    const sharedTerms = bestMatch
      ? [
          ...new Set([
            ...bestMatch.sharedTitleTerms,
            ...bestMatch.sharedBodyTerms,
          ]),
        ].sort(compareStrings)
      : [];
    const sharedTags = [...candidateTags].filter((tagId) =>
      selectedTagUnion.has(tagId),
    );
    const sharedTagTitles = sharedTags.map(
      (tagId) => tagTitleById.get(tagId) ?? tagId,
    );

    const reasonParts: string[] = [];
    if (sharedTagTitles.length > 0) {
      reasonParts.push(
        `Shares ${sharedTagTitles.length === 1 ? 'tag' : 'tags'} ${sharedTagTitles.join(', ')}`,
      );
    }
    if (sharedTerms.length > 0 && textScore > 0) {
      const shown = sharedTerms.slice(0, 4).join(', ');
      reasonParts.push(
        `similar text ${Math.round(textScore * 100)}%${shown === '' ? '' : ` (${shown})`}`,
      );
    }
    const reason = reasonParts.length > 0 ? reasonParts.join(' · ') : 'Related slide';

    candidates.push({
      slide,
      slideId: slide.id,
      title: slideTitle(slide),
      score,
      textScore,
      tagScore,
      sharedTerms,
      sharedTags,
      sharedTagTitles,
      matchedSlideId: bestSlide && textScore > 0 ? bestSlide.id : null,
      reason,
    });
  }

  return candidates
    .toSorted(
      (a, b) =>
        b.score - a.score ||
        b.sharedTags.length - a.sharedTags.length ||
        b.sharedTerms.length - a.sharedTerms.length ||
        a.slide.number - b.slide.number ||
        compareStrings(a.slideId, b.slideId),
    )
    .slice(0, limit);
}

/* --------------------------------------------------------------------------
 * Page sizes and selection warnings
 * ------------------------------------------------------------------------ */

const EMU_PER_INCH = 914_400;

export interface PageSize {
  width: number;
  height: number;
  /** Stable rounded key for grouping identical page dimensions. */
  key: string;
  label: string;
}

function formatInches(emu: number): string {
  const inches = emu / EMU_PER_INCH;
  return String(Math.round(inches * 100) / 100);
}

function aspectLabel(width: number, height: number): string {
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) < 0.01) return '16:9';
  if (Math.abs(ratio - 4 / 3) < 0.01) return '4:3';
  return `${Math.round(ratio * 100) / 100}:1`;
}

/** Page dimensions captured in a version's preview geometry. */
export function pageSizeOfVersion(version: SlideVersion): PageSize | undefined {
  const preview = version.preview;
  if (!preview) return undefined;
  const { width, height } = preview;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return {
    width,
    height,
    key: `${Math.round(width * 1000)}x${Math.round(height * 1000)}`,
    label: `${formatInches(width)} × ${formatInches(height)} in (${aspectLabel(width, height)})`,
  };
}

/** Page dimensions of the current version, when preview geometry is present. */
export function pageSizeOfSlide(slide: Pick<Slide, 'versions'>): PageSize | undefined {
  const version = resolveCurrentVersion(slide);
  return version ? pageSizeOfVersion(version) : undefined;
}

export type SelectionWarningKind = 'duplicate' | 'boilerplate' | 'mixed-page-sizes';

export interface SelectionWarning {
  id: string;
  kind: SelectionWarningKind;
  message: string;
  /** Non-blocking resolution hint. Export is never blocked. */
  suggestion: string;
  slideIds: string[];
}

interface WarningOptions {
  /** Include boilerplate-role slides in duplicate conflict checks (default true). */
  includeBoilerplateDuplicates?: boolean | undefined;
}

function joinQuoted(titles: readonly string[]): string {
  const shown = titles.slice(0, 3).map((title) => `“${title}”`);
  const extra = titles.length - shown.length;
  return extra > 0 ? `${shown.join(', ')} and ${extra} more` : shown.join(', ');
}

function duplicateConflictGroups(
  selectedSlides: readonly Slide[],
  includeBoilerplate: boolean,
): Slide[][] {
  const candidates = includeBoilerplate
    ? selectedSlides
    : selectedSlides.filter((slide) => !isBoilerplateRole(resolvedRole(slide)));
  const parent = candidates.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const left = find(a);
    const right = find(b);
    if (left === right) return;
    if (left < right) parent[right] = left;
    else parent[left] = right;
  };

  const profiles = candidates.map((slide) => similarityProfileOfSlide(slide));
  const titleIndex = buildTitleTokenIndex(profiles);
  for (let j = 1; j < candidates.length; j += 1) {
    const neighbours = previousTitleCandidates(profiles[j]!, j, titleIndex);
    for (const i of [...neighbours].sort((a, b) => a - b)) {
      if (nearDuplicateSimilarity(profiles[i]!, profiles[j]!) !== undefined) union(i, j);
    }
  }

  const groups = new Map<number, Slide[]>();
  candidates.forEach((slide, index) => {
    const root = find(index);
    const entries = groups.get(root) ?? [];
    entries.push(slide);
    groups.set(root, entries);
  });
  return [...groups.values()]
    .filter((group) => group.length >= 2)
    .map((group) => group.toSorted(poolOrder))
    .toSorted((a, b) => poolOrder(a[0]!, b[0]!));
}

/**
 * Non-blocking warnings for the current selection:
 * - similar/duplicate variants selected together;
 * - boilerplate roles accidentally included;
 * - mixed page sizes derived from preview dimensions;
 * - optionally other conflicts (currently none beyond these).
 *
 * Warnings are descriptive only; callers must never use them to block export.
 */
export function selectionWarnings(
  repository: Pick<SlideRepository, 'slides'>,
  selected: Iterable<string>,
  options: WarningOptions = {},
): SelectionWarning[] {
  const selectedSlides = selectedSlidesInPoolOrder(repository.slides, selected);
  if (selectedSlides.length === 0) return [];
  const warnings: SelectionWarning[] = [];

  const includeBoilerplateDuplicates = options.includeBoilerplateDuplicates !== false;
  const duplicateGroups = duplicateConflictGroups(
    selectedSlides,
    includeBoilerplateDuplicates,
  );
  for (const group of duplicateGroups) {
    const ids = group.map((slide) => slide.id);
    const titles = group.map(slideTitle);
    warnings.push({
      id: `duplicate:${ids.join('+')}`,
      kind: 'duplicate',
      message: `Similar variants selected: ${joinQuoted(titles)}. Consider keeping one.`,
      suggestion:
        'Keep one similar variant and remove the others, or mark them keep-separate if both are intentional.',
      slideIds: ids,
    });
  }

  const boilerplate = selectedSlides.filter((slide) =>
    isBoilerplateRole(resolvedRole(slide)),
  );
  if (boilerplate.length > 0) {
    const details = boilerplate
      .map((slide) => `${slideTitle(slide)} (${ROLE_LABELS[resolvedRole(slide) as SlideRole]})`)
      .join(', ');
    warnings.push({
      id: `boilerplate:${boilerplate.map((slide) => slide.id).join('+')}`,
      kind: 'boilerplate',
      message: `Boilerplate slide${boilerplate.length === 1 ? '' : 's'} selected: ${details}.`,
      suggestion:
        'Deselect title, agenda, divider, closing or legal slides if you only want content slides.',
      slideIds: boilerplate.map((slide) => slide.id),
    });
  }

  const sizes = new Map<string, { label: string; slideIds: string[] }>();
  for (const slide of selectedSlides) {
    const size = pageSizeOfSlide(slide);
    if (!size) continue;
    const entry = sizes.get(size.key) ?? { label: size.label, slideIds: [] };
    entry.slideIds.push(slide.id);
    sizes.set(size.key, entry);
  }
  if (sizes.size > 1) {
    const labels = [...sizes.values()].map((entry) => entry.label);
    warnings.push({
      id: 'mixed-page-sizes',
      kind: 'mixed-page-sizes',
      message: `Selected slides mix page sizes (${labels.join(', ')}). PowerPoint uses the first slide's size when exporting.`,
      suggestion:
        'Keep one page size, or reorder the selection so the size you want is first.',
      slideIds: selectedSlides.map((slide) => slide.id),
    });
  }

  return warnings;
}

/* --------------------------------------------------------------------------
 * Coverage hints
 * ------------------------------------------------------------------------ */

export type CoverageHintKind = 'tag' | 'topic';

export interface CoverageHint {
  id: string;
  kind: CoverageHintKind;
  /** Human-readable tag title or topic phrase. */
  label: string;
  /** Tag id (tag hint) or topic id (topic hint). */
  referenceId: string;
  availableCount: number;
  sampleSlideId: string;
  sampleTitle: string;
  message: string;
}

export interface CoverageHintOptions {
  limit?: number | undefined;
  /** Include extracted topic phrases in addition to tag vocabulary (default true). */
  includeTopics?: boolean | undefined;
}

export const COVERAGE_HINT_LIMIT = 5;

function formatNameList(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const coverageTopicsCache = new WeakMap<object, Topic[]>();

/** Topic extraction is corpus-wide; cache it while the repository is unchanged. */
function cachedCoverageTopics(repository: Pick<SlideRepository, 'slides'>): Topic[] {
  // Only the stable repository object is used as the key: selection changes
  // reuse the same library object, while any library edit creates a new one.
  const key: object = repository;
  let topics = coverageTopicsCache.get(key);
  if (!topics) {
    topics = extractTopics(repository.slides, { limit: 12 });
    coverageTopicsCache.set(key, topics);
  }
  return topics;
}

/**
 * Actionable coverage hints: tags and salient topics that have unselected
 * slides but no selected slide yet. Samples are chosen deterministically in
 * pool order. Hints are advisory and never block export.
 */
export function coverageHints(
  repository: Pick<SlideRepository, 'slides' | 'tags'>,
  selected: Iterable<string>,
  options: CoverageHintOptions = {},
): CoverageHint[] {
  const selectedSet = new Set(selected);
  const selectedSlides = selectedSlidesInPoolOrder(repository.slides, selectedSet);
  if (selectedSlides.length === 0) return [];
  const limit = Math.max(0, options.limit ?? COVERAGE_HINT_LIMIT);
  if (limit === 0) return [];

  const pool = repository.slides.toSorted(poolOrder);
  const selectedTagIds = new Set<string>();
  for (const slide of selectedSlides) {
    for (const tagId of slide.tagIds) selectedTagIds.add(tagId);
  }
  const selectedTagTitles: string[] = [];
  for (const tag of repository.tags) {
    if (selectedTagIds.has(tag.id)) selectedTagTitles.push(tag.title);
  }

  const hints: CoverageHint[] = [];
  const seenKeys = new Set<string>();

  for (const tag of repository.tags) {
    if (selectedTagIds.has(tag.id)) continue;
    const matching = pool.filter((slide) => slide.tagIds.includes(tag.id));
    if (matching.length === 0) continue;
    const available = matching.filter((slide) => !selectedSet.has(slide.id));
    if (available.length === 0) continue;
    const sample = available[0]!;
    const key = normalizeTagKey(tag.title);
    if (key !== '') seenKeys.add(key);
    const prefix =
      selectedTagTitles.length > 0
        ? `Selection has ${formatNameList(selectedTagTitles)}; no ${tag.title} slide`
        : `Selection has no ${tag.title} slide`;
    hints.push({
      id: `tag:${tag.id}`,
      kind: 'tag',
      label: tag.title,
      referenceId: tag.id,
      availableCount: available.length,
      sampleSlideId: sample.id,
      sampleTitle: slideTitle(sample),
      message: `${prefix} — ${available.length} available.`,
    });
    if (hints.length >= limit) return hints;
  }

  if (options.includeTopics === false) return hints;
  const topics = cachedCoverageTopics(repository);
  for (const topic of topics) {
    if (hints.length >= limit) break;
    const key = normalizeTagKey(topic.phrase);
    if (key !== '' && seenKeys.has(key)) continue;
    const matching = pool.filter((slide) => topic.slideIds.includes(slide.id));
    if (matching.length === 0) continue;
    if (matching.some((slide) => selectedSet.has(slide.id))) continue;
    const available = matching.filter((slide) => !selectedSet.has(slide.id));
    if (available.length === 0) continue;
    const sample = available[0]!;
    if (key !== '') seenKeys.add(key);
    hints.push({
      id: `topic:${topic.id}`,
      kind: 'topic',
      label: topic.phrase,
      referenceId: topic.id,
      availableCount: available.length,
      sampleSlideId: sample.id,
      sampleTitle: slideTitle(sample),
      message: `No “${topic.phrase}” slide in selection — ${available.length} available.`,
    });
  }

  return hints;
}

/* --------------------------------------------------------------------------
 * Pending tag suggestion review (Assistant)
 * ------------------------------------------------------------------------ */

export interface SlideReviewSuggestions {
  slide: Slide;
  title: string;
  needsReview: boolean;
  suggestions: TagSuggestionGroup[];
}

/**
 * Slides carrying at least one pending tag suggestion, with Needs review
 * slides first in pool order, so Assistant can review them library-wide.
 * Each slide keeps its own suggestion groups so one-click accept/dismiss acts
 * on exactly the row the user sees.
 */
export function reviewSuggestionSlides(
  tags: readonly Tag[],
  slides: readonly Slide[],
): SlideReviewSuggestions[] {
  const entries: SlideReviewSuggestions[] = [];
  for (const slide of slides) {
    const suggestions = collectSlideTagSuggestions(tags, [slide]);
    if (suggestions.length === 0) continue;
    entries.push({
      slide,
      title: slideTitle(slide),
      needsReview: needsReview(slide),
      suggestions,
    });
  }
  return entries.toSorted(
    (a, b) =>
      Number(b.needsReview) - Number(a.needsReview) ||
      poolOrder(a.slide, b.slide),
  );
}

/* --------------------------------------------------------------------------
 * Shortlist (ephemeral ordered assembly tray)
 * ------------------------------------------------------------------------ */

/** Appends unseen ids, preserving existing order and first-seen order of additions. */
export function addToShortlist(
  shortlist: readonly string[],
  ids: Iterable<string>,
): string[] {
  const next = [...shortlist];
  const seen = new Set(next);
  for (const id of ids) {
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return next;
}

export function removeFromShortlist(
  shortlist: readonly string[],
  id: string,
): string[] {
  return shortlist.filter((entry) => entry !== id);
}

/** Adds an id to the end, or removes it when already present. */
export function toggleShortlistId(
  shortlist: readonly string[],
  id: string,
): string[] {
  if (id === '') return [...shortlist];
  return shortlist.includes(id)
    ? removeFromShortlist(shortlist, id)
    : addToShortlist(shortlist, [id]);
}

/** Moves an item one step up or down. Edge moves leave the order unchanged. */
export function moveShortlistItem(
  shortlist: readonly string[],
  id: string,
  direction: 'up' | 'down',
): string[] {
  const index = shortlist.indexOf(id);
  if (index === -1) return [...shortlist];
  const target = direction === 'up' ? index - 1 : index + 1;
  return reorderShortlist(shortlist, index, target);
}

/** Moves the item at `fromIndex` to `toIndex`, clamping out-of-range targets. */
export function reorderShortlist(
  shortlist: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (shortlist.length === 0) return [];
  if (fromIndex < 0 || fromIndex >= shortlist.length) return [...shortlist];
  const clampedTarget = Math.max(0, Math.min(shortlist.length - 1, toIndex));
  if (clampedTarget === fromIndex) return [...shortlist];
  const next = [...shortlist];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return [...shortlist];
  next.splice(clampedTarget, 0, moved);
  return next;
}

/** Moves a known id to a target index (used by drag-and-drop). */
export function moveShortlistId(
  shortlist: readonly string[],
  id: string,
  toIndex: number,
): string[] {
  const fromIndex = shortlist.indexOf(id);
  if (fromIndex === -1) return [...shortlist];
  return reorderShortlist(shortlist, fromIndex, toIndex);
}

/** Drops all ephemeral shortlist entries. */
export function clearShortlist(_shortlist?: readonly string[]): string[] {
  return [];
}

/**
 * Resolves ordered ids to existing slides, dropping unknown and duplicate ids.
 * Never changes `slide.number` or the pool order.
 */
export function orderSlidesByIds(
  slides: readonly Slide[],
  orderedIds: readonly string[],
): Slide[] {
  const byId = new Map(slides.map((slide) => [slide.id, slide]));
  const seen = new Set<string>();
  const out: Slide[] = [];
  for (const id of orderedIds) {
    if (seen.has(id)) continue;
    const slide = byId.get(id);
    if (!slide) continue;
    seen.add(id);
    out.push(slide);
  }
  return out;
}
