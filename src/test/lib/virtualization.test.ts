import { describe, expect, it } from 'vitest';
import {
  GROUP_SPACING,
  MAX_OVERSCAN,
  MIN_OVERSCAN,
  adaptiveOverscan,
  buildFlatRows,
  buildGroupedRows,
  computeGridMetrics,
  computeVirtualWindow,
  layoutVirtualRows,
  mergeRenderedRowIndices,
  recordRowHeightMeasurement,
  renderedCardRange,
  sameVirtualWindow,
  type GridMetrics,
} from '../../lib/virtualization.ts';

function metrics(columns: number, rowGap = 20): GridMetrics {
  return { columns, rowGap, columnGap: rowGap, minColumnWidth: 224 };
}

const numbers = Array.from({ length: 10 }, (_, index) => index + 1);

describe('computeGridMetrics', () => {
  it('matches desktop auto-fill columns with minmax(224px, 1fr) and gap 20', () => {
    expect(computeGridMetrics('grid', 1000, 1200)).toMatchObject({
      columns: 4,
      rowGap: 20,
      columnGap: 20,
    });
    expect(computeGridMetrics('grid', 224, 1200).columns).toBe(1);
    expect(computeGridMetrics('grid', 223, 1200).columns).toBe(1);
    expect(computeGridMetrics('grid', 1200, 1200).columns).toBe(5);
  });

  it('uses narrow grid metrics at <=560px viewport', () => {
    expect(computeGridMetrics('grid', 560, 560)).toMatchObject({
      columns: 3,
      rowGap: 12,
      columnGap: 12,
      minColumnWidth: 156,
    });
    expect(computeGridMetrics('grid', 320, 390)).toMatchObject({
      columns: 1,
      rowGap: 12,
    });
    expect(computeGridMetrics('grid', 1000, 561).columns).toBe(4);
  });

  it('uses one column and gap 10 for list layout', () => {
    expect(computeGridMetrics('list', 1000, 1200)).toEqual({
      columns: 1,
      rowGap: 10,
      columnGap: 0,
      minColumnWidth: 0,
    });
  });

  it('handles empty or invalid container widths', () => {
    expect(computeGridMetrics('grid', 0, 1200).columns).toBe(1);
    expect(computeGridMetrics('grid', Number.NaN, 1200).columns).toBe(1);
    expect(computeGridMetrics('grid', -50, 1200).columns).toBe(1);
  });
});

describe('buildFlatRows', () => {
  it('chunks cards into grid rows with row gaps and stable keys', () => {
    const rows = buildFlatRows(numbers, metrics(3), 'grid');
    expect(rows.map((row) => row.items)).toEqual([[1, 2, 3], [4, 5, 6], [7, 8, 9], [10]]);
    expect(rows.map((row) => row.key)).toEqual([
      'flat:row:0',
      'flat:row:1',
      'flat:row:2',
      'flat:row:3',
    ]);
    expect(rows.map((row) => row.firstCardIndex)).toEqual([0, 3, 6, 9]);
    expect(rows.map((row) => row.gapAfter)).toEqual([20, 20, 20, 0]);
  });

  it('creates one card per row in list layout', () => {
    const rows = buildFlatRows([1, 2, 3], { ...metrics(1, 10) }, 'list');
    expect(rows.map((row) => row.items)).toEqual([[1], [2], [3]]);
    expect(rows.map((row) => row.gapAfter)).toEqual([10, 10, 0]);
  });

  it('returns no rows for empty input', () => {
    expect(buildFlatRows([], metrics(3), 'grid')).toEqual([]);
  });
});

