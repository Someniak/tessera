import type {
  Slide,
  SlideContentType,
  SlideRepository,
  SlideRole,
  SlideVersion,
  SlideVisual,
  Tag,
} from './types.ts';
import { analyzeTokens, findTermRanges, parseQuery, type TextRange } from './text.ts';
import {
  isBoilerplateRole,
  resolvedContentType,
  resolvedRole,
} from './classify.ts';
import { sourceContextOf } from './source.ts';
import { resolveCurrentVersion } from './selection.ts';

/**
 * Ranked full-text search over a slide repository.
 *
 * Each slide is indexed from:
 * - its current version's title and body lines (highest weight),
 * - older versions' titles and body lines (lower weight, so history is still
 *   findable without outranking current content),
 * - the titles and optional aliases of its tags.
 *
 * Ranking is deterministic BM25 over weighted term frequencies. Every clause
 * in the parsed query must match (AND): a bare word is a term clause and a
 * quoted phrase must appear as contiguous normalized tokens within one field.
 * Ties break on slide number, then id.
 */

const CURRENT_TITLE_WEIGHT = 5;
const CURRENT_BODY_WEIGHT = 1;
const CURRENT_NOTES_WEIGHT = 0.8;
const OLDER_TITLE_WEIGHT = 1;
const OLDER_BODY_WEIGHT = 0.5;
const OLDER_NOTES_WEIGHT = 0.4;
const TAG_TITLE_WEIGHT = 3;
const TAG_ALIAS_WEIGHT = 2;

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const PHRASE_BOOST = 1.5;
const SNIPPET_LENGTH = 140;

interface IndexedField {
  text: string;
  /** Normalized tokens in reading order. */
  tokens: readonly string[];
  /** Contribution to term frequency and document length. */
  weight: number;
  /** Preference when picking a field to quote in the matched snippet. */
  snippetPriority: number;
}

interface IndexedSlide {
  slide: Slide;
  fields: readonly IndexedField[];
  /** Weighted term frequency per normalized term. */
  termFrequencies: ReadonlyMap<string, number>;
  /** Weighted token count. */
  length: number;
}

export interface SearchIndex {
  entries: readonly IndexedSlide[];
  documentFrequency: ReadonlyMap<string, number>;
  averageLength: number;
  documentCount: number;
}

export interface SlideSearchResult {
  slide: Slide;
  score: number;
  /** Match ranges in the current version's title, for highlighting. */
  titleRanges: readonly TextRange[];
  /** Short excerpt around the best matching field. */
  snippet: string;
  /** Match ranges relative to `snippet`, for highlighting. */
  snippetRanges: readonly TextRange[];
  /** Unique normalized query terms that matched this slide. */
  matchedTerms: readonly string[];
}

/**
 * Tags may grow an `aliases` field later; read it structurally so search works
 * whether or not the Tag type has been extended yet.
 */
function tagAliases(tag: Tag): string[] {
  const candidate = (tag as Tag & { aliases?: unknown }).aliases;
  if (!Array.isArray(candidate)) return [];
  return candidate.filter((value): value is string => typeof value === 'string');
}

interface IndexedTag {
  title: string;
  aliases: readonly string[];
  tokens: CachedTagTokens;
}

interface CachedVersionTokens {
  readonly title: readonly string[];
  readonly body: readonly (readonly string[])[];
  readonly notes: readonly (readonly string[])[];
}

const versionTokenCache = new WeakMap<SlideVersion, CachedVersionTokens>();

function tokensOfVersion(version: SlideVersion): CachedVersionTokens {
  let cached = versionTokenCache.get(version);
  if (!cached) {
    cached = {
      title: analyzeTokens(version.title),
      body: version.body.map((line) => analyzeTokens(line)),
      notes: (version.notes ?? []).map((line) => analyzeTokens(line)),
    };
    versionTokenCache.set(version, cached);
  }
  return cached;
}

interface CachedTagTokens {
  readonly title: readonly string[];
  readonly aliases: readonly (readonly string[])[];
}

const tagTokenCache = new WeakMap<Tag, CachedTagTokens>();

function tokensOfTag(tag: Tag, aliases: readonly string[]): CachedTagTokens {
  let cached = tagTokenCache.get(tag);
  if (!cached) {
    cached = {
      title: analyzeTokens(tag.title),
      aliases: aliases.map((alias) => analyzeTokens(alias)),
    };
    tagTokenCache.set(tag, cached);
  }
  return cached;
}

