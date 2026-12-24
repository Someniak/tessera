import { describe, expect, it } from 'vitest';
import { SAMPLE_SELECTION, sampleRepository } from '../fixtures/repository.ts';
import {
  currentVersion,
  exportFileName,
  hasTag,
  planExport,
  planExportOrdered,
  toggleId,
  toggleTag,
} from '../../lib/selection.ts';

describe('currentVersion', () => {
  it('returns the last (newest) version', () => {
    const repo = sampleRepository(new Date('2026-01-01T12:00:00Z'));
    const slide = repo.slides[2]!;
    expect(currentVersion(slide).version).toBe(3);
    expect(slide.versions.at(-1)).toBe(currentVersion(slide));
  });
});

describe('toggleId', () => {
  it('adds an unselected id and removes a selected one', () => {
    expect(toggleId(new Set(['a']), 'b')).toEqual(new Set(['a', 'b']));
    expect(toggleId(new Set(['a', 'b']), 'a')).toEqual(new Set(['b']));
  });

  it('does not mutate the input set', () => {
    const input = new Set(['a']);
    toggleId(input, 'b');
    expect(input).toEqual(new Set(['a']));
  });
});

describe('hasTag', () => {
  it('matches a slide carrying several tags', () => {
    const repo = sampleRepository();
    const multi = repo.slides.find((s) => currentVersion(s).title === 'Plan')!;
    expect(hasTag(multi, 'planning')).toBe(true);
    expect(hasTag(multi, 'delivery')).toBe(true);
    expect(hasTag(multi, 'risk')).toBe(false);
  });
});

describe('toggleTag', () => {
  const repo = sampleRepository();

  it('selects every slide carrying the tag when not all are selected', () => {
    const planning = repo.slides.filter((s) => hasTag(s, 'planning')).map((s) => s.id);
    const selected = toggleTag(new Set(), repo.slides, 'planning');
    expect([...selected].toSorted()).toEqual(planning.toSorted());
  });

  it('clears the tag when every slide carrying it is selected', () => {
    const all = new Set(repo.slides.filter((s) => hasTag(s, 'risk')).map((s) => s.id));
    expect(toggleTag(all, repo.slides, 'risk').size).toBe(0);
  });

  it('leaves slides from other tags untouched', () => {
    const selected = toggleTag(new Set(['slide-2']), repo.slides, 'risk');
    expect(selected.has('slide-2')).toBe(true);
  });

  it('ignores an unknown tag', () => {
    expect(toggleTag(new Set(['slide-1']), repo.slides, 'nope')).toEqual(new Set(['slide-1']));
  });
});

