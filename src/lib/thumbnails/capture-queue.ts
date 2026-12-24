/**
 * Low-priority, bounded-concurrency queue for raster capture/save. Runs one
 * capture at a time when the browser is idle (or after a short timeout), so
 * thumbnail writes never compete with scroll/input or a burst of renders.
 */
export const MAX_CONCURRENT_CAPTURES = 1;
export const CAPTURE_IDLE_TIMEOUT_MS = 2000;
export const CAPTURE_FALLBACK_DELAY_MS = 120;

type IdleDeadline = { didTimeout: boolean; timeRemaining: () => number };
type IdleCallback = (deadline: IdleDeadline) => void;
interface IdleWindow {
  requestIdleCallback?: (callback: IdleCallback, options?: { timeout?: number }) => number;
  cancelIdleCallback?: (id: number) => void;
}

interface QueuedCapture {
  run: () => Promise<void>;
  cancelled: boolean;
}

const queue: QueuedCapture[] = [];
let running = false;
let scheduled: { cancel: () => void } | null = null;

function scheduleIdle(callback: () => void): { cancel: () => void } {
  const idle = typeof window !== 'undefined' ? (window as unknown as IdleWindow) : null;
  if (idle && typeof idle.requestIdleCallback === 'function') {
    const id = idle.requestIdleCallback(() => callback(), {
      timeout: CAPTURE_IDLE_TIMEOUT_MS,
    });
    return {
      cancel: () => {
        if (typeof idle.cancelIdleCallback === 'function') idle.cancelIdleCallback(id);
      },
    };
  }
  const id = setTimeout(callback, CAPTURE_FALLBACK_DELAY_MS);
  return { cancel: () => clearTimeout(id) };
}

function scheduleNext(): void {
  if (running || scheduled !== null || queue.length === 0) return;
  scheduled = scheduleIdle(() => {
    scheduled = null;
    void drain();
  });
}

async function drain(): Promise<void> {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  if (next.cancelled) {
    scheduleNext();
    return;
  }
  running = true;
  try {
    await next.run();
  } catch {
    // Capture failures are expected (unsupported canvas/foreignObject); skip.
  } finally {
    running = false;
    scheduleNext();
  }
}

/**
 * Queues work and returns a cancel function. Cancelling before the idle slot
 * starts removes the task entirely; once running it is the task's job to check
 * its own cancellation flag before writing to the cache.
 */
export function scheduleThumbnailCapture(run: () => Promise<void>): () => void {
  const entry: QueuedCapture = { run, cancelled: false };
  queue.push(entry);
  scheduleNext();
  return () => {
    entry.cancelled = true;
    const index = queue.indexOf(entry);
    if (index !== -1) queue.splice(index, 1);
  };
}
