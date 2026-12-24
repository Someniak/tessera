import { describe, expect, it } from 'vitest';
import type {
  Slide,
  SlideRepository,
  SlideVersion,
  Tag,
  VersionClassification,
} from '../../lib/types.ts';
import { buildRepository } from '../../data/repository.ts';
import {
  BODY_SIMILARITY_WEIGHT,
  CROSS_DECK_THRESHOLD,
  HIGH_CONFIDENCE_THRESHOLD,
  SAME_DECK_THRESHOLD,
  UNKNOWN_DECK_THRESHOLD,
  buildTitleTokenIndex,
  canonicalDuplicatePair,
  compareSlideContents,
  compareSlideProfiles,
  compareSlides,
  findDuplicateClusters,
  isPairExcluded,
  keepSlidesSeparate,
  keepSlidesSeparateGroup,
  mergeSlidesInCollection,
  mergeSlidesInto,
  nearDuplicateSimilarity,
  normalizeDuplicateExclusions,
  prepareSimilarityProfile,
  previousTitleCandidates,
  profilesShareTitleToken,
  remapDuplicateExclusions,
  similarityInputOfSlide,
  similarityProfileOfSlide,
} from '../../lib/duplicates.ts';
import { isBoilerplateRole, resolvedRole } from '../../lib/classify.ts';
import {
  applyImportBatch,
  fileImportedSlides,
  findMatchingSlide,
} from '../../lib/import.ts';
import { currentHash, recordSnapshot } from '../../lib/history.ts';

const NOW = '2026-01-01T00:00:00.000Z';

const CLASSIFICATION: VersionClassification = {
  role: {
    value: 'content',
    confidence: 0.8,
    signals: [{ id: 'body:text', weight: 1.1 }],
  },
  contentType: {
    value: 'text',
    confidence: 0.7,
    signals: [{ id: 'baseline:text', weight: 1 }],
  },
};

interface SlideOptions {
  visual?: Slide['visual'];
  deckId?: string;
  deckName?: string;
  versions?: SlideVersion[];
  tagIds?: string[];
  tagLinks?: Slide['tagLinks'];
  tagSuggestions?: Slide['tagSuggestions'];
  dismissedTagIds?: string[];
  classificationOverrides?: Slide['classificationOverrides'];
}

function makeSlide(
  id: string,
  number: number,
  title: string,
  body: string[] = [],
  options: SlideOptions = {},
): Slide {
  const versions =
    options.versions ??
    [
      {
        version: 1,
        updatedAt: NOW,
        title,
        body: [...body],
        classification: CLASSIFICATION,
        ...(options.deckId ? { source: { deckId: options.deckId, index: 0 } } : {}),
        ...(options.deckName
          ? { sourceContext: { deckName: options.deckName, index: 0 } }
          : {}),
      },
    ];
  return {
    id,
    number,
    tagIds: options.tagIds ?? [],
    ...(options.tagLinks !== undefined ? { tagLinks: options.tagLinks } : {}),
    ...(options.tagSuggestions !== undefined
      ? { tagSuggestions: options.tagSuggestions }
      : {}),
    ...(options.dismissedTagIds !== undefined
      ? { dismissedTagIds: options.dismissedTagIds }
      : {}),
    visual: options.visual ?? 'text',
    ...(options.classificationOverrides !== undefined
      ? { classificationOverrides: options.classificationOverrides }
      : {}),
    versions,
  };
}

function makeRepo(slides: Slide[], options: Partial<SlideRepository> = {}): SlideRepository {
  return {
    id: 'library-test',
    name: 'Test library',
    updatedAt: NOW,
    tags: [],
    slides,
    snapshots: [],
    ...options,
  };
}

