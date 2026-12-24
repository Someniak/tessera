import { describe, expect, it } from 'vitest';
import { SAMPLE_SELECTION, sampleRepository } from '../fixtures/repository.ts';
import { planExport } from '../../lib/selection.ts';
import { fileImportedSlides } from '../../lib/import.ts';
import { NEEDS_REVIEW, groupByTag, needsReview, primaryTag } from '../../lib/grouping.ts';
import { createTagInLibrary } from '../../lib/tags.ts';
import { buildRepository } from '../../data/repository.ts';

/**
 * These tests pin the model: slides form one flat pool, grouped for browsing by
 * topic tags. There is no deck, no narrative order, and no ownership of a slide
 * by whatever it was last exported into.
 */
describe('slides form a flat pool grouped by topic, not sections', () => {
  it('every slide stands on its own regardless of export', () => {
    const repo = sampleRepository();
    expect(repo.slides).toHaveLength(5);
    for (const slide of repo.slides) {
      expect(slide.versions.length).toBeGreaterThan(0);
      expect(Array.isArray(slide.tagIds)).toBe(true);
    }
  });

  it('a slide may carry several topic tags', () => {
    const repo = sampleRepository();
    const multi = repo.slides.filter((s) => s.tagIds.length > 1);
    expect(multi).toHaveLength(1);
  });

  it('lists each slide exactly once, under its primary tag', () => {
    const repo = sampleRepository();
    const groups = groupByTag(repo, repo.slides);
    const listed = groups.flatMap((g) => g.slides.map((s) => s.id));
    expect(listed).toHaveLength(repo.slides.length);
    expect(new Set(listed).size).toBe(repo.slides.length);
  });

  it('keeps every tag on the slide even though it lists under one', () => {
    const repo = sampleRepository();
    const multi = repo.slides.find((s) => s.id === 'slide-1')!;
    expect(multi.tagIds).toEqual(['planning', 'delivery']);
    expect(primaryTag(multi)).toBe('planning');

    const groups = groupByTag(repo, repo.slides);
    const planning = groups.find((g) => g.id === 'planning')!;
    expect(planning.slides.some((s) => s.id === multi.id)).toBe(true);
  });

  it('a multi-tag slide still matches a filter on its secondary tag', () => {
    const repo = sampleRepository();
    const filtered = repo.slides.filter((s) => s.tagIds.includes('delivery'));
    expect(filtered.some((s) => s.id === 'slide-1')).toBe(true);
  });

  it('groups are ordered with Needs review first, then tag declaration', () => {
    const repo = sampleRepository();
    const groups = groupByTag(repo, repo.slides);
    expect(groups.map((g) => g.id)).toEqual([
      NEEDS_REVIEW,
      'planning',
      'metrics',
      'risk',
      'delivery',
    ]);
    expect(groups[0]?.title).toBe('Needs review');
  });

  it('keeps untagged slides reachable in the leading Needs review group', () => {
    const repo = sampleRepository();
    const groups = groupByTag(repo, repo.slides);
    const first = groups[0]!;
    expect(first.id).toBe(NEEDS_REVIEW);
    expect(first.slides.map((s) => s.id)).toEqual(['slide-5']);
    expect(needsReview(repo.slides[4]!)).toBe(true);
  });

  it('keeps suggestion-only low-confidence slides in Needs review first', () => {
    const repo = sampleRepository();
    repo.slides[4] = {
      ...repo.slides[4]!,
      tagSuggestions: [
        { tagId: 'metrics', signal: 'vocabulary', score: 0.45 },
      ],
    };
    const groups = groupByTag(repo, repo.slides);
    expect(groups[0]?.id).toBe(NEEDS_REVIEW);
    expect(groups[0]?.title).toBe('Needs review');
    expect(groups[0]?.slides.map((s) => s.id)).toEqual(['slide-5']);
    expect(groups.slice(1).flatMap((group) => group.slides.map((s) => s.id))).not.toContain(
      'slide-5',
    );
  });

  it('starts a new library with an empty tag vocabulary that grows from user actions', () => {
    const repo = buildRepository(new Date('2026-01-01T00:00:00Z'));
    expect(repo.tags).toEqual([]);
    const created = createTagInLibrary(repo, 'Planning');
    expect(created.created).toBe(true);
    expect(created.tag).toEqual({ id: 'planning', title: 'Planning' });
    expect(created.repository.tags).toEqual([{ id: 'planning', title: 'Planning' }]);
  });

  it('exporting a subset does not alter the slides left out', () => {
    const repo = sampleRepository();
    const leftOut = repo.slides.filter((s) => !['slide-1', 'slide-3'].includes(s.id));
    const before = JSON.stringify(leftOut);
    planExport(repo.slides, new Set(['slide-1', 'slide-3']), 'latest', 'Demo');
    expect(JSON.stringify(leftOut)).toBe(before);
  });

  it('one slide can be reused in any number of decks', () => {
    const repo = sampleRepository();
    const selection = new Set(['slide-3']);
    const deckA = planExport(repo.slides, selection, 'latest', 'Deck A');
    const deckB = planExport(repo.slides, selection, 'latest', 'Deck B');
    expect(deckA.slides).toEqual(deckB.slides);
    expect(repo.slides).toHaveLength(5);
  });

  it('re-importing a similar slide with the same title versions it rather than duplicating it', () => {
    const repo = sampleRepository();
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Plan', body: ['Alpha', 'Beta', 'Gamma'] }],
      fileName: 'revision.pptx',
    });
    const matches = next.slides.filter((s) => s.versions.some((v) => v.title === 'Plan'));
    expect(matches).toHaveLength(1);
    expect(next.slides).toHaveLength(repo.slides.length);
  });

  it('a deck carries no tags or categories, only ordered slides', () => {
    const repo = sampleRepository();
    const deck = planExport(repo.slides, SAMPLE_SELECTION, 'latest', 'Demo');
    expect(deck).not.toHaveProperty('tags');
    expect(deck).not.toHaveProperty('sections');
    expect(Object.keys(deck)).toEqual(
      expect.arrayContaining(['slides', 'slideCount', 'sourceCount', 'fileName']),
    );
  });
});
