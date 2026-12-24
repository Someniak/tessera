import type { SlideRepository } from '../types.ts';
import { thumbnailCacheKey, type ThumbnailKeyOptions } from './keying.ts';

/** Bounded per-device cache policy. Rasters are small WebP (or JPEG) blobs. */
export const THUMBNAIL_CACHE_MAX_ENTRIES = 300;
export const THUMBNAIL_CACHE_MAX_BYTES = 48 * 1024 * 1024;
/** In-memory hot LRU stays much smaller than the persisted store. */
export const THUMBNAIL_MEMORY_MAX_ENTRIES = 48;
/** Hot object URLs / decoded previews for near-card lookahead. */
export const THUMBNAIL_OBJECT_URL_MAX_ENTRIES = 96;

export interface ThumbnailLimits {
  maxEntries: number;
  maxBytes: number;
}

export interface ThumbnailEvictionEntry {
  key: string;
  bytes: number;
  createdAt: number;
  lastUsedAt: number;
}

export const DEFAULT_THUMBNAIL_LIMITS: ThumbnailLimits = {
  maxEntries: THUMBNAIL_CACHE_MAX_ENTRIES,
  maxBytes: THUMBNAIL_CACHE_MAX_BYTES,
};

function safeBytes(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function safeTime(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Picks least-recently-used entries to remove until both the entry count and
 * total byte budget fit. Ties break by creation time, then key, so eviction is
 * deterministic. Pure: returns keys in eviction order.
 */
export function selectLruEvictions(
  entries: readonly ThumbnailEvictionEntry[],
  limits: ThumbnailLimits = DEFAULT_THUMBNAIL_LIMITS,
): string[] {
  const maxEntries = Number.isFinite(limits.maxEntries)
    ? Math.max(0, Math.floor(limits.maxEntries))
    : DEFAULT_THUMBNAIL_LIMITS.maxEntries;
  const maxBytes = Number.isFinite(limits.maxBytes)
    ? Math.max(0, limits.maxBytes)
    : DEFAULT_THUMBNAIL_LIMITS.maxBytes;
  const ordered = [...entries].sort((left, right) => {
    const used = safeTime(left.lastUsedAt) - safeTime(right.lastUsedAt);
    if (used !== 0) return used;
    const created = safeTime(left.createdAt) - safeTime(right.createdAt);
    if (created !== 0) return created;
    return left.key.localeCompare(right.key);
  });

  let count = ordered.length;
  let bytes = ordered.reduce((total, entry) => total + safeBytes(entry.bytes), 0);
  const evicted: string[] = [];
  for (const entry of ordered) {
    if (count <= maxEntries && bytes <= maxBytes) break;
    evicted.push(entry.key);
    count -= 1;
    bytes -= safeBytes(entry.bytes);
  }
  return evicted;
}

/** Existing keys that are not referenced by any current slide version. */
export function selectOrphanEvictions(
  existingKeys: Iterable<string>,
  referencedKeys: ReadonlySet<string>,
): string[] {
  const orphans: string[] = [];
  const seen = new Set<string>();
  for (const key of existingKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (!referencedKeys.has(key)) orphans.push(key);
  }
  return orphans;
}

/**
 * Every thumbnail key currently referenced by any slide version in any
 * library, for the active raster profile. Conservative: historical versions
 * are included, so pruning never removes a raster a restore could reuse.
 */
export function referencedThumbnailKeys(
  libraries: readonly SlideRepository[],
  options: ThumbnailKeyOptions = {},
): Set<string> {
  const keys = new Set<string>();
  for (const library of libraries) {
    for (const slide of library.slides) {
      for (const version of slide.versions) {
        keys.add(thumbnailCacheKey(slide, version, options));
      }
    }
  }
  return keys;
}

/** Convenience wrapper for a library collection (`{ libraries }`). */
export function referencedThumbnailKeysForCollection(
  collection: { libraries: readonly SlideRepository[] },
  options: ThumbnailKeyOptions = {},
): Set<string> {
  return referencedThumbnailKeys(collection.libraries, options);
}