describe('buildGroupedRows', () => {
  const groups = [
    { id: 'a', slides: [1, 2, 3, 4] },
    { id: 'b', slides: [5, 6] },
    { id: 'c', slides: [7, 8, 9] },
  ];

  it('builds header rows and card rows in group order with group spacing', () => {
    const rows = buildGroupedRows(groups, new Set(), metrics(2), 'grid');
    expect(rows.map((row) => `${row.kind}:${row.key}`)).toEqual([
      'header:group:a:header',
      'cards:group:a:row:0',
      'cards:group:a:row:1',
      'header:group:b:header',
      'cards:group:b:row:0',
      'header:group:c:header',
      'cards:group:c:row:0',
      'cards:group:c:row:1',
    ]);
    expect(rows.filter((row) => row.kind === 'cards').map((row) => row.items)).toEqual([
      [1, 2],
      [3, 4],
      [5, 6],
      [7, 8],
      [9],
    ]);
    // Last row of a group has group spacing; middle rows use grid gap.
    expect(rows.map((row) => row.gapAfter)).toEqual([
      0, 20, GROUP_SPACING,
      0, GROUP_SPACING,
      0, 20, 0,
    ]);
    expect(rows.map((row) => row.firstCardIndex)).toEqual([0, 0, 2, 4, 4, 6, 6, 8]);
  });

  it('keeps collapsed group headers and skips their card rows', () => {
    const rows = buildGroupedRows(groups, new Set(['b']), metrics(2), 'grid');
    expect(rows.map((row) => row.key)).toEqual([
      'group:a:header',
      'group:a:row:0',
      'group:a:row:1',
      'group:b:header',
      'group:c:header',
      'group:c:row:0',
      'group:c:row:1',
    ]);
    const collapsedHeader = rows.find((row) => row.key === 'group:b:header');
    expect(collapsedHeader?.gapAfter).toBe(GROUP_SPACING);
    expect(rows.some((row) => row.key.startsWith('group:b:row:'))).toBe(false);
    // Later groups keep the full-library card ordinal.
    expect(rows.find((row) => row.key === 'group:c:row:0')?.firstCardIndex).toBe(6);
  });

  it('handles empty groups and all-collapsed input', () => {
    const rows = buildGroupedRows(
      [{ id: 'empty', slides: [] }, ...groups],
      new Set(['a', 'b', 'c']),
      metrics(3),
    );
    expect(rows.map((row) => row.kind)).toEqual([
      'header',
      'header',
      'header',
      'header',
    ]);
    expect(rows.map((row) => row.groupId)).toEqual(['empty', 'a', 'b', 'c']);
    expect(rows[0]?.gapAfter).toBe(GROUP_SPACING);
    expect(rows.at(-1)?.gapAfter).toBe(0);
    expect(buildGroupedRows([], new Set(), metrics(3))).toEqual([]);
  });
});

