import { describe, expect, it } from 'vitest';
import {
  STOPWORDS,
  analyzeTokens,
  findTermRanges,
  isStopword,
  normalizeTerm,
  parseQuery,
  stem,
  tokenize,
  tokenizeWithSpans,
} from '../../lib/text.ts';

describe('tokenize', () => {
  it('lowercases and splits Unicode words and numbers', () => {
    expect(tokenize('Customer Churn — Ünïcode 42!')).toEqual([
      'customer',
      'churn',
      'ünïcode',
      '42',
    ]);
  });

  it('treats punctuation and underscores as separators', () => {
    expect(tokenize("don't_stop, now")).toEqual(['don', 't', 'stop', 'now']);
  });

  it('retains source offsets in tokenizeWithSpans', () => {
    expect(tokenizeWithSpans('Héllo, world!')).toEqual([
      { token: 'héllo', start: 0, end: 5 },
      { token: 'world', start: 7, end: 12 },
    ]);
  });
});

describe('stopwords', () => {
  it('recognises stopwords case-insensitively', () => {
    expect(isStopword('The')).toBe(true);
    expect(isStopword('churn')).toBe(false);
    expect(STOPWORDS.has('and')).toBe(true);
  });

  it('drops stopwords while analyzing text', () => {
    expect(analyzeTokens('The quick brown fox and the lazy dog')).toEqual([
      'quick',
      'brown',
      'fox',
      'lazy',
      'dog',
    ]);
  });
});

describe('stem', () => {
  it('normalizes plurals lightly', () => {
    expect(stem('slides')).toBe('slid');
    expect(stem('slide')).toBe('slid');
    expect(stem('metrics')).toBe('metric');
    expect(stem('studies')).toBe('study');
    expect(stem('classes')).toBe('class');
    expect(stem('boxes')).toBe('box');
  });

  it('keeps -ss, -us and -is endings intact', () => {
    expect(stem('class')).toBe('class');
    expect(stem('status')).toBe('status');
    expect(stem('analysis')).toBe('analysis');
  });

  it('normalizes -ing and -ed forms and undoubles consonants', () => {
    expect(stem('running')).toBe('run');
    expect(stem('planning')).toBe('plan');
    expect(stem('stopped')).toBe('stop');
    expect(stem('called')).toBe('call');
    expect(stem('needed')).toBe('need');
  });

  it('normalizes silent trailing -e so verb forms agree', () => {
    expect(stem('update')).toBe('updat');
    expect(stem('updated')).toBe('updat');
    expect(stem('make')).toBe('mak');
    expect(stem('making')).toBe('mak');
  });

  it('leaves short words alone', () => {
    expect(stem('a')).toBe('a');
    expect(stem('risk')).toBe('risk');
    expect(stem('old')).toBe('old');
  });
});

describe('normalizeTerm', () => {
  it('returns undefined for stopwords and a stem otherwise', () => {
    expect(normalizeTerm('The')).toBeUndefined();
    expect(normalizeTerm('Slides')).toBe('slid');
  });
});

describe('parseQuery', () => {
  it('separates quoted phrases from unquoted AND terms', () => {
    const parsed = parseQuery('  "customer churn"  risk  ');
    expect(parsed.clauses).toEqual([
      { tokens: ['customer', 'churn'], raw: 'customer churn', phrase: true },
      { tokens: ['risk'], raw: 'risk', phrase: false },
    ]);
    expect(parsed.terms).toEqual(['customer', 'churn', 'risk']);
    expect(parsed.empty).toBe(false);
  });

  it('treats all unquoted words as separate terms', () => {
    const parsed = parseQuery('customer churn');
    expect(parsed.clauses).toHaveLength(2);
    expect(parsed.clauses.every((clause) => !clause.phrase)).toBe(true);
    expect(parsed.terms).toEqual(['customer', 'churn']);
  });

  it('drops stopwords and reports empty queries', () => {
    expect(parseQuery('the customer and churn').terms).toEqual(['customer', 'churn']);
    expect(parseQuery('the and of').empty).toBe(true);
    expect(parseQuery('   ').empty).toBe(true);
    expect(parseQuery('').clauses).toEqual([]);
  });

  it('drops stopwords inside quoted phrases while keeping phrase order', () => {
    const parsed = parseQuery('"the customer churn"');
    expect(parsed.clauses).toEqual([
      { tokens: ['customer', 'churn'], raw: 'the customer churn', phrase: true },
    ]);
  });

  it('accepts curly quotes and recovers from an unclosed quote', () => {
    expect(parseQuery('“customer churn”').clauses[0]?.tokens).toEqual(['customer', 'churn']);
    expect(parseQuery('"customer churn').clauses[0]).toMatchObject({
      tokens: ['customer', 'churn'],
      phrase: true,
    });
  });

  it('collapses duplicate terms', () => {
    expect(parseQuery('churn churn CHURN').clauses).toHaveLength(1);
  });

  it('splits adjacent unquoted punctuation into separate terms', () => {
    expect(parseQuery('churn,risk').terms).toEqual(['churn', 'risk']);
  });
});

describe('findTermRanges', () => {
  it('finds tokens that stem to a query term', () => {
    expect(findTermRanges('Slide deck: slides!', parseQuery('slides').terms)).toEqual([
      { start: 0, end: 5 },
      { start: 12, end: 18 },
    ]);
  });

  it('returns no ranges when nothing matches', () => {
    expect(findTermRanges('Risk register', parseQuery('churn').terms)).toEqual([]);
  });
});
