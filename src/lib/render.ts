import {
  buildPresentation,
  parseZipLazyMedia,
  renderSlide,
  type PresentationData,
  type SlideHandle,
} from '@aiden0z/pptx-renderer';
import { getDeck } from './decks.ts';

/**
 * Preview rendering runs entirely in the browser: the original package is
 * parsed once per deck and slides are drawn as HTML/SVG. There is no server,
 * no upload and no extra native dependency.
 */

/** Parsed decks retained in memory; least-recently-used entries are evicted. */
export const MAX_CACHED_PRESENTATIONS = 6;
/** Parsed review-only packages retained in memory, separate from saved decks. */
export const MAX_CACHED_PREVIEW_PRESENTATIONS = 4;

const presentations = new Map<string, Promise<PresentationData | null>>();
const loadedPresentations = new Map<string, PresentationData>();
const previewPresentations = new Map<string, Promise<PresentationData | null>>();
const loadedPreviewPresentations = new Map<string, PresentationData>();

async function parsePresentationBytes(
  bytes: ArrayBuffer,
): Promise<PresentationData | null> {
  try {
    // Lazy media keeps image bytes indexed instead of decoded up front;
    // lazy slides defers shape/table/chart parsing until a slide renders.
    const files = await parseZipLazyMedia(bytes);
    return buildPresentation(files, { lazySlides: true });
  } catch {
    return null;
  }
}

function evictOldestPresentations(): void {
  while (loadedPresentations.size > MAX_CACHED_PRESENTATIONS) {
    const oldest = loadedPresentations.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    loadedPresentations.delete(oldest);
    presentations.delete(oldest);
  }
}

function cacheLoadedPresentation(deckId: string, presentation: PresentationData): void {
  loadedPresentations.delete(deckId);
  loadedPresentations.set(deckId, presentation);
  evictOldestPresentations();
}

function touchLoadedPresentation(deckId: string, presentation: PresentationData): void {
  loadedPresentations.delete(deckId);
  loadedPresentations.set(deckId, presentation);
}

export function loadPresentation(deckId: string): Promise<PresentationData | null> {
  const loaded = loadedPresentations.get(deckId);
  if (loaded) {
    touchLoadedPresentation(deckId, loaded);
    return Promise.resolve(loaded);
  }
  const existing = presentations.get(deckId);
  if (existing) {
    presentations.delete(deckId);
    presentations.set(deckId, existing);
    return existing;
  }
  const pending = (async () => {
    const deck = getDeck(deckId);
    if (!deck) return null;
    const presentation = await parsePresentationBytes(deck.bytes);
    if (presentation) cacheLoadedPresentation(deckId, presentation);
    return presentation;
  })();
  presentations.set(deckId, pending);
  void pending.then((result) => {
    if (result === null && presentations.get(deckId) === pending) {
      presentations.delete(deckId);
    }
  });
  return pending;
}

/** Already-parsed presentation, so re-entering the viewport renders without a flash. */
export function getCachedPresentation(deckId: string): PresentationData | null {
  const loaded = loadedPresentations.get(deckId);
  if (!loaded) return null;
  touchLoadedPresentation(deckId, loaded);
  return loaded;
}

function evictOldestPreviewPresentations(): void {
  while (loadedPreviewPresentations.size > MAX_CACHED_PREVIEW_PRESENTATIONS) {
    const oldest = loadedPreviewPresentations.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    loadedPreviewPresentations.delete(oldest);
    previewPresentations.delete(oldest);
  }
}

/**
 * Parses an in-memory package for review previews without registering it as a
 * stored deck. Keyed separately so pending bytes never appear in exports and
 * can be cleared when the review closes.
 */
export function loadPreviewPresentation(
  key: string,
  bytes: ArrayBuffer,
): Promise<PresentationData | null> {
  const loaded = loadedPreviewPresentations.get(key);
  if (loaded) {
    loadedPreviewPresentations.delete(key);
    loadedPreviewPresentations.set(key, loaded);
    return Promise.resolve(loaded);
  }
  const existing = previewPresentations.get(key);
  if (existing) {
    previewPresentations.delete(key);
    previewPresentations.set(key, existing);
    return existing;
  }
  const pending = (async () => {
    const presentation = await parsePresentationBytes(bytes);
    if (presentation) {
      loadedPreviewPresentations.set(key, presentation);
      evictOldestPreviewPresentations();
    }
    return presentation;
  })();
  previewPresentations.set(key, pending);
  void pending.then((result) => {
    if (result === null && previewPresentations.get(key) === pending) {
      previewPresentations.delete(key);
    }
  });
  return pending;
}