describe('layoutVirtualRows and computeVirtualWindow', () => {
  const rows = buildFlatRows(
    Array.from({ length: 100 }, (_, index) => index),
    metrics(2),
    'grid',
  ); // 50 rows, estimate 284, gap 20

  it('uses measured heights and estimates, with exact spacer math', () => {
    const measured = new Map<string, number>([
      ['flat:row:0', 300],
      ['flat:row:2', 200],
    ]);
    const layout = layoutVirtualRows(rows, measured);
    expect(layout.rows[0]).toMatchObject({ top: 0, height: 300 });
    expect(layout.rows[1]).toMatchObject({ top: 320, height: 284 });
    expect(layout.rows[2]).toMatchObject({ top: 624, height: 200 });
    expect(layout.rows[3]?.top).toBe(844);
    expect(layout.totalHeight).toBe(
      50 * 284 + 49 * 20 + (300 - 284) + (200 - 284),
    );

    const win = computeVirtualWindow(layout, 600, 400, 100);
    expect(win.startIndex).toBe(1);
    expect(win.endIndex).toBeGreaterThanOrEqual(4);
    const first = layout.rows[win.startIndex]!;
    const last = layout.rows[win.endIndex - 1]!;
    const renderedHeight =
      last.top + last.height + last.gapAfter - first.top;
    expect(win.topSpacer + renderedHeight + win.bottomSpacer).toBe(
      layout.totalHeight,
    );
  });

  it('keeps the same neighbouring rows mounted across small scroll changes', () => {
    const layout = layoutVirtualRows(rows, new Map());
    const a = computeVirtualWindow(layout, 500, 500, 100);
    const b = computeVirtualWindow(layout, 520, 500, 100);
    expect(a.startIndex).toBe(b.startIndex);
    expect(a.endIndex).toBe(b.endIndex);
    // Existing rows in the intersection are identical (no remount churn).
    const start = Math.max(a.startIndex, b.startIndex);
    const end = Math.min(a.endIndex, b.endIndex);
    expect(rows.slice(start, end).map((row) => row.key)).toEqual(
      rows.slice(start, end).map((row) => row.key),
    );
  });

  it('offscreens rows outside overscan and remounts them when scrolling back', () => {
    const layout = layoutVirtualRows(rows, new Map());
    const top = computeVirtualWindow(layout, 0, 500, 100);
    const bottom = computeVirtualWindow(
      layout,
      layout.totalHeight - 500,
      500,
      100,
    );
    expect(top.startIndex).toBe(0);
    expect(top.endIndex).toBeLessThan(6);
    expect(bottom.startIndex).toBeGreaterThan(40);
    expect(bottom.endIndex).toBe(50);
    const topKeys = new Set(rows.slice(top.startIndex, top.endIndex).map((r) => r.key));
    const bottomKeys = rows.slice(bottom.startIndex, bottom.endIndex).map((r) => r.key);
    expect(bottomKeys.some((key) => topKeys.has(key))).toBe(false);
    expect(top.topSpacer).toBe(0);
    expect(bottom.bottomSpacer).toBe(0);
  });

  it('reports edge windows for empty rows and out-of-range scroll', () => {
    expect(
      computeVirtualWindow({ rows: [], totalHeight: 0 }, 200, 400, 100),
    ).toEqual({ startIndex: 0, endIndex: 0, topSpacer: 0, bottomSpacer: 0 });

    const layout = layoutVirtualRows(rows.slice(0, 3), new Map());
    const above = computeVirtualWindow(layout, -5000, 100, 0);
    expect(above.endIndex).toBe(0);
    expect(above.topSpacer).toBe(0);
    expect(above.bottomSpacer).toBe(layout.totalHeight);

    const past = computeVirtualWindow(layout, 5000, 100, 0);
    expect(past.startIndex).toBe(3);
    expect(past.endIndex).toBe(3);
    expect(past.topSpacer).toBe(layout.totalHeight);
    expect(past.bottomSpacer).toBe(0);
  });

  it('detects unchanged windows so scroll frames inside overscan skip renders', () => {
    const layout = layoutVirtualRows(rows, new Map());
    const a = computeVirtualWindow(layout, 500, 500, 100);
    const b = computeVirtualWindow(layout, 520, 500, 100);
    expect(sameVirtualWindow(a, b)).toBe(true);
    expect(sameVirtualWindow(a, { ...a, topSpacer: a.topSpacer + 20 })).toBe(false);
    expect(sameVirtualWindow(a, { ...a, bottomSpacer: a.bottomSpacer + 20 })).toBe(false);

    const crossed = computeVirtualWindow(layout, layout.totalHeight - 500, 500, 100);
    expect(sameVirtualWindow(a, crossed)).toBe(false);
  });

  it('batches row height measurements while skipping invalid or tiny deltas', () => {
    const cache = new Map<string, number>();
    expect(recordRowHeightMeasurement(cache, 'row-a', 300)).toBe(true);
    expect(cache.get('row-a')).toBe(300);
    expect(recordRowHeightMeasurement(cache, 'row-a', 300.3)).toBe(false);
    expect(recordRowHeightMeasurement(cache, 'row-a', 300.4)).toBe(false);
    expect(cache.get('row-a')).toBe(300);
    expect(recordRowHeightMeasurement(cache, 'row-a', 301)).toBe(true);
    expect(cache.get('row-a')).toBe(301);
    expect(recordRowHeightMeasurement(cache, 'row-b', 0)).toBe(false);
    expect(recordRowHeightMeasurement(cache, 'row-b', Number.NaN)).toBe(false);
    expect(cache.has('row-b')).toBe(false);
    expect(recordRowHeightMeasurement(cache, 'row-b', 120, 0)).toBe(true);
  });

  it('keeps pinned rows in the rendered union without duplicates or reordering', () => {
    const win = { startIndex: 10, endIndex: 14 };
    expect(
      mergeRenderedRowIndices(win, [12, 3, 3, 30, -1, 999], 50),
    ).toEqual([3, 10, 11, 12, 13, 30]);
    expect(mergeRenderedRowIndices(win, [], 50)).toEqual([10, 11, 12, 13]);
    expect(mergeRenderedRowIndices({ startIndex: 0, endIndex: 0 }, [4], 5)).toEqual([
      4,
    ]);
  });
});

