import { describe, expect, it } from 'vitest';
import type { Slide, SlideRepository, Tag } from '../../lib/types.ts';
import {
  AUTO_APPLY_THRESHOLD,
  DEFAULT_AUTO_TAG_SETTINGS,
  DEFAULT_IGNORED_SECTION_NAMES,
  DIVIDER_TAG_SCORE,
  SIMILARITY_AUTO_THRESHOLD,
  SIMILARITY_MARGIN,
  SUGGESTION_THRESHOLD,
  computeAutoTags,
  dividerTitlesForDeck,
  ensureSectionTag,
  findTagByName,
  isIgnoredSectionName,
  isSectionDivider,
  normalizeAutoTagSettings,
  normalizeTagKey,
  prepareAutoTagSimilarityCorpus,
  setActiveAutoTagSettings,
  shouldAutoCreateSectionTag,
} from '../../lib/autotag.ts';
import {
  applyTagCandidates,
  dismissAutoTag,
  tagLinksOf,
  tagSuggestionsOf,
} from '../../lib/tags.ts';
import { applyImportBatch, fileImportedSlides } from '../../lib/import.ts';
import { activeLibrary } from '../../lib/libraries.ts';
import { buildRepository } from '../../data/repository.ts';

const NOW = '2026-01-01T00:00:00.000Z';

const TAGS: Tag[] = [
  { id: 'planning', title: 'Planning', aliases: ['roadmap'] },
  { id: 'metrics', title: 'Metrics', aliases: ['kpis'] },
  { id: 'risk', title: 'Risk' },
  { id: 'ops', title: 'Operations', aliases: ['runbook', 'standard operating procedure'] },
];

const DEFAULT_TEST_TAGS: readonly Tag[] = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  { id: 'delivery', title: 'Delivery' },
];

function testRepository(): SlideRepository {
  const repo = buildRepository(new Date(NOW));
  repo.tags.splice(0, repo.tags.length, ...DEFAULT_TEST_TAGS.map((tag) => ({ ...tag })));
  return repo;
}

function slide(
  id: string,
  number: number,
  title: string,
  body: string[],
  tagIds: string[] = [],
): Slide {
  return {
    id,
    number,
    tagIds,
    visual: 'text',
    versions: [{ version: 1, updatedAt: NOW, title, body }],
  };
}

describe('section tags', () => {
  it('normalizes names and matches existing titles and aliases', () => {
    expect(normalizeTagKey('Risks & Issues')).toBe('risk issu');
    expect(findTagByName(TAGS, '  RISKS ')?.id).toBe('risk');
    expect(findTagByName(TAGS, 'Runbook')?.id).toBe('ops');

    const existing = ensureSectionTag(TAGS, 'Risks');
    expect(existing.created).toBe(false);
    expect(existing.tag?.id).toBe('risk');
    expect(existing.tags).toHaveLength(TAGS.length);

    const aliasMatch = ensureSectionTag(TAGS, 'standard operating procedure');
    expect(aliasMatch.created).toBe(false);
    expect(aliasMatch.tag?.id).toBe('ops');
  });

  it('creates a deterministic tag preserving the display title', () => {
    const first = ensureSectionTag(TAGS, '  Executive   Summary ');
    expect(first.created).toBe(true);
    expect(first.tag).toEqual({ id: 'executive-summary', title: 'Executive Summary' });
    expect(first.tags).toHaveLength(TAGS.length + 1);
    expect(TAGS).toHaveLength(4);

    const second = ensureSectionTag(first.tags, 'Executive Summary');
    expect(second.created).toBe(false);
    expect(second.tag?.id).toBe('executive-summary');

    const collision = ensureSectionTag(
      [{ id: 'executive-summary', title: 'Other' }],
      'Executive Summary',
    );
    expect(collision.tag?.id).toBe('executive-summary-2');
    expect(ensureSectionTag(TAGS, '  ').tag).toBeUndefined();
  });

  it('recognizes generic or ignored section names to drop entirely', () => {
    for (const generic of [
      'Section 1',
      'section 12',
      'Slide 3',
      'Part 2',
      'Chapter 4',
      '2024',
      '1 2 3',
      '',
      '   ',
      'the and of',
    ]) {
      expect(isIgnoredSectionName(generic), generic).toBe(true);
    }
    for (const ignored of ['Untitled', 'Untitled Section', 'untitled   section', 'Default Section']) {
      expect(isIgnoredSectionName(ignored), ignored).toBe(true);
    }
    const custom = normalizeAutoTagSettings({
      ignoredSectionNames: ['Board Pack', '  Board   Pack  ', 'Appendix'],
    });
    expect(isIgnoredSectionName('board pack', custom)).toBe(true);
    expect(isIgnoredSectionName('Appendix', custom)).toBe(true);
    for (const meaningful of [
      'Executive Summary',
      'Risks & Issues',
      'Q3 Results',
      'Section 1 - Overview',
      'Operations',
    ]) {
      expect(isIgnoredSectionName(meaningful), meaningful).toBe(false);
    }
    expect(isIgnoredSectionName('Board Pack', DEFAULT_AUTO_TAG_SETTINGS)).toBe(false);
  });

  it('normalizes auto-tag settings and documents defaults', () => {
    expect(DEFAULT_IGNORED_SECTION_NAMES).toEqual([
      'Untitled',
      'Untitled Section',
      'Default Section',
    ]);
    expect(DEFAULT_AUTO_TAG_SETTINGS).toEqual({
      sectionAutoTag: true,
      ignoredSectionNames: ['Untitled', 'Untitled Section', 'Default Section'],
    });
    expect(normalizeAutoTagSettings(undefined)).toEqual(DEFAULT_AUTO_TAG_SETTINGS);
    expect(normalizeAutoTagSettings({})).toEqual(DEFAULT_AUTO_TAG_SETTINGS);
    expect(
      normalizeAutoTagSettings({
        sectionAutoTag: false,
        ignoredSectionNames: ['Untitled', '  Board   Pack ', 'untitled', 42],
      }),
    ).toEqual({ sectionAutoTag: false, ignoredSectionNames: ['Untitled', 'Board Pack'] });
    expect(
      normalizeAutoTagSettings({ sectionAutoTag: 'yes', ignoredSectionNames: [] }),
    ).toEqual({ sectionAutoTag: true, ignoredSectionNames: [] });
    expect(shouldAutoCreateSectionTag('Executive Summary')).toBe(true);
    expect(shouldAutoCreateSectionTag('Section 1')).toBe(false);
    expect(
      shouldAutoCreateSectionTag('Executive Summary', {
        sectionAutoTag: false,
        ignoredSectionNames: [],
      }),
    ).toBe(false);
  });
});

