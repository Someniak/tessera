import { describe, expect, it } from 'vitest';
import { sampleRepository } from '../fixtures/repository.ts';
import type { Slide, SlideRepository, Tag } from '../../lib/types.ts';
import {
  buildSearchIndex,
  createLazySearchIndex,
  filterSearchResults,
  searchIndex,
  searchSlides,
  type SlideSearchResult,
} from '../../lib/search.ts';

const NOW = '2026-01-01T12:00:00.000Z';

interface SeedOptions {
  tagIds?: string[];
  visual?: Slide['visual'];
  older?: { title: string; body: string[] }[];
}

function makeSlide(
  id: string,
  number: number,
  title: string,
  body: string[],
  options: SeedOptions = {},
): Slide {
  const older = options.older ?? [];
  const versions = [
    ...older.map((version, index) => ({
      version: index + 1,
      updatedAt: NOW,
      title: version.title,
      body: [...version.body],
    })),
    { version: older.length + 1, updatedAt: NOW, title, body: [...body] },
  ];
  return {
    id,
    number,
    tagIds: options.tagIds ?? [],
    visual: options.visual ?? 'text',
    versions,
  };
}

const opsTag: Tag & { aliases: string[] } = {
  id: 'ops',
  title: 'Operations',
  aliases: ['runbook', 'sop'],
};

const TAGS: Tag[] = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  opsTag,
  { id: 'finance', title: 'Finance' },
];

const SLIDES: Slide[] = [
  makeSlide('s1', 1, 'Customer Churn Report', ['How to reduce churn with renewal playbooks'], {
    tagIds: ['metrics'],
    visual: 'chart',
  }),
  makeSlide('s2', 2, 'Quarterly Metrics', ['Customer retention and churn analysis'], {
    tagIds: ['metrics'],
    visual: 'chart',
  }),
  makeSlide('s3', 3, 'Risk Register', ['Mitigation plan for delivery risks'], {
    tagIds: ['risk'],
    visual: 'warning',
  }),
  makeSlide('s4', 4, 'Launch Plan', ['Customer onboarding and rollout'], {
    tagIds: ['planning'],
    visual: 'title',
  }),
  makeSlide('s5', 5, 'Field Guide', ['Incident response steps'], {
    tagIds: ['ops'],
    visual: 'checklist',
  }),
  makeSlide('s6', 6, 'Current Budget', ['Fresh forecast'], {
    tagIds: ['metrics'],
    older: [{ title: 'Old Forecast', body: ['budget archives'] }],
  }),
  makeSlide('s7', 7, 'Archive Notes', ['Nothing current'], {
    older: [{ title: 'Old Budget', body: ['budget archives'] }],
  }),
  makeSlide('s8', 8, 'Quarterly Review', ['Revenue numbers'], {
    tagIds: ['finance'],
  }),
  makeSlide('s10', 10, 'Slide deck', ['Review the slides']),
];

function repoFrom(slides: Slide[], tags: Tag[] = TAGS): SlideRepository {
  return {
    id: 'library-search-test',
    name: 'Search test',
    updatedAt: NOW,
    tags,
    slides,
    snapshots: [],
  };
}

const REPO = repoFrom(SLIDES);

function ids(results: readonly SlideSearchResult[]): string[] {
  return results.map((result) => result.slide.id);
}

