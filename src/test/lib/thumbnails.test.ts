import { describe, expect, it, vi } from 'vitest';
import type { Slide, SlideRepository, SlideVersion } from '../../lib/types.ts';
import { sampleRepository } from '../fixtures/repository.ts';
import {
  THUMBNAIL_CACHE_FORMAT_VERSION,
  ThumbnailCache,
  ThumbnailObjectUrlCache,
  ThumbnailWarmScheduler,
  collectWarmThumbnailTasks,
  isThumbnailActive,
  markThumbnailActive,
  type ThumbnailCacheRecord,
  type ThumbnailImageData,
  type ThumbnailStore,
} from '../../lib/thumbnails/index.ts';
import {
  THUMBNAIL_MAX_RASTER_WIDTH,
  THUMBNAIL_MIN_RASTER_WIDTH,
  rasterTargetWidth,
  thumbnailRasterProfile,
} from '../../lib/thumbnails/profile.ts';
import {
  thumbnailCacheKey,
  thumbnailCacheKeyForSource,
} from '../../lib/thumbnails/keying.ts';
import {
  DEFAULT_THUMBNAIL_LIMITS,
  referencedThumbnailKeys,
  selectLruEvictions,
  selectOrphanEvictions,
} from '../../lib/thumbnails/eviction.ts';
import {
  RASTER_FALLBACK_MIME,
  RASTER_PRIMARY_MIME,
  captureSlideRaster,
  encodeCanvasRaster,
  encodeOffscreenRaster,
  foreignObjectSvg,
  rasterDimensions,
  serializeSlideMarkup,
  type OffscreenCanvasLike,
} from '../../lib/thumbnails/raster.ts';

function makeSlide(): Slide {
  return {
    id: 'slide-a',
    number: 7,
    tagIds: ['t1'],
    visual: 'content' as Slide['visual'],
    imageLabel: 'diagram',
    versions: [
      {
        version: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        title: 'Title',
        body: ['line'],
      },
    ],
  };
}

function withVersion(slide: Slide, patch: Partial<SlideVersion>): Slide {
  const current = slide.versions[slide.versions.length - 1]!;
  return { ...slide, versions: [...slide.versions, { ...current, ...patch }] };
}

function image(seed = 'x', type = 'image/webp'): ThumbnailImageData {
  const blob = new Blob([seed], { type });
  return { blob, mime: type, width: 512, height: 288, bytes: blob.size };
}

function record(key: string, overrides: Partial<ThumbnailCacheRecord> = {}): ThumbnailCacheRecord {
  const data = image(key);
  return {
    key,
    blob: data.blob,
    mime: data.mime,
    width: 512,
    height: 288,
    bytes: 10,
    createdAt: 1,
    lastUsedAt: 1,
    ...overrides,
  };
}

class FakeStore implements ThumbnailStore {
  records = new Map<string, ThumbnailCacheRecord>();
  getCalls = 0;
  putCalls = 0;
  deleteCalls = 0;
  listCalls = 0;
  failGet = false;
  failPut = false;
  failDelete = false;
  failList = false;

  async get(key: string): Promise<ThumbnailCacheRecord | undefined> {
    this.getCalls += 1;
    if (this.failGet) throw new Error('get failed');
    return this.records.get(key);
  }

  async put(value: ThumbnailCacheRecord): Promise<void> {
    this.putCalls += 1;
    if (this.failPut) throw new Error('quota');
    this.records.set(value.key, value);
  }

  async delete(key: string): Promise<void> {
    this.deleteCalls += 1;
    if (this.failDelete) throw new Error('delete failed');
    this.records.delete(key);
  }

  async list(): Promise<ThumbnailCacheRecord[]> {
    this.listCalls += 1;
    if (this.failList) throw new Error('list failed');
    return [...this.records.values()];
  }

  async clear(): Promise<void> {
    this.records.clear();
  }
}