describe('divider detection and propagation', () => {
  it('recognizes only conservative body-less short titles after the cover', () => {
    expect(isSectionDivider({ title: 'Risk', body: [] }, 0)).toBe(false);
    expect(isSectionDivider({ title: 'Risk', body: [] }, 1)).toBe(true);
    expect(isSectionDivider({ title: 'Risk', body: ['subtitle'] }, 1)).toBe(false);
    expect(isSectionDivider({ title: 'Untitled slide', body: [] }, 1)).toBe(false);
    expect(
      isSectionDivider({ title: 'One two three four five six seven eight nine', body: [] }, 1),
    ).toBe(false);
  });

  it('propagates each divider to following slides until the next divider', () => {
    const deck = [
      { title: 'Cover', body: [] },
      { title: 'Risk', body: [] },
      { title: 'Mitigation', body: ['Plan'] },
      { title: 'Delivery', body: [] },
      { title: 'Rollout', body: ['Steps'] },
    ];
    expect(dividerTitlesForDeck(deck)).toEqual([
      undefined,
      undefined,
      'Risk',
      undefined,
      'Delivery',
    ]);
  });

  it('applies an existing tag from a divider and only suggests an unknown one', () => {
    const risk = computeAutoTags(
      { title: 'Mitigation', body: ['Plan'] },
      { tags: TAGS, slides: [], dividerTitle: 'Risk' },
    ).find((candidate) => candidate.signal === 'divider');
    expect(risk).toMatchObject({
      tagId: 'risk',
      signal: 'divider',
      score: DIVIDER_TAG_SCORE,
      decision: 'apply',
    });

    const unknown = computeAutoTags(
      { title: 'Appendix notes', body: ['Details'] },
      { tags: TAGS, slides: [], dividerTitle: 'Appendix' },
    ).find((candidate) => candidate.signal === 'divider');
    expect(unknown).toMatchObject({
      tagId: 'appendix',
      signal: 'divider',
      label: 'Appendix',
      decision: 'suggest',
    });
    expect(unknown?.score).toBeLessThan(AUTO_APPLY_THRESHOLD);
    expect(TAGS.some((tag) => tag.id === 'appendix')).toBe(false);
  });
});

