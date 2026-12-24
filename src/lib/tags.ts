import type {
  Slide,
  SlideRepository,
  Tag,
  TagLink,
  TagSuggestion,
  TagSignal,
} from './types.ts';
import { analyzeTokens, tokenize } from './text.ts';

/**
 * Tag provenance, suggestions and dismissal helpers.
 *
 * `slide.tagIds` stays the canonical list of applied tags for existing
 * consumers. New slides also store `tagLinks` with one entry per tag id; legacy
 * slides without `tagLinks` are treated as entirely manual. Manual links always
 * win over automatic ones, and auto-tagging never removes a manual tag.
 */

export const TAG_SIGNALS: readonly TagSignal[] = [
  'section',
  'divider',
  'vocabulary',
  'topic',
  'similarity',
];

export function isTagSignal(value: unknown): value is TagSignal {
  return typeof value === 'string' && (TAG_SIGNALS as readonly string[]).includes(value);
}

/** Higher-priority signal first when two signals produce the same confidence. */
export function signalPriority(signal: TagSignal): number {
  switch (signal) {
    case 'section':
      return 0;
    case 'divider':
      return 1;
    case 'vocabulary':
      return 2;
    case 'topic':
      return 3;
    case 'similarity':
      return 4;
  }
}

export function clampScore(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped * 10_000) / 10_000;
}

/** Human-readable provenance reason for an auto-applied tag. */
export function tagSignalLabel(signal: TagSignal | undefined): string {
  const resolved = signal ?? 'similarity';
  const name = resolved === 'topic' ? 'repeated wording' : resolved;
  return `Auto-tagged from ${name}`;
}

/** Normalized comparison key for tag names/aliases and section/divider names. */
export function normalizeTagKey(text: string): string {
  const analyzed = analyzeTokens(text);
  if (analyzed.length > 0) return analyzed.join(' ');
  return tokenize(text).join(' ');
}

/** Trimmed, whitespace-collapsed display name for a tag. */
export function normalizeTagTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ');
}

const tagNameKeysCache = new WeakMap<Tag, readonly string[]>();

function tagNameKeys(tag: Tag): readonly string[] {
  let cached = tagNameKeysCache.get(tag);
  if (!cached) {
    const keys: string[] = [];
    const titleKey = normalizeTagKey(tag.title);
    if (titleKey !== '') keys.push(titleKey);
    for (const alias of tagAliasesOf(tag)) {
      const key = normalizeTagKey(alias);
      if (key !== '' && !keys.includes(key)) keys.push(key);
    }
    cached = keys;
    tagNameKeysCache.set(tag, cached);
  }
  return cached;
}

/** Finds an existing tag whose title or alias normalizes to `name`. */
export function findTagByName(
  tags: readonly Tag[],
  name: string,
): Tag | undefined {
  const key = normalizeTagKey(name);
  if (key === '') return undefined;
  for (const tag of tags) {
    if (tagNameKeys(tag).includes(key)) return tag;
  }
  return undefined;
}

/** Deterministic, collision-free tag id derived from a display title. */
export function tagIdFromTitle(title: string, tags: readonly Tag[]): string {
  const slug = tokenize(title).join('-') || 'tag';
  const used = new Set(tags.map((tag) => tag.id));
  if (!used.has(slug)) return slug;
  let suffix = 2;
  while (used.has(`${slug}-${suffix}`)) suffix += 1;
  return `${slug}-${suffix}`;
}

/** Trimmed, whitespace-collapsed, case-insensitively unique alias strings. */
export function normalizeTagAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const alias = raw.trim().replace(/\s+/g, ' ');
    if (alias === '') continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}

export function tagAliasesOf(tag: Tag): string[] {
  return normalizeTagAliases(tag.aliases);
}

/** Normalizes a tag for persistence/workspace round-trips without mutating it. */
export function normalizeTag(tag: Tag): Tag {
  const title = tag.title;
  const aliases = normalizeTagAliases(tag.aliases).filter(
    (alias) => alias.toLowerCase() !== title.trim().toLowerCase(),
  );
  return aliases.length > 0
    ? { id: tag.id, title, aliases }
    : { id: tag.id, title };
}

function normalizedTagIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normalizeTagLink(value: unknown): TagLink | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const tagId = typeof raw.tagId === 'string' ? raw.tagId.trim() : '';
  if (tagId === '') return undefined;
  if (raw.source === 'auto') {
    const signal = isTagSignal(raw.signal) ? raw.signal : undefined;
    const score = clampScore(raw.score);
    return {
      tagId,
      source: 'auto',
      ...(signal !== undefined ? { signal } : {}),
      ...(score !== undefined ? { score } : {}),
    };
  }
  // Missing or malformed provenance defaults to manual, the safe interpretation.
  return { tagId, source: 'manual' };
}

/** Complete provenance for every id in `slide.tagIds`; missing links are manual. */
export function tagLinksOf(slide: Pick<Slide, 'tagIds' | 'tagLinks'>): TagLink[] {
  const tagIds = normalizedTagIds(slide.tagIds);
  if (!Array.isArray(slide.tagLinks)) {
    return tagIds.map((tagId) => ({ tagId, source: 'manual' }));
  }
  const byId = new Map<string, TagLink>();
  for (const raw of slide.tagLinks) {
    const link = normalizeTagLink(raw);
    if (!link || byId.has(link.tagId)) continue;
    byId.set(link.tagId, link);
  }
  return tagIds.map((tagId) => byId.get(tagId) ?? { tagId, source: 'manual' });
}