function addField(
  fields: IndexedField[],
  text: string,
  weight: number,
  snippetPriority: number,
  tokens?: readonly string[],
): void {
  const resolved = tokens ?? analyzeTokens(text);
  if (resolved.length === 0) return;
  fields.push({ text, tokens: resolved, weight, snippetPriority });
}

function buildFields(slide: Slide, tags: ReadonlyMap<string, IndexedTag>): IndexedField[] {
  const fields: IndexedField[] = [];
  const versions = slide.versions;

  for (let index = 0; index < versions.length; index += 1) {
    const version = versions[index];
    if (!version) continue;
    const isCurrent = index === versions.length - 1;
    const tokens = tokensOfVersion(version);
    addField(
      fields,
      version.title,
      isCurrent ? CURRENT_TITLE_WEIGHT : OLDER_TITLE_WEIGHT,
      isCurrent ? 1 : 0.5,
      tokens.title,
    );
    for (let lineIndex = 0; lineIndex < version.body.length; lineIndex += 1) {
      const line = version.body[lineIndex]!;
      addField(
        fields,
        line,
        isCurrent ? CURRENT_BODY_WEIGHT : OLDER_BODY_WEIGHT,
        isCurrent ? 3 : 1.5,
        tokens.body[lineIndex],
      );
    }
    for (let lineIndex = 0; lineIndex < tokens.notes.length; lineIndex += 1) {
      const line = version.notes?.[lineIndex] ?? '';
      addField(
        fields,
        line,
        isCurrent ? CURRENT_NOTES_WEIGHT : OLDER_NOTES_WEIGHT,
        isCurrent ? 2 : 1.2,
        tokens.notes[lineIndex],
      );
    }
  }

  for (const tagId of slide.tagIds) {
    const tag = tags.get(tagId);
    if (!tag) continue;
    addField(fields, tag.title, TAG_TITLE_WEIGHT, 1.2, tag.tokens.title);
    for (let aliasIndex = 0; aliasIndex < tag.aliases.length; aliasIndex += 1) {
      const alias = tag.aliases[aliasIndex]!;
      addField(fields, alias, TAG_ALIAS_WEIGHT, 1.2, tag.tokens.aliases[aliasIndex]);
    }
  }

  return fields;
}

export function buildSearchIndex(
  repository: Pick<SlideRepository, 'slides' | 'tags'>,
): SearchIndex {
  const tagsById = new Map<string, IndexedTag>();
  for (const tag of repository.tags) {
    const aliases = tagAliases(tag);
    tagsById.set(tag.id, {
      title: tag.title,
      aliases,
      tokens: tokensOfTag(tag, aliases),
    });
  }

  const entries: IndexedSlide[] = [];
  const documentFrequency = new Map<string, number>();
  let totalLength = 0;

  for (const slide of repository.slides) {
    const fields = buildFields(slide, tagsById);
    const termFrequencies = new Map<string, number>();
    let length = 0;

    for (const field of fields) {
      length += field.tokens.length * field.weight;
      for (const token of field.tokens) {
        termFrequencies.set(token, (termFrequencies.get(token) ?? 0) + field.weight);
      }
    }

    for (const term of termFrequencies.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }

    entries.push({ slide, fields, termFrequencies, length });
    totalLength += length;
  }

  const documentCount = entries.length;
  return {
    entries,
    documentFrequency,
    averageLength: documentCount > 0 ? totalLength / documentCount : 0,
    documentCount,
  };
}

function idf(term: string, index: SearchIndex): number {
  const df = index.documentFrequency.get(term) ?? 0;
  return Math.log(1 + (index.documentCount - df + 0.5) / (df + 0.5));
}

function bm25Term(entry: IndexedSlide, term: string, index: SearchIndex): number {
  const tf = entry.termFrequencies.get(term) ?? 0;
  if (tf <= 0) return 0;
  const averageLength = index.averageLength > 0 ? index.averageLength : 1;
  const normalization = 1 - BM25_B + BM25_B * (entry.length / averageLength);
  const denominator = tf + BM25_K1 * normalization;
  return idf(term, index) * ((tf * (BM25_K1 + 1)) / denominator);
}