describe('vocabulary matching', () => {
  it('auto-applies strong title and alias matches', () => {
    const title = computeAutoTags(
      { title: 'Quarterly Metrics Review', body: [] },
      { tags: TAGS, slides: [], index: 1 },
    );
    expect(title).toContainEqual(
      expect.objectContaining({
        tagId: 'metrics',
        signal: 'vocabulary',
        decision: 'apply',
      }),
    );

    const aliasTitle = computeAutoTags(
      { title: 'Runbook Check', body: [] },
      { tags: TAGS, slides: [], index: 1 },
    );
    expect(aliasTitle).toContainEqual(
      expect.objectContaining({ tagId: 'ops', signal: 'vocabulary', decision: 'apply' }),
    );

    const aliasPhrase = computeAutoTags(
      { title: 'Overview', body: ['Follow the standard operating procedure'] },
      { tags: TAGS, slides: [], index: 1 },
    );
    expect(aliasPhrase).toContainEqual(
      expect.objectContaining({ tagId: 'ops', signal: 'vocabulary', decision: 'apply' }),
    );
  });

  it('turns weak body mentions into suggestions, not applied tags', () => {
    const weak = computeAutoTags(
      { title: 'Overview', body: ['Check the runbook'] },
      { tags: TAGS, slides: [], index: 1 },
    );
    expect(weak).toContainEqual(
      expect.objectContaining({
        tagId: 'ops',
        signal: 'vocabulary',
        score: 0.45,
        decision: 'suggest',
      }),
    );
    expect(weak.every((candidate) => candidate.decision === 'suggest')).toBe(true);
  });

  it('caps cover-slide and filename matches as suggestions only', () => {
    const cover = computeAutoTags(
      { title: 'Metrics Review', body: [] },
      { tags: TAGS, slides: [], index: 0 },
    );
    expect(cover).toContainEqual(
      expect.objectContaining({
        tagId: 'metrics',
        signal: 'vocabulary',
        decision: 'suggest',
      }),
    );
    expect(cover.some((candidate) => candidate.decision === 'apply')).toBe(false);

    const filename = computeAutoTags(
      { title: 'Overview', body: [] },
      { tags: TAGS, slides: [], fileName: 'metrics-review.pptx', index: 1 },
    );
    expect(filename).toContainEqual(
      expect.objectContaining({
        tagId: 'metrics',
        signal: 'vocabulary',
        decision: 'suggest',
      }),
    );
    expect(filename.some((candidate) => candidate.decision === 'apply')).toBe(false);
  });

  it('ignores stopword-only and empty content', () => {
    expect(
      computeAutoTags(
        { title: 'The and of', body: ['a to in'] },
        { tags: TAGS, slides: [], index: 1 },
      ),
    ).toEqual([]);
    expect(
      computeAutoTags({ title: '', body: [] }, { tags: TAGS, slides: [] }),
    ).toEqual([]);
  });
});

describe('similarity matching', () => {
  const unrelatedTags: Tag[] = [
    { id: 'alpha', title: 'Alpha' },
    { id: 'beta', title: 'Beta' },
    { id: 'gamma', title: 'Gamma' },
  ];

  it('auto-applies a clearly dominant similar tag', () => {
    const corpus = [
      slide('s1', 1, 'Database backup procedure', ['Nightly snapshot restore check'], ['alpha']),
      slide('s2', 2, 'Office kitchen rota', ['Friday cleaning duties'], ['beta']),
    ];
    const candidates = computeAutoTags(
      { title: 'Database backup procedure', body: ['Nightly snapshot restore check', 'Owner review'] },
      { tags: unrelatedTags, slides: corpus, index: 1 },
    );
    expect(candidates).toContainEqual(
      expect.objectContaining({
        tagId: 'alpha',
        signal: 'similarity',
        decision: 'apply',
      }),
    );
    expect(candidates.some((candidate) => candidate.signal === 'similarity' && candidate.tagId === 'beta')).toBe(false);
  });

  it('requires a clear margin over the runner-up', () => {
    const corpus = [
      slide('s1', 1, 'Database backup procedure', ['Nightly snapshot restore check'], ['alpha']),
      slide('s2', 2, 'Database backup procedure', ['Nightly snapshot restore check'], ['beta']),
    ];
    const candidates = computeAutoTags(
      { title: 'Database backup procedure', body: ['Nightly snapshot restore check'] },
      { tags: unrelatedTags, slides: corpus, index: 1 },
    );
    const similarity = candidates.filter((candidate) => candidate.signal === 'similarity');
    expect(similarity).toHaveLength(1);
    expect(similarity[0]?.tagId).toBe('alpha');
    expect(similarity[0]?.decision).toBe('suggest');
    expect(similarity[0]!.score).toBeLessThan(AUTO_APPLY_THRESHOLD);
    expect(SIMILARITY_AUTO_THRESHOLD).toBeGreaterThanOrEqual(0.6);
    expect(SIMILARITY_MARGIN).toBeGreaterThan(0);
  });

  it('is deterministic and handles small or empty corpora', () => {
    const corpus = [
      slide('s1', 1, 'Database backup procedure', ['Nightly snapshot restore check'], ['alpha']),
      slide('s2', 2, 'Database backup procedure', ['Nightly snapshot restore check'], ['beta']),
    ];
    const content = {
      title: 'Database backup procedure',
      body: ['Nightly snapshot restore check'],
    };
    const first = computeAutoTags(content, { tags: unrelatedTags, slides: corpus });
    const second = computeAutoTags(content, { tags: unrelatedTags, slides: corpus });
    expect(second).toEqual(first);
    expect(
      computeAutoTags(content, { tags: unrelatedTags, slides: [] }).some(
        (candidate) => candidate.signal === 'similarity',
      ),
    ).toBe(false);
    expect(
      computeAutoTags(
        { title: '', body: [] },
        { tags: unrelatedTags, slides: corpus },
      ),
    ).toEqual([]);
    // Tags not present in the library vocabulary are ignored.
    expect(
      computeAutoTags(content, {
        tags: unrelatedTags,
        slides: [slide('s3', 1, 'Database backup procedure', ['Nightly snapshot restore check'], ['ghost'])],
      }).some((candidate) => candidate.signal === 'similarity'),
    ).toBe(false);
  });

  it('excludes the slide being re-tagged from its own similarity corpus', () => {
    const existing = slide(
      's1',
      1,
      'Database backup procedure',
      ['Nightly snapshot restore check'],
      ['alpha'],
    );
    expect(
      computeAutoTags(
        { title: 'Database backup procedure', body: ['Nightly snapshot restore check'] },
        { tags: unrelatedTags, slides: [existing], slideId: 's1' },
      ).some((candidate) => candidate.signal === 'similarity'),
    ).toBe(false);
  });
});