describe('thumbnail cache keying', () => {
  it('keys source-backed versions by immutable deck identity and slide index', () => {
    const base = makeSlide();
    const sourceSlide = withVersion(base, {
      source: { deckId: 'deck-1', index: 2 },
    });
    const key = thumbnailCacheKey(sourceSlide);
    expect(key).toBe(thumbnailCacheKeyForSource({ deckId: 'deck-1', index: 2 }));
    expect(key).toContain(
      `v${THUMBNAIL_CACHE_FORMAT_VERSION}:w384:q80:src:deck-1:2`,
    );

    // Same immutable source stays stable across unrelated slide state changes.
    const changedContext: Slide = {
      ...sourceSlide,
      tagIds: ['other'],
      number: 99,
      classificationOverrides: { role: 'legal' },
      imageLabel: 'changed',
    };
    expect(thumbnailCacheKey(changedContext)).toBe(key);

    // New version pointing at another source index/deck gets a new key.
    const newIndex = withVersion(sourceSlide, { source: { deckId: 'deck-1', index: 3 } });
    const newDeck = withVersion(sourceSlide, { source: { deckId: 'deck-2', index: 2 } });
    expect(thumbnailCacheKey(newIndex)).not.toBe(key);
    expect(thumbnailCacheKey(newDeck)).not.toBe(key);

    // Restored/reused version with the same source hits the same key.
    expect(thumbnailCacheKey(withVersion(sourceSlide, { version: 2 }))).toBe(key);
  });

  it('changes content keys for new version, content, preview, visual override and label', () => {
    const slide = makeSlide();
    const key = thumbnailCacheKey(slide);
    expect(key).toContain(`v${THUMBNAIL_CACHE_FORMAT_VERSION}:w384:q80:slide:`);

    expect(thumbnailCacheKey(withVersion(slide, { version: 2 }))).not.toBe(key);
    expect(
      thumbnailCacheKey(withVersion(slide, { updatedAt: '2026-02-01T00:00:00.000Z' })),
    ).not.toBe(key);
    expect(thumbnailCacheKey(withVersion(slide, { title: 'Other title' }))).not.toBe(key);
    expect(thumbnailCacheKey(withVersion(slide, { body: ['line', 'more'] }))).not.toBe(key);
    expect(
      thumbnailCacheKey(
        withVersion(slide, {
          preview: { width: 100, height: 50, background: '#fff', shapes: [] },
        }),
      ),
    ).not.toBe(key);
    expect(thumbnailCacheKey({ ...slide, visual: 'chart' })).not.toBe(key);
    expect(
      thumbnailCacheKey({
        ...slide,
        classificationOverrides: { contentType: 'chart' },
      }),
    ).not.toBe(key);
    expect(thumbnailCacheKey({ ...slide, imageLabel: 'new label' })).not.toBe(key);
  });

  it('is stable on unrelated state and changes with format, width and quality', () => {
    const slide = makeSlide();
    const key = thumbnailCacheKey(slide);
    expect(thumbnailCacheKey({ ...slide, tagIds: ['other'], number: 2 })).toBe(key);
    expect(
      thumbnailCacheKey(withVersion(slide, { sourceContext: { deckName: 'x.pptx' } })),
    ).toBe(key);
    // Changing the classification on the version itself changes resolved visual
    // only when it resolves differently; tags/ids never do.
    const version = slide.versions[0]!;
    expect(thumbnailCacheKey(slide, version, THUMBNAIL_CACHE_FORMAT_VERSION + 1)).not.toBe(
      key,
    );
    expect(
      thumbnailCacheKeyForSource(
        { deckId: 'deck-1', index: 0 },
        THUMBNAIL_CACHE_FORMAT_VERSION + 1,
      ),
    ).not.toBe(
      thumbnailCacheKeyForSource({ deckId: 'deck-1', index: 0 }),
    );
    // Raster width and quality are part of the key so dimension/quality tuning
    // invalidates old entries.
    const wideKey = thumbnailCacheKey(slide, version, { rasterWidth: 512 });
    expect(wideKey).not.toBe(key);
    const highQualityKey = thumbnailCacheKey(slide, version, { quality: 0.9 });
    expect(highQualityKey).not.toBe(key);
    expect(highQualityKey).toContain(':q90:');
    expect(
      thumbnailCacheKeyForSource(
        { deckId: 'deck-1', index: 0 },
        { profile: { width: 512, quality: 0.8, formatVersion: 1 } },
      ),
    ).not.toBe(
      thumbnailCacheKeyForSource({ deckId: 'deck-1', index: 0 }),
    );
    expect(
      thumbnailCacheKey(slide, version, {
        profile: { width: 384, quality: 0.8, formatVersion: 1 },
      }),
    ).toBe(key);
    expect(
      thumbnailCacheKey(slide, version, {
        profile: { width: 512, quality: 0.8, formatVersion: 1 },
      }),
    ).not.toBe(key);
  });

  it('collects conservative referenced keys across all versions and libraries', () => {
    const slide = makeSlide();
    const v1 = slide.versions[0]!;
    const v2: SlideVersion = {
      ...v1,
      version: 2,
      source: { deckId: 'deck-1', index: 4 },
    };
    const v3: SlideVersion = { ...v1, version: 3, title: 'Changed' };
    const library: SlideRepository = {
      ...sampleRepository(),
      slides: [{ ...slide, versions: [v1, v2, v3] }],
    };
    const other: SlideRepository = { ...library, id: 'other' };
    const keys = referencedThumbnailKeys([library, other]);
    expect(keys.has(thumbnailCacheKey(slide, v1))).toBe(true);
    expect(keys.has(thumbnailCacheKey(slide, v2))).toBe(true);
    expect(keys.has(thumbnailCacheKey(slide, v3))).toBe(true);
  });
});

