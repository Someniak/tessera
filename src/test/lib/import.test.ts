import { describe, expect, it } from 'vitest';
import { sampleRepository } from '../fixtures/repository.ts';
import {
  AMBIGUITY_MARGIN,
  MIN_BODY_SIMILARITY,
  applyImportBatch,
  bodySimilarity,
  fileImportedBatch,
  fileImportedSlides,
  findMatchingSlide,
  normalizeTitle,
  previewImportBatch,
  type ImportRequest,
} from '../../lib/import.ts';
import {
  forwardLibraryHistory,
  recordLibraryAction,
  revertLibraryHistory,
} from '../../lib/trash.ts';

const slides = [
  { title: 'New Topic', body: ['First point'] },
  { title: 'Second Topic', body: ['Another point', 'And another'] },
];

function request(overrides: Partial<ImportRequest> = {}): ImportRequest {
  return {
    slides,
    fileName: 'extra.pptx',
    ...overrides,
  };
}

describe('normalizeTitle and bodySimilarity', () => {
  it('ignores case, punctuation and repeated whitespace', () => {
    expect(normalizeTitle('  Project   PLAN!! ')).toBe(normalizeTitle('project plan'));
  });

  it('scores shared stemmed body tokens with Dice similarity', () => {
    const a = new Set(['project', 'plan', 'overview']);
    const b = new Set(['project', 'plan', 'overview', 'follow']);
    expect(bodySimilarity(a, b)).toBeCloseTo(6 / 7, 5);
    expect(bodySimilarity(a, new Set())).toBe(0);
    expect(bodySimilarity(new Set(), new Set())).toBe(1);
  });
});

