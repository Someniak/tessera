import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * How far outside the viewport a thumbnail starts mounting its heavy layers.
 * Large enough that fast scrolling is covered by the captured geometry preview
 * before the real render arrives, small enough that only a screenful or two of
 * cards keep rendered DOM alive.
 */
export const DEFAULT_VIEWPORT_MARGIN = 480;

/** IntersectionObserver rootMargin string for a pixel expansion of the viewport. */
export function viewportMargin(px: number = DEFAULT_VIEWPORT_MARGIN): string {
  const value = Number.isFinite(px) ? Math.max(0, px) : DEFAULT_VIEWPORT_MARGIN;
  return `${value}px`;
}

type NearListener = (near: boolean) => void;

interface SharedObserver {
  observer: IntersectionObserver;
  listeners: Map<Element, Set<NearListener>>;
}

const sharedObservers = new Map<string, SharedObserver>();

/**
 * One IntersectionObserver per rootMargin for the whole library instead of one
 * per card. Entries are added/removed as cards mount and leave the list.
 */
function getSharedObserver(rootMargin: string): SharedObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  const existing = sharedObservers.get(rootMargin);
  if (existing) return existing;

  const listeners = new Map<Element, Set<NearListener>>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const callbacks = listeners.get(entry.target);
        if (!callbacks) continue;
        const near = entry.isIntersecting || entry.intersectionRatio > 0;
        for (const callback of [...callbacks]) callback(near);
      }
    },
    { rootMargin },
  );
  const shared: SharedObserver = { observer, listeners };
  sharedObservers.set(rootMargin, shared);
  return shared;
}

function observeNear(
  element: Element,
  rootMargin: string,
  listener: NearListener,
): () => void {
  const shared = getSharedObserver(rootMargin);
  if (!shared) {
    // No IntersectionObserver (old embedded browser or jsdom): behave like the
    // eager renderer and keep every thumbnail mounted.
    listener(true);
    return () => {};
  }

  let callbacks = shared.listeners.get(element);
  if (!callbacks) {
    callbacks = new Set<NearListener>();
    shared.listeners.set(element, callbacks);
    shared.observer.observe(element);
  }
  callbacks.add(listener);

  return () => {
    const current = shared.listeners.get(element);
    if (!current) return;
    current.delete(listener);
    if (current.size > 0) return;
    shared.listeners.delete(element);
    if (shared.listeners.size === 0) {
      shared.observer.disconnect();
      sharedObservers.delete(rootMargin);
    } else {
      shared.observer.unobserve(element);
    }
  };
}

export interface NearViewportState<T extends Element> {
  ref: RefObject<T>;
  /** True while the element is inside the viewport plus the rootMargin. */
  near: boolean;
}

/**
 * Tracks whether an element is near the viewport. Unlike the old one-way
 * latch, `near` turns false again when the element scrolls far away so callers
 * can unmount and dispose their heavy content.
 */
export function useNearViewport<T extends Element = HTMLSpanElement>(
  rootMargin: string = viewportMargin(),
): NearViewportState<T> {
  const ref = useRef<T>(null);
  const [near, setNear] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeNear(element, rootMargin, (isNear) => {
      setNear((previous) => (previous === isNear ? previous : isNear));
    });
  }, [rootMargin]);

  return { ref, near };
}

export interface ViewportTierState<T extends Element> {
  ref: RefObject<T>;
  /** One boolean per requested margin, in the same order. */
  near: readonly boolean[];
}

/**
 * Tracks one element against several viewport margins at once. Used for
 * thumbnails: geometry previews mount in a wider near window while expensive
 * real-slide rendering only activates in a tighter viewport band.
 */
export function useNearViewportTiers<T extends Element = HTMLSpanElement>(
  margins: readonly number[],
): ViewportTierState<T> {
  const key = margins.join(',');
  const ref = useRef<T>(null);
  const [near, setNear] = useState<readonly boolean[]>(() =>
    margins.map(() => typeof IntersectionObserver === 'undefined'),
  );

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const parsed = key
      .split(',')
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value));
    if (parsed.length === 0) return;
    const cleanups = parsed.map((px, index) =>
      observeNear(element, viewportMargin(px), (isNear) => {
        setNear((previous) => {
          if (previous[index] === isNear) return previous;
          const next = [...previous];
          next[index] = isNear;
          return next;
        });
      }),
    );
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [key]);

  return { ref, near };
}