describe('search ranking and semantics', () => {
  it('searches current title and body lines', () => {
    const results = searchSlides(REPO, 'churn');
    expect(ids(results)).toEqual(['s1', 's2']);
    const [titleHit, bodyHit] = results;
    expect(titleHit?.score).toBeGreaterThan(bodyHit?.score ?? Infinity);
  });

  it('ranks a title/tag match above a body-only match', () => {
    const results = searchSlides(REPO, 'plan');
    expect(ids(results)).toEqual(['s4', 's3']);
  });

  it('requires every unquoted term to match (AND semantics)', () => {
    const results = searchSlides(REPO, 'customer churn');
    expect(ids(results)).toEqual(['s1', 's2']);
    expect(ids(searchSlides(REPO, 'risk plan'))).toEqual(['s3']);
    expect(ids(searchSlides(REPO, 'customer risk'))).toEqual([]);
  });

  it('matches quoted phrases only as contiguous tokens', () => {
    expect(ids(searchSlides(REPO, '"customer churn"'))).toEqual(['s1']);
    expect(ids(searchSlides(REPO, '"customer retention"'))).toEqual(['s2']);
    expect(ids(searchSlides(REPO, '"churn customer"'))).toEqual([]);
  });

  it('matches phrases across plural forms using the shared stemmer', () => {
    expect(ids(searchSlides(REPO, '"renewal playbooks"'))).toEqual(['s1']);
  });

  it('combines phrases and terms with AND semantics', () => {
    expect(ids(searchSlides(REPO, '"customer churn" renewal'))).toEqual(['s1']);
    expect(ids(searchSlides(REPO, '"customer churn" onboarding'))).toEqual([]);
  });

  it('ignores query stopwords and returns nothing for stopword-only queries', () => {
    expect(ids(searchSlides(REPO, 'the customer and churn'))).toEqual(['s1', 's2']);
    expect(searchSlides(REPO, 'the and of')).toEqual([]);
    expect(searchSlides(REPO, '')).toEqual([]);
  });

  it('matches tag titles', () => {
    expect(ids(searchSlides(REPO, 'finance'))).toEqual(['s8']);
  });

  it('matches tag aliases when present and tolerates tags without them', () => {
    expect(ids(searchSlides(REPO, 'runbook'))).toEqual(['s5']);
    expect(ids(searchSlides(REPO, 'sop'))).toEqual(['s5']);
    const sampleHits = searchSlides(sampleRepository(), 'metrics');
    expect(sampleHits.some((result) => result.slide.id === 'slide-3')).toBe(true);
  });

  it('indexes speaker notes in search and quotes matching notes in snippets', () => {
    const noteSlide = makeSlide('notes-hit', 1, 'Quarterly Update', ['Delivery body']);
    noteSlide.versions[0]!.notes = ['Remember to mention the confidential roadmap cue'];
    const repo = repoFrom([noteSlide], []);
    const results = searchSlides(repo, 'roadmap');
    expect(ids(results)).toEqual(['notes-hit']);
    expect(results[0]?.titleRanges).toEqual([]);
    expect(results[0]?.snippet).toContain('roadmap');
    expect(
      results[0]?.snippetRanges.some(
        (range) =>
          results[0]!.snippet.slice(range.start, range.end).toLowerCase() === 'roadmap',
      ),
    ).toBe(true);
  });

  it('finds older versions but keeps current content primary', () => {
    const results = searchSlides(REPO, 'budget');
    expect(ids(results)).toEqual(['s6', 's7']);
    expect(ids(searchSlides(REPO, 'archives')).toSorted()).toEqual(['s6', 's7']);
    expect(ids(searchSlides(REPO, 'nothing'))).toEqual(['s7']);
  });

  it('breaks score ties deterministically by number then id', () => {
    const tieRepo = repoFrom(
      [
        makeSlide('z-slide', 10, 'Repeated Title', ['same body']),
        makeSlide('b-slide', 2, 'Repeated Title', ['same body']),
        makeSlide('a-slide', 2, 'Repeated Title', ['same body']),
      ],
      [],
    );
    const results = searchSlides(tieRepo, 'repeated');
    expect(ids(results)).toEqual(['a-slide', 'b-slide', 'z-slide']);
    expect(results[0]?.score).toBe(results[2]?.score);
  });

  it('returns identical output across repeated searches', () => {
    const index = buildSearchIndex(REPO);
    const first = searchIndex(index, 'customer churn');
    const second = searchIndex(index, 'customer churn');
    expect(second).toEqual(first);
    expect(first.map((result) => result.score)).toEqual(
      first.map((result) => result.score).toSorted((a, b) => b - a),
    );
  });
});

describe('search results and highlighting', () => {
  it('returns title ranges, a matched snippet and normalized terms', () => {
    const result = searchSlides(REPO, 'churn')[0]!;
    expect(result.matchedTerms).toEqual(['churn']);
    expect(result.titleRanges.map((range) => result.slide.versions.at(-1)!.title.slice(range.start, range.end))).toEqual([
      'Churn',
    ]);
    expect(result.snippet.toLowerCase()).toContain('churn');
    expect(
      result.snippetRanges.some(
        (range) => result.snippet.slice(range.start, range.end).toLowerCase() === 'churn',
      ),
    ).toBe(true);
  });

  it('highlights stemmed matches in the title and body', () => {
    const result = searchSlides(REPO, 'slides')[0]!;
    expect(result.slide.id).toBe('s10');
    expect(result.matchedTerms).toEqual(['slid']);
    const title = result.slide.versions.at(-1)!.title;
    expect(result.titleRanges.map((range) => title.slice(range.start, range.end))).toEqual(['Slide']);
    expect(result.snippetRanges).toHaveLength(1);
    const range = result.snippetRanges[0]!;
    expect(result.snippet.slice(range.start, range.end).length).toBeGreaterThan(0);
  });

  it('returns a body snippet when only the body matches', () => {
    const result = searchSlides(REPO, 'churn').find((hit) => hit.slide.id === 's2')!;
    expect(result.titleRanges).toEqual([]);
    expect(result.snippet).toContain('Customer retention');
    expect(result.snippetRanges.length).toBeGreaterThan(0);
  });

  it('truncates long body lines around the match with valid ranges', () => {
    const longText = `${'Lorem ipsum dolor sit amet '.repeat(7)}customer churn matters here ${'and more context '.repeat(7)}`;
    const longRepo = repoFrom(
      [makeSlide('long', 1, 'Annual Review', [longText])],
      [],
    );
    const result = searchSlides(longRepo, 'churn')[0]!;
    expect(result.snippet.length).toBeLessThanOrEqual(145);
    expect(result.snippet).toContain('churn');
    expect(result.snippet.startsWith('…')).toBe(true);
    expect(result.snippet.endsWith('…')).toBe(true);
    const range = result.snippetRanges[0]!;
    expect(result.snippet.slice(range.start, range.end).toLowerCase()).toBe('churn');
  });
});

