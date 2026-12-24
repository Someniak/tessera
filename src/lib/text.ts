/**
 * Deterministic, dependency-free text analysis primitives.
 *
 * These helpers are deliberately small and stable so later intelligence
 * features (auto-tagging, topics, duplicate detection) can share the same
 * notion of a "term" as search:
 *
 * - Tokenization lowercases runs of Unicode letters and numbers.
 * - A practical English stopword list removes low-signal words.
 * - Light stemming strips common plural, -ing and -ed suffixes and normalises
 *   a trailing silent -e, so "slides"/"slide" and "updated"/"update" agree.
 * - Query parsing keeps quoted phrases intact and treats unquoted words as
 *   individual AND terms.
 */

const WORD_PATTERN = /[\p{L}\p{N}]+/gu;

export interface TokenSpan {
  /** Lowercased token text. */
  token: string;
  /** Start offset of the token in the original string. */
  start: number;
  /** Exclusive end offset of the token in the original string. */
  end: number;
}

export interface TextRange {
  start: number;
  end: number;
}

/** Lowercase Unicode word tokenization that retains source offsets. */
export function tokenizeWithSpans(text: string): TokenSpan[] {
  const spans: TokenSpan[] = [];
  for (const match of text.matchAll(WORD_PATTERN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    spans.push({ token: raw.toLowerCase(), start, end: start + raw.length });
  }
  return spans;
}

/** Lowercase Unicode word tokenization. */
export function tokenize(text: string): string[] {
  return tokenizeWithSpans(text).map((span) => span.token);
}

const STOPWORD_LIST = `
  a about above after again against all am an and any are as at be because been
  before being below between both but by can could did do does doing down during
  each few for from further had has have having he her here hers herself him
  himself his how i if in into is it its itself just me more most my myself no
  nor not now of off on once only or other our ours ourselves out over own same
  she should so some such than that the their theirs them themselves then there
  these they this those through to too under until up us very was we were what
  when where which while who whom why will with would you your yours yourself
  yourselves
`;

/** Practical English stopword list (lowercase, unstammed forms). */
export const STOPWORDS: ReadonlySet<string> = new Set(
  STOPWORD_LIST.trim().split(/\s+/),
);

export function isStopword(token: string): boolean {
  return STOPWORDS.has(token.toLowerCase());
}

/**
 * Undo a doubled consonant left behind by -ing/-ed stripping, the way
 * "running" -> "runn" -> "run". Vowels and l/s/z are left alone so words such
 * as "needed" and "called" keep their spelling.
 */
function undoubleConsonant(base: string): string {
  if (base.length < 3) return base;
  const last = base[base.length - 1];
  const previous = base[base.length - 2];
  if (last === undefined || last !== previous) return base;
  if (/[aeiou]/.test(last)) return base;
  if (last === 'l' || last === 's' || last === 'z') return base;
  return base.slice(0, -1);
}

/**
 * Light, deterministic English suffix stemmer.
 *
 * Rules, applied once in this order:
 * 1. `-ies` -> `-y` (studies -> study)
 * 2. `-sses` -> `-ss` (classes -> class)
 * 3. `-shes`/`-ches`/`-xes`/`-zes` drop `-es` (boxes -> box)
 * 4. plural `-s` is dropped, except after `-ss`, `-us`, `-is`
 * 5. `-ing` is dropped on words longer than 5 characters, undoubling the stem
 * 6. `-ed` is dropped on words longer than 4 characters, undoubling the stem
 * 7. a trailing silent `-e` is dropped on words longer than 3 characters, so
 *    "update" and "updated" both become "updat".
 */
export function stem(token: string): string {
  let word = token.toLowerCase();
  if (word.length <= 3) return word;

  if (word.endsWith('ies') && word.length > 4) {
    word = `${word.slice(0, -3)}y`;
  } else if (word.endsWith('sses')) {
    word = word.slice(0, -2);
  } else if (
    word.endsWith('shes') ||
    word.endsWith('ches') ||
    word.endsWith('xes') ||
    word.endsWith('zes')
  ) {
    word = word.slice(0, -2);
  } else if (
    word.endsWith('s') &&
    !word.endsWith('ss') &&
    !word.endsWith('us') &&
    !word.endsWith('is')
  ) {
    word = word.slice(0, -1);
  } else if (word.endsWith('ing') && word.length > 5) {
    word = undoubleConsonant(word.slice(0, -3));
  } else if (word.endsWith('ed') && word.length > 4) {
    word = undoubleConsonant(word.slice(0, -2));
  }

  if (word.length > 3 && word.endsWith('e')) {
    word = word.slice(0, -1);
  }
  return word;
}

/** Normalize one token to its search term, or `undefined` for a stopword. */
export function normalizeTerm(token: string): string | undefined {
  const lower = token.toLowerCase();
  if (STOPWORDS.has(lower)) return undefined;
  return stem(lower);
}

/**
 * Tokenize, drop stopwords and stem, preserving token order so quoted phrases
 * can be matched against the resulting sequence.
 */
export function analyzeTokens(text: string): string[] {
  const terms: string[] = [];
  for (const token of tokenize(text)) {
    const term = normalizeTerm(token);
    if (term !== undefined) terms.push(term);
  }
  return terms;
}

export interface QueryClause {
  /** Normalized tokens in order: one for a term, several for a phrase. */
  tokens: readonly string[];
  /** Original fragment without surrounding quotes. */
  raw: string;
  /** True for a quoted phrase; false for an unquoted single term. */
  phrase: boolean;
}

export interface ParsedQuery {
  raw: string;
  clauses: readonly QueryClause[];
  /** Unique normalized tokens across every clause, in query order. */
  terms: readonly string[];
  /** True when the query has no searchable tokens (blank or stopwords only). */
  empty: boolean;
}

/**
 * Parse a query into phrase and term clauses.
 *
 * Double quotes (straight or curly) delimit an exact phrase. Everything else
 * tokenizes into unquoted terms; all clauses are combined with AND semantics
 * by the search layer. An unclosed quote treats the trailing text as a phrase.
 * Stopwords are dropped, and duplicate clauses collapse to the first one.
 */
export function parseQuery(query: string): ParsedQuery {
  const raw = query.trim();
  const normalized = raw.replace(/[“”„]/g, '"');
  const clauses: QueryClause[] = [];
  const seen = new Set<string>();
  let buffer = '';
  let quoted = false;

  const flush = () => {
    const text = buffer.trim();
    buffer = '';
    if (text === '') return;

    if (quoted) {
      const tokens = analyzeTokens(text);
      if (tokens.length === 0) return;
      const key = `p:${tokens.join(' ')}`;
      if (seen.has(key)) return;
      seen.add(key);
      clauses.push({ tokens, raw: text, phrase: true });
      return;
    }

    for (const span of tokenizeWithSpans(text)) {
      const term = normalizeTerm(span.token);
      if (term === undefined) continue;
      const key = `t:${term}`;
      if (seen.has(key)) continue;
      seen.add(key);
      clauses.push({ tokens: [term], raw: span.token, phrase: false });
    }
  };

  for (const char of normalized) {
    if (char === '"') {
      flush();
      quoted = !quoted;
    } else {
      buffer += char;
    }
  }
  flush();

  const terms: string[] = [];
  const seenTerms = new Set<string>();
  for (const clause of clauses) {
    for (const token of clause.tokens) {
      if (seenTerms.has(token)) continue;
      seenTerms.add(token);
      terms.push(token);
    }
  }

  return { raw, clauses, terms, empty: clauses.length === 0 };
}

/**
 * Locate tokens in `text` whose normalized form appears in `terms`. Results
 * are sorted, non-overlapping ranges relative to the original string.
 */
export function findTermRanges(text: string, terms: Iterable<string>): TextRange[] {
  const wanted = new Set(terms);
  if (wanted.size === 0) return [];

  const ranges: TextRange[] = [];
  for (const span of tokenizeWithSpans(text)) {
    const term = normalizeTerm(span.token);
    if (term !== undefined && wanted.has(term)) {
      ranges.push({ start: span.start, end: span.end });
    }
  }
  return ranges;
}