describe('signal combination and confidence routing', () => {
  it('dedupes the same tag by highest confidence, preferring section', () => {
    const tags: Tag[] = [{ id: 'risk', title: 'Risk' }];
    const candidates = computeAutoTags(
      { title: 'Risk Review', body: [] },
      { tags, slides: [], section: 'Risk', index: 1 },
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      tagId: 'risk',
      signal: 'section',
      score: 1,
      decision: 'apply',
    });
    expect(SUGGESTION_THRESHOLD).toBeLessThan(AUTO_APPLY_THRESHOLD);
  });
});

describe('auto-tagging during import', () => {
  it('creates normalized section tags and auto-applies existing tags', () => {
    const repo = testRepository();
    const next = fileImportedSlides(repo, {
      fileName: 'summary.pptx',
      slides: [
        { title: 'Executive Summary', body: ['Highlights'], section: 'Executive Summary' },
        { title: 'Risk details', body: ['Mitigations'], section: 'Risk' },
      ],
    });
    expect(repo.tags.map((tag) => tag.id)).not.toContain('executive-summary');
    expect(next.tags.filter((tag) => tag.id === 'executive-summary')).toEqual([
      { id: 'executive-summary', title: 'Executive Summary' },
    ]);
    expect(next.tags.filter((tag) => tag.id === 'risk')).toHaveLength(1);

    const summary = next.slides.find((s) => s.versions[0]?.title === 'Executive Summary')!;
    expect(summary.tagIds).toEqual(['executive-summary']);
    expect(tagLinksOf(summary)).toEqual([
      {
        tagId: 'executive-summary',
        source: 'auto',
        signal: 'section',
        score: 1,
      },
    ]);
    expect(tagSuggestionsOf(summary)).toEqual([]);

    const risk = next.slides.find((s) => s.versions[0]?.title === 'Risk details')!;
    expect(risk.tagIds).toEqual(['risk']);
    expect(tagLinksOf(risk)[0]).toMatchObject({
      tagId: 'risk',
      source: 'auto',
      signal: 'section',
      score: 1,
    });
  });

  it('applies one section tag to every slide in repeated sections', () => {
    const repo = testRepository();
    const next = fileImportedSlides(repo, {
      fileName: 'roadmap.pptx',
      slides: [
        { title: 'Where we are', body: ['Status'], section: 'Product Roadmap' },
        { title: 'Where we are going', body: ['Plan'], section: 'Product Roadmap' },
        { title: 'Risks', body: ['Mitigations'], section: 'Risk' },
        { title: 'Owners', body: ['Assignments'], section: 'Risk' },
      ],
    });
    expect(next.tags.filter((tag) => tag.id === 'product-roadmap')).toEqual([
      { id: 'product-roadmap', title: 'Product Roadmap' },
    ]);
    expect(next.tags.filter((tag) => tag.id === 'risk')).toHaveLength(1);
    for (const title of ['Where we are', 'Where we are going']) {
      const tagged = next.slides.find((s) => s.versions[0]?.title === title)!;
      expect(tagged.tagIds).toEqual(['product-roadmap']);
      expect(tagLinksOf(tagged)).toContainEqual({
        tagId: 'product-roadmap',
        source: 'auto',
        signal: 'section',
        score: 1,
      });
    }
    for (const title of ['Risks', 'Owners']) {
      const tagged = next.slides.find((s) => s.versions[0]?.title === title)!;
      expect(tagged.tagIds).toEqual(['risk']);
    }
  });

  it('deduplicates normalized section names across slides and decks', () => {
    const repo = buildRepository(new Date(NOW));
    const first = fileImportedSlides(repo, {
      fileName: 'one.pptx',
      slides: [
        { title: 'Opening', body: ['A'], section: 'Executive   Summary' },
        { title: 'Closing', body: ['B'], section: 'executive summary' },
      ],
    });
    const created = first.tags.filter((tag) => tag.id === 'executive-summary');
    expect(created).toEqual([{ id: 'executive-summary', title: 'Executive Summary' }]);
    expect(first.slides.filter((s) => s.tagIds.includes('executive-summary'))).toHaveLength(2);

    const second = fileImportedSlides(first, {
      fileName: 'two.pptx',
      slides: [{ title: 'Follow-up', body: ['C'], section: 'EXECUTIVE SUMMARY' }],
    });
    expect(second.tags.filter((tag) => tag.id === 'executive-summary')).toHaveLength(1);
    expect(second.tags).toHaveLength(first.tags.length);
    const followUp = second.slides.at(-1)!;
    expect(followUp.tagIds).toEqual(['executive-summary']);
    expect(tagLinksOf(followUp)).toEqual([
      {
        tagId: 'executive-summary',
        source: 'auto',
        signal: 'section',
        score: 1,
      },
    ]);
  });

  it('drops generic or placeholder section names entirely', () => {
    const repo = buildRepository(new Date(NOW));
    const next = fileImportedSlides(repo, {
      fileName: 'placeholder-sections.pptx',
      slides: [
        { title: 'Opening notes', body: ['Details'], section: 'Section 1' },
        { title: 'Closing notes', body: ['More details'], section: 'Untitled Section' },
        { title: 'Budget notes', body: ['Yet more'], section: '2024' },
        { title: 'Legal notes', body: ['Fine print'], section: 'Default Section' },
        { title: 'Slide notes', body: ['Extra'], section: 'Untitled' },
      ],
    });
    expect(next.tags).toEqual(repo.tags);
    for (const slide of next.slides) {
      expect(slide.tagIds).toEqual([]);
      expect(
        tagSuggestionsOf(slide).filter((suggestion) => suggestion.signal === 'section'),
      ).toEqual([]);
    }
  });

  it('keeps meaningful section names as suggestions when section auto-tagging is off', () => {
    const repo = testRepository();
    try {
      setActiveAutoTagSettings({ ...DEFAULT_AUTO_TAG_SETTINGS, sectionAutoTag: false });
      const next = fileImportedSlides(repo, {
        fileName: 'summary.pptx',
        slides: [
          { title: 'Overview notes', body: ['Highlights'], section: 'Executive Summary' },
          { title: 'Mitigation actions', body: ['Owners assigned'], section: 'Risk' },
          { title: 'Placeholder notes', body: ['Noise'], section: 'Section 1' },
        ],
      });
      expect(next.tags).toEqual(repo.tags);
      const overview = next.slides.find((s) => s.versions[0]?.title === 'Overview notes')!;
      expect(overview.tagIds).toEqual([]);
      expect(tagSuggestionsOf(overview)).toContainEqual(
        expect.objectContaining({
          tagId: 'executive-summary',
          signal: 'section',
          label: 'Executive Summary',
        }),
      );
      expect(tagSuggestionsOf(overview)[0]!.score).toBeLessThan(AUTO_APPLY_THRESHOLD);

      const risk = next.slides.find((s) => s.versions[0]?.title === 'Mitigation actions')!;
      expect(risk.tagIds).toEqual([]);
      expect(tagSuggestionsOf(risk)).toContainEqual(
        expect.objectContaining({ tagId: 'risk', signal: 'section' }),
      );
      expect(tagSuggestionsOf(risk)[0]!.score).toBeLessThan(AUTO_APPLY_THRESHOLD);

      const placeholder = next.slides.find(
        (s) => s.versions[0]?.title === 'Placeholder notes',
      )!;
      expect(
        tagSuggestionsOf(placeholder).filter(
          (suggestion) => suggestion.signal === 'section',
        ),
      ).toEqual([]);
    } finally {
      setActiveAutoTagSettings(DEFAULT_AUTO_TAG_SETTINGS);
    }
  });

  it('drops custom ignored section names while auto-tagging other sections', () => {
    const repo = testRepository();
    try {
      setActiveAutoTagSettings({
        sectionAutoTag: true,
        ignoredSectionNames: [...DEFAULT_IGNORED_SECTION_NAMES, 'Board Pack'],
      });
      const next = fileImportedSlides(repo, {
        fileName: 'governance.pptx',
        slides: [
          { title: 'Agenda notes', body: ['One'], section: 'Board Pack' },
          { title: 'Findings notes', body: ['Two'], section: 'Executive Summary' },
        ],
      });
      expect(next.tags.filter((tag) => tag.id === 'board-pack')).toEqual([]);
      expect(next.tags.filter((tag) => tag.id === 'executive-summary')).toHaveLength(1);
      const ignored = next.slides.find((s) => s.versions[0]?.title === 'Agenda notes')!;
      expect(ignored.tagIds).toEqual([]);
      expect(
        tagSuggestionsOf(ignored).filter((suggestion) => suggestion.signal === 'section'),
      ).toEqual([]);
      const tagged = next.slides.find((s) => s.versions[0]?.title === 'Findings notes')!;
      expect(tagged.tagIds).toEqual(['executive-summary']);
    } finally {
      setActiveAutoTagSettings(DEFAULT_AUTO_TAG_SETTINGS);
    }
  });

  it('preserves manual tags and dismissals when section auto-tagging is off', () => {
    const repo = testRepository();
    repo.slides.push({
      id: 'manual-slide',
      number: 1,
      tagIds: ['planning'],
      visual: 'text',
      versions: [{ version: 1, updatedAt: NOW, title: 'Plan', body: ['Alpha', 'Beta'] }],
    });
    try {
      setActiveAutoTagSettings({ ...DEFAULT_AUTO_TAG_SETTINGS, sectionAutoTag: false });
      const next = fileImportedSlides(repo, {
        fileName: 'plan-v2.pptx',
        slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'], section: 'Risk' }],
      });
      const matched = next.slides.find((s) => s.id === 'manual-slide')!;
      expect(matched.tagIds).toEqual(['planning']);
      expect(tagLinksOf(matched)).toEqual([{ tagId: 'planning', source: 'manual' }]);
      expect(tagSuggestionsOf(matched)).toContainEqual(
        expect.objectContaining({ tagId: 'risk', signal: 'section' }),
      );
    } finally {
      setActiveAutoTagSettings(DEFAULT_AUTO_TAG_SETTINGS);
    }
  });

  it('re-importing a sectioned deck does not duplicate tags, links or slides', () => {
    const repo = buildRepository(new Date(NOW));
    const request = {
      fileName: 'sections.pptx',
      slides: [
        { title: 'Alpha', body: ['One'], section: 'Executive Summary' },
        { title: 'Beta', body: ['Two'], section: 'Executive Summary' },
      ],
    };
    const once = fileImportedSlides(repo, request);
    expect(once.slides).toHaveLength(2);
    expect(once.tags.filter((tag) => tag.id === 'executive-summary')).toHaveLength(1);
    expect(tagLinksOf(once.slides[0]!)).toHaveLength(1);

    const twice = fileImportedSlides(once, request);
    expect(twice.slides).toHaveLength(once.slides.length);
    expect(twice.tags).toEqual(once.tags);
    expect(twice.slides.map((s) => s.tagIds)).toEqual(once.slides.map((s) => s.tagIds));
    expect(twice.slides.map((s) => tagLinksOf(s))).toEqual(
      once.slides.map((s) => tagLinksOf(s)),
    );
    expect(twice.slides.map((s) => s.versions.length)).toEqual([1, 1]);
  });

  it('keeps dismissed section tags off on re-import while preserving the tag', () => {
    const repo = buildRepository(new Date(NOW));
    const first = fileImportedSlides(repo, {
      fileName: 'sections.pptx',
      slides: [{ title: 'Summary', body: ['One'], section: 'Executive Summary' }],
    });
    const created = first.slides.at(-1)!;
    expect(created.tagIds).toEqual(['executive-summary']);
    const dismissed = dismissAutoTag(created, 'executive-summary');
    const repoWithDismissal = {
      ...first,
      slides: first.slides.map((s) => (s.id === created.id ? dismissed : s)),
    };
    expect(repoWithDismissal.tags.some((tag) => tag.id === 'executive-summary')).toBe(true);

    const second = fileImportedSlides(repoWithDismissal, {
      fileName: 'sections.pptx',
      slides: [{ title: 'Summary', body: ['One', 'Two'], section: 'EXECUTIVE   SUMMARY' }],
    });
    const after = second.slides.find((s) => s.id === created.id)!;
    expect(after.tagIds).toEqual([]);
    expect(after.dismissedTagIds).toEqual(['executive-summary']);
    expect(tagSuggestionsOf(after)).toEqual([]);
    expect(second.tags.filter((tag) => tag.id === 'executive-summary')).toHaveLength(1);
  });

  it('reuses an existing tag by alias for a section name', () => {
    const repo = buildRepository(new Date(NOW));
    repo.tags.push({ id: 'ops', title: 'Operations', aliases: ['Runbook'] });
    const next = fileImportedSlides(repo, {
      fileName: 'ops.pptx',
      slides: [{ title: 'Notes', body: ['Step one'], section: 'runbook' }],
    });
    expect(next.tags.filter((tag) => tag.id === 'ops')).toHaveLength(1);
    expect(next.tags).toHaveLength(repo.tags.length);
    const note = next.slides.at(-1)!;
    expect(note.tagIds).toEqual(['ops']);
  });

  it('propagates divider tags through import and only suggests unknown divider names', () => {
    const repo = buildRepository(new Date(NOW));
    repo.tags.push({ id: 'risk', title: 'Risk' });
    const next = fileImportedSlides(repo, {
      fileName: 'deck.pptx',
      slides: [
        { title: 'Quarterly review', body: [] },
        { title: 'Risk', body: [] },
        { title: 'Mitigation actions', body: ['Owner assigned'] },
        { title: 'Appendix', body: [] },
        { title: 'Reference material', body: ['Notes'] },
      ],
    });
    const byTitle = new Map(
      next.slides.map((s) => [s.versions.at(-1)?.title ?? '', s]),
    );
    expect(byTitle.get('Quarterly review')?.tagIds).not.toContain('risk');
    const mitigation = byTitle.get('Mitigation actions')!;
    expect(mitigation.tagIds).toContain('risk');
    expect(tagLinksOf(mitigation)).toContainEqual({
      tagId: 'risk',
      source: 'auto',
      signal: 'divider',
      score: DIVIDER_TAG_SCORE,
    });
    const reference = byTitle.get('Reference material')!;
    expect(reference.tagIds).not.toContain('appendix');
    expect(tagSuggestionsOf(reference)).toContainEqual(
      expect.objectContaining({
        tagId: 'appendix',
        signal: 'divider',
        label: 'Appendix',
      }),
    );
    expect(next.tags.some((tag) => tag.id === 'appendix')).toBe(false);
  });

  it('stores weak suggestions without tagging and keeps them idempotent on re-import', () => {
    const repo = buildRepository(new Date(NOW));
    repo.tags.push({ id: 'ops', title: 'Operations', aliases: ['runbook'] });
    const request = {
      fileName: 'misc.pptx',
      slides: [{ title: 'Overview', body: ['Check the runbook'] }],
    };
    const once = fileImportedSlides(repo, request);
    const created = once.slides.at(-1)!;
    expect(created.tagIds).toEqual([]);
    expect(tagSuggestionsOf(created)).toEqual([
      { tagId: 'ops', signal: 'vocabulary', score: 0.45 },
    ]);
    const twice = fileImportedSlides(once, request);
    const versioned = twice.slides.at(-1)!;
    expect(twice.slides).toHaveLength(once.slides.length);
    expect(versioned.tagIds).toEqual([]);
    expect(tagSuggestionsOf(versioned)).toEqual(tagSuggestionsOf(created));
  });

  it('versioned re-import merges auto tags without duplicates and respects dismissals', () => {
    const repo = buildRepository(new Date(NOW));
    repo.tags.push(
      { id: 'planning', title: 'Planning' },
      { id: 'risk', title: 'Risk' },
    );
    const first = fileImportedSlides(repo, {
      fileName: 'plan.pptx',
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta'], section: 'Planning' }],
    });
    const created = first.slides.at(-1)!;
    expect(created.tagIds).toEqual(['planning']);
    expect(tagLinksOf(created)).toHaveLength(1);

    const revision = {
      fileName: 'plan-v2.pptx',
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'], section: 'Risk' }],
    };
    const second = fileImportedSlides(first, revision);
    const versioned = second.slides.at(-1)!;
    expect(second.slides).toHaveLength(first.slides.length);
    expect(versioned.tagIds).toEqual(['planning', 'risk']);
    expect(tagLinksOf(versioned)).toEqual([
      { tagId: 'planning', source: 'auto', signal: 'section', score: 1 },
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);

    const third = fileImportedSlides(second, revision);
    const again = third.slides.at(-1)!;
    expect(again.tagIds).toEqual(['planning', 'risk']);
    expect(tagLinksOf(again)).toHaveLength(2);

    const dismissedSlide = dismissAutoTag(again, 'risk');
    const repoWithDismissal = {
      ...third,
      slides: third.slides.map((s) => (s.id === again.id ? dismissedSlide : s)),
    };
    const fourth = fileImportedSlides(repoWithDismissal, revision);
    const afterDismissal = fourth.slides.find((s) => s.id === again.id)!;
    expect(afterDismissal.tagIds).toEqual(['planning']);
    expect(afterDismissal.dismissedTagIds).toEqual(['risk']);
    expect(
      tagSuggestionsOf(afterDismissal).some((suggestion) => suggestion.tagId === 'risk'),
    ).toBe(false);
  });

  it('never replaces manual tags when re-importing with auto signals', () => {
    const repo = buildRepository(new Date(NOW));
    repo.tags.push(
      { id: 'planning', title: 'Planning' },
      { id: 'risk', title: 'Risk' },
    );
    repo.slides.push({
      id: 'manual-slide',
      number: 1,
      tagIds: ['planning'],
      visual: 'text',
      versions: [
        { version: 1, updatedAt: NOW, title: 'Plan', body: ['Alpha', 'Beta'] },
      ],
    });
    const next = fileImportedSlides(repo, {
      fileName: 'plan-v2.pptx',
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'], section: 'Risk' }],
    });
    const matched = next.slides.find((s) => s.id === 'manual-slide')!;
    expect(matched.tagIds).toEqual(['planning', 'risk']);
    expect(tagLinksOf(matched)).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);
  });

  it('creates section tags on batch import and Undo restores the previous collection', () => {
    const library = buildRepository(new Date(NOW));
    const collection = { libraries: [library], activeId: library.id };
    const before = JSON.stringify(collection);
    const applied = applyImportBatch(collection, [
      {
        fileName: 'new.pptx',
        slides: [
          { title: 'Notes', body: ['Details'], section: 'Launch Readiness' },
          { title: 'More notes', body: ['More details'], section: 'Launch Readiness' },
        ],
      },
    ]);
    const nextLibrary = activeLibrary(applied.collection);
    expect(nextLibrary.tags.filter((tag) => tag.title === 'Launch Readiness')).toEqual([
      { id: 'launch-readiness', title: 'Launch Readiness' },
    ]);
    for (const slide of nextLibrary.slides) {
      expect(slide.tagIds).toEqual(['launch-readiness']);
      expect(tagLinksOf(slide)).toEqual([
        { tagId: 'launch-readiness', source: 'auto', signal: 'section', score: 1 },
      ]);
    }
    expect(applied.previous).toBe(collection);
    expect(JSON.stringify(applied.previous)).toBe(before);
  });

  it('does not invent tags from deck filenames or title-only tokens without sections', () => {
    const repo = testRepository();
    const next = fileImportedSlides(repo, {
      fileName: 'Q3 Review Final v2.pptx',
      slides: [
        { title: 'Q3 Review Final v2', body: [] },
        { title: 'Quarterly Metrics Review', body: [] },
      ],
    });
    expect(next.tags.map((tag) => tag.id)).toEqual(repo.tags.map((tag) => tag.id));
    const cover = next.slides[0]!;
    expect(cover.tagIds).toEqual([]);
    const metrics = next.slides[1]!;
    expect(metrics.tagIds).toEqual(['metrics']);
    expect(tagLinksOf(metrics)[0]).toMatchObject({
      tagId: 'metrics',
      source: 'auto',
      signal: 'vocabulary',
    });
  });

  it('materializing auto tags through applyTagCandidates keeps tagIds and links consistent', () => {
    const s = slide('s', 1, 'Title', ['Body'], ['manual']);
    const next = applyTagCandidates(
      { ...s, tagLinks: [{ tagId: 'manual', source: 'manual' }] },
      [{ tagId: 'auto', signal: 'section', score: 1, decision: 'apply' }],
    );
    expect(next.tagIds).toEqual(['manual', 'auto']);
    expect(tagLinksOf(next).map((link) => link.source)).toEqual(['manual', 'auto']);
  });
});