export function tagLinkOf(
  slide: Pick<Slide, 'tagIds' | 'tagLinks'>,
  tagId: string,
): TagLink | undefined {
  return tagLinksOf(slide).find((link) => link.tagId === tagId);
}

function normalizeSuggestionsValue(value: unknown): TagSuggestion[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const byId = new Map<string, TagSuggestion>();
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const candidate = raw as Record<string, unknown>;
    const tagId = typeof candidate.tagId === 'string' ? candidate.tagId.trim() : '';
    if (tagId === '' || !isTagSignal(candidate.signal)) continue;
    const score = clampScore(candidate.score);
    if (score === undefined) continue;
    const label = typeof candidate.label === 'string' ? candidate.label.trim() : '';
    const suggestion: TagSuggestion = {
      tagId,
      signal: candidate.signal,
      score,
      ...(label !== '' ? { label } : {}),
    };
    const existing = byId.get(tagId);
    if (!existing || suggestion.score > existing.score) byId.set(tagId, suggestion);
  }
  return [...byId.values()].sort(
    (a, b) => b.score - a.score || a.tagId.localeCompare(b.tagId),
  );
}

function normalizeDismissedValue(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function isUsableSuggestion(suggestion: TagSuggestion): boolean {
  if (suggestion.signal !== 'topic') return true;
  // Legacy stored topic suggestions may contain single generic words such as
  // numbers or stopwords. Hide them at read time so older libraries clean up
  // without a migration.
  const phrase = suggestion.label ?? suggestion.tagId.replace(/-/g, ' ');
  return tokenize(phrase).length >= 2;
}

export function tagSuggestionsOf(
  slide: Pick<Slide, 'tagIds' | 'tagLinks' | 'tagSuggestions' | 'dismissedTagIds'>,
): TagSuggestion[] {
  const applied = new Set(tagLinksOf(slide).map((link) => link.tagId));
  const dismissed = new Set(dismissedTagIdsOf(slide));
  return (normalizeSuggestionsValue(slide.tagSuggestions) ?? []).filter(
    (suggestion) =>
      !applied.has(suggestion.tagId) &&
      !dismissed.has(suggestion.tagId) &&
      isUsableSuggestion(suggestion),
  );
}

export function dismissedTagIdsOf(
  slide: Pick<Slide, 'dismissedTagIds'>,
): string[] {
  return normalizeDismissedValue(slide.dismissedTagIds) ?? [];
}

/**
 * Normalizes the additive tag fields on a slide and drops stale links or
 * suggestions (for ids no longer applied, or explicitly dismissed).
 */
export function normalizeSlideTagFields(slide: Slide): Slide {
  const tagIds = normalizedTagIds(slide.tagIds);
  const rawTagLinks = Array.isArray(slide.tagLinks)
    ? tagLinksOf({ tagIds, tagLinks: slide.tagLinks })
    : undefined;
  const dismissed = normalizeDismissedValue(slide.dismissedTagIds) ?? [];
  const dismissedSet = new Set(dismissed);
  const appliedSet = new Set(tagIds);
  const rawSuggestions = normalizeSuggestionsValue(slide.tagSuggestions);
  const suggestions = rawSuggestions?.filter(
    (suggestion) =>
      !appliedSet.has(suggestion.tagId) &&
      !dismissedSet.has(suggestion.tagId),
  );

  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = slide;

  return {
    ...rest,
    tagIds,
    ...(rawTagLinks && rawTagLinks.length > 0 ? { tagLinks: rawTagLinks } : {}),
    ...(suggestions && suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    ...(dismissed.length > 0 ? { dismissedTagIds: dismissed } : {}),
  };
}

/** One scored, combined auto-tagging decision. */
export interface TagCandidate {
  tagId: string;
  signal: TagSignal;
  score: number;
  decision: 'apply' | 'suggest';
  label?: string | undefined;
}

function sameSuggestions(a: readonly TagSuggestion[], b: readonly TagSuggestion[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.tagId !== right.tagId ||
      left.signal !== right.signal ||
      left.score !== right.score ||
      left.label !== right.label
    ) {
      return false;
    }
  }
  return true;
}

export interface ApplyTagCandidatesOptions {
  /**
   * Keep stored suggestions from other signals and merge new suggestions into
   * them, instead of replacing the suggestion list with the supplied decisions.
   */
  preserveExistingSuggestions?: boolean | undefined;
}

function preferSuggestion(a: TagSuggestion, b: TagSuggestion): TagSuggestion {
  if (a.score !== b.score) return b.score > a.score ? b : a;
  const aPriority = signalPriority(a.signal);
  const bPriority = signalPriority(b.signal);
  if (aPriority !== bPriority) return bPriority < aPriority ? b : a;
  const aLabel = a.label ?? '';
  const bLabel = b.label ?? '';
  if (aLabel !== bLabel) {
    if (aLabel === '') return b;
    if (bLabel === '') return a;
    return bLabel < aLabel ? b : a;
  }
  return a;
}

/**
 * Applies combined auto-tagging decisions to a slide.
 *
 * - Manual tags always win and are never replaced or removed.
 * - Dismissed tag ids are never applied or suggested again.
 * - Existing auto tags are updated only when confidence improves.
 * - Suggestions are recomputed from the supplied decisions (idempotent), or
 *   merged with stored suggestions when `preserveExistingSuggestions` is set so
 *   a later signal pass (for example topic tags) never drops earlier ones.
 */
export function applyTagCandidates(
  slide: Slide,
  candidates: readonly TagCandidate[],
  options: ApplyTagCandidatesOptions = {},
): Slide {
  const normalized = normalizeSlideTagFields(slide);
  const tagIds = [...normalized.tagIds];
  const links = tagLinksOf(normalized);
  const dismissed = new Set(dismissedTagIdsOf(normalized));
  const manualIds = new Set(
    links.filter((link) => link.source === 'manual').map((link) => link.tagId),
  );
  const tagIdSet = new Set(tagIds);
  let tagsChanged = false;
  let linksChanged = false;
  const existingSuggestions = tagSuggestionsOf(normalized);
  const suggestionMap = new Map<string, TagSuggestion>();
  if (options.preserveExistingSuggestions) {
    for (const suggestion of existingSuggestions) {
      suggestionMap.set(suggestion.tagId, suggestion);
    }
  }

  const ordered = [...candidates].sort(
    (a, b) =>
      b.score - a.score ||
      signalPriority(a.signal) - signalPriority(b.signal) ||
      a.tagId.localeCompare(b.tagId),
  );

  for (const candidate of ordered) {
    const tagId = candidate.tagId.trim();
    if (tagId === '' || !Number.isFinite(candidate.score)) continue;
    const score = clampScore(candidate.score);
    if (score === undefined || score <= 0) continue;
    if (dismissed.has(tagId) || manualIds.has(tagId)) continue;

    if (candidate.decision === 'apply') {
      const index = links.findIndex((link) => link.tagId === tagId);
      if (index !== -1) {
        const existing = links[index]!;
        const existingScore = existing.score ?? -1;
        const existingPriority = signalPriority(existing.signal ?? candidate.signal);
        const improves =
          existing.source === 'auto' &&
          (score > existingScore ||
            (score === existingScore &&
              existing.signal !== candidate.signal &&
              signalPriority(candidate.signal) < existingPriority));
        if (improves) {
          links[index] = {
            tagId,
            source: 'auto',
            signal: candidate.signal,
            score,
          };
          linksChanged = true;
        }
      } else {
        if (!tagIdSet.has(tagId)) {
          tagIdSet.add(tagId);
          tagIds.push(tagId);
          tagsChanged = true;
        }
        links.push({
          tagId,
          source: 'auto',
          signal: candidate.signal,
          score,
        });
        linksChanged = true;
      }
    } else {
      if (tagIdSet.has(tagId) || manualIds.has(tagId)) continue;
      const label = candidate.label?.trim();
      const suggestion: TagSuggestion = {
        tagId,
        signal: candidate.signal,
        score,
        ...(label ? { label } : {}),
      };
      const existing = suggestionMap.get(tagId);
      suggestionMap.set(
        tagId,
        existing ? preferSuggestion(existing, suggestion) : suggestion,
      );
    }
  }

  const finalSuggestions = [...suggestionMap.values()]
    .filter(
      (suggestion) =>
        !tagIdSet.has(suggestion.tagId) &&
        !manualIds.has(suggestion.tagId) &&
        !dismissed.has(suggestion.tagId),
    )
    .sort((a, b) => b.score - a.score || a.tagId.localeCompare(b.tagId));

  const suggestionsChanged = !sameSuggestions(existingSuggestions, finalSuggestions);
  if (!tagsChanged && !linksChanged && !suggestionsChanged) return normalized;

  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = normalized;
  const shouldStoreLinks =
    linksChanged || (normalized.tagLinks !== undefined && links.length > 0);

  return {
    ...rest,
    tagIds,
    ...(shouldStoreLinks ? { tagLinks: links } : {}),
    ...(finalSuggestions.length > 0 ? { tagSuggestions: finalSuggestions } : {}),
    ...(normalized.dismissedTagIds && normalized.dismissedTagIds.length > 0
      ? { dismissedTagIds: [...normalized.dismissedTagIds] }
      : {}),
  };
}

/** Adds a manual tag (or upgrades an existing auto link to manual). */
export function applyManualTag(slide: Slide, tagId: string): Slide {
  const id = tagId.trim();
  if (id === '') return slide;
  const normalized = normalizeSlideTagFields(slide);
  const tagIds = [...normalized.tagIds];
  const links = tagLinksOf(normalized);
  let changed = false;
  let linksChanged = false;
  const index = links.findIndex((link) => link.tagId === id);
  if (index !== -1) {
    const existing = links[index]!;
    if (
      existing.source !== 'manual' ||
      existing.signal !== undefined ||
      existing.score !== undefined
    ) {
      links[index] = { tagId: id, source: 'manual' };
      linksChanged = true;
      changed = true;
    }
  } else {
    tagIds.push(id);
    links.push({ tagId: id, source: 'manual' });
    linksChanged = true;
    changed = true;
  }

  const suggestions = tagSuggestionsOf(normalized).filter(
    (suggestion) => suggestion.tagId !== id,
  );
  if (suggestions.length !== (normalized.tagSuggestions?.length ?? 0)) changed = true;
  const dismissed = dismissedTagIdsOf(normalized).filter((value) => value !== id);
  if (dismissed.length !== (normalized.dismissedTagIds?.length ?? 0)) changed = true;
  if (!changed) return normalized;

  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = normalized;
  return {
    ...rest,
    tagIds,
    ...(linksChanged || links.length > 0 ? { tagLinks: links } : {}),
    ...(suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    ...(dismissed.length > 0 ? { dismissedTagIds: dismissed } : {}),
  };
}

/** Removes a tag and remembers it as dismissed so auto-tagging stays off. */
export function removeTag(slide: Slide, tagId: string): Slide {
  const id = tagId.trim();
  if (id === '') return slide;
  const normalized = normalizeSlideTagFields(slide);
  const hadTag = normalized.tagIds.includes(id);
  const hadSuggestion = tagSuggestionsOf(normalized).some(
    (suggestion) => suggestion.tagId === id,
  );
  const dismissed = dismissedTagIdsOf(normalized);
  if (!hadTag && !hadSuggestion && dismissed.includes(id)) return normalized;
  return addDismissedAndRemove(normalized, id);
}

function addDismissedAndRemove(normalized: Slide, id: string): Slide {
  const tagIds = normalized.tagIds.filter((value) => value !== id);
  const links = tagLinksOf(normalized).filter((link) => link.tagId !== id);
  const suggestions = tagSuggestionsOf(normalized).filter(
    (suggestion) => suggestion.tagId !== id,
  );
  const dismissed = dismissedTagIdsOf(normalized);
  const nextDismissed = dismissed.includes(id) ? dismissed : [...dismissed, id];
  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = normalized;
  return {
    ...rest,
    tagIds,
    ...(links.length > 0 ? { tagLinks: links } : {}),
    ...(suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    dismissedTagIds: nextDismissed,
  };
}

/**
 * Dismisses an automatically suggested or applied tag. Manual tags are left
 * untouched: manual always wins.
 */
export function dismissAutoTag(slide: Slide, tagId: string): Slide {
  const id = tagId.trim();
  if (id === '') return slide;
  const normalized = normalizeSlideTagFields(slide);
  const link = tagLinkOf(normalized, id);
  if (link?.source === 'manual') return normalized;
  const hasTag = normalized.tagIds.includes(id);
  const hasSuggestion = tagSuggestionsOf(normalized).some(
    (suggestion) => suggestion.tagId === id,
  );
  if (!hasTag && !hasSuggestion) {
    if (dismissedTagIdsOf(normalized).includes(id)) return normalized;
  }
  return addDismissedAndRemove(normalized, id);
}

/** Promotes a stored suggestion into an applied automatic tag. */
export function applyTagSuggestion(slide: Slide, tagId: string): Slide {
  const id = tagId.trim();
  if (id === '') return slide;
  const normalized = normalizeSlideTagFields(slide);
  const suggestion = tagSuggestionsOf(normalized).find(
    (entry) => entry.tagId === id,
  );
  if (!suggestion) return normalized;
  if (normalized.tagIds.includes(id)) return normalized;

  const tagIds = [...normalized.tagIds, id];
  const links = tagLinksOf(normalized);
  links.push({
    tagId: id,
    source: 'auto',
    signal: suggestion.signal,
    score: suggestion.score,
  });
  const suggestions = tagSuggestionsOf(normalized).filter(
    (entry) => entry.tagId !== id,
  );
  const dismissed = dismissedTagIdsOf(normalized).filter((value) => value !== id);
  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = normalized;
  return {
    ...rest,
    tagIds,
    tagLinks: links,
    ...(suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    ...(dismissed.length > 0 ? { dismissedTagIds: dismissed } : {}),
  };
}

export function dismissTagSuggestion(slide: Slide, tagId: string): Slide {
  return dismissAutoTag(slide, tagId);
}

/** The primary/listing tag: first manual tag, otherwise strongest auto tag. */
export function primaryTagOf(slide: Slide): string | undefined {
  const tagIds = normalizedTagIds(slide.tagIds);
  if (tagIds.length === 0) return undefined;
  const links = tagLinksOf({ tagIds: tagIds, tagLinks: slide.tagLinks });
  const manual = links.find((link) => link.source === 'manual');
  if (manual) return manual.tagId;
  const order = new Map(tagIds.map((id, index) => [id, index]));
  const auto = links
    .filter((link) => link.source === 'auto')
    .toSorted(
      (a, b) =>
        (b.score ?? -1) - (a.score ?? -1) ||
        signalPriority(a.signal ?? 'similarity') -
          signalPriority(b.signal ?? 'similarity') ||
        (order.get(a.tagId) ?? Infinity) - (order.get(b.tagId) ?? Infinity) ||
        a.tagId.localeCompare(b.tagId),
    );
  return auto[0]?.tagId ?? tagIds[0];
}

/* --------------------------------------------------------------------------
 * Tag vocabulary CRUD and library-level mutations
 * ------------------------------------------------------------------------ */

export interface CreateTagResult {
  tags: Tag[];
  /** Existing tag on a duplicate name, or the newly created tag. */
  tag: Tag | undefined;
  created: boolean;
}

/**
 * Creates a tag with a deterministic collision-free id. Empty names and
 * duplicates (normalized title or alias of an existing tag) never create a
 * second tag; duplicates return the existing tag unchanged.
 */
export function createTag(tags: readonly Tag[], title: string): CreateTagResult {
  const displayTitle = normalizeTagTitle(title);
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

function sameTag(a: Tag, b: Tag): boolean {
  const left = normalizeTag(a);
  const right = normalizeTag(b);
  if (left.id !== right.id || left.title !== right.title) return false;
  const leftAliases = left.aliases ?? [];
  const rightAliases = right.aliases ?? [];
  if (leftAliases.length !== rightAliases.length) return false;
  return leftAliases.every((alias, index) => alias === rightAliases[index]);
}

/** Renames a tag while keeping its id stable. Rejects empty/duplicate names. */
export function renameTag(tags: readonly Tag[], tagId: string, title: string): Tag[] {
  const index = tags.findIndex((tag) => tag.id === tagId);
  if (index === -1) return [...tags];
  const current = tags[index]!;
  const displayTitle = normalizeTagTitle(title);
  if (displayTitle === '' || normalizeTagKey(displayTitle) === '') return [...tags];
  const key = normalizeTagKey(displayTitle);
  const duplicate = tags.some(
    (tag) => tag.id !== tagId && tagNameKeys(tag).includes(key),
  );
  if (duplicate) return [...tags];
  const aliases = normalizeTagAliases(current.aliases).filter(
    (alias) => normalizeTagKey(alias) !== key,
  );
  const updated = normalizeTag({
    id: current.id,
    title: displayTitle,
    ...(aliases.length > 0 ? { aliases } : {}),
  });
  if (sameTag(current, updated)) return [...tags];
  const next = [...tags];
  next[index] = updated;
  return next;
}

/**
 * Replaces a tag's aliases. Accepts an array or a comma-separated string.
 * Aliases are normalized, deduped, and filtered against this tag's title and
 * every other tag's title/aliases so names never become ambiguous.
 */
export function setTagAliases(
  tags: readonly Tag[],
  tagId: string,
  aliasesInput: string | readonly string[],
): Tag[] {
  const index = tags.findIndex((tag) => tag.id === tagId);
  if (index === -1) return [...tags];
  const current = tags[index]!;
  const rawAliases =
    typeof aliasesInput === 'string'
      ? aliasesInput.split(',')
      : aliasesInput;
  const titleKey = normalizeTagKey(current.title);
  const otherKeys = new Set<string>();
  for (const tag of tags) {
    if (tag.id === tagId) continue;
    for (const key of tagNameKeys(tag)) otherKeys.add(key);
  }
  const aliases = normalizeTagAliases(rawAliases).filter((alias) => {
    const key = normalizeTagKey(alias);
    return key !== '' && key !== titleKey && !otherKeys.has(key);
  });
  const updated = normalizeTag({ id: current.id, title: current.title, aliases });
  if (sameTag(current, updated)) return [...tags];
  const next = [...tags];
  next[index] = updated;
  return next;
}

/** Removes every trace of a tag from one slide without recording a dismissal. */
export function purgeTagFromSlide(slide: Slide, tagId: string): Slide {
  const id = tagId.trim();
  if (id === '') return slide;
  const normalized = normalizeSlideTagFields(slide);
  const mentions =
    normalized.tagIds.includes(id) ||
    tagLinksOf(normalized).some((link) => link.tagId === id) ||
    tagSuggestionsOf(normalized).some((suggestion) => suggestion.tagId === id) ||
    dismissedTagIdsOf(normalized).includes(id);
  if (!mentions) return slide;

  const tagIds = normalized.tagIds.filter((value) => value !== id);
  const links = tagLinksOf(normalized).filter((link) => link.tagId !== id);
  const suggestions = tagSuggestionsOf(normalized).filter(
    (suggestion) => suggestion.tagId !== id,
  );
  const dismissed = dismissedTagIdsOf(normalized).filter((value) => value !== id);
  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = normalized;
  return {
    ...rest,
    tagIds,
    ...(links.length > 0 ? { tagLinks: links } : {}),
    ...(suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    ...(dismissed.length > 0 ? { dismissedTagIds: dismissed } : {}),
  };
}

/** Stable signature of a slide's applied tags, provenance and suggestions. */
export function tagStateSignature(slide: Slide): string {
  return JSON.stringify({
    tagIds: normalizedTagIds(slide.tagIds),
    tagLinks: tagLinksOf(slide),
    tagSuggestions: tagSuggestionsOf(slide),
    dismissedTagIds: dismissedTagIdsOf(slide),
  });
}

function updateSlidesInLibrary(
  repository: SlideRepository,
  slideIds: readonly string[],
  change: (slide: Slide) => Slide,
  now: Date,
): SlideRepository {
  const ids = new Set(slideIds);
  if (ids.size === 0) return repository;
  let changed = false;
  const slides = repository.slides.map((slide) => {
    if (!ids.has(slide.id)) return slide;
    const before = tagStateSignature(slide);
    const next = change(slide);
    if (tagStateSignature(next) === before) return slide;
    changed = true;
    return next;
  });
  if (!changed) return repository;
  return { ...repository, slides, updatedAt: now.toISOString() };
}

export function createTagInLibrary(
  repository: SlideRepository,
  title: string,
  now: Date = new Date(),
): { repository: SlideRepository; tag: Tag | undefined; created: boolean } {
  const result = createTag(repository.tags, title);
  if (!result.created) {
    return { repository, tag: result.tag, created: false };
  }
  return {
    repository: { ...repository, tags: result.tags, updatedAt: now.toISOString() },
    tag: result.tag,
    created: true,
  };
}

export function renameTagInLibrary(
  repository: SlideRepository,
  tagId: string,
  title: string,
  now: Date = new Date(),
): SlideRepository {
  const tags = renameTag(repository.tags, tagId, title);
  if (sameTagList(tags, repository.tags)) return repository;
  return { ...repository, tags, updatedAt: now.toISOString() };
}

export function setTagAliasesInLibrary(
  repository: SlideRepository,
  tagId: string,
  aliases: string | readonly string[],
  now: Date = new Date(),
): SlideRepository {
  const tags = setTagAliases(repository.tags, tagId, aliases);
  if (sameTagList(tags, repository.tags)) return repository;
  return { ...repository, tags, updatedAt: now.toISOString() };
}

function sameTagList(a: readonly Tag[], b: readonly Tag[]): boolean {
  return a.length === b.length && a.every((tag, index) => sameTag(tag, b[index]!));
}

/**
 * Deletes a tag and purges every reference to it from all slides (links,
 * suggestions and dismissals) plus snapshot copies of the slides.
 */
export function deleteTagFromLibrary(
  repository: SlideRepository,
  tagId: string,
  now: Date = new Date(),
): SlideRepository {
  const id = tagId.trim();
  if (id === '' || !repository.tags.some((tag) => tag.id === id)) return repository;
  const tags = repository.tags.filter((tag) => tag.id !== id);

  let slidesChanged = false;
  const slides = repository.slides.map((slide) => {
    const next = purgeTagFromSlide(slide, id);
    if (next !== slide) slidesChanged = true;
    return next;
  });

  let snapshotsChanged = false;
  const snapshots = repository.snapshots.map((snapshot) => {
    let changed = false;
    const nextSlides = snapshot.slides.map((slide) => {
      const next = purgeTagFromSlide(slide, id);
      if (next !== slide) changed = true;
      return next;
    });
    if (!changed) return snapshot;
    snapshotsChanged = true;
    return { ...snapshot, slides: nextSlides };
  });

  return {
    ...repository,
    tags,
    slides: slidesChanged ? slides : repository.slides,
    snapshots: snapshotsChanged ? snapshots : repository.snapshots,
    updatedAt: now.toISOString(),
  };
}

/** Adds a manual tag to every listed slide (existing auto links become manual). */
export function addManualTagToLibrary(
  repository: SlideRepository,
  slideIds: readonly string[],
  tagId: string,
  now: Date = new Date(),
): SlideRepository {
  const id = tagId.trim();
  if (id === '' || !repository.tags.some((tag) => tag.id === id)) return repository;
  return updateSlidesInLibrary(repository, slideIds, (slide) => applyManualTag(slide, id), now);
}

/** Removes a tag from every listed slide and records dismissal so it stays off. */
export function removeTagFromLibrary(
  repository: SlideRepository,
  slideIds: readonly string[],
  tagId: string,
  now: Date = new Date(),
): SlideRepository {
  const id = tagId.trim();
  if (id === '') return repository;
  return updateSlidesInLibrary(repository, slideIds, (slide) => removeTag(slide, id), now);
}

/** Creates a tag when needed, then adds it manually to every listed slide. */
export function createAndApplyTagToLibrary(
  repository: SlideRepository,
  slideIds: readonly string[],
  title: string,
  now: Date = new Date(),
): { repository: SlideRepository; tag: Tag | undefined; created: boolean } {
  const result = createTag(repository.tags, title);
  if (!result.tag) {
    return { repository, tag: undefined, created: false };
  }
  const withTags = result.created
    ? { ...repository, tags: result.tags, updatedAt: now.toISOString() }
    : repository;
  const applied = addManualTagToLibrary(withTags, slideIds, result.tag.id, now);
  return { repository: applied, tag: result.tag, created: result.created };
}

function applyAcceptedSuggestion(
  slide: Slide,
  suggestion: TagSuggestion,
  effectiveTagId: string,
): Slide {
  const normalized = normalizeSlideTagFields(slide);
  const tagIds = [...normalized.tagIds];
  const links = tagLinksOf(normalized);
  if (!tagIds.includes(effectiveTagId)) {
    tagIds.push(effectiveTagId);
    links.push({
      tagId: effectiveTagId,
      source: 'auto',
      signal: suggestion.signal,
      score: suggestion.score,
    });
  }
  const suggestions = tagSuggestionsOf(normalized).filter(
    (entry) => entry.tagId !== suggestion.tagId && entry.tagId !== effectiveTagId,
  );
  const dismissed = dismissedTagIdsOf(normalized).filter(
    (value) => value !== effectiveTagId,
  );
  const {
    tagIds: _tagIds,
    tagLinks: _tagLinks,
    tagSuggestions: _tagSuggestions,
    dismissedTagIds: _dismissed,
    ...rest
  } = normalized;
  return {
    ...rest,
    tagIds,
    ...(links.length > 0 ? { tagLinks: links } : {}),
    ...(suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    ...(dismissed.length > 0 ? { dismissedTagIds: dismissed } : {}),
  };
}

export interface AcceptSuggestionResult {
  repository: SlideRepository;
  tag: Tag | undefined;
  createdTag: boolean;
  changed: boolean;
}

/**
 * Accepts a stored suggestion. When the suggestion proposes a label that is
 * not in the vocabulary yet, the tag is created first (using the suggestion's
 * deterministic id unless that id is taken) and then applied to the slide.
 */
export function acceptTagSuggestionInLibrary(
  repository: SlideRepository,
  slideId: string,
  tagId: string,
  now: Date = new Date(),
): AcceptSuggestionResult {
  const id = tagId.trim();
  const slide = repository.slides.find((entry) => entry.id === slideId);
  if (!slide || id === '') {
    return { repository, tag: undefined, createdTag: false, changed: false };
  }
  const suggestion = tagSuggestionsOf(slide).find(
    (entry) =>
      entry.tagId === id || suggestionGroupKey(repository.tags, entry) === id,
  );
  if (!suggestion) {
    return { repository, tag: undefined, createdTag: false, changed: false };
  }

  let nextTags = repository.tags;
  let effectiveTagId = id;
  let appliedTag = repository.tags.find((tag) => tag.id === id);
  let createdTag = false;

  if (!appliedTag) {
    const proposed = suggestion.label?.trim() ?? '';
    if (proposed === '') {
      return { repository, tag: undefined, createdTag: false, changed: false };
    }
    const existing = findTagByName(repository.tags, proposed);
    if (existing) {
      appliedTag = existing;
      effectiveTagId = existing.id;
    } else {
      const displayTitle = normalizeTagTitle(proposed);
      const newId = repository.tags.some((tag) => tag.id === id)
        ? tagIdFromTitle(displayTitle, repository.tags)
        : id;
      appliedTag = normalizeTag({ id: newId, title: displayTitle });
      nextTags = [...repository.tags, appliedTag];
      effectiveTagId = newId;
      createdTag = true;
    }
  }

  const nextSlide = applyAcceptedSuggestion(slide, suggestion, effectiveTagId);
  const slideChanged = tagStateSignature(nextSlide) !== tagStateSignature(slide);
  if (!createdTag && !slideChanged) {
    return {
      repository,
      tag: appliedTag,
      createdTag: false,
      changed: false,
    };
  }

  return {
    repository: {
      ...repository,
      ...(createdTag ? { tags: nextTags } : {}),
      slides: slideChanged
        ? repository.slides.map((entry) => (entry.id === slideId ? nextSlide : entry))
        : repository.slides,
      updatedAt: now.toISOString(),
    },
    tag: appliedTag,
    createdTag,
    changed: true,
  };
}

export function dismissTagSuggestionInLibrary(
  repository: SlideRepository,
  slideId: string,
  tagId: string,
  now: Date = new Date(),
): SlideRepository {
  const slide = repository.slides.find((entry) => entry.id === slideId);
  if (!slide) return repository;
  const id = tagId.trim();
  if (id === '') return repository;
  const matches = tagSuggestionsOf(slide).filter(
    (entry) =>
      entry.tagId === id || suggestionGroupKey(repository.tags, entry) === id,
  );
  if (matches.length === 0) return repository;
  let next = slide;
  for (const match of matches) {
    next = dismissTagSuggestion(next, match.tagId);
  }
  if (tagStateSignature(next) === tagStateSignature(slide)) return repository;
  return {
    ...repository,
    slides: repository.slides.map((entry) => (entry.id === slideId ? next : entry)),
    updatedAt: now.toISOString(),
  };
}

/* --------------------------------------------------------------------------
 * Aggregated suggestion groups (Manage tags)
 * ------------------------------------------------------------------------ */

export interface TagSuggestionGroup {
  /** Canonical tag id; for a proposed new tag this is the deterministic id. */
  tagId: string;
  /** Display label/title shown in the manage-tags list. */
  label: string;
  /** True when accepting creates a new tag in the vocabulary. */
  createsTag: boolean;
  /** Matching slide ids in repository order. */
  slideIds: string[];
  slideCount: number;
  /** Highest suggestion score in the group. */
  score: number;
  /** Signal behind the highest-scoring suggestion. */
  signal: TagSignal;
}

/**
 * Resolves the tag a suggestion will become: an existing tag id wins, then an
 * existing tag matching the proposed label, then the proposed deterministic id.
 */
function suggestionGroupKey(tags: readonly Tag[], suggestion: TagSuggestion): string {
  if (tags.some((tag) => tag.id === suggestion.tagId)) return suggestion.tagId;
  const label = normalizeTagTitle(suggestion.label ?? '');
  if (label !== '') {
    const existing = findTagByName(tags, label);
    if (existing) return existing.id;
  }
  return suggestion.tagId;
}

/** Aggregates stored suggestions for a specific set of slides. */
export function collectSlideTagSuggestions(
  tags: readonly Tag[],
  slides: readonly Slide[],
): TagSuggestionGroup[] {
  const tagsById = new Map(tags.map((tag) => [tag.id, tag]));
  const groups = new Map<string, TagSuggestionGroup>();

  for (const slide of slides) {
    for (const suggestion of tagSuggestionsOf(slide)) {
      const key = suggestionGroupKey(tags, suggestion);
      const existingTag = tagsById.get(key);
      const proposedLabel = normalizeTagTitle(suggestion.label ?? '');
      const label = existingTag?.title || proposedLabel || key;
      const current = groups.get(key);
      if (!current) {
        groups.set(key, {
          tagId: key,
          label,
          createsTag: !existingTag && proposedLabel !== '',
          slideIds: [slide.id],
          slideCount: 1,
          score: suggestion.score,
          signal: suggestion.signal,
        });
        continue;
      }
      if (!current.slideIds.includes(slide.id)) {
        current.slideIds.push(slide.id);
        current.slideCount += 1;
      }
      const better =
        suggestion.score > current.score ||
        (suggestion.score === current.score &&
          signalPriority(suggestion.signal) < signalPriority(current.signal));
      if (better) {
        current.score = suggestion.score;
        current.signal = suggestion.signal;
        if (!existingTag && proposedLabel !== '') current.label = proposedLabel;
      } else if (!existingTag && current.label === key && proposedLabel !== '') {
        current.label = proposedLabel;
      }
    }
  }

  return [...groups.values()].sort(
    (a, b) =>
      b.score - a.score ||
      signalPriority(a.signal) - signalPriority(b.signal) ||
      a.tagId.localeCompare(b.tagId),
  );
}

/** Aggregates stored slide suggestions into deterministic library-level groups. */
export function collectTagSuggestions(
  repository: Pick<SlideRepository, 'tags' | 'slides'>,
): TagSuggestionGroup[] {
  return collectSlideTagSuggestions(repository.tags, repository.slides);
}

export interface AcceptSuggestionGroupResult {
  repository: SlideRepository;
  tag: Tag | undefined;
  createdTag: boolean;
  acceptedSlides: number;
  changed: boolean;
}

/**
 * Accepts every current slide suggestion in a group, creating the proposed tag
 * once when it is not in the vocabulary yet. Slides that already lost the
 * suggestion are left alone; slides that still carry it are updated
 * deterministically in repository order.
 */
export function acceptTagSuggestionGroupInLibrary(
  repository: SlideRepository,
  tagId: string,
  label?: string,
  now: Date = new Date(),
): AcceptSuggestionGroupResult {
  const key = tagId.trim();
  if (key === '') {
    return {
      repository,
      tag: undefined,
      createdTag: false,
      acceptedSlides: 0,
      changed: false,
    };
  }

  const matchesBySlide = new Map<string, TagSuggestion[]>();
  let firstLabel = '';
  for (const slide of repository.slides) {
    const matches = tagSuggestionsOf(slide)
      .filter(
        (suggestion) =>
          suggestion.tagId === key ||
          suggestionGroupKey(repository.tags, suggestion) === key,
      )
      .toSorted(
        (a, b) =>
          b.score - a.score ||
          signalPriority(a.signal) - signalPriority(b.signal) ||
          a.tagId.localeCompare(b.tagId),
      );
    if (matches.length === 0) continue;
    matchesBySlide.set(slide.id, matches);
    if (firstLabel === '') {
      for (const suggestion of matches) {
        const proposed = normalizeTagTitle(suggestion.label ?? '');
        if (proposed !== '') {
          firstLabel = proposed;
          break;
        }
      }
    }
  }

  if (matchesBySlide.size === 0) {
    return {
      repository,
      tag: undefined,
      createdTag: false,
      acceptedSlides: 0,
      changed: false,
    };
  }

  let nextTags = repository.tags;
  let appliedTag = repository.tags.find((tag) => tag.id === key);
  let createdTag = false;

  if (!appliedTag) {
    const displayTitle = normalizeTagTitle(label ?? '') || firstLabel;
    if (displayTitle === '') {
      return {
        repository,
        tag: undefined,
        createdTag: false,
        acceptedSlides: 0,
        changed: false,
      };
    }
    const existing = findTagByName(repository.tags, displayTitle);
    if (existing) {
      appliedTag = existing;
    } else {
      const id = repository.tags.some((tag) => tag.id === key)
        ? tagIdFromTitle(displayTitle, repository.tags)
        : key;
      appliedTag = normalizeTag({ id, title: displayTitle });
      nextTags = [...repository.tags, appliedTag];
      createdTag = true;
    }
  }

  const effectiveTagId = appliedTag.id;
  let acceptedSlides = 0;
  let slidesChanged = false;
  const slides = repository.slides.map((slide) => {
    const matches = matchesBySlide.get(slide.id);
    if (!matches) return slide;
    let updated = slide;
    for (const suggestion of matches) {
      updated = applyAcceptedSuggestion(updated, suggestion, effectiveTagId);
    }
    if (tagStateSignature(updated) === tagStateSignature(slide)) return slide;
    slidesChanged = true;
    acceptedSlides += 1;
    return updated;
  });

  if (!slidesChanged) {
    return {
      repository,
      tag: appliedTag,
      createdTag: false,
      acceptedSlides: 0,
      changed: false,
    };
  }

  return {
    repository: {
      ...repository,
      ...(createdTag ? { tags: nextTags } : {}),
      slides,
      updatedAt: now.toISOString(),
    },
    tag: appliedTag,
    createdTag,
    acceptedSlides,
    changed: true,
  };
}

/** Dismisses every current slide suggestion in a group in one pass. */
export function dismissTagSuggestionGroupInLibrary(
  repository: SlideRepository,
  tagId: string,
  now: Date = new Date(),
): SlideRepository {
  const key = tagId.trim();
  if (key === '') return repository;
  let changed = false;
  const slides = repository.slides.map((slide) => {
    const matches = tagSuggestionsOf(slide).filter(
      (suggestion) =>
        suggestion.tagId === key ||
        suggestionGroupKey(repository.tags, suggestion) === key,
    );
    if (matches.length === 0) return slide;
    let updated = slide;
    for (const suggestion of matches) {
      updated = dismissTagSuggestion(updated, suggestion.tagId);
      if (suggestion.tagId !== key) updated = dismissAutoTag(updated, key);
    }
    if (tagStateSignature(updated) === tagStateSignature(slide)) return slide;
    changed = true;
    return updated;
  });
  if (!changed) return repository;
  return {
    ...repository,
    slides,
    updatedAt: now.toISOString(),
  };
}
