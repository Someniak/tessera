/**
 * Pure row-based virtualization helpers for the slide library.
 *
 * The picker renders cards in CSS grid rows (or one card per row in list
 * layout). Group headers are rows too, so a grouped library can be windowed
 * with a single row model. Only rows within the viewport plus overscan are
 * mounted; top/bottom spacers keep the total scroll height equal to the sum of
 * measured/estimated row heights and gaps.
 */

export type VirtualLayoutMode = 'grid' | 'list';

export const GRID_MIN_COLUMN = 224;
export const GRID_GAP = 20;
export const NARROW_GRID_MIN_COLUMN = 156;
export const NARROW_GRID_GAP = 12;
export const NARROW_GRID_BREAKPOINT = 560;
export const LIST_ROW_GAP = 10;
export const GROUP_SPACING = 26;
export const GRID_CARD_ESTIMATE = 284;
export const LIST_CARD_ESTIMATE = 148;
export const GROUP_HEADER_ESTIMATE = 44;
export const DEFAULT_OVERSCAN = 640;
/** Adaptive overscan bounds: lower keeps mounted DOM small, upper hides fast scroll. */
export const MIN_OVERSCAN = 400;
export const MAX_OVERSCAN = 800;
export const OVERSCAN_VIEWPORT_RATIO = 0.7;
/** Sub-pixel differences below this are rounding noise, not new row heights. */
export const ROW_HEIGHT_EPSILON = 0.5;

/**
 * Scales overscan with viewport height (70%) and clamps it to 400–800px.
 * Small viewports mount fewer rows; tall screens pre-mount more so fast
 * scrolling does not reach blank space. Invalid heights use the fixed default.
 */
export function adaptiveOverscan(
  viewportHeight: number,
  fallback: number = DEFAULT_OVERSCAN,
): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return fallback;
  const scaled = Math.round(viewportHeight * OVERSCAN_VIEWPORT_RATIO);
  return Math.max(MIN_OVERSCAN, Math.min(MAX_OVERSCAN, scaled));
}

export interface GridMetrics {
  columns: number;
  rowGap: number;
  columnGap: number;
  minColumnWidth: number;
}

/**
 * Mirrors the CSS grid definitions: desktop `minmax(224px, 1fr)` gap 20,
 * narrow (<=560px viewport) `minmax(156px, 1fr)` gap 12, list one column
 * gap 10. `auto-fill` column count is floor((width + gap) / (min + gap)).
 */
export function computeGridMetrics(
  layout: VirtualLayoutMode,
  containerWidth: number,
  viewportWidth: number = 1024,
): GridMetrics {
  if (layout === 'list') {
    return {
      columns: 1,
      rowGap: LIST_ROW_GAP,
      columnGap: 0,
      minColumnWidth: 0,
    };
  }
  const narrow = viewportWidth <= NARROW_GRID_BREAKPOINT;
  const minColumnWidth = narrow ? NARROW_GRID_MIN_COLUMN : GRID_MIN_COLUMN;
  const gap = narrow ? NARROW_GRID_GAP : GRID_GAP;
  const width = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  const columns =
    width > 0
      ? Math.max(1, Math.floor((width + gap) / (minColumnWidth + gap)))
      : 1;
  return {
    columns,
    rowGap: gap,
    columnGap: gap,
    minColumnWidth,
  };
}

export interface VirtualGroup<T> {
  id: string;
  slides: readonly T[];
}

export interface VirtualRow<T> {
  key: string;
  kind: 'header' | 'cards';
  groupId: string;
  groupIndex: number;
  /** Cards in this row; empty for a header row. */
  items: readonly T[];
  /** Zero-based ordinal of the first card in the full matching list. */
  firstCardIndex: number;
  /** Estimated content height in px (excluding `gapAfter`). */
  estimate: number;
  /** Explicit spacing after this row before the next row. */
  gapAfter: number;
}

function cardRowEstimate(layout: VirtualLayoutMode): number {
  return layout === 'list' ? LIST_CARD_ESTIMATE : GRID_CARD_ESTIMATE;
}

