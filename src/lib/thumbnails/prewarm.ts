import type { SlideRepository } from '../types.ts';
import { currentVersion } from '../selection.ts';
import { thumbnailCacheKey } from './keying.ts';
import { thumbnailRasterProfile, type ThumbnailRasterProfile } from './profile.ts';

/** Bound per import/library pass so warming can never become runaway work. */
export const THUMBNAIL_WARM_MAX_TASKS = 120;
export const THUMBNAIL_WARM_SCROLL_PAUSE_MS = 700;

export interface WarmThumbnailTask {
  key: string;
  deckId: string;
  index: number;
  rasterWidth: number;
  quality: number;
  formatVersion: number;
}

export interface CollectWarmTasksOptions {
  profile?: ThumbnailRasterProfile;
  limit?: number;
}

/**
 * Builds a deterministic, deduped, bounded list of source-backed slides to
 * prewarm for the current library/profile. Source-less fallback slides are
 * skipped because they have no renderer path to warm.
 */
export function collectWarmThumbnailTasks(
  libraries: readonly SlideRepository[],
  options: CollectWarmTasksOptions = {},
): WarmThumbnailTask[] {
  const profile = options.profile ?? thumbnailRasterProfile();
  const requestedLimit = options.limit;
  const limit =
    requestedLimit !== undefined &&
    Number.isFinite(requestedLimit) &&
    requestedLimit >= 0
      ? Math.floor(requestedLimit)
      : THUMBNAIL_WARM_MAX_TASKS;
  const tasks: WarmThumbnailTask[] = [];
  const seen = new Set<string>();
  if (limit === 0) return tasks;
  outer: for (const library of libraries) {
    for (const slide of library.slides) {
      const version = currentVersion(slide);
      const source = version.source;
      if (!source) continue;
      const key = thumbnailCacheKey(slide, version, { profile });
      if (seen.has(key)) continue;
      seen.add(key);
      tasks.push({
        key,
        deckId: source.deckId,
        index: source.index,
        rasterWidth: profile.width,
        quality: profile.quality,
        formatVersion: profile.formatVersion,
      });
      if (tasks.length >= limit) break outer;
    }
  }
  return tasks;
}

const activeKeys = new Map<string, number>();

/**
 * Marks a card/key as currently visible/near so prewarming skips it. Returns
 * an idempotent unregister function.
 */
export function markThumbnailActive(key: string): () => void {
  activeKeys.set(key, (activeKeys.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeKeys.get(key) ?? 0) - 1;
    if (next <= 0) activeKeys.delete(key);
    else activeKeys.set(key, next);
  };
}

export function isThumbnailActive(key: string): boolean {
  return (activeKeys.get(key) ?? 0) > 0;
}

let lastScrollAt = -Infinity;
let trackingInstalled = false;

function noteScroll(): void {
  lastScrollAt = Date.now();
}

/** Installs passive scroll/visibility listeners used to pause warm work. */
export function ensureThumbnailWarmTracking(): void {
  if (trackingInstalled || typeof window === 'undefined') return;
  trackingInstalled = true;
  window.addEventListener('scroll', noteScroll, { passive: true, capture: true });
  window.addEventListener('wheel', noteScroll, { passive: true, capture: true });
  window.addEventListener('touchmove', noteScroll, { passive: true, capture: true });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', noteScroll);
  }
}

export function isThumbnailWarmPaused(now: number = Date.now()): boolean {
  if (typeof document !== 'undefined') {
    if (document.hidden || document.visibilityState === 'hidden') return true;
  }
  return now - lastScrollAt < THUMBNAIL_WARM_SCROLL_PAUSE_MS;
}

/** Test helper: forget recent scroll activity. */
export function resetThumbnailWarmPauseForTests(): void {
  lastScrollAt = -Infinity;
}

export type WarmSchedule = (callback: () => void) => () => void;

export interface ThumbnailWarmSchedulerOptions<T> {
  run: (item: T, isCancelled: () => boolean) => Promise<void>;
  getKey?: (item: T) => string;
  maxQueue?: number;
  isPaused?: () => boolean;
  scheduleIdle?: WarmSchedule;
  scheduleRetry?: WarmSchedule;
}

