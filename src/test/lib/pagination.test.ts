import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_SIZE,
  normalizeLimit,
  paginateFlat,
  paginateGroups,
  type PagingGroup,
} from '../../lib/pagination.ts';

interface TestGroup extends PagingGroup<number> {
  title: string;
}

function group(id: string, slides: number[]): TestGroup {
  return { id, title: id.toUpperCase(), slides };
}

const GROUPS: TestGroup[] = [
  group('a', [1, 2, 3, 4]),
  group('b', [5, 6, 7]),
  group('c', [8, 9, 10, 11, 12]),
];

describe('normalizeLimit', () => {
  it('keeps non-negative integers and handles edges', () => {
    expect(normalizeLimit(0)).toBe(0);
    expect(normalizeLimit(3.9)).toBe(3);
    expect(normalizeLimit(-4)).toBe(0);
    expect(normalizeLimit(Number.NaN)).toBe(0);
    expect(normalizeLimit(Number.POSITIVE_INFINITY)).toBe(Number.MAX_SAFE_INTEGER);
    expect(normalizeLimit(DEFAULT_PAGE_SIZE)).toBe(DEFAULT_PAGE_SIZE);
  });
});

describe('paginateGroups', () => {
  it('preserves group order and slices across groups up to the limit', () => {
    const page = paginateGroups(GROUPS, 6);
    expect(page.groups.map((slice) => slice.group.id)).toEqual(['a', 'b', 'c']);
    expect(page.groups.map((slice) => slice.slides)).toEqual([
      [1, 2, 3, 4],
      [5, 6],
      [],
    ]);
    expect(page.groups.map((slice) => slice.total)).toEqual([4, 3, 5]);
    expect(page.groups.map((slice) => slice.collapsed)).toEqual([false, false, false]);
    expect(page.loaded).toBe(6);
    expect(page.total).toBe(12);
    expect(page.remaining).toBe(6);
    expect(page.remainingSlides).toEqual([7, 8, 9, 10, 11, 12]);
    expect(page.hasMore).toBe(true);
  });

  it('returns the full groups unchanged when the limit covers every card', () => {
    const page = paginateGroups(GROUPS, 12);
    expect(page.groups.map((slice) => slice.slides)).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7],
      [8, 9, 10, 11, 12],
    ]);
    expect(page.groups[0]?.group).toBe(GROUPS[0]);
    expect(page.loaded).toBe(12);
    expect(page.total).toBe(12);
    expect(page.remaining).toBe(0);
    expect(page.remainingSlides).toEqual([]);
    expect(page.hasMore).toBe(false);
  });

  it('skips collapsed groups without spending the render budget', () => {
    const page = paginateGroups(GROUPS, 5, new Set(['a']));
    expect(page.groups.map((slice) => slice.group.id)).toEqual(['a', 'b', 'c']);
    expect(page.groups[0]).toMatchObject({
      slides: [],
      collapsed: true,
      total: 4,
    });
    expect(page.groups[1]?.slides).toEqual([5, 6, 7]);
    expect(page.groups[2]?.slides).toEqual([8, 9]);
    expect(page.loaded).toBe(5);
    // Total still includes the collapsed group's matching cards.
    expect(page.total).toBe(12);
    expect(page.remaining).toBe(3);
    expect(page.remainingSlides).toEqual([10, 11, 12]);
    expect(page.hasMore).toBe(true);
  });

  it('reports no more cards when only collapsed groups remain unloaded', () => {
    const page = paginateGroups(GROUPS, 7, new Set(['c']));
    expect(page.groups.map((slice) => slice.slides)).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7],
      [],
    ]);
    expect(page.loaded).toBe(7);
    expect(page.total).toBe(12);
    expect(page.remaining).toBe(0);
    expect(page.remainingSlides).toEqual([]);
    expect(page.hasMore).toBe(false);
  });

  it('handles zero, negative and overflowing limits', () => {
    const zero = paginateGroups(GROUPS, 0);
    expect(zero.groups.every((slice) => slice.slides.length === 0)).toBe(true);
    expect(zero.loaded).toBe(0);
    expect(zero.total).toBe(12);
    expect(zero.remaining).toBe(12);
    expect(zero.remainingSlides).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(zero.hasMore).toBe(true);

    const negative = paginateGroups(GROUPS, -5);
    expect(negative.loaded).toBe(0);
    expect(negative.hasMore).toBe(true);

    const huge = paginateGroups(GROUPS, 10_000);
    expect(huge.loaded).toBe(12);
    expect(huge.hasMore).toBe(false);
    expect(huge.remainingSlides).toEqual([]);
  });

  it('handles empty input and empty groups', () => {
    const empty = paginateGroups([], 10);
    expect(empty.groups).toEqual([]);
    expect(empty.loaded).toBe(0);
    expect(empty.total).toBe(0);
    expect(empty.remaining).toBe(0);
    expect(empty.hasMore).toBe(false);

    const withEmpty = paginateGroups([group('empty', []), group('a', [1])], 10);
    expect(withEmpty.groups.map((slice) => slice.slides)).toEqual([[], [1]]);
    expect(withEmpty.loaded).toBe(1);
    expect(withEmpty.total).toBe(1);
    expect(withEmpty.hasMore).toBe(false);
  });

  it('is deterministic and monotonic as the limit grows', () => {
    for (const limit of [1, 2, 4, 5, 7, 8, 12, 20]) {
      const page = paginateGroups(GROUPS, limit);
      const first = paginateGroups(GROUPS, limit);
      expect(page).toEqual(first);
      // Later pages always extend the earlier prefix of rendered cards.
      const previous = paginateGroups(GROUPS, Math.max(0, limit - 2));
      expect(page.loaded).toBeGreaterThanOrEqual(previous.loaded);
      for (let index = 0; index < previous.groups.length; index += 1) {
        const before = previous.groups[index]?.slides ?? [];
        const after = page.groups[index]?.slides ?? [];
        expect(after.slice(0, before.length)).toEqual(before);
      }
      expect(page.loaded + page.remaining).toBe(page.total);
    }
  });
});

describe('paginateFlat', () => {
  const items = Array.from({ length: 10 }, (_, index) => index + 1);

  it('slices a flat ranked list and reports the remaining items', () => {
    const page = paginateFlat(items, 4);
    expect(page.items).toEqual([1, 2, 3, 4]);
    expect(page.loaded).toBe(4);
    expect(page.total).toBe(10);
    expect(page.remaining).toBe(6);
    expect(page.remainingItems).toEqual([5, 6, 7, 8, 9, 10]);
    expect(page.hasMore).toBe(true);
  });

  it('completes at the boundary without reporting more', () => {
    const page = paginateFlat(items, 10);
    expect(page.items).toEqual(items);
    expect(page.loaded).toBe(10);
    expect(page.remaining).toBe(0);
    expect(page.remainingItems).toEqual([]);
    expect(page.hasMore).toBe(false);
  });

  it('handles empty, zero and oversized limits', () => {
    expect(paginateFlat([], 5)).toMatchObject({
      items: [],
      loaded: 0,
      total: 0,
      remaining: 0,
      hasMore: false,
    });
    const zero = paginateFlat(items, 0);
    expect(zero.items).toEqual([]);
    expect(zero.remaining).toBe(10);
    expect(zero.hasMore).toBe(true);
    const huge = paginateFlat(items, 100);
    expect(huge.items).toEqual(items);
    expect(huge.hasMore).toBe(false);
  });
});