function countPhraseOccurrences(
  tokens: readonly string[],
  phrase: readonly string[],
): number {
  if (phrase.length === 0 || phrase.length > tokens.length) return 0;
  let occurrences = 0;
  for (let start = 0; start <= tokens.length - phrase.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < phrase.length; offset += 1) {
      if (tokens[start + offset] !== phrase[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) occurrences += 1;
  }
  return occurrences;
}

function phraseOccurrences(entry: IndexedSlide, phrase: readonly string[]): number {
  let occurrences = 0;
  for (const field of entry.fields) {
    occurrences += countPhraseOccurrences(field.tokens, phrase);
  }
  return occurrences;
}

function scoreClause(
  entry: IndexedSlide,
  clause: { tokens: readonly string[]; phrase: boolean },
  index: SearchIndex,
): number | undefined {
  if (clause.phrase) {
    const occurrences = phraseOccurrences(entry, clause.tokens);
    if (occurrences === 0) return undefined;
    let termScore = 0;
    for (const token of clause.tokens) {
      termScore += bm25Term(entry, token, index);
    }
    return termScore * PHRASE_BOOST * (1 + Math.log1p(occurrences));
  }

  const term = clause.tokens[0];
  if (term === undefined) return undefined;
  const score = bm25Term(entry, term, index);
  return score > 0 ? score : undefined;
}

function scoreEntry(
  entry: IndexedSlide,
  clauses: readonly { tokens: readonly string[]; phrase: boolean }[],
  index: SearchIndex,
): number | undefined {
  let total = 0;
  for (const clause of clauses) {
    const contribution = scoreClause(entry, clause, index);
    if (contribution === undefined) return undefined;
    total += contribution;
  }
  return total;
}

interface Snippet {
  text: string;
  ranges: readonly TextRange[];
}

function truncate(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

function makeSnippet(
  text: string,
  ranges: readonly TextRange[],
  maxLength: number,
): Snippet {
  if (text.length <= maxLength) {
    return { text, ranges };
  }

  const firstMatch = ranges[0]?.start ?? 0;
  let start = Math.max(0, firstMatch - Math.floor(maxLength / 3));
  let end = Math.min(text.length, start + maxLength);
  if (start + maxLength > text.length) {
    start = Math.max(0, text.length - maxLength);
  }

  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space !== -1 && space < firstMatch) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space > firstMatch && space > start) end = space;
  }

  const raw = text.slice(start, end);
  const core = raw.trim();
  if (core === '') return { text: truncate(text, maxLength), ranges: [] };

  const leading = raw.indexOf(core);
  const visibleStart = start + leading;
  const visibleEnd = visibleStart + core.length;
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';

  const adjusted = ranges
    .filter((range) => range.end > visibleStart && range.start < visibleEnd)
    .map((range) => ({
      start: Math.max(range.start, visibleStart) - visibleStart + prefix.length,
      end: Math.min(range.end, visibleEnd) - visibleStart + prefix.length,
    }));

  return { text: `${prefix}${core}${suffix}`, ranges: adjusted };
}

function chooseSnippet(
  entry: IndexedSlide,
  terms: readonly string[],
  termSet: ReadonlySet<string>,
): Snippet {
  const current = resolveCurrentVersion(entry.slide);

  let best: IndexedField | undefined;
  let bestScore = 0;
  for (const field of entry.fields) {
    let matched = 0;
    for (const token of field.tokens) {
      if (termSet.has(token)) matched += 1;
    }
    if (matched === 0) continue;
    const score = matched * field.snippetPriority;
    if (score > bestScore) {
      bestScore = score;
      best = field;
    }
  }

  if (!best) {
    const fallback = current?.body[0] ?? current?.title ?? '';
    return { text: truncate(fallback, SNIPPET_LENGTH), ranges: [] };
  }

  const ranges = findTermRanges(best.text, terms);
  return makeSnippet(best.text, ranges, SNIPPET_LENGTH);
}

function buildResult(
  entry: IndexedSlide,
  score: number,
  terms: readonly string[],
  termSet: ReadonlySet<string>,
): SlideSearchResult {
  const current = resolveCurrentVersion(entry.slide);
  const title = current?.title ?? '';
  const snippet = chooseSnippet(entry, terms, termSet);

  return {
    slide: entry.slide,
    score,
    titleRanges: findTermRanges(title, terms),
    snippet: snippet.text,
    snippetRanges: snippet.ranges,
    matchedTerms: [...terms],
  };
}

/** Search a prebuilt index. Returns matches ordered by score descending. */
export function searchIndex(index: SearchIndex, query: string): SlideSearchResult[] {
  const parsed = parseQuery(query);
  if (parsed.clauses.length === 0) return [];

  const termSet = new Set(parsed.terms);
  const results: SlideSearchResult[] = [];

  for (const entry of index.entries) {
    const score = scoreEntry(entry, parsed.clauses, index);
    if (score === undefined) continue;
    results.push(buildResult(entry, score, parsed.terms, termSet));
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const numberDiff = a.slide.number - b.slide.number;
    if (numberDiff !== 0) return numberDiff;
    return a.slide.id.localeCompare(b.slide.id);
  });

  return results;
}