describe('slide similarity', () => {
  it('scores reworded titles with matching bodies as high-confidence near-duplicates', () => {
    const a = {
      title: 'Q3 Roadmap',
      body: ['Revenue growth margin forecast', 'Hiring pipeline'],
      deckId: 'deck-a',
      deckName: 'a.pptx',
    };
    const b = {
      title: 'Q3 Product Roadmap',
      body: ['Revenue growth margin forecast', 'Hiring pipeline'],
      deckId: 'deck-b',
      deckName: 'b.pptx',
    };
    const match = compareSlideContents(a, b);
    expect(match.titleSimilarity).toBeCloseTo(0.8, 4);
    expect(match.bodySimilarity).toBe(1);
    expect(match.similarity).toBeCloseTo(0.88, 4);
    expect(match.crossDeck).toBe(true);
    expect(match.sameDeck).toBe(false);
    expect(match.nearDuplicate).toBe(true);
    expect(match.highConfidence).toBe(true);
    expect(match.sharedTitleTerms).toEqual(['q3', 'roadmap']);
    expect(match.signals.map((signal) => signal.id)).toContain('title:reworded');
    expect(match.signals.map((signal) => signal.id)).toContain('body:identical');
    expect(match.signals.map((signal) => signal.id)).toContain('deck:cross');
  });

  it('does not let an identical title with a different body qualify', () => {
    const match = compareSlideContents(
      { title: 'Plan', body: ['Alpha beta'] },
      { title: 'Plan', body: ['Updated completely'] },
    );
    expect(match.titleSimilarity).toBe(1);
    expect(match.bodySimilarity).toBe(0);
    expect(match.similarity).toBeCloseTo(0.6, 4);
    expect(match.nearDuplicate).toBe(false);
    expect(match.highConfidence).toBe(false);
  });

  it('never treats blank or empty-bodied unrelated slides as duplicates', () => {
    const blank = compareSlideContents(
      { title: '   ', body: [] },
      { title: '   ', body: [] },
    );
    expect(blank.similarity).toBe(0);
    expect(blank.nearDuplicate).toBe(false);

    const emptyBodies = compareSlideContents(
      { title: 'Alpha', body: [] },
      { title: 'Beta', body: [] },
    );
    expect(emptyBodies.similarity).toBe(0);
    expect(emptyBodies.nearDuplicate).toBe(false);

    const sameEmptyTitle = compareSlideContents(
      { title: 'Thank you', body: [] },
      { title: 'Thank You!', body: [] },
    );
    expect(sameEmptyTitle.similarity).toBe(1);
    expect(sameEmptyTitle.nearDuplicate).toBe(true);
  });

  it('applies deck-aware thresholds to the same pair', () => {
    const contentA = {
      title: 'Planning',
      body: ['Revenue growth margin forecast'],
    };
    const contentB = {
      title: 'Planning Roadmap',
      body: ['Revenue growth margin pipeline'],
    };
    const expectedScore =
      0.6 * (2 / 3) + 0.4 * (3 / 4);
    const cross = compareSlideContents(
      { ...contentA, deckId: 'deck-a', deckName: 'a.pptx' },
      { ...contentB, deckId: 'deck-b', deckName: 'b.pptx' },
    );
    const same = compareSlideContents(
      { ...contentA, deckId: 'deck-a', deckName: 'a.pptx' },
      { ...contentB, deckId: 'deck-a', deckName: 'a.pptx' },
    );
    const unknown = compareSlideContents(contentA, contentB);

    expect(cross.similarity).toBeCloseTo(expectedScore, 4);
    expect(cross.threshold).toBe(CROSS_DECK_THRESHOLD);
    expect(cross.nearDuplicate).toBe(true);
    expect(same.sameDeck).toBe(true);
    expect(same.threshold).toBe(SAME_DECK_THRESHOLD);
    expect(same.nearDuplicate).toBe(false);
    expect(unknown.crossDeck).toBe(false);
    expect(unknown.sameDeck).toBe(false);
    expect(unknown.threshold).toBe(UNKNOWN_DECK_THRESHOLD);
    expect(unknown.nearDuplicate).toBe(true);
    expect(HIGH_CONFIDENCE_THRESHOLD).toBe(0.72);
  });

  it('compares slides using their current versions and deck context', () => {
    const a = makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth'], {
      deckId: 'deck-a',
      deckName: 'a.pptx',
    });
    const b = makeSlide('b', 2, 'Q3 Product Roadmap', ['Revenue growth'], {
      deckId: 'deck-b',
      deckName: 'b.pptx',
    });
    const match = compareSlides(a, b);
    expect(match.crossDeck).toBe(true);
    expect(match.highConfidence).toBe(true);
    expect(similarityInputOfSlide(a).deckId).toBe('deck-a');
  });
});

describe('duplicate clusters', () => {
  it('clusters cross-deck reworded variants deterministically with provenance', () => {
    const slides = [
      makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth', 'Hiring pipeline'], {
        deckId: 'deck-a',
        deckName: 'a.pptx',
      }),
      makeSlide('distinct', 2, 'Office Move', ['Facilities checklist'], {
        deckId: 'deck-c',
        deckName: 'c.pptx',
      }),
      makeSlide('b', 3, 'Q3 Product Roadmap', ['Revenue growth', 'Hiring pipeline'], {
        deckId: 'deck-b',
        deckName: 'b.pptx',
      }),
    ];
    const repo = makeRepo(slides);
    const first = findDuplicateClusters(repo);
    const second = findDuplicateClusters(repo);
    expect(first).toHaveLength(1);
    expect(first).toEqual(second);
    const cluster = first[0]!;
    expect(cluster.slideIds).toEqual(['a', 'b']);
    expect(cluster.score).toBeCloseTo(0.88, 4);
    expect(cluster.confidence).toBe('high');
    expect(cluster.crossDeck).toBe(true);
    expect(cluster.sameDeck).toBe(false);
    expect(cluster.deckCount).toBe(2);
    expect(cluster.versionCount).toBe(2);
    expect(cluster.sharedTitleTerms).toEqual(['q3', 'roadmap']);
    expect(cluster.pairs).toHaveLength(1);
    expect(cluster.id).toBe('duplicate-a+b');
  });

  it('excludes boilerplate slides by default but can include them for debugging', () => {
    const closingA = makeSlide('close-a', 1, 'Thank you', ['Questions?'], {
      classificationOverrides: { role: 'closing' },
      deckId: 'deck-a',
      deckName: 'a.pptx',
    });
    const closingB = makeSlide('close-b', 2, 'Thank you', ['Questions?'], {
      classificationOverrides: { role: 'closing' },
      deckId: 'deck-b',
      deckName: 'b.pptx',
    });
    const repo = makeRepo([closingA, closingB]);
    expect(findDuplicateClusters(repo)).toHaveLength(0);
    const included = findDuplicateClusters(repo, { includeBoilerplate: true });
    expect(included).toHaveLength(1);
    expect(included[0]?.slideIds).toEqual(['close-a', 'close-b']);
  });

  it('does not reconstruct a cluster for a keep-separate pair', () => {
    const a = makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth'], {
      deckId: 'deck-a',
      deckName: 'a.pptx',
    });
    const b = makeSlide('b', 2, 'Q3 Product Roadmap', ['Revenue growth'], {
      deckId: 'deck-b',
      deckName: 'b.pptx',
    });
    const repo = keepSlidesSeparate(makeRepo([a, b]), 'b', 'a');
    expect(repo.duplicateExclusions).toEqual([{ a: 'a', b: 'b' }]);
    expect(findDuplicateClusters(repo)).toEqual([]);
  });

  it('keeps three similar variants in one cluster with aggregate provenance', () => {
    const baseBody = ['Revenue growth', 'Margin forecast'];
    const a = makeSlide('a', 1, 'Q3 Roadmap', baseBody, {
      deckId: 'deck-a',
      deckName: 'a.pptx',
      versions: [
        {
          version: 1,
          updatedAt: '2026-01-01T00:00:00.000Z',
          title: 'Q3 Roadmap',
          body: baseBody,
          source: { deckId: 'deck-a', index: 0 },
          sourceContext: { deckName: 'a.pptx', index: 0 },
        },
        {
          version: 2,
          updatedAt: '2026-01-02T00:00:00.000Z',
          title: 'Q3 Roadmap',
          body: baseBody,
          source: { deckId: 'deck-a', index: 1 },
          sourceContext: { deckName: 'a.pptx', index: 1 },
        },
      ],
    });
    const b = makeSlide('b', 2, 'Q3 Product Roadmap', baseBody, {
      deckId: 'deck-b',
      deckName: 'b.pptx',
    });
    const c = makeSlide('c', 3, 'Roadmap Q3', baseBody, {
      deckId: 'deck-c',
      deckName: 'c.pptx',
    });
    const clusters = findDuplicateClusters(makeRepo([a, b, c]));
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.slideIds).toEqual(['a', 'b', 'c']);
    expect(clusters[0]?.deckCount).toBe(3);
    expect(clusters[0]?.versionCount).toBe(4);
    expect(clusters[0]?.pairs).toHaveLength(3);
  });
});

