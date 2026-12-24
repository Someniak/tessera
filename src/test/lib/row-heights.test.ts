import { describe, expect, it } from 'vitest';
import type { Slide } from '../../lib/types.ts';
import {
  ROW_HEIGHT_CACHE_VERSION,
  ROW_HEIGHT_MAX_ENTRIES,
  ROW_HEIGHT_STORAGE_KEY,
  hashRowSignature,
  layoutRowHeightSignature,
  loadStoredRowHeights,
  parseStoredRowHeights,
  rememberRowHeight,
  rowHeightStorageKey,
  saveStoredRowHeights,
  serializeStoredRowHeights,
  slideRowSignature,
  storedRowHeight,
  virtualRowContentSignature,
  type HeightStorage,
  type StoredRowHeightMap,
} from '../../lib/row-heights.ts';
import type { GridMetrics, VirtualRow } from '../../lib/virtualization.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function slide(overrides: Partial<Slide> = {}): Slide {
  return {
    id: 'slide-a',
    number: 1,
    tagIds: [],
    visual: 'text',
    versions: [
      {
        version: 1,
        updatedAt: NOW,
        title: 'Roadmap',
        body: ['Revenue growth'],
      },
    ],
    ...overrides,
  };
}

function metrics(columns = 4, rowGap = 20, columnGap = 20): GridMetrics {
  return { columns, rowGap, columnGap, minColumnWidth: 224 };
}

function memoryStorage(): HeightStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe('row height signatures and keys', () => {
  it('hashes deterministically and invalidates on content changes', () => {
    expect(hashRowSignature('abc')).toBe(hashRowSignature('abc'));
    expect(hashRowSignature('abc')).not.toBe(hashRowSignature('abd'));

    const base = slideRowSignature(slide());
    expect(slideRowSignature(slide())).toBe(base);
    expect(slideRowSignature(slide({ tagIds: ['metrics'] }))).not.toBe(base);
    expect(
      slideRowSignature(
        slide({
          versions: [{ version: 2, updatedAt: NOW, title: 'Roadmap', body: ['Revenue growth'] }],
        }),
      ),
    ).not.toBe(base);
    expect(
      slideRowSignature(
        slide({
          versions: [{ version: 1, updatedAt: NOW, title: 'Roadmap', body: ['Changed body'] }],
        }),
      ),
    ).not.toBe(base);
    expect(slideRowSignature(slide(), 'search snippet')).not.toBe(base);
    expect(
      slideRowSignature(
        slide({
          tagSuggestions: [
            { tagId: 'risk', signal: 'vocabulary', score: 0.4, label: 'Risk' },
          ],
        }),
      ),
    ).not.toBe(base);
  });

  it('includes row identity, items and extras in row content signatures', () => {
    const row: Pick<VirtualRow<string>, 'key' | 'kind' | 'groupId' | 'items'> = {
      key: 'flat:row:0',
      kind: 'cards',
      groupId: 'flat',
      items: ['a', 'b'],
    };
    const sig = virtualRowContentSignature(row, (item) => item);
    expect(virtualRowContentSignature({ ...row, items: ['a', 'b'] }, (item) => item)).toBe(sig);
    expect(virtualRowContentSignature({ ...row, items: ['a', 'c'] }, (item) => item)).not.toBe(sig);
    expect(virtualRowContentSignature({ ...row, key: 'flat:row:1' }, (item) => item)).not.toBe(sig);
    expect(virtualRowContentSignature(row, (item) => item, 'extra')).not.toBe(sig);
  });

  it('keys by layout, column count, width and row content', () => {
    const desktop = layoutRowHeightSignature('grid', metrics(4), 1200);
    expect(layoutRowHeightSignature('grid', metrics(4), 1200)).toBe(desktop);
    expect(layoutRowHeightSignature('list', metrics(1, 10, 0), 1200)).not.toBe(desktop);
    expect(layoutRowHeightSignature('grid', metrics(3), 1200)).not.toBe(desktop);
    expect(layoutRowHeightSignature('grid', metrics(4), 1000)).not.toBe(desktop);

    const rowSig = virtualRowContentSignature(
      { key: 'flat:row:0', kind: 'cards', groupId: 'flat', items: ['a'] },
      (item) => item,
    );
    const key = rowHeightStorageKey(desktop, rowSig);
    expect(rowHeightStorageKey(desktop, rowSig)).toBe(key);
    expect(rowHeightStorageKey(layoutRowHeightSignature('grid', metrics(4), 1000), rowSig)).not.toBe(key);
    expect(rowHeightStorageKey(desktop, `${rowSig}-changed`)).not.toBe(key);
  });
});

