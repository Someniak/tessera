import {
  DEFAULT_THUMBNAIL_LIMITS,
  selectLruEvictions,
  selectOrphanEvictions,
  THUMBNAIL_MEMORY_MAX_ENTRIES,
  type ThumbnailLimits,
} from './eviction.ts';

/** One cached rendered slide raster. The blob is never base64-encoded. */
export interface ThumbnailCacheRecord {
  key: string;
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  createdAt: number;
  lastUsedAt: number;
}

/** Image captured from the live renderer, before cache metadata is attached. */
export interface ThumbnailImageData {
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  bytes?: number | undefined;
}

/**
 * Injectable persistence adapter. The production implementation uses a
 * separate IndexedDB database; tests use a fake. Every method may reject: the
 * cache treats rejections as a memory-only fallback.
 */
export interface ThumbnailStore {
  get(key: string): Promise<ThumbnailCacheRecord | undefined>;
  put(record: ThumbnailCacheRecord): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<ThumbnailCacheRecord[]>;
  clear?(): Promise<void>;
}

export interface ThumbnailCacheOptions {
  limits?: ThumbnailLimits;
  maxMemoryEntries?: number;
  now?: () => number;
  /** Called when an entry is removed/evicted/pruned (e.g. revoke object URLs). */
  onRemove?: (key: string) => void;
}

function isUsableRecord(value: unknown, key?: string): value is ThumbnailCacheRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ThumbnailCacheRecord>;
  if (typeof candidate.key !== 'string' || candidate.key === '') return false;
  if (key !== undefined && candidate.key !== key) return false;
  if (typeof candidate.blob !== 'object' || candidate.blob === null) return false;
  if (typeof (candidate.blob as Blob).size !== 'number') return false;
  return (
    typeof candidate.mime === 'string' &&
    typeof candidate.width === 'number' &&
    typeof candidate.height === 'number' &&
    typeof candidate.bytes === 'number' &&
    typeof candidate.createdAt === 'number' &&
    typeof candidate.lastUsedAt === 'number'
  );
}

/**
 * Memory-LRU + IndexedDB-backed thumbnail cache.
 *
 * `peek` is synchronous for the fast display path. `get` dedupes concurrent
 * reads per key so several cards (or remounts) share one IDB lookup. Failed or
 * unavailable storage degrades to an in-memory cache and never throws into
 * rendering. Object URLs are deliberately never stored here; callers create
 * and revoke them per mounted image.
 */
export class ThumbnailCache {
  private readonly store: ThumbnailStore | null;
  private readonly limits: ThumbnailLimits;
  private readonly maxMemoryEntries: number;
  private readonly now: () => number;
  private readonly onRemove: ((key: string) => void) | null;
  private readonly memory = new Map<string, ThumbnailCacheRecord>();
  private readonly inFlightGets = new Map<
    string,
    Promise<ThumbnailCacheRecord | undefined>
  >();
  private readonly inFlightCaptures = new Map<
    string,
    Promise<ThumbnailCacheRecord | null>
  >();

  constructor(store: ThumbnailStore | null = null, options: ThumbnailCacheOptions = {}) {
    this.store = store;
    this.limits = options.limits ?? DEFAULT_THUMBNAIL_LIMITS;
    this.maxMemoryEntries = Math.max(
      1,
      options.maxMemoryEntries ?? THUMBNAIL_MEMORY_MAX_ENTRIES,
    );
    this.now = options.now ?? (() => Date.now());
    this.onRemove = options.onRemove ?? null;
  }

  private notifyRemoved(key: string): void {
    if (!this.onRemove) return;
    try {
      this.onRemove(key);
    } catch {
      // Cleanup callbacks must never break cache operations.
    }
  }

  /** Synchronous hot-cache lookup; refreshes memory LRU order on a hit. */
  peek(key: string): ThumbnailCacheRecord | undefined {
    const record = this.memory.get(key);
    if (!record) return undefined;
    this.memory.delete(key);
    this.memory.set(key, record);
    return record;
  }

  /** Async lookup with in-flight dedupe and graceful storage failure fallback. */
  get(key: string): Promise<ThumbnailCacheRecord | undefined> {
    const hot = this.peek(key);
    if (hot) return Promise.resolve(hot);
    const pending = this.inFlightGets.get(key);
    if (pending) return pending;
    const lookup = (async () => {
      if (!this.store) return undefined;
      let raw: ThumbnailCacheRecord | undefined;
      try {
        raw = await this.store.get(key);
      } catch {
        return undefined;
      }
      if (!isUsableRecord(raw, key)) return undefined;
      const touched: ThumbnailCacheRecord = { ...raw, lastUsedAt: this.now() };
      this.remember(touched);
      void this.store.put(touched).catch(() => {});
      return touched;
    })().finally(() => {
      this.inFlightGets.delete(key);
    });
    this.inFlightGets.set(key, lookup);
    return lookup;
  }

