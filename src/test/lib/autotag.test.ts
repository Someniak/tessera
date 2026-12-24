import { describe, expect, it } from 'vitest';
import type { Slide, Tag } from '../../lib/types.ts';
import {
  AUTO_APPLY_THRESHOLD,
  DIVIDER_TAG_SCORE,
  SIMILARITY_AUTO_THRESHOLD,
  SIMILARITY_MARGIN,
  SUGGESTION_THRESHOLD,
  computeAutoTags,
  dividerTitlesForDeck,
  ensureSectionTag,
  findTagByName,
  isSectionDivider,
  normalizeTagKey,
  prepareAutoTagSimilarityCorpus,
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
  it('suggests unmatched section names and auto-applies existing tags', () => {
    const repo = buildRepository(new Date(NOW));
    repo.tags.push({ id: 'risk', title: 'Risk' });
    const next = fileImportedSlides(repo, {
      fileName: 'summary.pptx',
      slides: [
        { title: 'Executive Summary', body: ['Highlights'], section: 'Executive Summary' },
        { title: 'Risk details', body: ['Mitigations'], section: 'Risk' },
      ],
    });
    expect(repo.tags.map((tag) => tag.id)).not.toContain('executive-summary');
    expect(next.tags.find((tag) => tag.id === 'executive-summary')).toBeUndefined();
    expect(next.tags.filter((tag) => tag.id === 'risk')).toHaveLength(1);

    const summary = next.slides.find((s) => s.versions[0]?.title === 'Executive Summary')!;
    expect(summary.tagIds).toEqual([]);
    expect(tagSuggestionsOf(summary)).toContainEqual(
      expect.objectContaining({
        tagId: 'executive-summary',
        signal: 'section',
        label: 'Executive Summary',
      }),
    );
    expect(tagSuggestionsOf(summary)[0]?.score).toBeLessThan(AUTO_APPLY_THRESHOLD);

    const risk = next.slides.find((s) => s.versions[0]?.title === 'Risk details')!;
    expect(risk.tagIds).toEqual(['risk']);
    expect(tagLinksOf(risk)[0]).toMatchObject({
      tagId: 'risk',
      source: 'auto',
      signal: 'section',
      score: 1,
    });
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

  it('does not create tags for new sections and Undo restores the previous collection', () => {
    const library = buildRepository(new Date(NOW));
    const collection = { libraries: [library], activeId: library.id };
    const before = JSON.stringify(collection);
    const applied = applyImportBatch(collection, [
      {
        fileName: 'new.pptx',
        slides: [{ title: 'Notes', body: ['Details'], section: 'New Section' }],
      },
    ]);
    const nextLibrary = activeLibrary(applied.collection);
    expect(nextLibrary.tags.some((tag) => tag.title === 'New Section')).toBe(false);
    expect(tagSuggestionsOf(nextLibrary.slides.at(-1)!)).toContainEqual(
      expect.objectContaining({
        tagId: 'new-section',
        signal: 'section',
        label: 'New Section',
      }),
    );
    expect(applied.previous).toBe(collection);
    expect(JSON.stringify(applied.previous)).toBe(before);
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
