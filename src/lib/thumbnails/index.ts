import type { SlideHandle } from '@aiden0z/pptx-renderer';
import type { LibraryCollection } from '../libraries.ts';
import type { SlideRepository } from '../types.ts';
import { loadPresentation, renderThumbnail } from '../render.ts';
import {
  ThumbnailCache,
  type ThumbnailCacheRecord,
  type ThumbnailImageData,
} from './cache.ts';
import { createIndexedDbThumbnailStore } from './idb.ts';
import { referencedThumbnailKeys } from './eviction.ts';
import {
  ThumbnailObjectUrlCache,
  type ThumbnailObjectUrlLease,
} from './object-url-cache.ts';
import {
  captureSlideRaster,
} from './raster.ts';
import { thumbnailRasterProfile, type ThumbnailRasterProfile } from './profile.ts';
import {
  ThumbnailWarmScheduler,
  collectWarmThumbnailTasks,
  ensureThumbnailWarmTracking,
  isThumbnailActive,
  isThumbnailWarmPaused,
  type WarmThumbnailTask,
} from './prewarm.ts';

export {
  ThumbnailCache,
  type ThumbnailCacheRecord,
  type ThumbnailImageData,
  type ThumbnailStore,
  type ThumbnailCacheOptions,
} from './cache.ts';
export {
  THUMBNAIL_DB_NAME,
  THUMBNAIL_DB_VERSION,
  THUMBNAIL_STORE_NAME,
  createIndexedDbThumbnailStore,
} from './idb.ts';
export {
  THUMBNAIL_CACHE_FORMAT_VERSION,
  THUMBNAIL_CACHE_KEY_PREFIX,
  hashThumbnailContent,
  thumbnailCacheKey,
  thumbnailCacheKeyForSource,
  type ThumbnailKeyOptions,
} from './keying.ts';
export {
  THUMBNAIL_RASTER_QUALITY,
  THUMBNAIL_RASTER_MAX_DPR,
  THUMBNAIL_MIN_RASTER_WIDTH,
  THUMBNAIL_MAX_RASTER_WIDTH,
  THUMBNAIL_REFERENCE_CARD_WIDTH,
  clampRasterDpr,
  rasterTargetWidth,
  thumbnailRasterProfile,
  readDevicePixelRatio,
  type ThumbnailRasterProfile,
  type ThumbnailRasterProfileOptions,
  type RasterTargetOptions,
} from './profile.ts';
export {
  THUMBNAIL_CACHE_MAX_BYTES,
  THUMBNAIL_CACHE_MAX_ENTRIES,
  THUMBNAIL_MEMORY_MAX_ENTRIES,
  THUMBNAIL_OBJECT_URL_MAX_ENTRIES,
  DEFAULT_THUMBNAIL_LIMITS,
  selectLruEvictions,
  selectOrphanEvictions,
  referencedThumbnailKeys,
  referencedThumbnailKeysForCollection,
  type ThumbnailLimits,
  type ThumbnailEvictionEntry,
} from './eviction.ts';
export {
  THUMBNAIL_RASTER_WIDTH,
  RASTER_PRIMARY_MIME,
  RASTER_FALLBACK_MIME,
  rasterDimensions,
  encodeCanvasRaster,
  encodeOffscreenRaster,
  createOffscreenRasterCanvas,
  foreignObjectSvg,
  serializeSlideMarkup,
  captureSlideRaster,
  type RasterDimensions,
  type EncodedRaster,
  type CaptureSlideOptions,
  type OffscreenCanvasLike,
  type OffscreenCanvasFactory,
} from './raster.ts';
export {
  MAX_CONCURRENT_CAPTURES,
  CAPTURE_IDLE_TIMEOUT_MS,
  CAPTURE_FALLBACK_DELAY_MS,
  scheduleThumbnailCapture,
} from './capture-queue.ts';
export {
  ThumbnailObjectUrlCache,
  type ThumbnailObjectUrlLease,
  type ThumbnailObjectUrlCacheOptions,
} from './object-url-cache.ts';
export {
  THUMBNAIL_WARM_MAX_TASKS,
  THUMBNAIL_WARM_SCROLL_PAUSE_MS,
  ThumbnailWarmScheduler,
  collectWarmThumbnailTasks,
  ensureThumbnailWarmTracking,
  isThumbnailActive,
  isThumbnailWarmPaused,
  markThumbnailActive,
  resetThumbnailWarmPauseForTests,
  type WarmThumbnailTask,
  type ThumbnailWarmSchedulerOptions,
  type CollectWarmTasksOptions,
  type WarmSchedule,
} from './prewarm.ts';