/** Builds card rows for a flat/search-ranked/ungrouped list. */
export function buildFlatRows<T>(
  items: readonly T[],
  metrics: GridMetrics,
  layout: VirtualLayoutMode = 'grid',
): VirtualRow<T>[] {
  const columns = Math.max(1, metrics.columns);
  const rowCount = Math.ceil(items.length / columns);
  const estimate = cardRowEstimate(layout);
  const rows: VirtualRow<T>[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const start = rowIndex * columns;
    rows.push({
      key: `flat:row:${rowIndex}`,
      kind: 'cards',
      groupId: 'flat',
      groupIndex: 0,
      items: items.slice(start, start + columns),
      firstCardIndex: start,
      estimate,
      gapAfter: rowIndex < rowCount - 1 ? metrics.rowGap : 0,
    });
  }
  return rows;
}

/**
 * Builds header + card rows for grouped mode. Collapsed groups keep their
 * header row but skip all card rows, so they never consume window space.
 */
export function buildGroupedRows<T, G extends VirtualGroup<T>>(
  groups: readonly G[],
  collapsed: ReadonlySet<string>,
  metrics: GridMetrics,
  layout: VirtualLayoutMode = 'grid',
): VirtualRow<T>[] {
  const columns = Math.max(1, metrics.columns);
  const estimate = cardRowEstimate(layout);
  const rows: VirtualRow<T>[] = [];
  let cardOffset = 0;

  groups.forEach((group, groupIndex) => {
    const hasNextGroup = groupIndex < groups.length - 1;
    const isCollapsed = collapsed.has(group.id);
    const headerIndex = rows.length;
    rows.push({
      key: `group:${group.id}:header`,
      kind: 'header',
      groupId: group.id,
      groupIndex,
      items: [],
      firstCardIndex: cardOffset,
      estimate: GROUP_HEADER_ESTIMATE,
      gapAfter: 0,
    });

    if (isCollapsed) {
      rows[headerIndex]!.gapAfter = hasNextGroup ? GROUP_SPACING : 0;
      cardOffset += group.slides.length;
      return;
    }

    const groupCardRows = Math.ceil(group.slides.length / columns);
    if (groupCardRows === 0) {
      rows[headerIndex]!.gapAfter = hasNextGroup ? GROUP_SPACING : 0;
      return;
    }

    for (let rowIndex = 0; rowIndex < groupCardRows; rowIndex += 1) {
      const start = rowIndex * columns;
      const isLastRow = rowIndex === groupCardRows - 1;
      rows.push({
        key: `group:${group.id}:row:${rowIndex}`,
        kind: 'cards',
        groupId: group.id,
        groupIndex,
        items: group.slides.slice(start, start + columns),
        firstCardIndex: cardOffset + start,
        estimate,
        gapAfter: isLastRow
          ? hasNextGroup
            ? GROUP_SPACING
            : 0
          : metrics.rowGap,
      });
    }
    cardOffset += group.slides.length;
  });

  return rows;
}

export interface VirtualRowPosition {
  key: string;
  top: number;
  height: number;
  gapAfter: number;
}

export interface VirtualLayout {
  rows: readonly VirtualRowPosition[];
  totalHeight: number;
}

/**
 * Assigns a top offset and height to every row. Measured heights win over
 * estimates; missing/invalid measurements fall back to the row estimate.
 */
export function layoutVirtualRows<T>(
  rows: readonly VirtualRow<T>[],
  measuredHeights: ReadonlyMap<string, number>,
): VirtualLayout {
  const positions: VirtualRowPosition[] = [];
  let top = 0;
  for (const row of rows) {
    const measured = measuredHeights.get(row.key);
    const height =
      measured !== undefined && Number.isFinite(measured) && measured >= 0
        ? measured
        : row.estimate;
    positions.push({
      key: row.key,
      top,
      height,
      gapAfter: row.gapAfter,
    });
    top += height + row.gapAfter;
  }
  return { rows: positions, totalHeight: top };
}

export interface VirtualWindow {
  /** First rendered row index (inclusive). */
  startIndex: number;
  /** Last rendered row index (exclusive). */
  endIndex: number;
  topSpacer: number;
  bottomSpacer: number;
}

/**
 * Slices rows intersecting the scroll viewport plus overscan. Spacers cover
 * all hidden rows before/after the slice so total height is preserved.
 */
