import { describe, expect, it } from 'vitest';
import type {
  ImportedSlide,
  Slide,
  SlidePreview,
  SlideSourceContext,
} from '../../lib/types.ts';
import {
  BOILERPLATE_ROLES,
  DEFAULT_CLASSIFIER_SETTINGS,
  applyClassificationOverride,
  classifyContentType,
  classifyImportedSlide,
  classifyRole,
  isBoilerplateRole,
  normalizeClassifierSettings,
  setActiveClassifierSettings,
  resolvedContentType,
  resolvedContentTypeInfo,
  resolvedRole,
  resolvedRoleInfo,
  resolvedVisual,
  setClassificationOverrideInLibrary,
  setClassificationOverridesInLibrary,
} from '../../lib/classify.ts';
import {
  buildSourceContext,
  slideProvenance,
  sourceContextLabel,
  sourceContextTooltip,
} from '../../lib/source.ts';
import { fileImportedSlides } from '../../lib/import.ts';
import { filterSearchResults, searchSlides } from '../../lib/search.ts';
import { buildRepository } from '../../data/repository.ts';
import { sampleRepository } from '../fixtures/repository.ts';
import { hashSlides } from '../../lib/hash.ts';
import { normalizeLibraryCollection } from '../../lib/schema.ts';
import { resetDecks } from '../../lib/decks.ts';
import { buildWorkspaceZip, mergeWorkspace, readWorkspaceBundle } from '../../lib/workspace.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function imported(
  title: string,
  body: string[] = [],
  extra: Partial<ImportedSlide> = {},
): ImportedSlide {
  return { title, body, ...extra };
}

function previewWithShape(
  shape:
    | { kind: 'image'; x: number; y: number; width: number; height: number; src: string }
    | {
        kind: 'table';
        x: number;
        y: number;
        width: number;
        height: number;
        columnWidths: number[];
        rowHeights: number[];
        rows: string[][];
      },
): SlidePreview {
  return {
    width: 1000,
    height: 500,
    background: '#ffffff',
    shapes: [shape],
  };
}

function slideWith(importedSlide: ImportedSlide, index = 1, total = 5): Slide {
  const classified = classifyImportedSlide(importedSlide, { index, total, fileName: 'deck.pptx' });
  return {
    id: 'slide-1',
    number: 1,
    tagIds: [],
    visual: classified.visual,
    versions: [
      {
        version: 1,
        updatedAt: NOW,
        title: importedSlide.title,
        body: [...importedSlide.body],
        classification: classified.version,
      },
    ],
  };
}