const defaultObjectUrls = new ThumbnailObjectUrlCache();
const defaultCache = new ThumbnailCache(createIndexedDbThumbnailStore(), {
  onRemove: (key) => defaultObjectUrls.remove(key),
});

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

async function warmOneThumbnail(
  task: WarmThumbnailTask,
  isCancelled: () => boolean,
): Promise<void> {
  if (isCancelled() || isThumbnailActive(task.key)) return;
  let record = getThumbnailSync(task.key);
  if (!record) {
    try {
      record = await defaultCache.get(task.key);
    } catch {
      record = undefined;
    }
  }
  if (record) {
    if (!isCancelled()) prefetchThumbnailImage(record.key, record.blob);
    return;
  }
  if (isCancelled() || isThumbnailActive(task.key)) return;
  if (typeof document === 'undefined') return;
  const presentation = await loadPresentation(task.deckId);
  if (!presentation || isCancelled() || isThumbnailActive(task.key)) return;
  if (!presentation.slides[task.index]) return;
  if (!document.body) return;
  const host = document.createElement('div');
  // Offscreen but laid out: chart canvases initialise from layout/offset sizes
  // and require the node to be connected while the renderer runs.
  host.style.position = 'fixed';
  host.style.left = '-100000px';
  host.style.top = '0';
  host.style.width = `${presentation.width}px`;
  host.style.height = `${presentation.height}px`;
  host.style.visibility = 'hidden';
  host.style.pointerEvents = 'none';
  host.style.contain = 'layout style paint';
  document.body.appendChild(host);
  let handle: SlideHandle | null = null;
  try {
    handle = renderThumbnail(presentation, task.index, host);
    if (!handle) return;
    try {
      await handle.ready;
    } catch {
      // Still attempt a DOM snapshot below.
    }
    if (isCancelled() || isThumbnailActive(task.key)) return;
    await nextAnimationFrame();
    if (isCancelled() || isThumbnailActive(task.key)) return;
    const raster = await captureSlideRaster(handle.element, {
      width: presentation.width,
      height: presentation.height,
      targetWidth: task.rasterWidth,
      quality: task.quality,
    });
    if (!raster || isCancelled() || isThumbnailActive(task.key)) return;
    const stored = await captureThumbnail(task.key, async () => raster);
    if (stored && !isCancelled()) {
      prefetchThumbnailImage(stored.key, stored.blob);
    }
  } catch {
    // Background warming never surfaces errors.
  } finally {
    if (handle) {
      try {
        handle.dispose();
      } catch {
        // Ignore dispose errors.
      }
    }
    host.replaceChildren();
    host.remove();
  }
}

const warmScheduler = new ThumbnailWarmScheduler<WarmThumbnailTask>({
  run: warmOneThumbnail,
  getKey: (task) => task.key,
  isPaused: isThumbnailWarmPaused,
});

/** Synchronous in-memory hot-cache check used by the fast display path. */
export function getThumbnailSync(key: string): ThumbnailCacheRecord | undefined {
  return defaultCache.peek(key);
}

/** Async cached-raster lookup (memory first, then IDB with in-flight dedupe). */
export function getThumbnail(key: string): Promise<ThumbnailCacheRecord | undefined> {
  return defaultCache.get(key);
}

/**
 * Bounded lookup for the display path: if storage stalls, fall back to the
 * live renderer instead of leaving the geometry preview waiting forever.
 */
export function lookupThumbnail(
  key: string,
  timeoutMs: number = 1200,
): Promise<ThumbnailCacheRecord | undefined> {
  const lookup = defaultCache.get(key);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (record: ThumbnailCacheRecord | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(record);
    };
    const timer = setTimeout(() => finish(undefined), timeoutMs);
    lookup.then(
      (record) => finish(record),
      () => finish(undefined),
    );
  });
}

