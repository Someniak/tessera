import { THUMBNAIL_OBJECT_URL_MAX_ENTRIES } from './eviction.ts';

/**
 * Lease for a cached image object URL. Releasing a lease does not revoke the
 * URL while it remains warm in the LRU; revocation happens on LRU eviction,
 * clear/prune, or when the last lease on an already-evicted entry is released.
 */
export interface ThumbnailObjectUrlLease {
  key: string;
  url: string;
  release: () => void;
}

export interface ThumbnailObjectUrlCacheOptions {
  maxEntries?: number;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  decodeUrl?: (url: string) => Promise<void>;
}

interface ObjectUrlEntry {
  key: string;
  blob: Blob;
  url: string;
  refs: number;
  orphaned: boolean;
  revoked: boolean;
  decoded: boolean;
  decoding: boolean;
}

function defaultDecodeUrl(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      resolve();
      return;
    }
    const image = new Image();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (ok) resolve();
      else reject(new Error('Thumbnail decode failed'));
    };
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    try {
      image.src = url;
    } catch {
      finish(false);
      return;
    }
    if (typeof image.decode === 'function') {
      image.decode().then(
        () => finish(true),
        () => {
          // Keep waiting for onload/onerror if decode rejects early.
        },
      );
    }
  });
}

function defaultCreateObjectUrl(blob: Blob): string {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Object URLs unavailable');
  }
  return URL.createObjectURL(blob);
}

function defaultRevokeObjectUrl(url: string): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore revoke failures.
  }
}

/**
 * Bounded warm LRU of blob object URLs (and decoded image state) keyed by
 * thumbnail cache key. Cards acquire a lease while mounted and release it on
 * unmount; the URL stays warm so revisits reuse it and skip re-creating or
 * re-decoding the blob URL. Memory is bounded by maxEntries; evicted URLs are
 * revoked immediately unless a lease is still active, in which case the last
 * release revokes them.
 */
export class ThumbnailObjectUrlCache {
  private readonly maxEntries: number;
  private readonly createObjectUrl: (blob: Blob) => string;
  private readonly revokeObjectUrl: (url: string) => void;
  private readonly decodeUrl: (url: string) => Promise<void>;
  private readonly entries = new Map<string, ObjectUrlEntry>();

  constructor(options: ThumbnailObjectUrlCacheOptions = {}) {
    const requested =
      options.maxEntries !== undefined && Number.isFinite(options.maxEntries)
        ? Math.floor(options.maxEntries)
        : THUMBNAIL_OBJECT_URL_MAX_ENTRIES;
    this.maxEntries = Math.max(1, requested);
    this.createObjectUrl = options.createObjectUrl ?? defaultCreateObjectUrl;
    this.revokeObjectUrl = options.revokeObjectUrl ?? defaultRevokeObjectUrl;
    this.decodeUrl = options.decodeUrl ?? defaultDecodeUrl;
  }

  /** Number of entries currently warm (including orphaned leased entries). */
  get size(): number {
    return this.entries.size;
  }

  /** Acquires (and LRU-touches) a warm URL for key/blob. */
  acquire(key: string, blob: Blob): ThumbnailObjectUrlLease {
    let entry = this.entries.get(key);
    if (entry && entry.blob !== blob) {
      this.evictEntry(entry);
      entry = undefined;
    }
    if (!entry) {
      const url = this.createObjectUrl(blob);
      entry = {
        key,
        blob,
        url,
        refs: 0,
        orphaned: false,
        revoked: false,
        decoded: false,
        decoding: false,
      };
      this.entries.set(key, entry);
      this.trim();
    } else {
      this.touch(entry);
    }
    entry.refs += 1;
    let released = false;
    const owned = entry;
    return {
      key,
      url: owned.url,
      release: () => {
        if (released) return;
        released = true;
        owned.refs = Math.max(0, owned.refs - 1);
        if (owned.refs === 0 && owned.orphaned) this.revokeEntry(owned);
      },
    };
  }

  /** Returns an already-warm URL without creating one. */
  peek(key: string): string | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.touch(entry);
    return entry.url;
  }

  /**
   * Warms/decode-prepares a URL in the background (e.g. for prewarmed or
   * upcoming near-window thumbnails). Decode errors are ignored; the URL stays
   * warm and a later acquire can retry through normal image loading.
   */
  prefetch(key: string, blob: Blob): string {
    let entry = this.entries.get(key);
    if (entry && entry.blob !== blob) {
      this.evictEntry(entry);
      entry = undefined;
    }
    if (!entry) {
      const url = this.createObjectUrl(blob);
      entry = {
        key,
        blob,
        url,
        refs: 0,
        orphaned: false,
        revoked: false,
        decoded: false,
        decoding: false,
      };
      this.entries.set(key, entry);
      this.trim();
    } else {
      this.touch(entry);
    }
    if (!entry.decoded && !entry.decoding) {
      const decoding = entry;
      decoding.decoding = true;
      void this.decodeUrl(decoding.url)
        .then(
          () => {
            decoding.decoded = true;
          },
          () => {
            // Keep the URL warm; normal <img> loading remains the fallback.
          },
        )
        .finally(() => {
          decoding.decoding = false;
        });
    }
    return entry.url;
  }

  isDecoded(key: string): boolean {
    return this.entries.get(key)?.decoded ?? false;
  }

  isWarm(key: string): boolean {
    return this.entries.has(key);
  }

  /** Removes one key; revokes now or when its last active lease releases. */
  remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.evictEntry(entry);
  }

  /** Removes keys not in the referenced set, returning how many were dropped. */
  pruneUnreferenced(referencedKeys: ReadonlySet<string>): number {
    let removed = 0;
    for (const key of [...this.entries.keys()]) {
      if (referencedKeys.has(key)) continue;
      this.remove(key);
      removed += 1;
    }
    return removed;
  }

  /** Drops every warm URL, deferring revocation for active leases. */
  clear(): void {
    for (const entry of [...this.entries.values()]) {
      this.evictEntry(entry);
    }
    this.entries.clear();
  }

  private touch(entry: ObjectUrlEntry): void {
    if (this.entries.get(entry.key) !== entry) return;
    this.entries.delete(entry.key);
    this.entries.set(entry.key, entry);
  }

  private trim(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      if (!oldest) break;
      this.entries.delete(oldestKey);
      oldest.orphaned = true;
      if (oldest.refs === 0) this.revokeEntry(oldest);
    }
  }

  private evictEntry(entry: ObjectUrlEntry): void {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    entry.orphaned = true;
    if (entry.refs === 0) this.revokeEntry(entry);
  }

  private revokeEntry(entry: ObjectUrlEntry): void {
    if (entry.revoked) return;
    entry.revoked = true;
    try {
      this.revokeObjectUrl(entry.url);
    } catch {
      // Ignore revoke failures.
    }
  }
}