/** Build an index and search it in one call. */
export function searchSlides(
  repository: Pick<SlideRepository, 'slides' | 'tags'>,
  query: string,
): SlideSearchResult[] {
  return searchIndex(buildSearchIndex(repository), query);
}

export interface LazySearchIndex {
  /** True after the index has actually been built. */
  readonly built: boolean;
  /** Builds once on first use, then returns the same cached index. */
  getIndex(): SearchIndex;
  /** Searches lazily; blank/stopword-only queries never build the index. */
  search(query: string): SlideSearchResult[];
}

/**
 * Defers the search index build until a real query is executed, then reuses it
 * while the repository object is unchanged. Callers recreate the wrapper when
 * the repository changes; the immutable text/tag token caches survive.
 */
export function createLazySearchIndex(
  repository: Pick<SlideRepository, 'slides' | 'tags'>,
): LazySearchIndex {
  let cached: SearchIndex | null = null;
  const getIndex = (): SearchIndex => {
    if (!cached) cached = buildSearchIndex(repository);
    return cached;
  };
  return {
    get built() {
      return cached !== null;
    },
    getIndex,
    search(query: string): SlideSearchResult[] {
      if (parseQuery(query).clauses.length === 0) return [];
      return searchIndex(getIndex(), query);
    },
  };
}

export interface SearchResultFilter {
  /** Only keep slides carrying this tag id. */
  tagId?: string | undefined;
  /** Multi-select tag facet (OR within the facet). */
  tagIds?: readonly string[] | undefined;
  /** Only keep slides with this legacy visual type. */
  visual?: SlideVisual | undefined;
  /** Only keep slides whose resolved content type matches (honours overrides). */
  contentType?: SlideContentType | undefined;
  /** Multi-select content-type facet (OR within the facet). */
  contentTypes?: readonly SlideContentType[] | undefined;
  /** Only keep slides whose resolved role matches (honours overrides). */
  role?: SlideRole | undefined;
  /** Only keep slides whose current version came from this source deck name. */
  deckName?: string | undefined;
  /** Multi-select deck facet (OR within the facet). */
  deckNames?: readonly string[] | undefined;
  /** Only keep slides whose current version came from this section. */
  section?: string | undefined;
  /** Multi-select section facet (OR within the facet). */
  sections?: readonly string[] | undefined;
  /** Hide resolved boilerplate roles (title/agenda/divider/closing/legal). */
  hideBoilerplate?: boolean | undefined;
}

/** Narrow ranked results by tag/type/context without disturbing rank order. */
export function filterSearchResults(
  results: readonly SlideSearchResult[],
  filter: SearchResultFilter,
): SlideSearchResult[] {
  const contextCache = new Map<string, ReturnType<typeof sourceContextOf>>();
  const contextFor = (slide: Slide) => {
    if (!contextCache.has(slide.id)) contextCache.set(slide.id, sourceContextOf(slide));
    return contextCache.get(slide.id);
  };
  const tagIds = [
    ...(filter.tagId !== undefined ? [filter.tagId] : []),
    ...(filter.tagIds ?? []),
  ];
  const contentTypes = [
    ...(filter.contentType !== undefined ? [filter.contentType] : []),
    ...(filter.contentTypes ?? []),
  ];
  const deckNames = [
    ...(filter.deckName !== undefined ? [filter.deckName] : []),
    ...(filter.deckNames ?? []),
  ];
  const sections = [
    ...(filter.section !== undefined ? [filter.section] : []),
    ...(filter.sections ?? []),
  ];
  return results.filter(({ slide }) => {
    if (tagIds.length > 0 && !tagIds.some((tagId) => slide.tagIds.includes(tagId))) {
      return false;
    }
    if (filter.visual !== undefined && slide.visual !== filter.visual) return false;
    if (
      contentTypes.length > 0 &&
      !contentTypes.includes(resolvedContentType(slide))
    ) {
      return false;
    }
    if (filter.role !== undefined && resolvedRole(slide) !== filter.role) return false;
    if (filter.hideBoilerplate === true && isBoilerplateRole(resolvedRole(slide))) {
      return false;
    }
    if (
      deckNames.length > 0 &&
      !deckNames.includes(contextFor(slide)?.deckName ?? '')
    ) {
      return false;
    }
    if (
      sections.length > 0 &&
      !sections.includes(contextFor(slide)?.section ?? '')
    ) {
      return false;
    }
    return true;
  });
}