describe('prepared similarity corpus', () => {
  it('produces identical auto-tag candidates without recomputing per target', () => {
    const corpusSlides = [
      slide('tagged-1', 1, 'Retention Metrics', ['Weekly active users grew', 'Retention improved'], ['metrics']),
      slide('tagged-2', 2, 'Retention Deep Dive', ['Weekly active users grew', 'Churn analysis'], ['metrics', 'risk']),
      slide('tagged-3', 3, 'Risk Register', ['Risk owners assigned', 'Delivery risks'], ['risk']),
      slide('tagged-4', 4, 'Roadmap Planning', ['Quarterly roadmap milestones'], ['planning']),
    ];
    const corpus = prepareAutoTagSimilarityCorpus(TAGS, corpusSlides);
    const target = { title: 'Retention Review', body: ['Weekly active users grew and retention improved'] };
    const plain = computeAutoTags(target, {
      tags: TAGS,
      slides: corpusSlides,
      slideId: 'untagged',
      index: 1,
    });
    const prepared = computeAutoTags(target, {
      tags: TAGS,
      slides: corpusSlides,
      slideId: 'untagged',
      index: 1,
      similarityCorpus: corpus,
    });
    expect(prepared).toEqual(plain);

    // Excluding a tagged slide still matches the uncached corpus semantics.
    const excludedPlain = computeAutoTags(target, {
      tags: TAGS,
      slides: corpusSlides,
      slideId: 'tagged-1',
      index: 1,
    });
    const excludedPrepared = computeAutoTags(target, {
      tags: TAGS,
      slides: corpusSlides,
      slideId: 'tagged-1',
      index: 1,
      similarityCorpus: corpus,
    });
    expect(excludedPrepared).toEqual(excludedPlain);
  });
});
