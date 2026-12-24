import type { Slide, SlideRepository, SlideVersion } from './types.ts';
import { resolveCurrentVersion } from './selection.ts';
import { isBoilerplateRole, resolvedRole } from './classify.ts';
import { isStopword, normalizeTerm, tokenize, tokenizeWithSpans } from './text.ts';

/**
 * Offline, deterministic topic extraction shared by topic-tag suggestions and
 * phrase-based coverage hints.
 *
 * Topics are sourced from every slide's current version (title and body lines),
 * before or without any tags or classification metadata. The extractor builds
 * salient unigrams, bigrams and trigrams, groups surface variants by normalized
 * stemmed keys, and ranks candidates with TF-IDF-style phrase frequency:
 *
 *   score = idf * weightedFrequency * (1 + 0.1 * (phraseLength - 1))
 *   idf   = log(1 + (N - df + 0.5) / (df + 0.5))   (N = content slides)
 *
 * `weightedFrequency` counts title occurrences at weight 3 and body-line
 * occurrences at weight 1. Ties break deterministically on score descending,
 * slide count descending, then display phrase ascending (code-point order).
 *
 * Suppression thresholds (exported below so tests and docs can cite them):
 * - Boilerplate roles (`title`, `agenda`, `divider`, `closing`, `legal`, via
 *   `resolvedRole`) are not part of the content corpus, so phrases found only
 *   in boilerplate slides never become topics.
 * - A current-version line (title or body, number-normalised) appearing on at
 *   least 60% of all slides is treated as a repeated template/footer line and
 *   ignored.
 * - Candidates with IDF < 0.15 are treated as near-zero-IDF noise. With the
 *   smoothed IDF above this suppresses terms present on every slide once the
 *   corpus has at least 3 content slides, without wiping out a 1–2 slide
 *   library.
 * - Candidates must appear on at least 2 slides, unless the content corpus has
 *   at most 2 slides ("tiny corpus"), where 1-slide topics are allowed so a
 *   small library still produces useful candidate phrases.
 * - Stopwords, punctuation-only tokens, pure numbers, one-character tokens,
 *   URL/email boilerplate tokens and a small legal/footer boilerplate word list
 *   are discarded. Single terms that cover exactly the same set of slides as a
 *   qualifying multi-word phrase are folded into that phrase.
 */

export const TOPIC_MIN_SLIDE_COUNT = 2;
export const TOPIC_TINY_CORPUS_MAX_SLIDES = 2;
export const TOPIC_TEMPLATE_LINE_RATIO = 0.6;
export const TOPIC_MIN_IDF = 0.15;
export const TOPIC_TITLE_WEIGHT = 3;
export const TOPIC_BODY_WEIGHT = 1;
export const TOPIC_MAX_TOPICS = 24;

const MAX_PHRASE_LENGTH = 3;
const PHRASE_LENGTH_BOOST = 0.1;

const NOISE_WORDS: ReadonlySet<string> = new Set([
  'www',
  'http',
  'https',
  'mailto',
  'com',
  'org',
  'net',
]);

const BOILERPLATE_WORDS: ReadonlySet<string> = new Set([
  'confidential',
  'copyright',
  'proprietary',
  'disclaimer',
  'trademark',
  'trademarks',
]);

const BOILERPLATE_WORD_STEMS: ReadonlySet<string> = new Set(
  [...BOILERPLATE_WORDS]
    .map((word) => normalizeTerm(word))
    .filter((term): term is string => term !== undefined),
);

export interface TopicSlideRef {
  id: string;
  title: string;
}

export interface Topic {
  /** Stable URL-ish key derived from normalized terms, e.g. `renewal-playbook`. */
  id: string;
  /** Space-joined normalized/stemmed terms used for grouping and matching. */
  key: string;
  /** Readable surface phrase, e.g. `Renewal Playbooks`. */
  phrase: string;
  /** Normalized stemmed tokens in phrase order, used for matching. */
  terms: readonly string[];
  /** Number of distinct slides whose current text contains the phrase. */
  slideCount: number;
  /** Deterministic TF-IDF-style salience score. */
  score: number;
  /** Matching slide ids in repository order. */
  slideIds: readonly string[];
  /** Matching slide ids and current titles, for previews and hover cards. */
  slides: readonly TopicSlideRef[];
}

