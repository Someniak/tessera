import { describe, expect, it } from 'vitest';
import { buildRepository } from '../data/demoRepository.ts';
import { planExport } from './selection.ts';
import { fileImportedSlides } from './import.ts';
import { UNTAGGED, groupByTag, primaryTag } from './grouping.ts';

/**
 * These tests pin the model: slides form one flat pool, grouped for browsing by
 * topic tags. There is no deck, no narrative order, and no ownership of a slide
 * by whatever it was last exported into.
 */
describe('slides form a flat pool grouped by topic, not sections', () => {
  it('every slide stands on its own regardless of export', () => {
    const repo = buildRepository();
    expect(repo.slides.length).toBe(9);
    for (const slide of repo.slides) {
      expect(slide.versions.length).toBeGreaterThan(0);
      expect(Array.isArray(slide.tagIds)).toBe(true);
    }
  });

  it('a slide may carry several topic tags', () => {
    const repo = buildRepository();
    const multi = repo.slides.filter((s) => s.tagIds.length > 1);
    expect(multi.length).toBeGreaterThan(0);
  });

  it('lists each slide exactly once, under its primary tag', () => {
    const repo = buildRepository();
    const groups = groupByTag(repo, repo.slides);
    const listed = groups.flatMap((g) => g.slides.map((s) => s.id));
    expect(listed).toHaveLength(repo.slides.length);
    expect(new Set(listed).size).toBe(repo.slides.length);
  });

  it('keeps every tag on the slide even though it lists under one', () => {
    const repo = buildRepository();
    const agenda = repo.slides.find((s) => s.versions.at(-1)?.title === 'Agenda')!;
    expect(agenda.tagIds).toEqual(['planning', 'delivery']);
    expect(primaryTag(agenda)).toBe('planning');

    const groups = groupByTag(repo, repo.slides);
    const planning = groups.find((g) => g.id === 'planning')!;
    expect(planning.slides.some((s) => s.id === agenda.id)).toBe(true);
  });

  it('a multi-tag slide still matches a filter on its secondary tag', () => {
    const repo = buildRepository();
    const agenda = repo.slides.find((s) => s.versions.at(-1)?.title === 'Agenda')!;
    const filtered = repo.slides.filter((s) => s.tagIds.includes('delivery'));
    expect(filtered.some((s) => s.id === agenda.id)).toBe(true);
  });

  it('groups are ordered by tag declaration, not by narrative sequence', () => {
    const repo = buildRepository();
    const groups = groupByTag(repo, repo.slides);
    expect(groups.map((g) => g.id)).toEqual(
      repo.tags.map((t) => t.id).filter((id) => groups.some((g) => g.id === id)),
    );
  });

  it('keeps untagged slides reachable in a trailing group', () => {
    const repo = buildRepository();
    const untagged = fileImportedSlides(repo, {
      slides: [{ title: 'Loose slide', body: [] }],
      position: 'end',
      versioning: 'replace',
      tags: 'unsorted',
      fileName: 'loose.pptx',
    });
    const groups = groupByTag(untagged, untagged.slides);
    const last = groups.at(-1)!;
    expect(last.id).toBe(UNTAGGED);
    expect(last.slides).toHaveLength(1);
    expect(last.slides[0]?.versions[0]?.title).toBe('Loose slide');
  });

  it('exporting a subset does not alter the slides left out', () => {
    const repo = buildRepository();
    const before = JSON.stringify(repo.slides.filter((s) => !['slide-1', 'slide-3'].includes(s.id)));
    planExport(repo.slides, new Set(['slide-1', 'slide-3']), 'latest', 'Demo');
    const after = JSON.stringify(repo.slides.filter((s) => !['slide-1', 'slide-3'].includes(s.id)));
    expect(after).toBe(before);
  });

  it('one slide can be reused in any number of decks', () => {
    const repo = buildRepository();
    const selection = new Set(['slide-3']);
    const deckA = planExport(repo.slides, selection, 'latest', 'Deck A');
    const deckB = planExport(repo.slides, selection, 'latest', 'Deck B');
    expect(deckA.slides).toEqual(deckB.slides);
    expect(repo.slides).toHaveLength(9);
  });

  it('re-importing a title versions the existing slide rather than duplicating it', () => {
    const repo = buildRepository();
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Roadmap', body: ['Revised roadmap'] }],
      position: 'end',
      versioning: 'newVersions',
      tags: 'unsorted',
      fileName: 'revision.pptx',
    });
    const matches = next.slides.filter((s) => s.versions.some((v) => v.title === 'Roadmap'));
    expect(matches).toHaveLength(1);
    expect(next.slides).toHaveLength(repo.slides.length);
  });

  it('a deck carries no tags or categories, only ordered slides', () => {
    const repo = buildRepository();
    const deck = planExport(repo.slides, new Set(['slide-1']), 'latest', 'Demo');
    expect(deck).not.toHaveProperty('tags');
    expect(deck).not.toHaveProperty('sections');
    expect(Object.keys(deck)).toEqual(
      expect.arrayContaining(['slides', 'slideCount', 'sourceCount', 'fileName']),
    );
  });
});