export function getCachedPreviewPresentation(key: string): PresentationData | null {
  const loaded = loadedPreviewPresentations.get(key);
  if (!loaded) return null;
  loadedPreviewPresentations.delete(key);
  loadedPreviewPresentations.set(key, loaded);
  return loaded;
}

export function clearPreviewPresentations(): void {
  previewPresentations.clear();
  loadedPreviewPresentations.clear();
}

/** Drop parsed presentations for deck ids no longer referenced by any slide. */
export function prunePresentationCache(referencedDeckIds: ReadonlySet<string>): void {
  for (const deckId of [...presentations.keys()]) {
    if (referencedDeckIds.has(deckId)) continue;
    presentations.delete(deckId);
    loadedPresentations.delete(deckId);
  }
}

/** Test helper: forget every parsed presentation. */
export function resetPresentationCache(): void {
  presentations.clear();
  loadedPresentations.clear();
  clearPreviewPresentations();
}

export function renderThumbnail(
  presentation: PresentationData,
  index: number,
  host: HTMLElement,
): SlideHandle | null {
  const slide = presentation.slides[index];
  if (!slide) return null;
  const handle = renderSlide(presentation, slide, { externalMedia: 'block' });
  host.appendChild(handle.element);
  normaliseSymbolBullets(handle.element);
  return handle;
}

/** At most this many slide handles are rendered per animation frame. */
export const MAX_RENDERS_PER_FRAME = 2;
/** Stop starting new renders in a frame once this time budget is spent. */
export const RENDER_FRAME_BUDGET_MS = 6;

export type RenderPriority = 'visible' | 'near' | 'deferred';

const PRIORITY_RANK: Record<RenderPriority, number> = {
  visible: 0,
  near: 1,
  deferred: 2,
};

interface RenderTask {
  task: () => void;
  priority: number;
  sequence: number;
  cancelled: boolean;
}

const taskQueue: RenderTask[] = [];
let nextSequence = 0;
let scheduledFrame: { cancel: () => void } | null = null;

