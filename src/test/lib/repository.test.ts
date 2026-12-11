import { describe, expect, it } from 'vitest';
import { SAMPLE_SELECTION, sampleRepository } from '../fixtures/repository.ts';
import { planExport } from '../../lib/selection.ts';
import { fileImportedSlides } from '../../lib/import.ts';
import { UNTAGGED, groupByTag, primaryTag } from '../../lib/grouping.ts';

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

  it('groups are ordered by tag declaration, not by narrative sequence', () => {
    const repo = sampleRepository();
    const groups = groupByTag(repo, repo.slides);
    expect(groups.map((g) => g.id)).toEqual([
      'planning',
      'metrics',
      'risk',
      'delivery',
      UNTAGGED,
    ]);
  });

  it('keeps untagged slides reachable in a trailing group', () => {
    const repo = sampleRepository();
    const groups = groupByTag(repo, repo.slides);
    const last = groups.at(-1)!;
    expect(last.id).toBe(UNTAGGED);
    expect(last.slides.map((s) => s.id)).toEqual(['slide-5']);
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

  it('re-importing a title versions the existing slide rather than duplicating it', () => {
    const repo = sampleRepository();
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Plan', body: ['Gamma'] }],
      position: 'end',
      versioning: 'newVersions',
      tags: 'unsorted',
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