export function storeThumbnail(
  key: string,
  image: ThumbnailImageData,
): Promise<ThumbnailCacheRecord> {
  return defaultCache.put(key, image);
}

/** Deduped capture + store: repeated mounts share one rasterization. */
export function captureThumbnail(
  key: string,
  capture: () => Promise<ThumbnailImageData | null>,
): Promise<ThumbnailCacheRecord | null> {
  return defaultCache.capture(key, capture);
}

export function removeThumbnail(key: string): Promise<void> {
  return defaultCache.remove(key);
}

/** Acquires a warm object URL lease for a cached thumbnail. */
export function acquireThumbnailImage(
  key: string,
  blob: Blob,
): ThumbnailObjectUrlLease {
  return defaultObjectUrls.acquire(key, blob);
}

/** Warms an object URL + decode for a cached thumbnail during idle time. */
export function prefetchThumbnailImage(key: string, blob: Blob): string | undefined {
  try {
    return defaultObjectUrls.prefetch(key, blob);
  } catch {
    return undefined;
  }
}

/** Looks up a cached raster and warms its object URL/decode; no rendering. */
export function prefetchThumbnail(key: string): Promise<boolean> {
  const hot = getThumbnailSync(key);
  if (hot) {
    prefetchThumbnailImage(hot.key, hot.blob);
    return Promise.resolve(true);
  }
  return defaultCache.get(key).then(
    (record) => {
      if (!record) return false;
      prefetchThumbnailImage(record.key, record.blob);
      return true;
    },
    () => false,
  );
}

export function pruneThumbnailObjectUrls(referenced: ReadonlySet<string>): number {
  return defaultObjectUrls.pruneUnreferenced(referenced);
}

export function clearThumbnailObjectUrls(): void {
  defaultObjectUrls.clear();
}

export function pruneUnreferencedThumbnails(
  referenced: ReadonlySet<string>,
): Promise<number> {
  defaultObjectUrls.pruneUnreferenced(referenced);
  return defaultCache.pruneUnreferenced(referenced);
}

/**
 * Deletes cache entries for versions/decks no longer present in any library
 * (including old format versions). Conservative: only unreferenced keys go.
 */
export function pruneThumbnailsForCollection(
  collection: LibraryCollection,
): Promise<number> {
  const referenced = referencedThumbnailKeys(collection.libraries);
  defaultObjectUrls.pruneUnreferenced(referenced);
  return defaultCache.pruneUnreferenced(referenced);
}

/** Clears persisted/memory rasters and revokes all warm object URLs. */
export async function clearThumbnailCache(): Promise<void> {
  warmScheduler.clear();
  await defaultCache.clear();
  defaultObjectUrls.clear();
}

export interface WarmLibraryOptions {
  limit?: number;
  profile?: ThumbnailRasterProfile;
}

/**
 * Queues bounded idle warming for a library's source-backed slides. Skips
 * currently visible/near cards and warm cache hits; persisted hits are checked
 * inside each idle task. Returns how many tasks were queued.
 */
export function warmThumbnailsForLibrary(
  library: SlideRepository,
  options: WarmLibraryOptions = {},
): number {
  ensureThumbnailWarmTracking();
  const profile = options.profile ?? thumbnailRasterProfile();
  const tasks = collectWarmThumbnailTasks([library], {
    profile,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  }).filter((task) => {
    if (isThumbnailActive(task.key)) return false;
    const hot = getThumbnailSync(task.key);
    if (hot) {
      prefetchThumbnailImage(hot.key, hot.blob);
      return false;
    }
    return true;
  });
  return warmScheduler.enqueue(tasks);
}

/** Warm the active library of a collection (after import/load/switch). */
export function warmThumbnailsForCollection(
  collection: LibraryCollection,
  options: WarmLibraryOptions = {},
): number {
  const active =
    collection.libraries.find((library) => library.id === collection.activeId) ??
    collection.libraries[0];
  if (!active) return 0;
  return warmThumbnailsForLibrary(active, options);
}

export function clearWarmThumbnailQueue(): void {
  warmScheduler.clear();
}