function now(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function priorityRank(priority: RenderPriority | number | undefined): number {
  if (typeof priority === 'number') {
    return Number.isFinite(priority) ? priority : PRIORITY_RANK.near;
  }
  return PRIORITY_RANK[priority ?? 'near'];
}

function requestFrame(callback: () => void): { cancel: () => void } {
  if (
    typeof requestAnimationFrame === 'function' &&
    typeof cancelAnimationFrame === 'function'
  ) {
    const id = requestAnimationFrame(callback);
    return { cancel: () => cancelAnimationFrame(id) };
  }
  const id = setTimeout(callback, 0);
  return { cancel: () => clearTimeout(id) };
}

function takeNextTask(): RenderTask | null {
  let bestIndex = -1;
  for (let index = 0; index < taskQueue.length; index += 1) {
    const candidate = taskQueue[index]!;
    if (candidate.cancelled) continue;
    if (bestIndex === -1) {
      bestIndex = index;
      continue;
    }
    const best = taskQueue[bestIndex]!;
    if (
      candidate.priority < best.priority ||
      (candidate.priority === best.priority &&
        candidate.sequence < best.sequence)
    ) {
      bestIndex = index;
    }
  }
  if (bestIndex === -1) {
    taskQueue.length = 0;
    return null;
  }
  const [entry] = taskQueue.splice(bestIndex, 1);
  return entry ?? null;
}

function scheduleNextFrame(): void {
  if (scheduledFrame !== null || taskQueue.length === 0) return;
  scheduledFrame = requestFrame(() => {
    scheduledFrame = null;
    const frameStart = now();
    let rendered = 0;
    while (rendered < MAX_RENDERS_PER_FRAME && taskQueue.length > 0) {
      if (rendered > 0 && now() - frameStart >= RENDER_FRAME_BUDGET_MS) break;
      const entry = takeNextTask();
      if (!entry) break;
      if (entry.cancelled) continue;
      rendered += 1;
      try {
        entry.task();
      } catch {
        // A failed slide render leaves the captured preview/fallback visible.
      }
    }
    if (taskQueue.length > 0) scheduleNextFrame();
  });
}

export interface ScheduleRenderOptions {
  /** Higher-priority work runs before queued overscan/deferred renders. */
  priority?: RenderPriority | number;
}

const taskByCancel = new WeakMap<() => void, RenderTask>();

/**
 * Queue a synchronous slide render for the next animation frame, throttled by
 * a per-frame count and time budget. Priority ordering keeps visible cards
 * ahead of overscan cards that queued first. Returns a cancel function;
 * cancelling a queued task prevents the render work entirely.
 */
export function scheduleRenderTask(
  task: () => void,
  options: ScheduleRenderOptions = {},
): () => void {
  const entry: RenderTask = {
    task,
    priority: priorityRank(options.priority),
    sequence: nextSequence,
    cancelled: false,
  };
  nextSequence += 1;
  taskQueue.push(entry);
  scheduleNextFrame();
  const cancel = () => {
    if (entry.cancelled) return;
    entry.cancelled = true;
    const index = taskQueue.indexOf(entry);
    if (index !== -1) taskQueue.splice(index, 1);
  };
  taskByCancel.set(cancel, entry);
  return cancel;
}

/**
 * Re-ranks an already-queued task (for example when an overscan card scrolls
 * into the real viewport) without cancelling or redoing its work.
 */
export function setRenderTaskPriority(
  cancel: (() => void) | null | undefined,
  priority: RenderPriority | number,
): void {
  if (!cancel) return;
  const entry = taskByCancel.get(cancel);
  if (!entry || entry.cancelled) return;
  entry.priority = priorityRank(priority);
}

/**
 * PowerPoint bullet runs use symbol fonts (Wingdings/Symbol). Browsers lack
 * them, so the raw character leaks through. Map the common bullets to Unicode
 * and drop the symbol font; export is unaffected because it copies the XML.
 */
const SYMBOL_BULLETS: Record<string, string> = {
  '\u00d8': '\u27a2', // Ø -> ➢
  '\u00fc': '\u2714', // ü -> ✔
  '\u00a7': '\u25a0', // § -> ■
  n: '\u25a0',
  l: '\u25cf',
  u: '\u25c6',
  v: '\u2714',
  w: '\u25c6',
  q: '\u2751',
};

const SYMBOL_FONT = /wingdings|webdings|symbol/i;
const SYMBOL_BULLET_ENTRIES = Object.entries(SYMBOL_BULLETS);
const SYMBOL_SPECIFIC_TEXT = /[\u00d8\u00fc\u00a7]/;
const SYMBOL_LEADING_KEY = new Set(['n', 'l', 'u', 'v', 'w', 'q']);

function parentInlineFontFamily(node: Text, root: HTMLElement): string | null {
  let element = node.parentElement;
  while (element) {
    const inline = element.style?.fontFamily;
    if (inline) return inline;
    const attr = element.getAttribute?.('font-family');
    if (attr) return attr;
    if (element === root) break;
    element = element.parentElement;
  }
  return null;
}

function looksLikeSymbolText(text: string): boolean {
  if (SYMBOL_SPECIFIC_TEXT.test(text)) return true;
  const trimmed = text.trimStart();
  return trimmed.length > 0 && SYMBOL_LEADING_KEY.has(trimmed[0] ?? '');
}

export function normaliseSymbolBullets(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!(node instanceof Text)) continue;
    const original = node.textContent ?? '';
    if (original === '') continue;
    const parent = node.parentElement;
    if (!parent) continue;

    // The renderer emits font-family inline on bullet/run/paragraph spans.
    // Check that first: it avoids a forced style/layout query per text node.
    const inlineFamily = parentInlineFontFamily(node, root);
    if (inlineFamily !== null) {
      if (!SYMBOL_FONT.test(inlineFamily)) continue;
    } else {
      if (!looksLikeSymbolText(original)) continue;
      const computedFamily = getComputedStyle(parent).fontFamily;
      if (!SYMBOL_FONT.test(computedFamily)) continue;
    }

    let text = original;
    let changed = false;
    for (const [from, to] of SYMBOL_BULLET_ENTRIES) {
      if (text.includes(from)) {
        text = text.split(from).join(to);
        changed = true;
      }
    }
    if (!changed) continue;
    node.textContent = text;
    parent.style.fontFamily = 'Arial, Helvetica, sans-serif';
  }
}