  /** Stores a raster in memory immediately, then best-effort persists it. */
  async put(key: string, image: ThumbnailImageData): Promise<ThumbnailCacheRecord> {
    if (!image || !image.blob || !Number.isFinite(image.blob.size)) {
      throw new Error('Invalid thumbnail image');
    }
    const at = this.now();
    const record: ThumbnailCacheRecord = {
      key,
      blob: image.blob,
      mime: image.mime || image.blob.type || 'image/webp',
      width: image.width,
      height: image.height,
      bytes:
        image.bytes !== undefined && Number.isFinite(image.bytes)
          ? image.bytes
          : image.blob.size,
      createdAt: at,
      lastUsedAt: at,
    };
    this.remember(record);
    if (this.store) {
      try {
        await this.store.put(record);
      } catch {
        // Memory cache still serves this session.
      }
    }
    try {
      await this.enforceLimits();
    } catch {
      // Limits are best-effort; rendering never depends on them.
    }
    return record;
  }

  /**
   * Runs one capture per key at a time. Concurrent mounts for the same slide
   * await the same rasterize+store promise instead of duplicating work.
   */
  capture(
    key: string,
    capture: () => Promise<ThumbnailImageData | null>,
  ): Promise<ThumbnailCacheRecord | null> {
    const hot = this.peek(key);
    if (hot) return Promise.resolve(hot);
    const pending = this.inFlightCaptures.get(key);
    if (pending) return pending;
    const job = (async () => {
      let image: ThumbnailImageData | null;
      try {
        image = await capture();
      } catch {
        return null;
      }
      if (!image || !image.blob || image.blob.size <= 0) return null;
      try {
        return await this.put(key, image);
      } catch {
        return null;
      }
    })().finally(() => {
      this.inFlightCaptures.delete(key);
    });
    this.inFlightCaptures.set(key, job);
    return job;
  }

  async remove(key: string): Promise<void> {
    this.memory.delete(key);
    this.notifyRemoved(key);
    if (!this.store) return;
    try {
      await this.store.delete(key);
    } catch {
      // Ignore storage failures.
    }
  }

  /** Best-effort LRU enforcement against count and total-byte budgets. */
  async enforceLimits(): Promise<void> {
    let records: ThumbnailCacheRecord[] = [...this.memory.values()];
    if (this.store) {
      try {
        const stored = await this.store.list();
        const byKey = new Map<string, ThumbnailCacheRecord>();
        for (const record of stored) {
          if (isUsableRecord(record)) byKey.set(record.key, record);
        }
        for (const record of this.memory.values()) {
          const existing = byKey.get(record.key);
          if (!existing || record.lastUsedAt > existing.lastUsedAt) {
            byKey.set(record.key, record);
          }
        }
        records = [...byKey.values()];
      } catch {
        records = [...this.memory.values()];
      }
    }
    const evicted = selectLruEvictions(records, this.limits);
    for (const key of evicted) {
      this.memory.delete(key);
      this.notifyRemoved(key);
      if (!this.store) continue;
      try {
        await this.store.delete(key);
      } catch {
        // Ignore storage failures.
      }
    }
  }

  /**
   * Deletes persisted/memory entries whose keys are no longer referenced by
   * any current slide version. Referenced keys are never swept.
   */
  async pruneUnreferenced(referencedKeys: ReadonlySet<string>): Promise<number> {
    const removed = new Set<string>();
    for (const key of [...this.memory.keys()]) {
      if (!referencedKeys.has(key)) {
        this.memory.delete(key);
        removed.add(key);
      }
    }
    if (this.store) {
      let records: ThumbnailCacheRecord[] = [];
      try {
        records = await this.store.list();
      } catch {
        records = [];
      }
      const existingKeys = records
        .filter((record) => isUsableRecord(record))
        .map((record) => record.key);
      const orphans = selectOrphanEvictions(existingKeys, referencedKeys);
      for (const key of orphans) {
        this.memory.delete(key);
        removed.add(key);
        try {
          await this.store.delete(key);
        } catch {
          // Ignore storage failures.
        }
      }
    }
    for (const key of removed) this.notifyRemoved(key);
    return removed.size;
  }

  /** Clears memory and persisted entries, notifying cleanup listeners. */
  async clear(): Promise<void> {
    const keys = new Set<string>(this.memory.keys());
    if (this.store) {
      try {
        for (const record of await this.store.list()) {
          if (isUsableRecord(record)) keys.add(record.key);
        }
      } catch {
        // Memory keys still clear.
      }
    }
    this.memory.clear();
    for (const key of keys) this.notifyRemoved(key);
    if (this.store) {
      try {
        await this.store.clear?.();
      } catch {
        // Ignore storage failures.
      }
    }
  }

  clearMemory(): void {
    this.memory.clear();
  }

  private remember(record: ThumbnailCacheRecord): void {
    this.memory.delete(record.key);
    this.memory.set(record.key, record);
    while (this.memory.size > this.maxMemoryEntries) {
      const oldest = this.memory.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
    }
  }
}