describe('eviction helpers', () => {
  it('evicts by count in least-recently-used order', () => {
    const entries = [
      { key: 'a', bytes: 10, createdAt: 1, lastUsedAt: 10 },
      { key: 'b', bytes: 10, createdAt: 2, lastUsedAt: 30 },
      { key: 'c', bytes: 10, createdAt: 3, lastUsedAt: 20 },
    ];
    expect(selectLruEvictions(entries, { maxEntries: 2, maxBytes: 1000 })).toEqual(['a']);
    expect(selectLruEvictions(entries, { maxEntries: 1, maxBytes: 1000 })).toEqual(['a', 'c']);
  });

  it('evicts by byte budget and keeps referenced or newest entries when possible', () => {
    const entries = [
      { key: 'old-big', bytes: 60, createdAt: 1, lastUsedAt: 5 },
      { key: 'new-small', bytes: 30, createdAt: 3, lastUsedAt: 50 },
      { key: 'mid', bytes: 25, createdAt: 2, lastUsedAt: 20 },
    ];
    expect(selectLruEvictions(entries, { maxEntries: 10, maxBytes: 60 })).toEqual([
      'old-big',
    ]);
    expect(selectLruEvictions(entries, { maxEntries: 10, maxBytes: 50 })).toEqual([
      'old-big',
      'mid',
    ]);
    expect(selectLruEvictions(entries, { maxEntries: 10, maxBytes: 1000 })).toEqual([]);
    expect(selectLruEvictions(entries, DEFAULT_THUMBNAIL_LIMITS)).toEqual([]);
  });

  it('orphan pruning only removes keys absent from the referenced set', () => {
    expect(
      selectOrphanEvictions(['keep', 'old', 'other-old'], new Set(['keep', 'new'])),
    ).toEqual(['old', 'other-old']);
  });
});