export function computeVirtualWindow(
  layout: VirtualLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan: number = DEFAULT_OVERSCAN,
): VirtualWindow {
  const positions = layout.rows;
  if (positions.length === 0) {
    return { startIndex: 0, endIndex: 0, topSpacer: 0, bottomSpacer: 0 };
  }
  const safeOverscan = Number.isFinite(overscan) ? Math.max(0, overscan) : 0;
  const safeHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const safeScroll = Number.isFinite(scrollTop) ? scrollTop : 0;
  const viewStart = safeScroll - safeOverscan;
  const viewEnd = safeScroll + safeHeight + safeOverscan;

  let startIndex = 0;
  while (startIndex < positions.length) {
    const row = positions[startIndex]!;
    if (row.top + row.height > viewStart) break;
    startIndex += 1;
  }

  let endIndex = startIndex;
  while (endIndex < positions.length) {
    const row = positions[endIndex]!;
    if (row.top >= viewEnd) break;
    endIndex += 1;
  }

  if (startIndex >= positions.length || endIndex <= startIndex) {
    const clampedStart = Math.min(startIndex, positions.length);
    const topSpacer =
      clampedStart >= positions.length
        ? layout.totalHeight
        : (positions[clampedStart]?.top ?? 0);
    return {
      startIndex: clampedStart,
      endIndex: clampedStart,
      topSpacer,
      bottomSpacer: Math.max(0, layout.totalHeight - topSpacer),
    };
  }

  const topSpacer = positions[startIndex]!.top;
  const endBoundary =
    endIndex < positions.length
      ? positions[endIndex]!.top
      : layout.totalHeight;
  return {
    startIndex,
    endIndex,
    topSpacer,
    bottomSpacer: Math.max(0, layout.totalHeight - endBoundary),
  };
}

/**
 * True when two windows are identical for rendering purposes: same mounted row
 * range and same spacer geometry. Scroll handlers use this to skip React state
 * updates while scrolling inside the overscan margin.
 */
export function sameVirtualWindow(a: VirtualWindow, b: VirtualWindow): boolean {
  return (
    a.startIndex === b.startIndex &&
    a.endIndex === b.endIndex &&
    a.topSpacer === b.topSpacer &&
    a.bottomSpacer === b.bottomSpacer
  );
}

/**
 * Records a measured row height in the cache when it is valid and differs
 * meaningfully from the stored value. Returns true when the cache changed so a
 * caller can coalesce one re-layout for a batch of measurements.
 */
export function recordRowHeightMeasurement(
  cache: Map<string, number>,
  key: string,
  height: number,
  epsilon: number = ROW_HEIGHT_EPSILON,
): boolean {
  if (!Number.isFinite(height) || height <= 0) return false;
  const safeEpsilon =
    Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : ROW_HEIGHT_EPSILON;
  const previous = cache.get(key);
  if (previous !== undefined && Math.abs(previous - height) < safeEpsilon) {
    return false;
  }
  cache.set(key, height);
  return true;
}

/** Builds the sorted union of the visible window and pinned row indices. */
export function mergeRenderedRowIndices(
  window: Pick<VirtualWindow, 'startIndex' | 'endIndex'>,
  pinnedIndices: readonly number[],
  rowCount: number,
): number[] {
  const indices = new Set<number>();
  for (let index = window.startIndex; index < window.endIndex; index += 1) {
    if (index >= 0 && index < rowCount) indices.add(index);
  }
  for (const index of pinnedIndices) {
    if (index >= 0 && index < rowCount) indices.add(index);
  }
  return [...indices].toSorted((a, b) => a - b);
}

/** First/last mounted card ordinals (0-based inclusive) for status text. */
export function renderedCardRange<T>(
  rows: readonly VirtualRow<T>[],
  rowIndices: readonly number[],
): { start: number; end: number } | null {
  let first = Number.POSITIVE_INFINITY;
  let last = -1;
  for (const index of rowIndices) {
    const row = rows[index];
    if (!row || row.items.length === 0) continue;
    first = Math.min(first, row.firstCardIndex);
    last = Math.max(last, row.firstCardIndex + row.items.length - 1);
  }
  return first === Number.POSITIVE_INFINITY || last < 0
    ? null
    : { start: first, end: last };
}