export interface ExtractTopicsOptions {
  /** Maximum topics to return (default `TOPIC_MAX_TOPICS`). */
  limit?: number | undefined;
  /** Minimum distinct slides per topic unless the corpus is tiny. */
  minSlideCount?: number | undefined;
  /** Content slides at or below this count use a 1-slide threshold. */
  tinyCorpusMaxSlides?: number | undefined;
  /** Suppress candidates with IDF below this value. */
  minIdf?: number | undefined;
  /** Fraction of all slides sharing a line that marks it as template/footer. */
  templateLineRatio?: number | undefined;
  /** Include single-term candidates in addition to bigrams/trigrams. */
  includeSingleTerms?: boolean | undefined;
}

interface SurfaceToken {
  surface: string;
  term: string;
}

interface CandidateStats {
  terms: string[];
  key: string;
  id: string;
  slideIds: Set<string>;
  weightedFrequency: number;
  surfaceScores: Map<string, number>;
}

interface RankedCandidate extends Topic {
  /** Internal flag for folding single terms into matching phrases. */
  phraseLength: number;
  slideIdSet: ReadonlySet<string>;
}

function currentVersion(slide: Pick<Slide, 'versions' | 'currentVersionNumber'>) {
  return resolveCurrentVersion(slide);
}

function titleOf(slide: Pick<Slide, 'versions'>): string {
  const title = currentVersion(slide)?.title.trim() ?? '';
  return title === '' ? 'Untitled slide' : title;
}

function contentTerm(token: string, surface: string): string | undefined {
  if (surface.length < 2) return undefined;
  if (isStopword(token)) return undefined;
  if (/^\p{N}+$/u.test(token)) return undefined;
  if (NOISE_WORDS.has(token)) return undefined;
  const term = normalizeTerm(token);
  if (term === undefined || term.length < 2) return undefined;
  if (BOILERPLATE_WORDS.has(token) || BOILERPLATE_WORD_STEMS.has(term)) return undefined;
  return term;
}