describe('planExport', () => {
  const repo = sampleRepository();

  it('composes selected slides in pool order', () => {
    const plan = planExport(repo.slides, new Set(['slide-4', 'slide-1']), 'latest', 'Deck');
    expect(plan.slideCount).toBe(2);
    expect(plan.sourceCount).toBe(2);
    expect(plan.slides.map((s) => s.title)).toEqual(['Plan', 'Risk']);
  });

  it('uses only the newest version by default', () => {
    const plan = planExport(repo.slides, new Set(['slide-3']), 'latest', 'Deck');
    expect(plan.slides).toHaveLength(1);
    expect(plan.slides[0]?.body).toContain('Newest');
  });

  it('expands to every version, oldest first, in withHistory mode', () => {
    const plan = planExport(repo.slides, new Set(['slide-3']), 'withHistory', 'Deck');
    expect(plan.slides).toHaveLength(3);
    expect(plan.slides[0]?.body).toEqual(['Old']);
    expect(plan.slides[2]?.body).toContain('Newest');
  });

  it('counts distinct slides separately from written slides', () => {
    const plan = planExport(repo.slides, new Set(['slide-3']), 'withHistory', 'Deck');
    expect(plan.sourceCount).toBe(1);
    expect(plan.slideCount).toBe(3);
  });

  it('withHistory is a superset of latest for the same selection', () => {
    const latest = planExport(repo.slides, SAMPLE_SELECTION, 'latest', 'Deck');
    const history = planExport(repo.slides, SAMPLE_SELECTION, 'withHistory', 'Deck');
    expect(history.slideCount).toBeGreaterThanOrEqual(latest.slideCount);
    expect(history.sourceCount).toBe(latest.sourceCount);
  });

  it('returns an empty plan when nothing is selected', () => {
    const plan = planExport(repo.slides, new Set(), 'latest', 'Deck');
    expect(plan.slideCount).toBe(0);
    expect(plan.slides).toEqual([]);
    expect(plan.fileName).toBe('Deck.pptx');
  });

  it('copies body lines so callers cannot mutate the pool', () => {
    const plan = planExport(repo.slides, new Set(['slide-1']), 'latest', 'Deck');
    plan.slides[0]?.body.push('mutated');
    const fresh = planExport(repo.slides, new Set(['slide-1']), 'latest', 'Deck');
    expect(fresh.slides[0]?.body).not.toContain('mutated');
  });

  it('leaves the pool untouched', () => {
    const snapshot = JSON.stringify(repo);
    planExport(repo.slides, SAMPLE_SELECTION, 'withHistory', 'Deck');
    expect(JSON.stringify(repo)).toBe(snapshot);
  });

  it('respects an optional ordered slide-id list', () => {
    const plan = planExport(
      repo.slides,
      new Set(['slide-1', 'slide-4']),
      'latest',
      'Deck',
      ['slide-4', 'slide-1'],
    );
    expect(plan.slides.map((slide) => slide.title)).toEqual(['Risk', 'Plan']);
    expect(plan.sourceCount).toBe(2);
  });

  it('appends selected slides omitted from the order in pool order', () => {
    const plan = planExport(
      repo.slides,
      new Set(['slide-1', 'slide-3', 'slide-4']),
      'latest',
      'Deck',
      ['slide-4', 'missing', 'slide-4'],
    );
    expect(plan.slides.map((slide) => slide.title)).toEqual(['Risk', 'Plan', 'Metrics']);
  });

  it('ignores unselected ids supplied in the order', () => {
    const plan = planExport(
      repo.slides,
      new Set(['slide-1']),
      'latest',
      'Deck',
      ['slide-4', 'slide-1'],
    );
    expect(plan.slides.map((slide) => slide.title)).toEqual(['Plan']);
  });

  it('falls back to pool order when the order list is empty', () => {
    const plan = planExport(
      repo.slides,
      new Set(['slide-4', 'slide-1']),
      'latest',
      'Deck',
      [],
    );
    expect(plan.slides.map((slide) => slide.title)).toEqual(['Plan', 'Risk']);
  });

  it('expands ordered slides to all versions oldest first in withHistory mode', () => {
    const plan = planExport(
      repo.slides,
      new Set(['slide-1', 'slide-3']),
      'withHistory',
      'Deck',
      ['slide-3', 'slide-1'],
    );
    expect(plan.sourceCount).toBe(2);
    expect(plan.slideCount).toBe(5);
    expect(plan.slides.map((slide) => slide.title)).toEqual([
      'Metrics',
      'Metrics',
      'Metrics',
      'Plan',
      'Plan',
    ]);
    expect(plan.slides[0]?.body).toEqual(['Old']);
    expect(plan.slides[2]?.body).toContain('Newest');
    expect(plan.slides[3]?.body).toEqual(['Alpha']);
  });
});

describe('planExportOrdered', () => {
  const repo = sampleRepository();

  it('composes an explicit ordered list regardless of pool order', () => {
    const plan = planExportOrdered(
      repo.slides,
      ['slide-4', 'slide-1', 'slide-3'],
      'latest',
      'Deck',
    );
    expect(plan.slides.map((slide) => slide.title)).toEqual(['Risk', 'Plan', 'Metrics']);
    expect(plan.sourceCount).toBe(3);
    expect(plan.fileName).toBe('Deck (selected).pptx');
  });

  it('dedupes ids and ignores unknown ids', () => {
    const plan = planExportOrdered(
      repo.slides,
      ['slide-3', 'nope', 'slide-3', 'slide-1'],
      'latest',
      'Deck',
    );
    expect(plan.slides.map((slide) => slide.title)).toEqual(['Metrics', 'Plan']);
    expect(plan.sourceCount).toBe(2);
  });

  it('supports withHistory oldest-first per slide', () => {
    const plan = planExportOrdered(
      repo.slides,
      ['slide-3', 'slide-1'],
      'withHistory',
      'Deck',
    );
    expect(plan.slideCount).toBe(5);
    expect(plan.sourceCount).toBe(2);
    expect(plan.slides[0]?.body).toEqual(['Old']);
    expect(plan.slides[4]?.body).toEqual(['Alpha', 'Beta']);
  });

  it('returns an empty plan for no ids and leaves the pool untouched', () => {
    const empty = planExportOrdered(repo.slides, [], 'latest', 'Deck');
    expect(empty.slideCount).toBe(0);
    expect(empty.fileName).toBe('Deck.pptx');
    const snapshot = JSON.stringify(repo);
    planExportOrdered(repo.slides, ['slide-4', 'slide-1'], 'withHistory', 'Deck');
    expect(JSON.stringify(repo)).toBe(snapshot);
    expect(repo.slides.map((slide) => slide.number)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('exportFileName', () => {
  it('adds a selection suffix and normalises the extension', () => {
    expect(exportFileName('Project Plan.pptx', 5, 'latest')).toBe(
      'Project Plan (selected).pptx',
    );
    expect(exportFileName('Project Plan.pptx', 5, 'withHistory')).toBe(
      'Project Plan (selected+versions).pptx',
    );
  });

  it('falls back to a default base name', () => {
    expect(exportFileName('.pptx', 1, 'latest')).toBe('Presentation (selected).pptx');
  });
});