describe('keep-separate normalization and hashing', () => {
  it('canonicalizes symmetric pairs and tolerates malformed data', () => {
    expect(canonicalDuplicatePair(' b ', ' a ')).toEqual({ a: 'a', b: 'b' });
    expect(canonicalDuplicatePair('a', 'a')).toBeUndefined();
    expect(canonicalDuplicatePair('', 'b')).toBeUndefined();

    const normalized = normalizeDuplicateExclusions([
      { a: 'b', b: 'a' },
      { a: 'a', b: 'b' },
      { a: 'a', b: 'a' },
      { a: 'missing', b: 'a' },
      { a: 1, b: 'c' },
      null,
      'nope',
    ]);
    expect(normalized).toEqual([
      { a: 'a', b: 'b' },
      { a: 'a', b: 'missing' },
    ]);

    const pruned = normalizeDuplicateExclusions(normalized, new Set(['a', 'b']));
    expect(pruned).toEqual([{ a: 'a', b: 'b' }]);
    expect(isPairExcluded(pruned, 'b', 'a')).toBe(true);
    expect(isPairExcluded(pruned, 'a', 'c')).toBe(false);
  });

  it('remaps pair ids and drops pairs whose slides are gone', () => {
    const idMap = new Map([
      ['a', 'x'],
      ['b', 'y'],
    ]);
    const remapped = remapDuplicateExclusions(
      [
        { a: 'a', b: 'b' },
        { a: 'a', b: 'gone' },
      ],
      idMap,
    );
    expect(remapped).toEqual([{ a: 'x', b: 'y' }]);
  });

  it('records keep-separate pairs once and updates timestamps only on change', () => {
    const repo = makeRepo([makeSlide('a', 1, 'A'), makeSlide('b', 2, 'B')]);
    const now = new Date('2026-02-01T00:00:00Z');
    const once = keepSlidesSeparate(repo, 'b', 'a', now);
    expect(once).not.toBe(repo);
    expect(once.duplicateExclusions).toEqual([{ a: 'a', b: 'b' }]);
    expect(once.updatedAt).toBe(now.toISOString());
    expect(keepSlidesSeparate(once, 'a', 'b', now)).toBe(once);
    expect(keepSlidesSeparate(once, 'a', 'missing', now)).toBe(once);
    expect(keepSlidesSeparate(once, 'a', 'a', now)).toBe(once);
  });

  it('keepSlidesSeparateGroup records every pair in one mutation', () => {
    const repo = makeRepo([
      makeSlide('a', 1, 'A'),
      makeSlide('b', 2, 'B'),
      makeSlide('c', 3, 'C'),
    ]);
    const next = keepSlidesSeparateGroup(repo, ['c', 'a', 'b', 'missing']);
    expect(next.duplicateExclusions).toEqual([
      { a: 'a', b: 'b' },
      { a: 'a', b: 'c' },
      { a: 'b', b: 'c' },
    ]);
    expect(keepSlidesSeparateGroup(next, ['a', 'b'])).toBe(next);
    expect(keepSlidesSeparateGroup(repo, ['a'])).toBe(repo);
  });

  it('includes keep-separate decisions in library history hashes', () => {
    const repo = makeRepo([makeSlide('a', 1, 'A'), makeSlide('b', 2, 'B')]);
    const separated = keepSlidesSeparate(repo, 'a', 'b');
    expect(currentHash(separated)).not.toBe(currentHash(repo));
    const snap = recordSnapshot(separated, 'separated');
    expect(snap.snapshots.at(-1)?.hash).toBe(currentHash(separated));
    expect(snap.snapshots.at(-1)?.duplicateExclusions).toEqual([{ a: 'a', b: 'b' }]);
  });
});