describe('row height persistence', () => {
  it('round-trips serialized entries in LRU order and enforces the cap', () => {
    const entries: StoredRowHeightMap = new Map();
    rememberRowHeight(entries, 'key-a', 300.126, { now: 1 });
    rememberRowHeight(entries, 'key-b', 240, { now: 2 });
    expect(storedRowHeight(entries, 'key-a')).toBe(300.13);
    const raw = serializeStoredRowHeights(entries, 10);
    const parsed = parseStoredRowHeights(raw, 10);
    expect(parsed.get('key-a')).toEqual({ height: 300.13, usedAt: 1 });
    expect(parsed.get('key-b')).toEqual({ height: 240, usedAt: 2 });
    expect([...parsed.keys()]).toEqual(['key-a', 'key-b']);

    rememberRowHeight(entries, 'key-c', 200, { now: 3 });
    rememberRowHeight(entries, 'key-d', 210, { now: 4 });
    const bounded = parseStoredRowHeights(serializeStoredRowHeights(entries, 2), 2);
    expect([...bounded.keys()]).toEqual(['key-c', 'key-d']);
    expect(bounded.size).toBe(2);
  });

  it('prunes LRU entries on remember and ignores tiny/invalid measurements', () => {
    const entries: StoredRowHeightMap = new Map();
    expect(rememberRowHeight(entries, 'a', 300, { now: 1, maxEntries: 3 })).toBe(true);
    expect(rememberRowHeight(entries, 'a', 300.2, { now: 2, maxEntries: 3 })).toBe(false);
    expect(rememberRowHeight(entries, 'a', 0, { now: 2, maxEntries: 3 })).toBe(false);
    expect(rememberRowHeight(entries, 'a', Number.NaN, { now: 2, maxEntries: 3 })).toBe(false);
    expect(rememberRowHeight(entries, '', 100, { now: 2, maxEntries: 3 })).toBe(false);
    expect(rememberRowHeight(entries, 'b', 250, { now: 2, maxEntries: 3 })).toBe(true);
    expect(rememberRowHeight(entries, 'c', 260, { now: 3, maxEntries: 3 })).toBe(true);
    expect(rememberRowHeight(entries, 'd', 270, { now: 4, maxEntries: 3 })).toBe(true);
    expect([...entries.keys()]).toEqual(['b', 'c', 'd']);
    expect(rememberRowHeight(entries, 'b', 255, { now: 5, maxEntries: 3 })).toBe(true);
    expect([...entries.keys()]).toEqual(['c', 'd', 'b']);
  });

  it('tolerates malformed payloads, old versions and invalid entries', () => {
    expect(parseStoredRowHeights(null).size).toBe(0);
    expect(parseStoredRowHeights('not json').size).toBe(0);
    expect(parseStoredRowHeights(JSON.stringify({ version: 99, entries: [] })).size).toBe(0);
    const parsed = parseStoredRowHeights(
      JSON.stringify({
        version: ROW_HEIGHT_CACHE_VERSION,
        entries: [
          ['good', 300, 5],
          ['old', 200, 1],
          ['bad-height', 0, 2],
          ['bad-type', '300', 2],
          ['', 300, 2],
          ['nan', null, 3],
          ['no-stamp', 250],
        ],
      }),
      3,
    );
    expect([...parsed.keys()]).toEqual(['no-stamp', 'old', 'good']);
    expect(parsed.get('good')?.height).toBe(300);
  });

  it('saves and loads through a storage abstraction and swallows storage errors', () => {
    const storage = memoryStorage();
    const entries: StoredRowHeightMap = new Map();
    rememberRowHeight(entries, 'key-a', 284, { now: 10 });
    saveStoredRowHeights(entries, storage, 10);
    expect(storage.data.has(ROW_HEIGHT_STORAGE_KEY)).toBe(true);
    const loaded = loadStoredRowHeights(storage, 10);
    expect(loaded.get('key-a')).toEqual({ height: 284, usedAt: 10 });

    saveStoredRowHeights(new Map(), storage, 10);
    expect(storage.data.has(ROW_HEIGHT_STORAGE_KEY)).toBe(false);

    const throwing: HeightStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadStoredRowHeights(throwing).size).toBe(0);
    expect(() => saveStoredRowHeights(entries, throwing, 10)).not.toThrow();
    expect(loadStoredRowHeights(null).size).toBe(0);
    expect(ROW_HEIGHT_MAX_ENTRIES).toBeGreaterThanOrEqual(300);
    expect(ROW_HEIGHT_MAX_ENTRIES).toBeLessThanOrEqual(500);
  });
});