describe('findMatchingSlide', () => {
  it('matches a normalised title with a similar body', () => {
    const repo = sampleRepository();
    const index = findMatchingSlide(repo.slides, {
      title: '  pLaN! ',
      body: ['alpha', 'beta', 'gamma'],
    });
    expect(index).toBe(0);
  });

  it('does not merge a generic same title with a dissimilar body', () => {
    const repo = sampleRepository();
    const index = findMatchingSlide(repo.slides, { title: 'Plan', body: ['Updated'] });
    expect(index).toBe(-1);
  });

  it('treats two equally good candidates as ambiguous', () => {
    const repo = sampleRepository();
    const plan = repo.slides[0]!;
    const copy = { ...plan, id: 'slide-duplicate', number: repo.slides.length + 1 };
    const index = findMatchingSlide([...repo.slides, copy], {
      title: 'Plan',
      body: ['Alpha', 'Beta', 'Gamma'],
    });
    expect(index).toBe(-1);
  });

  it('picks the clearly better candidate when the margin is met', () => {
    const repo = sampleRepository();
    const plan = repo.slides[0]!;
    const other = {
      ...plan,
      id: 'slide-other',
      number: repo.slides.length + 1,
      versions: [
        {
          version: 1,
          updatedAt: plan.versions[0]!.updatedAt,
          title: 'Plan',
          body: ['Alpha', 'Delta', 'Omega'],
        },
      ],
    };
    const index = findMatchingSlide([...repo.slides, other], {
      title: 'Plan',
      body: ['Alpha', 'Beta', 'Gamma'],
    });
    expect(index).toBe(0);
  });

  it('never matches placeholder untitled slides as versions of each other', () => {
    const repo = sampleRepository();
    repo.slides.push({
      id: 'untitled-1',
      number: 99,
      tagIds: [],
      visual: 'text',
      versions: [
        { version: 1, updatedAt: '2026-01-01T00:00:00.000Z', title: 'Untitled slide', body: [] },
      ],
    });
    expect(
      findMatchingSlide(repo.slides, { title: 'Untitled slide', body: [] }),
    ).toBe(-1);
  });

  it('does not append a duplicate version when re-importing identical slide content', () => {
    const repo = sampleRepository();
    const before = repo.slides.find((slide) => slide.id === 'slide-1')!;
    const first = fileImportedSlides(repo, {
      fileName: 'plan-v2.pptx',
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'] }],
    });
    const afterFirst = first.slides.find((slide) => slide.id === 'slide-1')!;
    expect(afterFirst.versions).toHaveLength(before.versions.length + 1);

    const again = fileImportedSlides(first, {
      fileName: 'plan-v3.pptx',
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'] }],
    });
    const afterAgain = again.slides.find((slide) => slide.id === 'slide-1')!;
    expect(afterAgain.versions).toHaveLength(afterFirst.versions.length);
  });

  it('does not append a duplicate version when only deck metadata changed', () => {
    const repo = sampleRepository();
    const first = fileImportedSlides(repo, {
      fileName: 'themes-a.pptx',
      slides: [{ title: 'Standard Office theme', body: [] }],
    });
    const second = fileImportedSlides(first, {
      fileName: 'themes-b.pptx',
      slides: [{ title: 'Standard Office theme', body: [] }],
    });
    expect(second.slides).toHaveLength(first.slides.length);
    expect(second.slides.at(-1)?.versions).toHaveLength(1);
    expect(second.slides.at(-1)?.versions[0]?.sourceContext?.deckName).toBe('themes-a.pptx');
  });

  it('uses source XML content hashes and reuses an existing equivalent version', () => {
    const repo = sampleRepository();
    const first = fileImportedSlides(repo, {
      fileName: 'deck-a.pptx',
      slides: [
        {
          title: 'Standard Office theme',
          body: [],
          contentHash: 'hash-v1',
        },
      ],
    });
    const created = first.slides.at(-1)!;
    expect(created.versions[0]?.contentHash).toBe('hash-v1');
    const slideId = created.id;

    const changed = fileImportedSlides(first, {
      fileName: 'deck-b.pptx',
      slides: [
        {
          title: 'Standard Office theme',
          body: [],
          contentHash: 'hash-v2',
        },
      ],
    });
    const withSecond = changed.slides.find((slide) => slide.id === slideId)!;
    expect(withSecond.versions).toHaveLength(2);
    expect(withSecond.versions[1]?.contentHash).toBe('hash-v2');

    const sameAgain = fileImportedSlides(changed, {
      fileName: 'deck-c.pptx',
      slides: [
        {
          title: 'Standard Office theme',
          body: [],
          contentHash: 'hash-v1',
        },
      ],
    });
    const reused = sameAgain.slides.find((slide) => slide.id === slideId)!;
    expect(reused.versions).toHaveLength(2);
    expect(reused.currentVersionNumber).toBe(1);
  });

  it('treats versions with different XML hashes but identical geometry as equivalent', () => {
    const repo = sampleRepository();
    const preview = {
      width: 1000,
      height: 500,
      background: '#fff',
      shapes: [
        {
          kind: 'text' as const,
          x: 10,
          y: 20,
          width: 400,
          height: 80,
          paragraphs: [{ runs: [{ text: 'Award stage' }] }],
        },
      ],
    };
    const first = fileImportedSlides(repo, {
      fileName: 'aptia_1.pptx',
      slides: [
        {
          title: 'Award stage',
          body: ['Stage 1'],
          preview,
          contentHash: 'xml-hash-a',
        },
      ],
    });
    const created = first.slides.at(-1)!;
    const slideId = created.id;

    const second = fileImportedSlides(first, {
      fileName: 'aptia_2.pptx',
      slides: [
        {
          title: 'Award stage',
          body: ['Stage 1'],
          preview,
          contentHash: 'xml-hash-b',
        },
      ],
    });
    const reused = second.slides.find((slide) => slide.id === slideId)!;
    expect(reused.versions).toHaveLength(1);
    expect(reused.versions[0]?.contentHash).toBe('xml-hash-a');
  });

  it('treats previews with split text runs and default style variants as equivalent', () => {
    const repo = sampleRepository();
    const baseShape = {
      kind: 'text' as const,
      x: 10,
      y: 20,
      width: 400,
      height: 80,
    };
    const first = fileImportedSlides(repo, {
      fileName: 'renamed-a.pptx',
      slides: [
        {
          title: 'Award stage',
          body: ['Stage 1'],
          contentHash: 'xml-hash-split',
          preview: {
            width: 1000,
            height: 500,
            background: '#FFFFFF',
            shapes: [
              {
                ...baseShape,
                paragraphs: [
                  {
                    align: 'left',
                    level: 0,
                    runs: [
                      { text: 'Award ', size: 20, bold: true, color: '#AABBCC' },
                      { text: 'stage', size: 20, bold: true, color: '#aabbcc' },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    const slideId = first.slides.at(-1)!.id;
    const second = fileImportedSlides(first, {
      fileName: 'renamed-b.pptx',
      slides: [
        {
          title: 'Award stage',
          body: ['Stage 1'],
          contentHash: 'xml-hash-merged',
          preview: {
            width: 1000,
            height: 500,
            background: '#ffffff',
            shapes: [
              {
                ...baseShape,
                paragraphs: [
                  {
                    runs: [
                      { text: 'Award stage', size: 20, bold: true, color: '#aabbcc' },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    expect(second.slides.find((slide) => slide.id === slideId)!.versions).toHaveLength(1);

    const visuallyChanged = fileImportedSlides(first, {
      fileName: 'renamed-c.pptx',
      slides: [
        {
          title: 'Award stage',
          body: ['Stage 1'],
          contentHash: 'xml-hash-color',
          preview: {
            width: 1000,
            height: 500,
            background: '#ffffff',
            shapes: [
              {
                ...baseShape,
                paragraphs: [
                  {
                    runs: [
                      { text: 'Award stage', size: 20, bold: true, color: '#ff0000' },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    expect(
      visuallyChanged.slides.find((slide) => slide.id === slideId)!.versions,
    ).toHaveLength(2);
  });

  it('never matches an empty title', () => {
    const repo = sampleRepository();
    const index = findMatchingSlide(repo.slides, { title: '   ', body: ['Alpha', 'Beta'] });
    expect(index).toBe(-1);
  });

  it('documents deterministic thresholds', () => {
    expect(MIN_BODY_SIMILARITY).toBe(0.5);
    expect(AMBIGUITY_MARGIN).toBe(0.15);
  });
});

describe('fileImportedSlides', () => {
  it('files new slides at the end and leaves them untagged', () => {
    const repo = sampleRepository();
    const before = repo.slides.length;
    const next = fileImportedSlides(repo, request());
    expect(next.slides).toHaveLength(before + 2);
    const created = next.slides.slice(before);
    expect(created.map((s) => s.versions[0]?.title)).toEqual(['New Topic', 'Second Topic']);
    for (const slide of created) expect(slide.tagIds).toEqual([]);
  });

  it('appends new slides in presentation order', () => {
    const next = fileImportedSlides(sampleRepository(), request());
    expect(next.slides.at(-2)?.versions[0]?.title).toBe('New Topic');
    expect(next.slides.at(-1)?.versions[0]?.title).toBe('Second Topic');
  });

  it('keeps pool numbering contiguous after appending', () => {
    const next = fileImportedSlides(sampleRepository(), request());
    expect(next.slides.map((s) => s.number)).toEqual(next.slides.map((_, i) => i + 1));
  });

  it('adds a version instead of a slide when title and body match', () => {
    const repo = sampleRepository();
    const before = repo.slides.length;
    const next = fileImportedSlides(
      repo,
      request({ slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'] }] }),
    );

    expect(next.slides).toHaveLength(before);
    const plan = next.slides.find((s) => s.versions.at(-1)?.title === 'Plan');
    expect(plan?.versions.at(-1)?.body).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(plan?.versions.length).toBe(3);
    expect(plan?.versions.at(-1)?.version).toBe(3);
  });

  it('keeps existing tags untouched when versioning', () => {
    const repo = sampleRepository();
    const multi = repo.slides.find((s) => s.versions.at(-1)?.title === 'Plan')!;
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Revised'] }],
      fileName: 'revision.pptx',
    });
    const after = next.slides.find((s) => s.id === multi.id)!;
    expect(after.tagIds).toEqual(['planning', 'delivery']);
  });

  it('files a dissimilar same-title slide as a new slide', () => {
    const repo = sampleRepository();
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Plan', body: ['Updated'] }],
      fileName: 'revision.pptx',
    });
    expect(next.slides).toHaveLength(repo.slides.length + 1);
  });

  it('keeps ambiguous same-title slides as new slides', () => {
    const repo = sampleRepository();
    const plan = repo.slides[0]!;
    repo.slides.push({ ...plan, id: 'slide-dup', number: 6 });
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'] }],
      fileName: 'ambiguous.pptx',
    });
    expect(next.slides).toHaveLength(repo.slides.length + 1);
  });

  it('points new versions at the source slide index in the deck', () => {
    const next = fileImportedSlides(sampleRepository(), {
      slides: [],
      fileName: 'extra.pptx',
      deckId: 'deck-1',
    });
    expect(next.slides).toHaveLength(sampleRepository().slides.length);

    const added = fileImportedSlides(sampleRepository(), {
      slides: [
        { title: 'First', body: ['one'] },
        { title: 'Second', body: ['two'] },
      ],
      fileName: 'extra.pptx',
      deckId: 'deck-9',
    });
    expect(added.slides.at(-2)?.versions[0]?.source).toEqual({ deckId: 'deck-9', index: 0 });
    expect(added.slides.at(-1)?.versions[0]?.source).toEqual({ deckId: 'deck-9', index: 1 });
  });

  it('never mutates the input pool', () => {
    const repo = sampleRepository();
    const snapshot = JSON.stringify(repo);
    fileImportedSlides(repo, request());
    expect(JSON.stringify(repo)).toBe(snapshot);
  });

  it('advances the library timestamp', () => {
    const repo = sampleRepository();
    const next = fileImportedSlides(repo, request());
    expect(next.updatedAt).not.toBe(repo.updatedAt);
    expect(next.id).toBe(repo.id);
  });

  it('gives filed slides unique ids', () => {
    const once = fileImportedSlides(sampleRepository(), request());
    const twice = fileImportedSlides(once, request());
    const ids = twice.slides.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('fileImportedBatch', () => {
  it('counts files, added slides and appended versions across a batch', () => {
    const repo = sampleRepository();
    const result = fileImportedBatch(repo, [
      {
        fileName: 'one.pptx',
        slides: [
          { title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'] },
          { title: 'Brand new', body: ['New body'] },
        ],
      },
      {
        fileName: 'two.pptx',
        slides: [{ title: 'Second new', body: ['Another body'] }],
      },
    ]);

    expect(result.summary).toEqual({
      filesImported: 2,
      slidesAdded: 2,
      versionsAppended: 1,
    });
    expect(result.repository.slides).toHaveLength(repo.slides.length + 2);
    expect(result.repository.slides.slice(-2).map((s) => s.versions[0]?.title)).toEqual([
      'Brand new',
      'Second new',
    ]);
  });

  it('returns zero counts for an empty batch without changing the pool', () => {
    const repo = sampleRepository();
    const result = fileImportedBatch(repo, []);
    expect(result.summary).toEqual({
      filesImported: 0,
      slidesAdded: 0,
      versionsAppended: 0,
    });
    expect(result.repository).toBe(repo);
  });

  it('imports only included slide indexes while preserving original deck context', () => {
    const repo = sampleRepository();
    const result = fileImportedBatch(repo, [
      {
        fileName: 'subset.pptx',
        slides: [
          { title: 'Skipped one', body: ['Skip'] },
          { title: 'Kept two', body: ['Keep'] },
          { title: 'Kept three', body: ['Keep too'] },
        ],
        includedSlideIndexes: [1, 2],
      },
    ]);
    expect(result.summary).toEqual({
      filesImported: 1,
      slidesAdded: 2,
      versionsAppended: 0,
    });
    const added = result.repository.slides.slice(-2);
    expect(added.map((slide) => slide.versions[0]?.title)).toEqual([
      'Kept two',
      'Kept three',
    ]);
    expect(added[0]?.versions[0]?.sourceContext?.index).toBe(1);
    expect(added[0]?.versions[0]?.sourceContext?.total).toBe(3);
    expect(result.repository.slides.some((slide) => slide.versions[0]?.title === 'Skipped one')).toBe(false);
  });

  it('keeps speaker notes on versions and treats changed notes as changed content', () => {
    const preview = {
      width: 1000,
      height: 500,
      background: '#ffffff',
      shapes: [],
    };
    const first = fileImportedSlides(sampleRepository(), {
      fileName: 'notes-a.pptx',
      slides: [
        {
          title: 'Notes deck',
          body: ['Point'],
          preview,
          contentHash: 'notes-hash-a',
          notes: ['Talk about the roadmap'],
        },
      ],
    });
    const created = first.slides.at(-1)!;
    expect(created.versions[0]?.notes).toEqual(['Talk about the roadmap']);

    const equivalent = fileImportedSlides(first, {
      fileName: 'notes-b.pptx',
      slides: [
        {
          title: 'Notes deck',
          body: ['Point'],
          preview,
          contentHash: 'notes-hash-b',
          notes: ['Talk about the roadmap'],
        },
      ],
    });
    expect(equivalent.slides.find((slide) => slide.id === created.id)!.versions).toHaveLength(1);

    const changed = fileImportedSlides(first, {
      fileName: 'notes-c.pptx',
      slides: [
        {
          title: 'Notes deck',
          body: ['Point'],
          preview,
          contentHash: 'notes-hash-c',
          notes: ['Talk about the roadmap', 'New closing cue'],
        },
      ],
    });
    const versions = changed.slides.find((slide) => slide.id === created.id)!.versions;
    expect(versions).toHaveLength(2);
    expect(versions[1]?.notes).toEqual([
      'Talk about the roadmap',
      'New closing cue',
    ]);
  });
});

describe('applyImportBatch', () => {
  it('applies without appending snapshots and restores the exact previous collection for Undo', () => {
    const library = sampleRepository();
    const collection = { libraries: [library], activeId: library.id };
    const before = JSON.stringify(collection);
    const applied = applyImportBatch(collection, [request()]);

    expect(applied.previous).toBe(collection);
    expect(applied.summary).toEqual({
      filesImported: 1,
      slidesAdded: 2,
      versionsAppended: 0,
    });
    const after = applied.collection.libraries[0]!;
    expect(after.snapshots).toEqual([]);
    expect(after.slides).toHaveLength(library.slides.length + 2);

    // Undo restores the captured value exactly, including before snapshots.
    expect(JSON.stringify(applied.previous)).toBe(before);
  });

  it('keeps changelog activity history revertible while snapshots stay empty', () => {
    const library = sampleRepository();
    const collection = { libraries: [library], activeId: library.id };
    const applied = applyImportBatch(collection, [request()]);
    const after = applied.collection.libraries[0]!;
    const withActivity = recordLibraryAction(
      library,
      after,
      'Import: extra.pptx',
      'import',
      new Date('2026-06-01T10:00:00Z'),
    );

    expect(withActivity.snapshots).toEqual([]);
    expect(withActivity.activity?.at(-1)).toMatchObject({
      kind: 'import',
      message: 'Import: extra.pptx',
    });
    expect(withActivity.historyBase?.slides).toHaveLength(library.slides.length);

    const reverted = revertLibraryHistory(
      withActivity,
      new Date('2026-06-01T10:01:00Z'),
    );
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.slides).toHaveLength(library.slides.length);
    expect(reverted.repository.snapshots).toEqual([]);
    const forwarded = forwardLibraryHistory(
      reverted.repository,
      new Date('2026-06-01T10:02:00Z'),
    );
    expect(forwarded.changed).toBe(true);
    expect(forwarded.repository.slides).toHaveLength(library.slides.length + 2);
    expect(forwarded.repository.snapshots).toEqual([]);
  });

  it('leaves unchanged matches untouched when skipUnchanged is enabled', () => {
    const imported = fileImportedSlides(sampleRepository(), {
      fileName: 'pointer-original.pptx',
      slides: [{ title: 'Pointer Test', body: ['Alpha', 'Beta'] }],
    });
    const created = imported.slides.at(-1)!;
    const version = created.versions[0]!;
    const library = {
      ...imported,
      slides: imported.slides.map((slide) =>
        slide.id === created.id
          ? {
              ...slide,
              versions: [
                version,
                { ...version, version: 2, updatedAt: '2026-02-01T00:00:00.000Z' },
              ],
            }
          : slide,
      ),
    };
    const collection = { libraries: [library], activeId: library.id };
    const plan: ImportRequest[] = [
      {
        fileName: 'pointer-again.pptx',
        slides: [{ title: 'Pointer Test', body: ['Alpha', 'Beta'] }],
      },
    ];

    const skipped = applyImportBatch(collection, plan, { skipUnchanged: true });
    const skippedPlan = skipped.collection.libraries[0]!.slides.find(
      (slide) => slide.id === created.id,
    )!;
    expect(skipped.summary.versionsAppended).toBe(0);
    expect(skippedPlan.currentVersionNumber).toBeUndefined();
    expect(skippedPlan.versions).toHaveLength(2);

    const applied = applyImportBatch(collection, plan);
    const appliedPlan = applied.collection.libraries[0]!.slides.find(
      (slide) => slide.id === created.id,
    )!;
    expect(appliedPlan.currentVersionNumber).toBe(1);
    expect(appliedPlan.versions).toHaveLength(2);
  });
});

describe('previewImportBatch', () => {
  it('classifies new, changed and unchanged slides without mutating the library', () => {
    const preview = {
      width: 1000,
      height: 500,
      background: '#ffffff',
      shapes: [],
    };
    const changedPreview = { ...preview, background: '#f0f0f0' };
    const base = fileImportedSlides(sampleRepository(), {
      fileName: 'base.pptx',
      slides: [
        {
          title: 'Quarterly Roadmap',
          body: ['Same body'],
          preview,
          contentHash: 'hash-same',
        },
        {
          title: 'Town Hall Notes',
          body: ['Original body'],
          preview,
          contentHash: 'hash-old',
        },
      ],
    });
    const collection = { libraries: [base], activeId: base.id };
    const before = JSON.stringify(collection);
    const review = previewImportBatch(collection, [
      {
        fileName: 'next.pptx',
        slides: [
          {
            title: 'Quarterly Roadmap',
            body: ['Same body'],
            preview,
            contentHash: 'hash-same',
          },
          {
            title: 'Town Hall Notes',
            body: ['Original body'],
            preview: changedPreview,
            contentHash: 'hash-new',
            section: 'Executive Summary',
          },
          {
            title: 'Fresh Topic',
            body: ['New body'],
            preview,
            section: 'Executive Summary',
          },
        ],
      },
    ]);

    expect(JSON.stringify(collection)).toBe(before);
    expect(review.counts).toEqual({
      total: 3,
      new: 1,
      changed: 1,
      unchanged: 1,
    });
    const file = review.files[0]!;
    expect(file.counts).toEqual({ new: 1, changed: 1, unchanged: 1 });
    expect(file.slides.map((slide) => slide.status)).toEqual([
      'unchanged',
      'changed',
      'new',
    ]);
    expect(file.slides[1]).toMatchObject({
      existingTitle: 'Town Hall Notes',
      existingVersionNumber: 1,
      nextVersionNumber: 2,
      existingPreview: preview,
      preview: changedPreview,
    });
    expect(file.slides[0]?.existingVersionNumber).toBe(1);
    expect(file.tagsAdded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Executive Summary', created: true }),
      ]),
    );
    expect(review.tagsAdded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Executive Summary', created: true }),
      ]),
    );
  });
});