describe('ThumbnailCache', () => {
  it('serves memory hits synchronously and persists blobs to the store', async () => {
    const store = new FakeStore();
    const cache = new ThumbnailCache(store, { now: () => 100 });
    const stored = await cache.put('k', image('abc'));
    expect(stored.mime).toBe('image/webp');
    expect(stored.bytes).toBeGreaterThan(0);
    expect(store.records.get('k')?.blob).toBeInstanceOf(Blob);
    expect(cache.peek('k')?.blob).toBe(stored.blob);

    const second = new ThumbnailCache(store);
    expect(second.peek('k')).toBeUndefined();
    const loaded = await second.get('k');
    expect(loaded?.key).toBe('k');
    expect(second.peek('k')?.blob).toBe(loaded?.blob);
  });

  it('dedupes concurrent IDB lookups per key', async () => {
    const store = new FakeStore();
    const stored = record('k');
    let resolve!: (value: ThumbnailCacheRecord | undefined) => void;
    store.get = () => {
      store.getCalls += 1;
      return new Promise((r) => {
        resolve = r;
      });
    };
    const cache = new ThumbnailCache(store);
    const first = cache.get('k');
    const second = cache.get('k');
    expect(store.getCalls).toBe(1);
    resolve(stored);
    const [a, b] = await Promise.all([first, second]);
    expect(a?.key).toBe('k');
    expect(b?.blob).toBe(a?.blob);
    expect(store.getCalls).toBe(1);
  });

  it('dedupes concurrent capture work for the same key', async () => {
    const store = new FakeStore();
    const cache = new ThumbnailCache(store);
    const capture = vi.fn(async () => image('captured'));
    const first = cache.capture('k', capture);
    const second = cache.capture('k', capture);
    const [a, b] = await Promise.all([first, second]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(a?.key).toBe('k');
    expect(b?.key).toBe('k');
    // Subsequent calls hit memory and never invoke another capture.
    const third = await cache.capture('k', capture);
    expect(third?.key).toBe('k');
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('bounds memory with LRU and supports count/byte eviction', async () => {
    const store = new FakeStore();
    const cache = new ThumbnailCache(store, { maxMemoryEntries: 2 });
    await cache.put('a', image('a'));
    await cache.put('b', image('b'));
    await cache.put('c', image('c'));
    expect(cache.peek('a')).toBeUndefined();
    expect(cache.peek('b')).toBeDefined();
    expect(cache.peek('c')).toBeDefined();
    // Hot-LRU eviction only shrinks memory; persisted entries are governed by
    // the larger count/byte budget below.
    expect(store.records.has('a')).toBe(true);

    const limited = new ThumbnailCache(store, {
      maxMemoryEntries: 10,
      limits: { maxEntries: 1, maxBytes: 1024 * 1024 },
    });
    await limited.put('d', image('d'));
    expect(store.records.size).toBeLessThanOrEqual(1);
    expect(store.records.has('d')).toBe(true);
  });

  it('falls back to memory when IndexedDB read/write/list/delete fail', async () => {
    const store = new FakeStore();
    store.failGet = true;
    store.failPut = true;
    store.failDelete = true;
    store.failList = true;
    const cache = new ThumbnailCache(store);
    await expect(cache.put('k', image('x'))).resolves.toMatchObject({ key: 'k' });
    expect(cache.peek('k')).toBeDefined();
    await expect(cache.get('missing')).resolves.toBeUndefined();
    await expect(cache.remove('k')).resolves.toBeUndefined();
    await expect(cache.pruneUnreferenced(new Set())).resolves.toBe(0);
    cache.clearMemory();
    await expect(cache.get('k')).resolves.toBeUndefined();
    await expect(cache.capture('k', async () => null)).resolves.toBeNull();
    await expect(
      cache.capture('k', async () => {
        throw new Error('capture failed');
      }),
    ).resolves.toBeNull();
  });

  it('prunes unreferenced store and memory entries but keeps referenced keys', async () => {
    const store = new FakeStore();
    const cache = new ThumbnailCache(store);
    await cache.put('keep', image('keep'));
    await cache.put('old', image('old'));
    await cache.put('memory-only', image('m'));
    store.records.set('stored-old', record('stored-old'));
    const removed = await cache.pruneUnreferenced(new Set(['keep', 'not-in-cache']));
    expect(removed).toBe(3);
    expect([...store.records.keys()]).toEqual(['keep']);
    expect(cache.peek('keep')).toBeDefined();
    expect(cache.peek('old')).toBeUndefined();
    expect(cache.peek('memory-only')).toBeUndefined();
  });

  it('treats a malformed stored record as a miss', async () => {
    const store = new FakeStore();
    store.records.set('bad', { key: 'bad' } as unknown as ThumbnailCacheRecord);
    const cache = new ThumbnailCache(store);
    await expect(cache.get('bad')).resolves.toBeUndefined();
    expect(cache.peek('bad')).toBeUndefined();
  });
});

describe('raster helpers', () => {
  it('calculates DPR/card-width-aware dimensions within 384–512px bounds', () => {
    expect(rasterTargetWidth(256, 1)).toBe(384);
    expect(rasterTargetWidth(240, 2)).toBe(480);
    expect(rasterTargetWidth(400, 1)).toBe(400);
    expect(rasterTargetWidth(400, 2)).toBe(512);
    expect(rasterTargetWidth(400, 4)).toBe(512);
    expect(rasterTargetWidth(100, 1)).toBe(THUMBNAIL_MIN_RASTER_WIDTH);
    expect(rasterTargetWidth(1000, 2)).toBe(THUMBNAIL_MAX_RASTER_WIDTH);
    expect(rasterTargetWidth(Number.NaN, Number.NaN)).toBe(384);
    for (const card of [50, 200, 256, 300, 500]) {
      for (const dpr of [0.5, 1, 1.5, 2, 3]) {
        const width = rasterTargetWidth(card, dpr);
        expect(width).toBeGreaterThanOrEqual(THUMBNAIL_MIN_RASTER_WIDTH);
        expect(width).toBeLessThanOrEqual(THUMBNAIL_MAX_RASTER_WIDTH);
      }
    }
    expect(thumbnailRasterProfile({ cardWidth: 240, dpr: 2 })).toEqual({
      width: 480,
      quality: 0.8,
      formatVersion: THUMBNAIL_CACHE_FORMAT_VERSION,
    });
    expect(thumbnailRasterProfile({ cardWidth: 256, dpr: 3 }).width).toBe(512);

    expect(rasterDimensions(960, 540, 1)).toEqual({
      width: 384,
      height: 216,
      scale: 384 / 960,
    });
    expect(rasterDimensions(800, 600, 2)).toEqual({
      width: 512,
      height: 384,
      scale: 512 / 800,
    });
    expect(rasterDimensions(960, 540, 1, { cardWidth: 240 })).toEqual({
      width: 384,
      height: 216,
      scale: 384 / 960,
    });
    expect(rasterDimensions(960, 540, 2, { cardWidth: 240 })).toEqual({
      width: 480,
      height: 270,
      scale: 480 / 960,
    });
    expect(rasterDimensions(960, 540, 1, { targetWidth: 512 })).toEqual({
      width: 512,
      height: 288,
      scale: 512 / 960,
    });
    expect(rasterDimensions(0, 540, 1)).toBeNull();
    expect(rasterDimensions(960, -1, 1)).toBeNull();
  });

  it('prefers WebP and falls back to JPEG when WebP is unsupported', async () => {
    const calls: string[] = [];
    const makeCanvas = (respond: (mime: string) => Blob | null) =>
      ({
        toBlob(callback: (blob: Blob | null) => void, mime: string) {
          calls.push(mime);
          callback(respond(mime));
        },
      }) as unknown as HTMLCanvasElement;

    const webpCanvas = makeCanvas((mime) =>
      mime === RASTER_PRIMARY_MIME ? new Blob(['w'], { type: mime }) : null,
    );
    const webp = await encodeCanvasRaster(webpCanvas, 0.8);
    expect(webp?.mime).toBe(RASTER_PRIMARY_MIME);
    expect(calls).toEqual([RASTER_PRIMARY_MIME]);

    calls.length = 0;
    const fallbackCanvas = makeCanvas((mime) => {
      if (mime === RASTER_PRIMARY_MIME) return null;
      return new Blob(['j'], { type: RASTER_FALLBACK_MIME });
    });
    const jpeg = await encodeCanvasRaster(fallbackCanvas, 0.75);
    expect(jpeg?.mime).toBe(RASTER_FALLBACK_MIME);
    expect(calls).toEqual([RASTER_PRIMARY_MIME, RASTER_FALLBACK_MIME]);

    calls.length = 0;
    const pngInsteadOfWebp = makeCanvas((mime) => {
      if (mime === RASTER_PRIMARY_MIME) return new Blob(['p'], { type: 'image/png' });
      if (mime === RASTER_FALLBACK_MIME) return new Blob(['j'], { type: 'image/jpeg' });
      return null;
    });
    expect((await encodeCanvasRaster(pngInsteadOfWebp))?.mime).toBe('image/jpeg');

    const useless = makeCanvas(() => null);
    await expect(encodeCanvasRaster(useless)).resolves.toBeNull();
  });

  it('wraps cloned markup in an XHTML foreignObject SVG and fails capture gracefully', async () => {
    const svg = foreignObjectSvg('<div xmlns="x"></div>', 960, 540, 512, 288);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('viewBox="0 0 960 540"');
    expect(svg).toContain('width="512" height="288"');
    expect(svg).toContain('<foreignObject x="0" y="0" width="960" height="540">');

    const root = document.createElement('div');
    root.style.width = '960px';
    root.style.height = '540px';
    const child = document.createElement('span');
    child.textContent = 'Hello';
    const img = document.createElement('img');
    img.setAttribute('src', 'data:image/png;base64,AAAA');
    root.append(child, img);
    const markup = await serializeSlideMarkup(root, 960, 540);
    expect(markup).toContain('xmlns="http://www.w3.org/1999/xhtml"');
    expect(markup).toContain('width: 960px');
    expect(markup).toContain('Hello');

    await expect(captureSlideRaster(null)).resolves.toBeNull();
    const untitled = document.createElement('div');
    await expect(captureSlideRaster(untitled)).resolves.toBeNull();
  });
});

describe('ThumbnailObjectUrlCache', () => {
  function fakeUrls() {
    const created: string[] = [];
    const revoked: string[] = [];
    let counter = 0;
    return {
      created,
      revoked,
      createObjectUrl: () => {
        counter += 1;
        const url = `blob:test-${counter}`;
        created.push(url);
        return url;
      },
      revokeObjectUrl: (url: string) => revoked.push(url),
    };
  }

  it('reuses warm URLs across releases and revokes on LRU eviction', () => {
    const urls = fakeUrls();
    const cache = new ThumbnailObjectUrlCache({
      maxEntries: 2,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      decodeUrl: async () => {},
    });
    const blobA = new Blob(['a']);
    const blobB = new Blob(['b']);
    const first = cache.acquire('a', blobA);
    expect(first.url).toBe('blob:test-1');
    first.release();
    // Releasing a lease keeps the warm URL; no revoke or new URL creation.
    expect(urls.revoked).toEqual([]);
    const again = cache.acquire('a', blobA);
    expect(again.url).toBe('blob:test-1');
    expect(urls.created).toEqual(['blob:test-1']);
    again.release();

    const leaseB = cache.acquire('b', blobB);
    leaseB.release();
    const leaseC = cache.acquire('c', new Blob(['c']));
    leaseC.release();
    expect(cache.size).toBe(2);
    expect(urls.revoked).toEqual(['blob:test-1']);
    expect(cache.isWarm('a')).toBe(false);
    expect(cache.isWarm('b')).toBe(true);
    expect(cache.isWarm('c')).toBe(true);
  });

  it('defers revocation for active leases until release and clears/prunes', () => {
    const urls = fakeUrls();
    const cache = new ThumbnailObjectUrlCache({
      maxEntries: 1,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      decodeUrl: async () => {},
    });
    const leaseA = cache.acquire('a', new Blob(['a']));
    const urlA = leaseA.url;
    const urlB = cache.prefetch('b', new Blob(['b']));
    expect(urls.revoked).toEqual([]);
    leaseA.release();
    expect(urls.revoked).toEqual([urlA]);
    expect(cache.isWarm('b')).toBe(true);

    cache.prefetch('c', new Blob(['c']));
    // maxEntries 1 evicted b; c is warm. Prune removes unreferenced c.
    expect(cache.pruneUnreferenced(new Set(['keep']))).toBe(1);
    expect(urls.revoked).toContain(urlB);
    cache.prefetch('d', new Blob(['d']));
    cache.clear();
    expect(cache.size).toBe(0);
    const allUrls = urls.created;
    expect(urls.revoked.sort()).toEqual(allUrls.sort());
  });

  it('prefetches/decode-warms each URL once and reuses it on acquire', async () => {
    const urls = fakeUrls();
    let decodeCalls = 0;
    let resolveDecode!: () => void;
    const cache = new ThumbnailObjectUrlCache({
      maxEntries: 4,
      createObjectUrl: urls.createObjectUrl,
      revokeObjectUrl: urls.revokeObjectUrl,
      decodeUrl: () => {
        decodeCalls += 1;
        return new Promise<void>((resolve) => {
          resolveDecode = resolve;
        });
      },
    });
    const blob = new Blob(['k']);
    const first = cache.prefetch('k', blob);
    const second = cache.prefetch('k', blob);
    expect(first).toBe(second);
    expect(decodeCalls).toBe(1);
    expect(urls.created).toHaveLength(1);
    expect(cache.isDecoded('k')).toBe(false);
    resolveDecode();
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.isDecoded('k')).toBe(true);
    const lease = cache.acquire('k', blob);
    expect(lease.url).toBe(first);
    expect(urls.created).toHaveLength(1);
    lease.release();
  });
});

describe('ThumbnailWarmScheduler', () => {
  interface Item {
    key: string;
  }

  function setup(options: {
    paused?: () => boolean;
    maxQueue?: number;
    run?: (item: Item, isCancelled: () => boolean) => Promise<void>;
  } = {}) {
    const idle: Array<() => void> = [];
    const retries: Array<() => void> = [];
    const runCalls: string[] = [];
    const run =
      options.run ??
      (async (item: Item) => {
        runCalls.push(item.key);
      });
    const scheduler = new ThumbnailWarmScheduler<Item>({
      run: async (item, isCancelled) => {
        if (options.run) {
          await options.run(item, isCancelled);
          return;
        }
        await run(item, isCancelled);
      },
      getKey: (item) => item.key,
      ...(options.maxQueue !== undefined ? { maxQueue: options.maxQueue } : {}),
      isPaused: options.paused ?? (() => false),
      scheduleIdle: (callback) => {
        idle.push(callback);
        return () => {};
      },
      scheduleRetry: (callback) => {
        retries.push(callback);
        return () => {};
      },
    });
    const flush = async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };
    return { scheduler, idle, retries, runCalls, flush };
  }

  it('runs queued tasks in FIFO order, one at a time, deduping and bounding', async () => {
    const { scheduler, idle, runCalls, flush } = setup({ maxQueue: 3 });
    expect(
      scheduler.enqueue([
        { key: 'a' },
        { key: 'a' },
        { key: 'b' },
        { key: 'c' },
        { key: 'd' },
      ]),
    ).toBe(3);
    expect(scheduler.pendingCount).toBe(3);
    expect(idle).toHaveLength(1);

    idle.shift()?.();
    await flush();
    expect(runCalls).toEqual(['a']);
    expect(scheduler.isRunning).toBe(false);
    idle.shift()?.();
    await flush();
    expect(runCalls).toEqual(['a', 'b']);
    idle.shift()?.();
    await flush();
    expect(runCalls).toEqual(['a', 'b', 'c']);
    expect(idle).toHaveLength(0);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('pauses while requested, retries later, and resumes without spinning', async () => {
    let paused = true;
    const { scheduler, idle, retries, runCalls, flush } = setup({
      paused: () => paused,
    });
    scheduler.enqueue([{ key: 'a' }, { key: 'b' }]);
    expect(idle).toHaveLength(0);
    expect(retries).toHaveLength(1);
    retries.shift()?.();
    await flush();
    expect(runCalls).toEqual([]);
    expect(retries).toHaveLength(1);

    paused = false;
    retries.shift()?.();
    await flush();
    expect(runCalls).toEqual(['a']);
    expect(idle).toHaveLength(1);
    idle.shift()?.();
    await flush();
    expect(runCalls).toEqual(['a', 'b']);
  });

  it('cancels queued and running work', async () => {
    let release!: () => void;
    let cancelledDuringRun: boolean | null = null;
    const { scheduler, idle, runCalls, flush } = setup({
      run: async (item, isCancelled) => {
        if (item.key === 'a') {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          cancelledDuringRun = isCancelled();
        }
        runCalls.push(item.key);
      },
    });
    scheduler.enqueue([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
    idle.shift()?.();
    await flush();
    expect(scheduler.isRunning).toBe(true);
    scheduler.clear();
    expect(scheduler.pendingCount).toBe(0);
    release();
    await flush();
    expect(cancelledDuringRun).toBe(true);
    expect(runCalls).toEqual(['a']);

    scheduler.enqueue([{ key: 'd' }]);
    scheduler.dispose();
    idle.shift()?.();
    await flush();
    expect(runCalls).toEqual(['a']);
  });
});

describe('prewarm helpers', () => {
  it('collects bounded, ordered, deduped source-backed warm tasks', () => {
    const library = sampleRepository();
    library.slides[0]!.versions = [
      { ...library.slides[0]!.versions[0]!, source: { deckId: 'deck-1', index: 0 } },
      { ...library.slides[0]!.versions[1]!, source: { deckId: 'deck-1', index: 1 } },
    ];
    library.slides[1]!.versions[0] = {
      ...library.slides[1]!.versions[0]!,
      source: { deckId: 'deck-1', index: 2 },
    };
    library.slides[2]!.versions[0] = {
      ...library.slides[2]!.versions[0]!,
      source: { deckId: 'deck-1', index: 2 },
    };
    const profile = { width: 480, quality: 0.8, formatVersion: 1 };
    const tasks = collectWarmThumbnailTasks([library], { profile });
    expect(tasks.map((task) => task.index)).toEqual([1, 2]);
    expect(tasks[0]?.key).toBe(
      thumbnailCacheKey(
        { ...library.slides[0]!, versions: [library.slides[0]!.versions[1]!] },
        library.slides[0]!.versions[1],
        { profile },
      ),
    );
    expect(collectWarmThumbnailTasks([library], { profile, limit: 1 })).toHaveLength(1);
    expect(tasks[0]?.rasterWidth).toBe(480);
  });

  it('tracks active visible keys so prewarm can skip them', () => {
    expect(isThumbnailActive('key-1')).toBe(false);
    const releaseFirst = markThumbnailActive('key-1');
    const releaseSecond = markThumbnailActive('key-1');
    expect(isThumbnailActive('key-1')).toBe(true);
    releaseFirst();
    expect(isThumbnailActive('key-1')).toBe(true);
    releaseFirst();
    expect(isThumbnailActive('key-1')).toBe(true);
    releaseSecond();
    expect(isThumbnailActive('key-1')).toBe(false);
  });
});

describe('offscreen raster encoding', () => {
  function fakeOffscreen(
    respond: (mime: string) => Blob | null | Promise<Blob | null>,
  ): OffscreenCanvasLike {
    return {
      width: 0,
      height: 0,
      getContext: () => null,
      convertToBlob: async (options) => {
        const result = await respond(options?.type ?? '');
        if (!result) throw new Error('encode failed');
        return result;
      },
    };
  }

  it('uses OffscreenCanvas.convertToBlob with WebP→JPEG fallback', async () => {
    const calls: string[] = [];
    const webp = await encodeOffscreenRaster(
      fakeOffscreen((mime) => {
        calls.push(mime);
        return mime === RASTER_PRIMARY_MIME ? new Blob(['w'], { type: mime }) : null;
      }),
      0.8,
    );
    expect(webp?.mime).toBe(RASTER_PRIMARY_MIME);
    expect(calls).toEqual([RASTER_PRIMARY_MIME]);

    calls.length = 0;
    const jpeg = await encodeOffscreenRaster(
      fakeOffscreen((mime) => {
        calls.push(mime);
        return mime === RASTER_FALLBACK_MIME ? new Blob(['j'], { type: mime }) : null;
      }),
      0.75,
    );
    expect(jpeg?.mime).toBe(RASTER_FALLBACK_MIME);
    expect(calls).toEqual([RASTER_PRIMARY_MIME, RASTER_FALLBACK_MIME]);

    const failed = await encodeOffscreenRaster(
      fakeOffscreen(() => {
        throw new Error('no encode');
      }),
    );
    expect(failed).toBeNull();
  });
});

describe('ThumbnailCache cleanup notifications', () => {
  it('notifies onRemove for remove, eviction and clear', async () => {
    const store = new FakeStore();
    const removed: string[] = [];
    const cache = new ThumbnailCache(store, {
      onRemove: (key) => removed.push(key),
      limits: { maxEntries: 1, maxBytes: 1024 * 1024 },
      maxMemoryEntries: 10,
    });
    await cache.put('a', image('a'));
    await cache.put('b', image('b'));
    expect(removed).toContain('a');
    await cache.remove('b');
    expect(removed).toContain('b');
    await cache.put('c', image('c'));
    await cache.clear();
    expect(removed).toContain('c');
    expect(store.records.size).toBe(0);
  });
});