describe('manual merge', () => {
  const tags: Tag[] = [
    { id: 'planning', title: 'Planning' },
    { id: 'metrics', title: 'Metrics' },
    { id: 'risk', title: 'Risk' },
    { id: 'delivery', title: 'Delivery' },
  ];

  function mergeFixture() {
    // Build explicitly with full metadata below.
    const targetSlide: Slide = {
      id: 'target',
      number: 1,
      tagIds: ['planning', 'metrics'],
      tagLinks: [
        { tagId: 'planning', source: 'manual' },
        { tagId: 'metrics', source: 'auto', signal: 'similarity', score: 0.5 },
      ],
      tagSuggestions: [
        { tagId: 'ops', signal: 'vocabulary', score: 0.4, label: 'Ops old' },
      ],
      dismissedTagIds: ['delivery'],
      visual: 'text',
      classificationOverrides: { role: 'content' },
      versions: [
        {
          version: 1,
          updatedAt: '2026-01-01T00:00:00.000Z',
          title: 'Target old',
          body: ['old target'],
          source: { deckId: 'deck-a', index: 0 },
          sourceContext: { deckName: 'a.pptx', index: 0 },
          classification: CLASSIFICATION,
        },
        {
          version: 2,
          updatedAt: '2026-01-03T00:00:00.000Z',
          title: 'Target current',
          body: ['current target'],
          source: { deckId: 'deck-a', index: 1 },
          sourceContext: { deckName: 'a.pptx', index: 1 },
          classification: CLASSIFICATION,
        },
      ],
    };
    const sourceSlide: Slide = {
      id: 'source',
      number: 2,
      tagIds: ['metrics', 'risk'],
      tagLinks: [
        { tagId: 'metrics', source: 'auto', signal: 'similarity', score: 0.8 },
        { tagId: 'risk', source: 'manual' },
      ],
      tagSuggestions: [
        { tagId: 'ops', signal: 'vocabulary', score: 0.6, label: 'Ops new' },
        { tagId: 'risk', signal: 'vocabulary', score: 0.9, label: 'Risk' },
      ],
      dismissedTagIds: ['legal'],
      visual: 'text',
      classificationOverrides: { role: 'legal', contentType: 'chart' },
      versions: [
        {
          version: 1,
          updatedAt: '2026-01-02T00:00:00.000Z',
          title: 'Source old',
          body: ['old source'],
          source: { deckId: 'deck-b', index: 0 },
          sourceContext: { deckName: 'b.pptx', index: 0 },
          classification: CLASSIFICATION,
        },
        {
          version: 2,
          updatedAt: '2026-01-04T00:00:00.000Z',
          title: 'Source current',
          body: ['current source'],
          source: { deckId: 'deck-b', index: 1 },
          sourceContext: { deckName: 'b.pptx', index: 1 },
          classification: CLASSIFICATION,
        },
      ],
    };
    const other: Slide = makeSlide('other', 3, 'Other', ['Other body'], {
      tagIds: ['delivery'],
      tagLinks: [{ tagId: 'delivery', source: 'manual' }],
    });
    const repo = makeRepo([targetSlide, sourceSlide, other], {
      tags,
      duplicateExclusions: [
        { a: 'other', b: 'source' },
        { a: 'other', b: 'target' },
      ],
    });
    return { repo, targetSlide, sourceSlide, other };
  }

  it('merges versions chronologically, tags/provenance, overrides and pool references', () => {
    const { repo } = mergeFixture();
    const before = JSON.stringify(repo);
    const now = new Date('2026-02-01T00:00:00Z');
    const result = mergeSlidesInto(repo, 'target', ['source', 'source', 'missing'], now);

    expect(result.changed).toBe(true);
    expect(result.removedIds).toEqual(['source']);
    expect(JSON.stringify(repo)).toBe(before);
    expect(result.repository.updatedAt).toBe(now.toISOString());
    expect(result.repository.slides.map((slide) => slide.id)).toEqual(['target', 'other']);
    expect(result.repository.slides.map((slide) => slide.number)).toEqual([1, 2]);

    const merged = result.repository.slides.find((slide) => slide.id === 'target')!;
    expect(merged.versions.map((version) => version.version)).toEqual([1, 2, 3, 4]);
    expect(merged.versions.map((version) => version.title)).toEqual([
      'Target old',
      'Source old',
      'Target current',
      'Source current',
    ]);
    expect(merged.versions.map((version) => version.updatedAt)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-02T00:00:00.000Z',
      '2026-01-03T00:00:00.000Z',
      '2026-01-04T00:00:00.000Z',
    ]);
    const sourceOld = merged.versions[1]!;
    expect(sourceOld.source).toEqual({ deckId: 'deck-b', index: 0 });
    expect(sourceOld.sourceContext).toEqual({ deckName: 'b.pptx', index: 0 });
    expect(sourceOld.classification).toEqual(CLASSIFICATION);

    expect(merged.tagIds).toEqual(['planning', 'metrics', 'risk']);
    expect(merged.tagLinks).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'metrics', source: 'auto', signal: 'similarity', score: 0.8 },
      { tagId: 'risk', source: 'manual' },
    ]);
    expect(merged.tagSuggestions).toEqual([
      { tagId: 'ops', signal: 'vocabulary', score: 0.6, label: 'Ops new' },
    ]);
    expect(merged.dismissedTagIds).toEqual(['delivery', 'legal']);
    expect(merged.classificationOverrides).toEqual({ role: 'content', contentType: 'chart' });

    expect(result.repository.duplicateExclusions).toEqual([{ a: 'other', b: 'target' }]);
  });

  it('keeps the target current when timestamps tie', () => {
    const target = makeSlide('target', 2, 'Target', ['same body'], {
      versions: [
        {
          version: 4,
          updatedAt: NOW,
          title: 'Target',
          body: ['same body'],
        },
      ],
    });
    const source = makeSlide('source', 1, 'Source', ['same body'], {
      versions: [
        {
          version: 9,
          updatedAt: NOW,
          title: 'Source variant',
          body: ['same body'],
        },
      ],
    });
    const repo = makeRepo([source, target]);
    const result = mergeSlidesInto(repo, 'target', ['source'], new Date(NOW));
    const merged = result.repository.slides[0]!;
    expect(result.repository.slides).toHaveLength(1);
    expect(merged.number).toBe(1);
    expect(merged.versions.map((version) => version.version)).toEqual([1, 2]);
    expect(merged.versions.at(-1)?.title).toBe('Target');
    expect(merged.versions.at(-1)?.updatedAt).toBe(NOW);
    expect(result.repository.duplicateExclusions).toBeUndefined();
  });

  it('is a no-op for missing targets, no valid sources or a self-merge', () => {
    const { repo } = mergeFixture();
    expect(mergeSlidesInto(repo, 'missing', ['source']).changed).toBe(false);
    expect(mergeSlidesInto(repo, 'target', []).repository).toBe(repo);
    expect(mergeSlidesInto(repo, 'target', ['target', 'missing']).repository).toBe(repo);
  });

  it('refuses to merge an explicitly keep-separate pair', () => {
    const target = makeSlide('target', 1, 'Side A', ['same body'], {
      deckId: 'deck-a',
      deckName: 'a.pptx',
    });
    const source = makeSlide('source', 2, 'Side B', ['same body'], {
      deckId: 'deck-b',
      deckName: 'b.pptx',
    });
    const repo = makeRepo([target, source]);
    const separated = keepSlidesSeparate(repo, 'target', 'source');
    const result = mergeSlidesInto(separated, 'target', ['source']);
    expect(result.changed).toBe(false);
    expect(result.repository).toBe(separated);
    expect(result.removedIds).toEqual([]);
  });

  it('applies merges to a collection and reports removed ids', () => {
    const { repo } = mergeFixture();
    const otherLibrary = buildRepository(new Date(NOW), 'Other');
    const collection = {
      libraries: [repo, otherLibrary],
      activeId: repo.id,
    };
    const result = mergeSlidesInCollection(collection, 'target', ['source'], new Date(NOW));
    expect(result.changed).toBe(true);
    expect(result.removedIds).toEqual(['source']);
    expect(result.collection.libraries[0]?.slides.map((slide) => slide.id)).toEqual([
      'target',
      'other',
    ]);
    expect(result.collection.libraries[1]).toBe(otherLibrary);
    expect(
      mergeSlidesInCollection(result.collection, 'target', ['missing']).collection,
    ).toBe(result.collection);
  });
});