function defaultScheduleIdle(callback: () => void): () => void {
  if (typeof window !== 'undefined') {
    const idleWindow = window as unknown as {
      requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleWindow.requestIdleCallback === 'function') {
      const id = idleWindow.requestIdleCallback(() => callback(), { timeout: 2000 });
      return () => {
        if (typeof idleWindow.cancelIdleCallback === 'function') {
          idleWindow.cancelIdleCallback(id);
        }
      };
    }
  }
  const id = setTimeout(callback, 250);
  return () => clearTimeout(id);
}

function defaultScheduleRetry(callback: () => void): () => void {
  const id = setTimeout(callback, 500);
  return () => clearTimeout(id);
}

interface QueuedWarm<T> {
  item: T;
  key: string | undefined;
  cancelled: boolean;
}

/**
 * Pure-ish FIFO idle warm scheduler: one task at a time, bounded queue,
 * deduped by key, paused while isPaused() is true (retrying later rather than
 * spinning), and cancellable via clear/dispose. Errors from tasks are ignored.
 */
export class ThumbnailWarmScheduler<T> {
  private readonly run: (item: T, isCancelled: () => boolean) => Promise<void>;
  private readonly getKey: ((item: T) => string) | null;
  private readonly maxQueue: number;
  private readonly isPaused: () => boolean;
  private readonly scheduleIdle: WarmSchedule;
  private readonly scheduleRetry: WarmSchedule;
  private readonly queue: QueuedWarm<T>[] = [];
  private readonly pendingKeys = new Set<string>();
  private runningEntry: QueuedWarm<T> | null = null;
  private running = false;
  private disposed = false;
  private scheduledCancel: (() => void) | null = null;

  constructor(options: ThumbnailWarmSchedulerOptions<T>) {
    this.run = options.run;
    this.getKey = options.getKey ?? null;
    this.maxQueue = Math.max(
      1,
      options.maxQueue &&
        Number.isFinite(options.maxQueue) &&
        options.maxQueue > 0
        ? Math.floor(options.maxQueue)
        : THUMBNAIL_WARM_MAX_TASKS,
    );
    this.isPaused = options.isPaused ?? (() => false);
    this.scheduleIdle = options.scheduleIdle ?? defaultScheduleIdle;
    this.scheduleRetry = options.scheduleRetry ?? defaultScheduleRetry;
  }

  get pendingCount(): number {
    return this.queue.length;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Enqueues items in order, skipping duplicates already queued/running. */
  enqueue(items: readonly T[]): number {
    if (this.disposed) return 0;
    let added = 0;
    for (const item of items) {
      if (this.queue.length >= this.maxQueue) break;
      const key = this.getKey ? this.getKey(item) : undefined;
      if (key !== undefined) {
        if (this.pendingKeys.has(key)) continue;
        if (this.runningEntry?.key === key) continue;
        this.pendingKeys.add(key);
      }
      this.queue.push({ item, key, cancelled: false });
      added += 1;
    }
    if (added > 0) this.scheduleNext();
    return added;
  }

  /** Cancels queued work (and asks a running task to stop) without disposing. */
  clear(): void {
    for (const entry of this.queue) {
      entry.cancelled = true;
      if (entry.key !== undefined) this.pendingKeys.delete(entry.key);
    }
    this.queue.length = 0;
    if (this.runningEntry) this.runningEntry.cancelled = true;
    this.cancelScheduled();
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private cancelScheduled(): void {
    if (!this.scheduledCancel) return;
    const cancel = this.scheduledCancel;
    this.scheduledCancel = null;
    try {
      cancel();
    } catch {
      // Ignore cancel failures.
    }
  }

  private scheduleNext(): void {
    if (this.disposed || this.running || this.scheduledCancel !== null) return;
    if (this.queue.length === 0) return;
    const paused = this.isPaused();
    this.scheduledCancel = (paused ? this.scheduleRetry : this.scheduleIdle)(() => {
      this.scheduledCancel = null;
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.disposed || this.running) return;
    if (this.queue.length === 0) return;
    if (this.isPaused()) {
      this.scheduleNext();
      return;
    }
    const entry = this.queue.shift();
    if (!entry) return;
    if (entry.key !== undefined) this.pendingKeys.delete(entry.key);
    if (entry.cancelled) {
      this.scheduleNext();
      return;
    }
    this.running = true;
    this.runningEntry = entry;
    try {
      await this.run(entry.item, () => entry.cancelled || this.disposed);
    } catch {
      // Warming errors are silently skipped.
    } finally {
      this.running = false;
      if (this.runningEntry === entry) this.runningEntry = null;
      if (!this.disposed && this.queue.length > 0) this.scheduleNext();
    }
  }
}
