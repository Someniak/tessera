import type { Slide } from './types.ts';
import { resolveCurrentVersion } from './selection.ts';
import {
  ROW_HEIGHT_EPSILON,
  type GridMetrics,
  type VirtualLayoutMode,
  type VirtualRow,
} from './virtualization.ts';

/**
 * Bounded, versioned persistence for measured virtual row heights.
 *
 * Keys combine the layout (mode, column count, effective column width) with a
 * content signature of the row's slides/tags/search snippet, so resizing,
 * switching layout, filtering, re-tagging or a new slide version never reuses
 * a stale height. Values are only a warm start: live measurements still win.
 */

export const ROW_HEIGHT_STORAGE_KEY = 'tessera:virtual-row-heights:v1';
export const ROW_HEIGHT_CACHE_VERSION = 1;
export const ROW_HEIGHT_MAX_ENTRIES = 400;

export interface StoredRowHeight {
  height: number;
  /** Logical timestamp for LRU pruning (oldest first). */
  usedAt: number;
}

export type StoredRowHeightMap = Map<string, StoredRowHeight>;

export interface HeightStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function defaultStorage(): HeightStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Short deterministic FNV-1a signature with the original length. */
export function hashRowSignature(text: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return `${(hash >>> 0).toString(36)}:${text.length.toString(36)}`;
}

type RowSignatureSlide = Pick<
  Slide,
  'id' | 'number' | 'tagIds' | 'versions' | 'currentVersionNumber'
> & {
  tagLinks?: Slide['tagLinks'];
  tagSuggestions?: Slide['tagSuggestions'];
  dismissedTagIds?: string[] | undefined;
};

/**
 * Content signature for one card: identity plus everything that can change
 * its rendered height (current version text, tags/suggestions, search snippet).
 */
export function slideRowSignature(slide: RowSignatureSlide, extra = ''): string {
  const version = resolveCurrentVersion(slide);
  const parts = [
    slide.id,
    String(slide.number),
    version
      ? [
          version.version,
          version.updatedAt,
          version.title,
          version.body.join('\u001e'),
        ].join('\u001f')
      : '',
    slide.tagIds.join('\u001e'),
    (slide.tagLinks ?? [])
      .map((link) => `${link.tagId}:${link.source}:${link.signal ?? ''}`)
      .join('\u001e'),
    (slide.tagSuggestions ?? [])
      .map(
        (suggestion) =>
          `${suggestion.tagId}:${suggestion.label ?? ''}:${suggestion.signal}:${suggestion.score}`,
      )
      .join('\u001e'),
    (slide.dismissedTagIds ?? []).join('\u001e'),
    extra,
  ];
  return hashRowSignature(parts.join('\u001d'));
}

/** Content signature for a virtual row; header rows use their identity/extra. */
export function virtualRowContentSignature<T>(
  row: Pick<VirtualRow<T>, 'key' | 'kind' | 'groupId' | 'items'>,
  itemSignature: (item: T) => string,
  extra = '',
): string {
  const parts = [`${row.kind}|${row.groupId}|${row.key}|${extra}`];
  for (const item of row.items) parts.push(itemSignature(item));
  return hashRowSignature(parts.join('\u001f'));
}

/**
 * Layout fingerprint: mode, column count, gaps and effective column width.
 * A same-column-count resize still changes the column width and invalidates.
 */
export function layoutRowHeightSignature(
  layout: VirtualLayoutMode,
  metrics: Pick<GridMetrics, 'columns' | 'rowGap' | 'columnGap'>,
  containerWidth: number,
): string {
  const columns = Math.max(1, Math.floor(metrics.columns) || 1);
  const width =
    Number.isFinite(containerWidth) && containerWidth > 0
      ? Math.round(containerWidth)
      : 0;
  const columnWidth =
    width === 0
      ? 0
      : layout === 'grid'
        ? Math.round(
            (width - metrics.columnGap * Math.max(0, columns - 1)) / columns,
          )
        : width;
  return `v${ROW_HEIGHT_CACHE_VERSION}:${layout}:${columns}:${metrics.rowGap}:${metrics.columnGap}:${columnWidth}`;
}

export function rowHeightStorageKey(layoutSignature: string, rowSignature: string): string {
  return `v${ROW_HEIGHT_CACHE_VERSION}:${layoutSignature}:${rowSignature}`;
}