describe('filter composition', () => {
  it('narrows ranked results by tag and visual type without reordering', () => {
    const all = searchSlides(REPO, 'plan');
    expect(ids(all)).toEqual(['s4', 's3']);
    expect(ids(filterSearchResults(all, { tagId: 'risk' }))).toEqual(['s3']);
    expect(ids(filterSearchResults(all, { visual: 'title' }))).toEqual(['s4']);
    expect(filterSearchResults(all, { tagId: 'planning', visual: 'warning' })).toEqual([]);
  });

  it('preserves relative rank order when filtering a longer result set', () => {
    const all = searchSlides(REPO, 'customer');
    expect(ids(all)).toEqual(['s1', 's4', 's2']);
    expect(ids(filterSearchResults(all, { tagId: 'metrics' }))).toEqual(['s1', 's2']);
  });

  it('supports multi-select facets with OR within a facet and AND across facets', () => {
    const all = searchSlides(REPO, 'customer');
    expect(ids(filterSearchResults(all, { tagIds: ['metrics', 'planning'] }))).toEqual([
      's1',
      's4',
      's2',
    ]);
    expect(ids(filterSearchResults(all, { tagIds: ['risk', 'finance'] }))).toEqual([]);
    expect(
      ids(
        filterSearchResults(all, {
          tagIds: ['metrics', 'planning'],
          contentTypes: ['chart', 'text'],
        }),
      ),
    ).toEqual(['s1', 's4', 's2']);
    expect(
      ids(
        filterSearchResults(all, {
          tagIds: ['metrics'],
          contentTypes: ['chart'],
        }),
      ),
    ).toEqual(['s1', 's2']);
    expect(
      ids(
        filterSearchResults(all, {
          tagIds: ['metrics'],
          contentTypes: ['table'],
        }),
      ),
    ).toEqual([]);
  });
});


describe('lazy search index', () => {
  it('does not build until a searchable query runs, then reuses the index', () => {
    const lazy = createLazySearchIndex(REPO);
    expect(lazy.built).toBe(false);
    expect(lazy.search('')).toEqual([]);
    expect(lazy.search('   ')).toEqual([]);
    expect(lazy.search('the and of')).toEqual([]);
    expect(lazy.built).toBe(false);

    const churn = lazy.search('churn');
    expect(lazy.built).toBe(true);
    expect(churn).toEqual(searchSlides(REPO, 'churn'));

    const index = lazy.getIndex();
    expect(lazy.getIndex()).toBe(index);
    expect(lazy.search('plan')).toEqual(searchSlides(REPO, 'plan'));
    expect(lazy.search('"customer churn" renewal')).toEqual(
      searchSlides(REPO, '"customer churn" renewal'),
    );
  });

  it('rebuilds per repository and stays correct after repository changes', () => {
    const first = createLazySearchIndex(REPO);
    expect(first.search('churn').length).toBeGreaterThan(0);
    const changed = repoFrom([
      ...SLIDES,
      makeSlide('s11', 11, 'Renewal Playbook', ['Fresh churn guidance'], {
        tagIds: ['metrics'],
      }),
    ]);
    const second = createLazySearchIndex(changed);
    expect(second.built).toBe(false);
    expect(ids(second.search('churn'))).toEqual(ids(searchSlides(changed, 'churn')));
    expect(ids(second.search('churn'))).toContain('s11');
    expect(second.built).toBe(true);
  });
});