describe('ingest auto-versioning with the shared similarity engine', () => {
  it('auto-versions a high-confidence reworded-title variant', () => {
    const repo = makeRepo(
      [
        makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth', 'Hiring pipeline'], {
          deckId: 'deck-a',
          deckName: 'first.pptx',
        }),
      ],
      { tags: [] },
    );
    const next = fileImportedSlides(repo, {
      fileName: 'second.pptx',
      deckId: 'deck-b',
      slides: [
        {
          title: 'Q3 Product Roadmap',
          body: ['Revenue growth', 'Hiring pipeline'],
        },
      ],
    });
    expect(next.slides).toHaveLength(1);
    expect(next.slides[0]?.versions).toHaveLength(2);
    expect(next.slides[0]?.versions.at(-1)?.title).toBe('Q3 Product Roadmap');
  });

  it('does not auto-merge medium-confidence near-duplicates; they stay for review', () => {
    const repo = makeRepo([
      makeSlide('a', 1, 'Plan roadmap', ['Revenue growth margin forecast'], {
        deckId: 'deck-a',
        deckName: 'first.pptx',
      }),
    ]);
    const imported = {
      title: 'Plan roadmap update',
      body: ['Revenue growth pipeline hiring'],
    };
    const match = compareSlideContents(
      similarityInputOfSlide(repo.slides[0]!),
      { ...imported, deckId: 'deck-b', deckName: 'second.pptx' },
    );
    expect(match.similarity).toBeCloseTo(0.68, 4);
    expect(match.nearDuplicate).toBe(true);
    expect(match.highConfidence).toBe(false);
    expect(findMatchingSlide(repo.slides, imported, { deckId: 'deck-b', deckName: 'second.pptx' })).toBe(-1);

    const next = fileImportedSlides(repo, {
      fileName: 'second.pptx',
      deckId: 'deck-b',
      slides: [{ title: 'Cover', body: ['introductory slide'] }, imported],
    });
    expect(next.slides).toHaveLength(3);
    expect(next.slides.at(-1)?.versions[0]?.title).toBe('Plan roadmap update');
    const clusters = findDuplicateClusters(next);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.confidence).toBe('medium');
    expect(clusters[0]?.slideIds).toHaveLength(2);
  });

  it('keeps legacy exact-title/body matching even on a same-deck threshold', () => {
    const repo = makeRepo(
      [
        makeSlide('a', 1, 'Plan', ['revenue growth margin forecast'], {
          deckId: 'deck-a',
          deckName: 'same.pptx',
        }),
      ],
    );
    // Shared 2 of 4 tokens => body Dice 0.5, exact title.
    const index = findMatchingSlide(
      repo.slides,
      { title: 'Plan', body: ['revenue growth pipeline hiring'] },
      { deckId: 'deck-a', deckName: 'same.pptx' },
    );
    expect(index).toBe(0);
  });

  it('never auto-merges across an explicit keep-separate pair', () => {
    const a = makeSlide('a', 1, 'Q3 Product Roadmap', ['Revenue growth', 'Hiring pipeline'], {
      deckId: 'deck-a',
      deckName: 'a.pptx',
    });
    const b = makeSlide('b', 2, 'Q3 Product Plan', ['Revenue growth', 'Hiring pipeline'], {
      deckId: 'deck-a',
      deckName: 'a.pptx',
    });
    const imported = {
      title: 'Q3 Product Roadmap',
      body: ['Revenue growth', 'Hiring pipeline'],
    };
    const plain = makeRepo([a, b]);
    const separated = keepSlidesSeparate(plain, 'a', 'b');
    expect(findMatchingSlide(plain.slides, imported, { deckId: 'deck-c' })).toBe(0);
    expect(
      findMatchingSlide(separated.slides, imported, {
        deckId: 'deck-c',
        exclusions: separated.duplicateExclusions,
      }),
    ).toBe(-1);
    const applied = applyImportBatch(
      { libraries: [separated], activeId: separated.id },
      [{ fileName: 'c.pptx', deckId: 'deck-c', slides: [imported] }],
    );
    expect(applied.summary.slidesAdded).toBe(1);
  });

  it('still prefers a clearly better candidate when no keep-separate pair blocks it', () => {
    const repo = makeRepo(
      [
        makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth', 'Hiring pipeline'], {
          deckId: 'deck-a',
          deckName: 'a.pptx',
        }),
        makeSlide(
          'b',
          2,
          'Q3 Product Roadmap',
          ['Revenue growth margin pipeline extra'],
          {
            deckId: 'deck-b',
            deckName: 'b.pptx',
          },
        ),
      ],
    );
    const imported = {
      title: 'Q3 Product Roadmap',
      body: ['Revenue growth margin pipeline'],
    };
    expect(findMatchingSlide(repo.slides, imported, { deckId: 'deck-c' })).toBe(1);
    const separated = keepSlidesSeparate(repo, 'a', 'b');
    expect(
      findMatchingSlide(separated.slides, imported, {
        deckId: 'deck-c',
        exclusions: separated.duplicateExclusions,
      }),
    ).toBe(-1);
  });
});