/** Split text into contiguous runs of qualifying content words. */
function segmentText(text: string): SurfaceToken[][] {
  const segments: SurfaceToken[][] = [];
  let current: SurfaceToken[] = [];
  for (const span of tokenizeWithSpans(text)) {
    const surface = text.slice(span.start, span.end);
    const term = contentTerm(span.token, surface);
    if (term === undefined) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    current.push({ surface, term });
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/** Number-normalised line key used to spot repeated template lines/footers. */
function lineKey(text: string): string {
  const parts: string[] = [];
  for (const token of tokenize(text)) {
    parts.push(/^\p{N}+$/u.test(token) ? '#' : token);
  }
  return parts.join(' ');
}

interface PreparedTopicField {
  readonly text: string;
  readonly weight: number;
  readonly lineKey: string;
  readonly segments: readonly (readonly SurfaceToken[])[];
  readonly termSegments: readonly (readonly string[])[];
}

const versionFieldsCache = new WeakMap<SlideVersion, readonly PreparedTopicField[]>();
const EMPTY_TOPIC_FIELDS: readonly PreparedTopicField[] = [];

function fieldsOf(slide: Pick<Slide, 'versions'>): readonly PreparedTopicField[] {
  const version = currentVersion(slide);
  if (!version) return EMPTY_TOPIC_FIELDS;
  let cached = versionFieldsCache.get(version);
  if (cached) return cached;
  const fields: PreparedTopicField[] = [];
  const add = (text: string, weight: number) => {
    const segments = segmentText(text);
    fields.push({
      text,
      weight,
      lineKey: lineKey(text),
      segments,
      termSegments: segments.map((segment) => segment.map((token) => token.term)),
    });
  };
  const title = version.title.trim();
  if (title !== '') add(title, TOPIC_TITLE_WEIGHT);
  for (const line of version.body) {
    const trimmed = line.trim();
    if (trimmed !== '') add(trimmed, TOPIC_BODY_WEIGHT);
  }
  versionFieldsCache.set(version, fields);
  return fields;
}

function findTemplateLines(
  slides: readonly Slide[],
  ratio: number,
): ReadonlySet<string> {
  const template = new Set<string>();
  if (slides.length < 2) return template;
  const lineSlides = new Map<string, Set<string>>();
  for (const slide of slides) {
    for (const field of fieldsOf(slide)) {
      const key = field.lineKey;
      if (key === '') continue;
      let ids = lineSlides.get(key);
      if (!ids) {
        ids = new Set();
        lineSlides.set(key, ids);
      }
      ids.add(slide.id);
    }
  }
  for (const [key, ids] of lineSlides) {
    if (ids.size / slides.length >= ratio) template.add(key);
  }
  return template;
}

function isBoilerplateSlide(slide: Slide): boolean {
  return isBoilerplateRole(resolvedRole(slide));
}

function addOccurrence(
  map: Map<string, CandidateStats>,
  terms: readonly string[],
  surface: string,
  fieldWeight: number,
  slideId: string,
): void {
  const key = terms.join(' ');
  let stats = map.get(key);
  if (!stats) {
    stats = {
      terms: [...terms],
      key,
      id: terms.join('-'),
      slideIds: new Set(),
      weightedFrequency: 0,
      surfaceScores: new Map(),
    };
    map.set(key, stats);
  }
  stats.slideIds.add(slideId);
  stats.weightedFrequency += fieldWeight;
  stats.surfaceScores.set(
    surface,
    (stats.surfaceScores.get(surface) ?? 0) + fieldWeight,
  );
}

function pickSurface(scores: ReadonlyMap<string, number>): string {
  let best = '';
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const [surface, score] of scores) {
    if (score > bestScore || (score === bestScore && surface < best)) {
      best = surface;
      bestScore = score;
    }
  }
  return best;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function comparePhrase(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameSlideSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function extractTopicList(
  slides: readonly Slide[],
  options: ExtractTopicsOptions = {},
): Topic[] {
  const contentSlides = slides.filter(
    (slide) => !isBoilerplateSlide(slide) && currentVersion(slide) !== undefined,
  );
  if (contentSlides.length === 0) return [];

  const limit = Math.max(0, options.limit ?? TOPIC_MAX_TOPICS);
  if (limit === 0) return [];
  const minSlideCount = options.minSlideCount ?? TOPIC_MIN_SLIDE_COUNT;
  const tinyCorpusMax = options.tinyCorpusMaxSlides ?? TOPIC_TINY_CORPUS_MAX_SLIDES;
  const minIdf = options.minIdf ?? TOPIC_MIN_IDF;
  const templateRatio = options.templateLineRatio ?? TOPIC_TEMPLATE_LINE_RATIO;
  const includeSingleTerms = options.includeSingleTerms ?? true;
  const isTinyCorpus = contentSlides.length <= tinyCorpusMax;
  const requiredSlideCount = isTinyCorpus ? 1 : Math.max(1, minSlideCount);

  const templateLines = findTemplateLines(slides, templateRatio);
  const candidates = new Map<string, CandidateStats>();

  for (const slide of contentSlides) {
    for (const field of fieldsOf(slide)) {
      if (templateLines.has(field.lineKey)) continue;
      for (const segment of field.segments) {
        const maxLength = Math.min(MAX_PHRASE_LENGTH, segment.length);
        for (let length = 1; length <= maxLength; length += 1) {
          if (length === 1 && !includeSingleTerms) continue;
          for (let start = 0; start + length <= segment.length; start += 1) {
            const window = segment.slice(start, start + length);
            const terms = window.map((token) => token.term);
            const surface = window.map((token) => token.surface).join(' ');
            addOccurrence(candidates, terms, surface, field.weight, slide.id);
          }
        }
      }
    }
  }

  const titleById = new Map<string, string>();
  for (const slide of contentSlides) titleById.set(slide.id, titleOf(slide));
  const ranked: RankedCandidate[] = [];
  for (const stats of candidates.values()) {
    const slideCount = stats.slideIds.size;
    if (slideCount < requiredSlideCount) continue;
    const idf = Math.log(
      1 +
        (contentSlides.length - slideCount + 0.5) / (slideCount + 0.5),
    );
    if (idf < minIdf) continue;
    const phraseLength = stats.terms.length;
    const lengthBoost = 1 + PHRASE_LENGTH_BOOST * (phraseLength - 1);
    const score = round4(idf * stats.weightedFrequency * lengthBoost);
    // `stats.slideIds` preserves first-occurrence order, which is the
    // contentSlides order because the corpus loop adds one slide at a time.
    const slideRefs: TopicSlideRef[] = [];
    for (const id of stats.slideIds) {
      slideRefs.push({ id, title: titleById.get(id) ?? 'Untitled slide' });
    }
    ranked.push({
      id: stats.id,
      key: stats.key,
      phrase: pickSurface(stats.surfaceScores),
      terms: [...stats.terms],
      slideCount,
      score,
      slideIds: slideRefs.map((slide) => slide.id),
      slides: slideRefs,
      phraseLength,
      slideIdSet: new Set(stats.slideIds),
    });
  }

  // Fold single terms that always travel with a qualifying phrase into that
  // phrase, so "Renewal Playbooks" does not also produce "renewal" and
  // "playbook" chips covering the exact same slides.
  const phraseCandidates = ranked.filter((candidate) => candidate.phraseLength > 1);
  const deduped = ranked.filter((candidate) => {
    if (candidate.phraseLength > 1) return true;
    return !phraseCandidates.some((phrase) => sameSlideSet(phrase.slideIdSet, candidate.slideIdSet));
  });

  deduped.sort(
    (a, b) =>
      b.score - a.score ||
      b.slideCount - a.slideCount ||
      comparePhrase(a.phrase, b.phrase),
  );

  return deduped.slice(0, limit).map((candidate) => ({
    id: candidate.id,
    key: candidate.key,
    phrase: candidate.phrase,
    terms: candidate.terms,
    slideCount: candidate.slideCount,
    score: candidate.score,
    slideIds: candidate.slideIds,
    slides: candidate.slides,
  }));
}

/** Extract salient topics from a library's slides. Pure and deterministic. */
export function extractTopics(
  slides: readonly Slide[],
  options: ExtractTopicsOptions = {},
): Topic[] {
  return extractTopicList(slides, options);
}

/** Convenience wrapper accepting a repository or any object with `slides`. */
export function extractTopicsFromRepository(
  repository: Pick<SlideRepository, 'slides'>,
  options: ExtractTopicsOptions = {},
): Topic[] {
  return extractTopicList(repository.slides, options);
}

function containsTermSequence(
  segments: readonly (readonly string[])[],
  terms: readonly string[],
): boolean {
  if (terms.length === 0) return false;
  for (const segment of segments) {
    if (terms.length > segment.length) continue;
    for (let start = 0; start + terms.length <= segment.length; start += 1) {
      let matched = true;
      for (let offset = 0; offset < terms.length; offset += 1) {
        if (segment[start + offset] !== terms[offset]) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
  }
  return false;
}

/** True when a slide's current version contains the active topic phrase. */
export function slideMatchesTopic(
  slide: Pick<Slide, 'versions'>,
  topic: Pick<Topic, 'terms'>,
): boolean {
  const version = currentVersion(slide);
  if (!version) return false;
  for (const field of fieldsOf(slide)) {
    if (containsTermSequence(field.termSegments, topic.terms)) return true;
  }
  return false;
}

/** True when a slide matches every active topic (AND semantics). */
export function slideMatchesTopics(
  slide: Pick<Slide, 'versions'>,
  topics: readonly Pick<Topic, 'terms'>[],
): boolean {
  return topics.every((topic) => slideMatchesTopic(slide, topic));
}