describe('renderedCardRange', () => {
  it('computes inclusive first/last mounted card ordinals', () => {
    const rows = buildFlatRows(numbers, metrics(3));
    expect(renderedCardRange(rows, [0, 1])).toEqual({ start: 0, end: 5 });
    expect(renderedCardRange(rows, [3])).toEqual({ start: 9, end: 9 });
    expect(renderedCardRange(rows, [])).toBeNull();
  });

  it('ignores header rows and reports card ranges in grouped mode', () => {
    const rows = buildGroupedRows(
      [
        { id: 'a', slides: [1, 2, 3] },
        { id: 'b', slides: [4, 5] },
      ],
      new Set(),
      metrics(2),
    );
    // rows: a header(0), a cards0(1): [1,2] indexes0-1, a cards1(2):[3], b header(3), b cards(4):[4,5]
    expect(renderedCardRange(rows, [0, 1])).toEqual({ start: 0, end: 1 });
    expect(renderedCardRange(rows, [2, 3, 4])).toEqual({ start: 2, end: 4 });
    expect(renderedCardRange(rows, [0, 3])).toBeNull();
  });
});


describe('adaptiveOverscan', () => {
  it('clamps scaled viewport height between 400 and 800px', () => {
    expect(adaptiveOverscan(400)).toBe(MIN_OVERSCAN);
    expect(adaptiveOverscan(600)).toBe(420);
    expect(adaptiveOverscan(900)).toBe(630);
    expect(adaptiveOverscan(1200)).toBe(MAX_OVERSCAN);
    expect(adaptiveOverscan(5000)).toBe(MAX_OVERSCAN);
    expect(adaptiveOverscan(100)).toBe(MIN_OVERSCAN);
  });

  it('is monotonic with viewport height and falls back on invalid input', () => {
    const values = [0, 300, 500, 700, 900, 1100, 1400].map((height) =>
      adaptiveOverscan(height),
    );
    const valid = values.slice(1);
    for (let index = 1; index < valid.length; index += 1) {
      expect(valid[index]!).toBeGreaterThanOrEqual(valid[index - 1]!);
      expect(valid[index]!).toBeLessThanOrEqual(MAX_OVERSCAN);
      expect(valid[index]!).toBeGreaterThanOrEqual(MIN_OVERSCAN);
    }
    expect(adaptiveOverscan(Number.NaN)).toBe(640);
    expect(adaptiveOverscan(-10)).toBe(640);
    expect(adaptiveOverscan(0, 500)).toBe(500);
  });

  it('keeps mounted windows bounded by viewport plus adaptive overscan', () => {
    const rows = buildFlatRows(
      Array.from({ length: 200 }, (_, index) => index),
      metrics(2),
      'grid',
    );
    const layout = layoutVirtualRows(rows, new Map());
    const viewport = 600;
    const win = computeVirtualWindow(layout, 3000, viewport, adaptiveOverscan(viewport));
    const first = layout.rows[win.startIndex]!;
    const last = layout.rows[win.endIndex - 1]!;
    expect(last.top + last.height - first.top).toBeLessThanOrEqual(
      viewport + 2 * adaptiveOverscan(viewport) + 400,
    );
  });
});