describe('optimized duplicate detection equivalence and pruning', () => {
  function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function pairKey(a: string, b: string): string {
    return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
  }

  /** Original brute-force complete-link algorithm, kept as a test oracle. */
  function bruteForceClusters(
    repository: Pick<SlideRepository, 'slides' | 'duplicateExclusions'>,
    options: { includeBoilerplate?: boolean } = {},
  ): ReturnType<typeof findDuplicateClusters> {
    const includeBoilerplate = options.includeBoilerplate === true;
    const exclusions = normalizeDuplicateExclusions(repository.duplicateExclusions);
    const slides = repository.slides
      .filter((slide) => includeBoilerplate || !isBoilerplateRole(resolvedRole(slide)))
      .toSorted((a, b) => a.number - b.number || compareStrings(a.id, b.id));
    const cache = new Map<string, ReturnType<typeof compareSlides>>();
    const matchOf = (a: Slide, b: Slide) => {
      const key = pairKey(a.id, b.id);
      let match = cache.get(key);
      if (!match) {
        match = compareSlideContents(similarityInputOfSlide(a), similarityInputOfSlide(b));
        cache.set(key, match);
      }
      return match;
    };
    const qualifying = (a: Slide, b: Slide) => {
      if (isPairExcluded(exclusions, a.id, b.id)) return undefined;
      const match = matchOf(a, b);
      return match.nearDuplicate ? match : undefined;
    };
    const clusters: Slide[][] = [];
    for (const slide of slides) {
      let bestIndex = -1;
      let bestMinScore = -1;
      for (let index = 0; index < clusters.length; index += 1) {
        const members = clusters[index]!;
        let minScore = 1;
        let compatible = true;
        for (const member of members) {
          const match = qualifying(slide, member);
          if (!match) {
            compatible = false;
            break;
          }
          minScore = Math.min(minScore, match.similarity);
        }
        if (!compatible) continue;
        if (minScore > bestMinScore) {
          bestMinScore = minScore;
          bestIndex = index;
        }
      }
      if (bestIndex === -1) clusters.push([slide]);
      else clusters[bestIndex]!.push(slide);
    }
    const detected = [];
    for (const members of clusters) {
      if (members.length < 2) continue;
      const pairs = [];
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) {
          const a = members[i]!;
          const b = members[j]!;
          pairs.push({ ...matchOf(a, b), aId: a.id, bId: b.id });
        }
      }
      const strongest = [...pairs].sort(
        (a, b) =>
          b.similarity - a.similarity ||
          compareStrings(a.aId, b.aId) ||
          compareStrings(a.bId, b.bId),
      )[0]!;
      const provenanceDecks = new Set<string>();
      let versionCount = 0;
      for (const slide of members) {
        versionCount += slide.versions.length;
        for (const version of slide.versions) {
          const deckId = version.source?.deckId?.trim();
          const name = version.sourceContext?.deckName?.trim().toLowerCase();
          const key = name ? `name:${name}` : deckId && deckId !== '' ? `id:${deckId}` : undefined;
          if (key !== undefined) provenanceDecks.add(key);
        }
      }
      const slideIds = members.map((slide) => slide.id);
      detected.push({
        id: `duplicate-${[...slideIds].sort(compareStrings).join('+')}`,
        slideIds,
        score: Math.max(...pairs.map((pair) => pair.similarity)),
        minScore: Math.min(...pairs.map((pair) => pair.similarity)),
        confidence: pairs.every((pair) => pair.highConfidence) ? ('high' as const) : ('medium' as const),
        crossDeck: pairs.some((pair) => pair.crossDeck),
        sameDeck: pairs.every((pair) => pair.sameDeck),
        deckCount:
          provenanceDecks.size > 0 ? provenanceDecks.size : members.length > 0 ? 1 : 0,
        versionCount,
        sharedTitleTerms: [...strongest.sharedTitleTerms],
        sharedBodyTerms: [...strongest.sharedBodyTerms],
        signals: strongest.signals.map((signal) => ({ ...signal })),
        pairs,
      });
    }
    return detected.toSorted(
      (a, b) =>
        b.score - a.score ||
        (() => {
          const firstNumber = (ids: readonly string[]) => {
            let best = Number.POSITIVE_INFINITY;
            for (const id of ids) {
              const slide = repository.slides.find((entry) => entry.id === id);
              if (slide && slide.number < best) best = slide.number;
            }
            return best;
          };
          return firstNumber(a.slideIds) - firstNumber(b.slideIds);
        })() ||
        compareStrings(a.id, b.id),
    );
  }

  function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state += 0x6d2b79f5;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomRepository(seed: number): SlideRepository {
    const rand = mulberry32(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
    const titleWords = ['Q3', 'Roadmap', 'Product', 'Plan', 'Review', 'Budget', 'Metrics', 'Launch', 'Risk', 'Alpha', 'Beta'];
    const bodyWords = ['revenue', 'growth', 'margin', 'hiring', 'pipeline', 'customer', 'retention', 'risk', 'delivery', 'checklist', 'rollout', 'alpha', 'beta'];
    const bodyLines = [
      'Revenue growth and margin forecast',
      'Hiring pipeline and rollout checklist',
      'Customer retention and risk review',
      'Alpha beta gamma delta',
      'Delivery plan milestones',
    ];
    const count = 18 + Math.floor(rand() * 14);
    const slides: Slide[] = [];
    for (let index = 0; index < count; index += 1) {
      const titleLength = 1 + Math.floor(rand() * 3);
      const title = Array.from({ length: titleLength }, () => pick(titleWords)).join(' ');
      const lineCount = Math.floor(rand() * 4);
      const body: string[] = [];
      for (let line = 0; line < lineCount; line += 1) {
        if (rand() < 0.65) body.push(pick(bodyLines));
        else {
          const words = 1 + Math.floor(rand() * 3);
          body.push(Array.from({ length: words }, () => pick(bodyWords)).join(' '));
        }
      }
      const deckRoll = rand();
      const options: SlideOptions = {};
      if (deckRoll < 0.35) {
        options.deckId = pick(['deck-a', 'deck-b', 'deck-c']);
        options.deckName = pick(['a.pptx', 'b.pptx', 'c.pptx']);
      } else if (deckRoll < 0.55) {
        options.deckName = pick(['a.pptx', 'b.pptx']);
      }
      const roleRoll = rand();
      if (roleRoll < 0.12) options.classificationOverrides = { role: 'closing' };
      else if (roleRoll < 0.2) options.classificationOverrides = { role: 'title' };
      slides.push(makeSlide(`slide-${index + 1}`, index + 1, title, body, options));
    }
    const exclusions = [];
    if (slides.length >= 2 && rand() < 0.7) {
      const a = pick(slides);
      const b = pick(slides);
      const pair = canonicalDuplicatePair(a.id, b.id);
      if (pair) exclusions.push(pair);
    }
    return makeRepo(slides, { duplicateExclusions: exclusions });
  }

  it('matches the brute-force reference on fixtures, exclusions and randomized libraries', () => {
    const fixtures = [
      makeRepo([
        makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth', 'Hiring pipeline'], {
          deckId: 'deck-a',
          deckName: 'a.pptx',
        }),
        makeSlide('b', 2, 'Q3 Product Roadmap', ['Revenue growth', 'Hiring pipeline'], {
          deckId: 'deck-b',
          deckName: 'b.pptx',
        }),
        makeSlide('close', 3, 'Thank you', ['Questions?'], {
          classificationOverrides: { role: 'closing' },
        }),
      ], { duplicateExclusions: [{ a: 'a', b: 'b' }] }),
      makeRepo([
        makeSlide('one', 3, 'Planning', ['Revenue growth margin forecast']),
        makeSlide('two', 1, 'Planning Roadmap', ['Revenue growth margin pipeline']),
        makeSlide('three', 2, 'Office Move', ['Facilities checklist']),
      ]),
    ];
    for (const repo of fixtures) {
      expect(findDuplicateClusters(repo)).toEqual(bruteForceClusters(repo));
      expect(findDuplicateClusters(repo, { includeBoilerplate: true })).toEqual(
        bruteForceClusters(repo, { includeBoilerplate: true }),
      );
    }
    for (let seed = 1; seed <= 60; seed += 1) {
      const repo = randomRepository(seed);
      const actual = findDuplicateClusters(repo);
      expect(actual, `seed ${seed}`).toEqual(bruteForceClusters(repo));
      expect(
        findDuplicateClusters(repo, { includeBoilerplate: true }),
        `seed ${seed} boilerplate`,
      ).toEqual(bruteForceClusters(repo, { includeBoilerplate: true }));
    }
  });

  it('prepared profiles and profile comparisons match text comparisons exactly', () => {
    const inputs = [
      { title: 'Q3 Roadmap', body: ['Revenue growth'], deckId: 'deck-a', deckName: 'a.pptx' },
      { title: 'Q3 Product Roadmap', body: ['Revenue growth'], deckId: 'deck-b', deckName: 'b.pptx' },
      { title: '   ', body: [] },
      { title: 'The and of', body: [] },
      { title: 'Plan', body: [] },
      { title: 'Plan', body: ['Alpha beta'] },
      { title: 'Plan', body: ['Updated completely'] },
      { title: 'Thank You!', body: [], deckName: 'x.pptx' },
    ];
    const profiles = inputs.map((input) => prepareSimilarityProfile(input));
    for (let i = 0; i < inputs.length; i += 1) {
      for (let j = 0; j < inputs.length; j += 1) {
        const match = compareSlideProfiles(profiles[i]!, profiles[j]!);
        expect(match).toEqual(compareSlideContents(inputs[i]!, inputs[j]!));
        expect(nearDuplicateSimilarity(profiles[i]!, profiles[j]!)).toBe(
          match.nearDuplicate ? match.similarity : undefined,
        );
      }
    }
    const slide = makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth']);
    expect(similarityProfileOfSlide(slide)).toBe(similarityProfileOfSlide(slide));
    expect(similarityProfileOfSlide(makeSlide('a', 1, 'Q3 Roadmap', ['Revenue growth']))).toEqual(
      similarityProfileOfSlide(makeSlide('b', 1, 'Q3 Roadmap', ['Revenue growth'])),
    );
  });

  it('prunes pairs with no shared title token because their score is at most body weight', () => {
    expect(BODY_SIMILARITY_WEIGHT).toBe(0.4);
    expect(BODY_SIMILARITY_WEIGHT).toBeLessThan(CROSS_DECK_THRESHOLD);

    const disjointCases = [
      [
        { title: 'Alpha', body: ['same body tokens here'] },
        { title: 'Beta', body: ['same body tokens here'] },
      ],
      [
        { title: 'Alpha', body: [], deckId: 'deck-a' },
        { title: 'Beta', body: [], deckId: 'deck-b' },
      ],
      [{ title: 'Alpha', body: ['x'] }, { title: '', body: ['x'] }],
    ] as const;
    for (const [a, b] of disjointCases) {
      const profileA = prepareSimilarityProfile(a);
      const profileB = prepareSimilarityProfile(b);
      expect(profilesShareTitleToken(profileA, profileB)).toBe(false);
      const match = compareSlideProfiles(profileA, profileB);
      expect(match.similarity).toBeLessThanOrEqual(BODY_SIMILARITY_WEIGHT);
      expect(match.nearDuplicate).toBe(false);
      expect(match.highConfidence).toBe(false);
    }

    const profiles = [
      prepareSimilarityProfile({ title: 'Alpha Roadmap', body: ['one'] }),
      prepareSimilarityProfile({ title: 'Beta Plan', body: ['two'] }),
      prepareSimilarityProfile({ title: 'Roadmap Plan', body: ['three'] }),
      prepareSimilarityProfile({ title: '', body: ['four'] }),
    ];
    const index = buildTitleTokenIndex(profiles);
    expect([...previousTitleCandidates(profiles[2]!, 2, index)]).toEqual([0, 1]);
    expect([...previousTitleCandidates(profiles[3]!, 3, index)]).toEqual([]);
  });
});

describe('placeholder untitled slides', () => {
  it('does not treat unrelated untitled slides as near-duplicates', () => {
    const repo = buildRepository(new Date(NOW));
    repo.slides = [
      {
        id: 'u1',
        number: 1,
        tagIds: [],
        visual: 'text',
        versions: [{ version: 1, updatedAt: NOW, title: 'Untitled slide', body: [] }],
      },
      {
        id: 'u2',
        number: 2,
        tagIds: [],
        visual: 'text',
        versions: [{ version: 1, updatedAt: NOW, title: 'Untitled slide', body: [] }],
      },
    ];
    expect(findDuplicateClusters(repo)).toEqual([]);
  });
});