/** Parses persisted entries, dropping malformed/out-of-range records and pruning LRU. */
export function parseStoredRowHeights(
  raw: string | null,
  maxEntries: number = ROW_HEIGHT_MAX_ENTRIES,
): StoredRowHeightMap {
  const map: StoredRowHeightMap = new Map();
  if (raw === null || raw === '') return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return map;
  }
  if (typeof parsed !== 'object' || parsed === null) return map;
  const record = parsed as { version?: unknown; entries?: unknown };
  if (record.version !== ROW_HEIGHT_CACHE_VERSION || !Array.isArray(record.entries)) {
    return map;
  }
  const limit = Math.max(1, Math.floor(maxEntries) || ROW_HEIGHT_MAX_ENTRIES);
  const valid: Array<{ key: string; height: number; usedAt: number }> = [];
  for (const entry of record.entries) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const key = entry[0];
    const height = entry[1];
    const usedAt = entry.length > 2 ? entry[2] : 0;
    if (typeof key !== 'string' || key === '') continue;
    if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) continue;
    const stamp = typeof usedAt === 'number' && Number.isFinite(usedAt) ? usedAt : 0;
    valid.push({ key, height, usedAt: stamp });
  }
  valid.sort(
    (a, b) =>
      a.usedAt - b.usedAt ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (const entry of valid) {
    map.delete(entry.key);
    map.set(entry.key, { height: entry.height, usedAt: entry.usedAt });
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  return map;
}

/** Serialises the most recent `maxEntries` entries in LRU order. */
export function serializeStoredRowHeights(
  entries: ReadonlyMap<string, StoredRowHeight>,
  maxEntries: number = ROW_HEIGHT_MAX_ENTRIES,
): string {
  const limit = Math.max(1, Math.floor(maxEntries) || ROW_HEIGHT_MAX_ENTRIES);
  const ordered = [...entries.entries()]
    .filter(
      ([key, value]) =>
        key !== '' &&
        Number.isFinite(value.height) &&
        value.height > 0 &&
        Number.isFinite(value.usedAt),
    )
    .sort(
      (a, b) =>
        a[1].usedAt - b[1].usedAt ||
        (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )
    .slice(-limit);
  return JSON.stringify({
    version: ROW_HEIGHT_CACHE_VERSION,
    entries: ordered.map(([key, value]) => [
      key,
      Math.round(value.height * 100) / 100,
      value.usedAt,
    ]),
  });
}

export function loadStoredRowHeights(
  storage: HeightStorage | null = defaultStorage(),
  maxEntries: number = ROW_HEIGHT_MAX_ENTRIES,
): StoredRowHeightMap {
  if (!storage) return new Map();
  try {
    return parseStoredRowHeights(storage.getItem(ROW_HEIGHT_STORAGE_KEY), maxEntries);
  } catch {
    return new Map();
  }
}

export function saveStoredRowHeights(
  entries: ReadonlyMap<string, StoredRowHeight>,
  storage: HeightStorage | null = defaultStorage(),
  maxEntries: number = ROW_HEIGHT_MAX_ENTRIES,
): void {
  if (!storage) return;
  try {
    const raw = serializeStoredRowHeights(entries, maxEntries);
    if (entries.size === 0 && typeof storage.removeItem === 'function') {
      storage.removeItem(ROW_HEIGHT_STORAGE_KEY);
      return;
    }
    storage.setItem(ROW_HEIGHT_STORAGE_KEY, raw);
  } catch {
    // Persistence is best-effort; quota/privacy failures keep in-memory heights.
  }
}

export interface RememberRowHeightOptions {
  now?: number;
  maxEntries?: number;
  epsilon?: number;
}

/**
 * Records/touches one height with the same epsilon semantics as the in-memory
 * cache, moves it to the newest LRU slot and evicts the oldest entries.
 */
export function rememberRowHeight(
  entries: StoredRowHeightMap,
  key: string,
  height: number,
  options: RememberRowHeightOptions = {},
): boolean {
  if (key === '' || !Number.isFinite(height) || height <= 0) return false;
  const epsilon =
    options.epsilon !== undefined && Number.isFinite(options.epsilon) && options.epsilon >= 0
      ? options.epsilon
      : ROW_HEIGHT_EPSILON;
  const rounded = Math.round(height * 100) / 100;
  const previous = entries.get(key);
  if (previous && Math.abs(previous.height - rounded) < epsilon) {
    return false;
  }
  const usedAt =
    options.now !== undefined && Number.isFinite(options.now) ? options.now : Date.now();
  const maxEntries =
    options.maxEntries !== undefined && Number.isFinite(options.maxEntries)
      ? Math.max(1, Math.floor(options.maxEntries))
      : ROW_HEIGHT_MAX_ENTRIES;
  entries.delete(key);
  entries.set(key, { height: rounded, usedAt });
  while (entries.size > maxEntries) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  return true;
}

export function storedRowHeight(
  entries: ReadonlyMap<string, StoredRowHeight>,
  key: string,
): number | undefined {
  return entries.get(key)?.height;
}