describe('role classification', () => {
  it('recognizes representative title, agenda, divider, closing, legal, team and content slides', () => {
    const cases: {
      name: string;
      slide: ImportedSlide;
      index: number;
      total: number;
      expected: ReturnType<typeof classifyRole>['value'];
    }[] = [
      {
        name: 'cover title',
        slide: imported('Project Plan', ['Q3 delivery'], {
          cues: { layoutType: 'title', layoutName: 'Title Slide', titleFontSize: 3600 },
        }),
        index: 0,
        total: 6,
        expected: 'title',
      },
      {
        name: 'agenda',
        slide: imported('Agenda', ['1. Context', '2. Roadmap', '3. Risks']),
        index: 1,
        total: 6,
        expected: 'agenda',
      },
      {
        name: 'section divider',
        slide: imported('Delivery', []),
        index: 2,
        total: 6,
        expected: 'divider',
      },
      {
        name: 'closing',
        slide: imported('Thank you', ['Questions? hello@example.com']),
        index: 5,
        total: 6,
        expected: 'closing',
      },
      {
        name: 'legal',
        slide: imported('Disclaimer', ['Confidential. All rights reserved.']),
        index: 4,
        total: 6,
        expected: 'legal',
      },
      {
        name: 'team',
        slide: imported('Our team', ['Jane Doe — CEO', 'John Roe — CTO']),
        index: 3,
        total: 6,
        expected: 'team',
      },
      {
        name: 'content',
        slide: imported('Current state', ['We shipped the first release to three markets.']),
        index: 3,
        total: 6,
        expected: 'content',
      },
    ];

    for (const testCase of cases) {
      const role = classifyRole(testCase.slide, {
        index: testCase.index,
        total: testCase.total,
      });
      expect(role.value, testCase.name).toBe(testCase.expected);
      expect(role.confidence).toBeGreaterThan(0);
      expect(role.confidence).toBeLessThanOrEqual(1);
      expect(role.signals.length).toBeGreaterThan(0);
    }
  });

  it('uses multiple independent signals for boilerplate roles', () => {
    const title = classifyRole(imported('Welcome', ['Annual review'], {}), {
      index: 0,
      total: 6,
    });
    expect(title.signals.map((signal) => signal.id)).toEqual(
      expect.arrayContaining(['position:first', 'body:short-cover']),
    );

    const legal = classifyRole(
      imported('Important notice', ['Confidential — for internal use only'], {
        cues: { layoutName: 'Legal fine print' },
      }),
      { index: 4, total: 6 },
    );
    expect(legal.signals.length).toBeGreaterThanOrEqual(2);
  });

  it('is deterministic for identical input', () => {
    const slide = imported('Agenda', ['1. One', '2. Two', '3. Three']);
    const first = classifyRole(slide, { index: 1, total: 4 });
    const second = classifyRole(slide, { index: 1, total: 4 });
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('keeps team slides out of boilerplate and documents the hide list', () => {
    expect(BOILERPLATE_ROLES).toEqual(['title', 'agenda', 'divider', 'closing', 'legal']);
    expect(isBoilerplateRole('team')).toBe(false);
    expect(isBoilerplateRole('title')).toBe(true);
    expect(isBoilerplateRole('legal')).toBe(true);
  });

  it('normalizes and applies configurable boilerplate roles', () => {
    expect(normalizeClassifierSettings(undefined)).toEqual(DEFAULT_CLASSIFIER_SETTINGS);
    expect(
      normalizeClassifierSettings({ boilerplateRoles: ['team', 'nope', 'team', 'title'] }),
    ).toEqual({ boilerplateRoles: ['title', 'team'] });
    try {
      setActiveClassifierSettings({ boilerplateRoles: ['team'] });
      expect(isBoilerplateRole('team')).toBe(true);
      expect(isBoilerplateRole('title')).toBe(false);
    } finally {
      setActiveClassifierSettings(DEFAULT_CLASSIFIER_SETTINGS);
    }
    expect(isBoilerplateRole('title')).toBe(true);
    expect(isBoilerplateRole('team')).toBe(false);
  });
});

describe('slide provenance deck counting', () => {
  it('counts a re-uploaded deck with the same filename as one deck', () => {
    const slide: Slide = {
      id: 's',
      number: 1,
      tagIds: [],
      visual: 'text',
      versions: [
        {
          version: 1,
          updatedAt: NOW,
          title: 'Questions',
          body: [],
          source: { deckId: 'deck-1', index: 8 },
          sourceContext: { deckName: 'aptia.pptx', index: 8, total: 9 },
        },
        {
          version: 2,
          updatedAt: NOW,
          title: 'Questions',
          body: ['Updated'],
          source: { deckId: 'deck-2', index: 8 },
          sourceContext: { deckName: 'aptia.pptx', index: 8, total: 9 },
        },
      ],
    };
    expect(slideProvenance(slide)).toEqual({
      versions: 2,
      decks: 1,
      deckNames: ['aptia.pptx'],
      deckVersions: [{ name: 'aptia.pptx', versions: 2 }],
    });
  });
});

describe('content type classification', () => {
  it('classifies charts and doughnut charts', () => {
    const bar = classifyContentType(
      imported('Metrics', ['Revenue grew'], { cues: { hasChart: true, chartTypes: ['barChart'] } }),
    );
    expect(bar.value).toBe('chart');
    expect(bar.signals.some((signal) => signal.id === 'ooxml:chart')).toBe(true);

    const donut = classifyImportedSlide(
      imported('Share', ['By channel'], {
        cues: { hasChart: true, chartTypes: ['doughnutChart'] },
      }),
      { index: 1, total: 3 },
    );
    expect(donut.contentType.value).toBe('chart');
    expect(donut.visual).toBe('donut');
  });

  it('classifies tables from OOXML cues and geometry area', () => {
    expect(
      classifyContentType(imported('Plan', ['A', 'B'], { cues: { hasTable: true } })).value,
    ).toBe('table');
    const fromGeometry = classifyContentType(
      imported('Comparison', ['Rows'], {
        preview: previewWithShape({
          kind: 'table',
          x: 0,
          y: 0,
          width: 900,
          height: 400,
          columnWidths: [450, 450],
          rowHeights: [200, 200],
          rows: [['A', 'B'], ['C', 'D']],
        }),
      }),
    );
    expect(fromGeometry.value).toBe('table');
  });

  it('classifies images by area ratio and treats small logos as weak evidence', () => {
    const image = classifyContentType(
      imported('Photo', ['Caption'], {
        cues: { hasPicture: true },
        preview: previewWithShape({
          kind: 'image',
          x: 0,
          y: 0,
          width: 1000,
          height: 500,
          src: 'data:image/png;base64,AAAA',
        }),
      }),
    );
    expect(image.value).toBe('image');
    expect(image.signals.some((signal) => signal.id === 'geometry:image-dominant')).toBe(true);

    const logo = classifyContentType(
      imported('Quarterly review', ['We made progress across the portfolio.'], {
        cues: { hasPicture: true },
        preview: previewWithShape({
          kind: 'image',
          x: 900,
          y: 10,
          width: 50,
          height: 50,
          src: 'data:image/png;base64,AAAA',
        }),
      }),
    );
    expect(logo.value).toBe('text');
  });

  it('classifies number-heavy KPI slides and quoted slide text', () => {
    const kpi = classifyContentType(
      imported('Key metrics', ['Revenue $12.4M', 'Growth 18%', 'NPS 72']),
    );
    expect(kpi.value).toBe('kpi');
    expect(kpi.signals.some((signal) => signal.id === 'text:numeric-lines')).toBe(true);

    const quote = classifyContentType(
      imported('Customer voice', ['“Focus on the customer and the rest follows.”']),
    );
    expect(quote.value).toBe('quote');
    expect(quote.signals.some((signal) => signal.id === 'text:quoted-single-paragraph')).toBe(
      true,
    );
  });

  it('falls back to text and is deterministic', () => {
    const slide = imported('Overview', ['We will review the plan and next steps.']);
    const first = classifyContentType(slide);
    expect(first.value).toBe('text');
    expect(first).toEqual(classifyContentType(slide));
  });
});

describe('overrides and resolution', () => {
  it('prefers manual overrides and resets cleanly to auto', () => {
    const slide = slideWith(
      imported('Metrics', ['Revenue $12.4M', 'Growth 18%', 'NPS 72']),
      1,
      4,
    );
    expect(resolvedRoleInfo(slide).source).toBe('auto');
    expect(resolvedContentType(slide)).toBe('kpi');

    const overridden = applyClassificationOverride(slide, {
      role: 'legal',
      contentType: 'chart',
    });
    expect(resolvedRole(overridden)).toBe('legal');
    expect(resolvedRoleInfo(overridden)).toMatchObject({
      value: 'legal',
      source: 'manual',
    });
    expect(resolvedContentTypeInfo(overridden)).toMatchObject({
      value: 'chart',
      source: 'manual',
    });
    expect(resolvedVisual(overridden)).toBe('chart');

    const reset = applyClassificationOverride(overridden, {
      role: null,
      contentType: null,
    });
    expect(reset.classificationOverrides).toBeUndefined();
    expect(resolvedRole(reset)).toBe(resolvedRole(slide));
    expect(resolvedContentType(reset)).toBe('kpi');
    expect(resolvedContentTypeInfo(reset).source).toBe('auto');
  });

  it('updates a library slide and ignores no-op updates', () => {
    const repo = sampleRepository();
    const slide = repo.slides[0]!;
    const next = setClassificationOverrideInLibrary(repo, slide.id, { role: 'team' }, new Date(NOW));
    expect(next).not.toBe(repo);
    expect(next.updatedAt).toBe(NOW);
    expect(next.slides[0]?.classificationOverrides).toEqual({ role: 'team' });

    const same = setClassificationOverrideInLibrary(next, slide.id, { role: 'team' }, new Date(NOW));
    expect(same).toBe(next);
    expect(setClassificationOverrideInLibrary(repo, 'missing', { role: 'team' })).toBe(repo);
  });

  it('falls back to legacy visual when no classification metadata exists', () => {
    const legacy = sampleRepository().slides[2]!;
    expect(legacy.visual).toBe('chart');
    expect(resolvedRoleInfo(legacy).source).toBe('fallback');
    expect(resolvedRole(legacy)).toBe('content');
    expect(resolvedContentType(legacy)).toBe('chart');
    expect(resolvedVisual(legacy)).toBe('chart');
  });

  it('preserves overrides across versioned re-imports and updates auto values only without overrides', () => {
    const repo = buildRepository(new Date(NOW));
    const first = fileImportedSlides(repo, {
      fileName: 'metrics-v1.pptx',
      slides: [
        { title: 'Overview', body: ['First release shipped.'] },
        { title: 'Scorecard', body: ['Revenue $1M', 'Growth 2%'] },
      ],
    });
    const scorecard = first.slides.find((slide) => slide.versions[0]?.title === 'Scorecard')!;
    expect(resolvedContentType(scorecard)).toBe('kpi');

    const overridden = setClassificationOverrideInLibrary(
      first,
      scorecard.id,
      { role: 'legal', contentType: 'quote' },
      new Date(NOW),
    );

    // Re-import a revised version whose automatic classification changes.
    const revised = fileImportedSlides(overridden, {
      fileName: 'metrics-v2.pptx',
      slides: [
        { title: 'Overview', body: ['First release shipped.', 'Second release started.'] },
        {
          title: 'Scorecard',
          body: ['Revenue $1M', 'Growth 2%', 'Churn 4%'],
        },
      ],
    });
    const updated = revised.slides.find((slide) => slide.id === scorecard.id)!;
    expect(updated.versions).toHaveLength(2);
    expect(updated.classificationOverrides).toEqual({ role: 'legal', contentType: 'quote' });
    expect(updated.versions[1]?.classification?.contentType.value).toBe('kpi');
    expect(resolvedRole(updated)).toBe('legal');
    expect(resolvedContentType(updated)).toBe('quote');
    expect(resolvedContentTypeInfo(updated).source).toBe('manual');

    // A slide without overrides follows the new version's classification.
    const overview = revised.slides.find((slide) => slide.versions[0]?.title === 'Overview')!;
    expect(overview.versions).toHaveLength(2);
    expect(overview.classificationOverrides).toBeUndefined();
  });

  it('updates resolved auto values when a new version changes classification', () => {
    const repo = buildRepository(new Date(NOW));
    const first = fileImportedSlides(repo, {
      fileName: 'trend-v1.pptx',
      slides: [{ title: 'Trend', body: ['Overview of the trend'] }],
    });
    const slideId = first.slides[0]!.id;
    expect(resolvedContentType(first.slides[0]!)).toBe('text');

    const revised = fileImportedSlides(first, {
      fileName: 'trend-v2.pptx',
      slides: [
        {
          title: 'Trend',
          body: ['Overview of the trend'],
          cues: { hasChart: true, chartTypes: ['barChart'] },
        },
      ],
    });
    const updated = revised.slides.find((slide) => slide.id === slideId)!;
    expect(updated.versions).toHaveLength(2);
    expect(updated.versions[1]?.classification?.contentType.value).toBe('chart');
    expect(resolvedContentType(updated)).toBe('chart');
    expect(resolvedContentTypeInfo(updated).source).toBe('auto');
  });
});

describe('source context', () => {
  it('extracts deck name, section, slide index and neighbour titles on import', () => {
    const repo = fileImportedSlides(buildRepository(new Date(NOW)), {
      fileName: 'quarterly-review.pptx',
      slides: [
        { title: 'Cover', body: [], section: 'Intro' },
        { title: 'Context', body: ['one'], section: 'Body' },
        { title: 'Risks', body: ['two'], section: 'Body' },
      ],
    });
    const [cover, context, risks] = repo.slides;
    expect(cover?.versions[0]?.sourceContext).toEqual({
      deckName: 'quarterly-review.pptx',
      section: 'Intro',
      index: 0,
      total: 3,
      next: { index: 1, title: 'Context' },
    });
    expect(context?.versions[0]?.sourceContext).toEqual({
      deckName: 'quarterly-review.pptx',
      section: 'Body',
      index: 1,
      total: 3,
      previous: { index: 0, title: 'Cover' },
      next: { index: 2, title: 'Risks' },
    });
    expect(risks?.versions[0]?.sourceContext).toMatchObject({
      index: 2,
      total: 3,
      previous: { index: 1, title: 'Context' },
    });
    expect(risks?.versions[0]?.sourceContext?.next).toBeUndefined();

    const ctx = context!.versions[0]!.sourceContext!;
    expect(sourceContextLabel(ctx)).toBe('quarterly-review.pptx · Body · Slide 2 of 3');
    expect(sourceContextTooltip(ctx)).toContain('Previous slide 1: Cover');
    expect(sourceContextTooltip(ctx)).toContain('Next slide 3: Risks');
  });

  it('uses cue slide positions when provided and tolerates missing names', () => {
    const ctx = buildSourceContext(
      [
        { title: 'A', cues: { slideIndex: 3, slideCount: 10 } },
        { title: 'B', cues: { slideIndex: 4, slideCount: 10 } },
      ],
      0,
      '',
    );
    expect(ctx).toEqual({
      index: 3,
      total: 10,
      next: { index: 4, title: 'B' },
    });
  });
});

describe('search result filters', () => {
  it('composes content type, hide-boilerplate, deck and section filters with ranked search', () => {
    const repo = fileImportedSlides(buildRepository(new Date(NOW)), {
      fileName: 'metrics.pptx',
      slides: [
        { title: 'Cover', body: ['Revenue overview'], section: 'Opening' },
        {
          title: 'Scorecard',
          body: ['Revenue $12.4M', 'Growth 18%'],
          section: 'Results',
        },
      ],
    });
    const results = searchSlides(repo, 'revenue');
    expect(results).toHaveLength(2);
    const scorecardId = repo.slides[1]!.id;
    const coverId = repo.slides[0]!.id;

    expect(
      filterSearchResults(results, { contentType: 'kpi' }).map((r) => r.slide.id),
    ).toEqual([scorecardId]);
    expect(
      filterSearchResults(results, { hideBoilerplate: true }).map((r) => r.slide.id),
    ).toEqual([scorecardId]);
    expect(
      filterSearchResults(results, { deckName: 'metrics.pptx', section: 'Results' }).map(
        (r) => r.slide.id,
      ),
    ).toEqual([scorecardId]);
    expect(filterSearchResults(results, { section: 'Opening' }).map((r) => r.slide.id)).toEqual([
      coverId,
    ]);
    expect(filterSearchResults(results, { deckName: 'other.pptx' })).toEqual([]);
  });
});

describe('persistence, hash and workspace round-trips', () => {
  it('round-trips classification, context and overrides through workspaces', async () => {
    resetDecks();
    const repo = buildRepository(new Date(NOW));
    const importedRepo = fileImportedSlides(repo, {
      fileName: 'deck.pptx',
      slides: [
        { title: 'Cover', body: [], section: 'Opening' },
        { title: 'Metrics', body: ['Revenue $12.4M', 'Growth 18%'], section: 'Results' },
      ],
    });
    const withOverride = setClassificationOverrideInLibrary(
      importedRepo,
      importedRepo.slides[1]!.id,
      { role: 'team', contentType: 'quote' },
      new Date(NOW),
    );
    const collection = { libraries: [withOverride], activeId: withOverride.id };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const readLibrary = contents.collection.libraries[0]!;

    expect(readLibrary.slides[0]?.versions[0]?.classification?.role.value).toBe('title');
    expect(readLibrary.slides[0]?.versions[0]?.sourceContext).toMatchObject({
      deckName: 'deck.pptx',
      section: 'Opening',
      index: 0,
      total: 2,
    });
    expect(readLibrary.slides[1]?.classificationOverrides).toEqual({
      role: 'team',
      contentType: 'quote',
    });
    expect(readLibrary.slides[1]?.versions[0]?.sourceContext).toMatchObject({
      section: 'Results',
      previous: { index: 0, title: 'Cover' },
    });

    const merged = mergeWorkspace(collection, contents);
    const mergedLibrary = merged.collection.libraries[1]!;
    const mergedSlide = mergedLibrary.slides[1]!;
    expect(mergedSlide.classificationOverrides).toEqual({ role: 'team', contentType: 'quote' });
    expect(mergedSlide.versions[0]?.classification?.contentType.value).toBe('kpi');
    expect(mergedSlide.versions[0]?.sourceContext?.deckName).toBe('deck.pptx');
  });

  it('keeps source context when the source deck bytes are missing', async () => {
    resetDecks();
    const repo = buildRepository(new Date(NOW));
    repo.slides = [
      {
        id: 'ghost',
        number: 1,
        tagIds: [],
        visual: 'text',
        versions: [
          {
            version: 1,
            updatedAt: NOW,
            title: 'Ghost',
            body: ['one'],
            source: { deckId: 'deck-missing', index: 2 },
            sourceContext: {
              deckName: 'missing.pptx',
              section: 'Appendix',
              index: 2,
              total: 5,
            },
          },
        ],
      },
    ];
    const collection = { libraries: [repo], activeId: repo.id };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const version = contents.collection.libraries[0]?.slides[0]?.versions[0];
    expect(version?.source).toBeUndefined();
    expect(version?.sourceContext).toEqual({
      deckName: 'missing.pptx',
      section: 'Appendix',
      index: 2,
      total: 5,
    });
  });

  it('normalizes malformed classification metadata without discarding legacy slides', () => {
    const repo = buildRepository(new Date(NOW));
    const malformed = {
      ...repo,
      slides: [
        {
          id: 's1',
          number: 1,
          tagIds: [],
          visual: 'text',
          classificationOverrides: { role: 'bogus', contentType: 'chart' },
          versions: [
            {
              version: 1,
              updatedAt: NOW,
              title: 'One',
              body: ['body'],
              classification: {
                role: { value: 'nope', confidence: 0.9, signals: [] },
                contentType: { value: 'text', confidence: 0.5, signals: [] },
              },
              sourceContext: {
                deckName: '  deck.pptx  ',
                section: '  ',
                index: -1,
                total: 3,
                previous: { index: 0, title: 'Cover' },
                next: { index: 'bad', title: 'Next' },
              },
            },
          ],
        },
        {
          id: 'legacy',
          number: 2,
          tagIds: [],
          visual: 'chart',
          versions: [
            { version: 1, updatedAt: NOW, title: 'Legacy', body: ['two'] },
          ],
        },
      ],
    };
    const normalized = normalizeLibraryCollection({
      libraries: [malformed],
      activeId: repo.id,
    } as never);
    const [s1, legacy] = normalized.libraries[0]!.slides;
    expect(s1?.classificationOverrides).toEqual({ contentType: 'chart' });
    expect(s1?.versions[0]?.classification).toBeUndefined();
    expect(s1?.versions[0]?.sourceContext).toEqual({
      deckName: 'deck.pptx',
      total: 3,
      previous: { index: 0, title: 'Cover' },
    });
    expect(legacy?.classificationOverrides).toBeUndefined();
    expect(legacy?.versions[0]?.classification).toBeUndefined();
    expect(legacy?.versions[0]?.sourceContext).toBeUndefined();
  });

  it('applies a bulk classification override update to selected slides only', () => {
    const repo = sampleRepository();
    const changed = setClassificationOverridesInLibrary(
      repo,
      ['slide-1', 'slide-3', 'missing'],
      { role: 'content', contentType: 'chart' },
      new Date(NOW),
    );
    expect(changed.slides.find((slide) => slide.id === 'slide-1')?.classificationOverrides).toEqual({
      role: 'content',
      contentType: 'chart',
    });
    expect(changed.slides.find((slide) => slide.id === 'slide-3')?.classificationOverrides).toEqual({
      role: 'content',
      contentType: 'chart',
    });
    expect(changed.slides.find((slide) => slide.id === 'slide-2')?.classificationOverrides).toBeUndefined();
    expect(
      setClassificationOverridesInLibrary(changed, ['slide-1', 'slide-3'], {
        role: 'content',
        contentType: 'chart',
      }),
    ).toBe(changed);
    const clearedRole = setClassificationOverridesInLibrary(changed, ['slide-1'], {
      role: null,
    });
    expect(clearedRole.slides.find((slide) => slide.id === 'slide-1')?.classificationOverrides).toEqual({
      contentType: 'chart',
    });
  });

  it('includes classification, context and overrides in the slide hash', () => {
    const baseSlide = slideWith(
      imported('Metrics', ['Revenue $12.4M', 'Growth 18%']),
      1,
      3,
    );
    const base = [baseSlide];
    const withOverride = [
      applyClassificationOverride(baseSlide, { contentType: 'chart' }),
    ];
    const changedContext: Slide[] = base.map((slide) => ({
      ...slide,
      versions: slide.versions.map((version) => ({
        ...version,
        sourceContext: { deckName: 'other.pptx', section: 'Other' } satisfies SlideSourceContext,
      })),
    }));
    const changedConfidence: Slide[] = base.map((slide) => ({
      ...slide,
      versions: slide.versions.map((version) => ({
        ...version,
        classification: version.classification
          ? {
              role: {
                ...version.classification.role,
                confidence: Math.max(0.01, version.classification.role.confidence - 0.1),
              },
              contentType: version.classification.contentType,
            }
          : undefined,
      })),
    }));

    expect(hashSlides(withOverride)).not.toBe(hashSlides(base));
    expect(hashSlides(changedContext)).not.toBe(hashSlides(base));
    expect(hashSlides(changedConfidence)).not.toBe(hashSlides(base));
    expect(hashSlides(base)).toBe(hashSlides([{ ...baseSlide }]));
  });
});
