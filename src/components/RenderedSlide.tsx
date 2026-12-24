import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PresentationData, SlideHandle } from '@aiden0z/pptx-renderer';
import {
  getCachedPresentation,
  getCachedPreviewPresentation,
  loadPresentation,
  loadPreviewPresentation,
  renderThumbnail,
  scheduleRenderTask,
  setRenderTaskPriority,
  type RenderPriority,
} from '../lib/render.ts';
import type { SlideSource } from '../lib/types.ts';
import {
  acquireThumbnailImage,
  captureSlideRaster,
  captureThumbnail,
  getThumbnailSync,
  lookupThumbnail,
  markThumbnailActive,
  removeThumbnail,
  scheduleThumbnailCapture,
  type ThumbnailCacheRecord,
  type ThumbnailImageData,
} from '../lib/thumbnails/index.ts';

interface RenderedSlideProps {
  source: SlideSource;
  /**
   * Pending package bytes for review previews. Kept in a separate in-memory
   * cache instead of the stored-deck store, so cancelling leaves no deck.
   */
  bytes?: ArrayBuffer | undefined;
  /** Stable cache key for the current slide version and raster profile. */
  cacheKey: string;
  /** Output raster width from the active DPR-aware profile. */
  rasterWidth: number;
  /** Encoder quality from the active raster profile. */
  rasterQuality: number;
  /** True while the card is inside the live-render band; false disposes stage. */
  active: boolean;
  /**
   * True while the card is in the wider near window (480px). Cached images
   * mount here; live `pptx-renderer` output still only starts when `active`.
   */
  cacheActive?: boolean;
  /** Reports the source slide's aspect ratio so the card can match it. */
  onAspect: (ratio: number) => void;
  /** Fires once the raster or real slide DOM is ready, retiring the preview. */
  onReady: () => void;
  /** Fires when the rendered/cached layer stops being ready (preview returns). */
  onNotReady?: () => void;
  /** Scheduler priority: visible cards jump ahead of overscan/deferred work. */
  priority?: RenderPriority;
}

type CacheState =
  | { status: 'checking'; key: string }
  | { status: 'hit'; key: string; record: ThumbnailCacheRecord }
  | { status: 'miss'; key: string };

function initialCacheState(cacheActive: boolean, cacheKey: string): CacheState | null {
  if (!cacheActive) return null;
  const hot = getThumbnailSync(cacheKey);
  return hot
    ? { status: 'hit', key: cacheKey, record: hot }
    : { status: 'checking', key: cacheKey };
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

interface CachedSlideImageProps {
  record: ThumbnailCacheRecord;
  onLoaded: (width: number, height: number) => void;
  onFailed: () => void;
}

/**
 * Leases a warm object URL from the bounded LRU (reusing the same URL across
 * remounts) and releases the lease on unmount/record change. The URL itself is
 * revoked only when the LRU evicts it, cache clear/prune drops it, or its last
 * active lease releases after eviction.
 */
function CachedSlideImage({ record, onLoaded, onFailed }: CachedSlideImageProps) {
  const [url, setUrl] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const onLoadedRef = useRef(onLoaded);
  const onFailedRef = useRef(onFailed);
  onLoadedRef.current = onLoaded;
  onFailedRef.current = onFailed;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let lease: { release: () => void } | null = null;
    try {
      const acquired = acquireThumbnailImage(record.key, record.blob);
      lease = acquired;
      setUrl(acquired.url);
    } catch {
      setUrl(null);
      if (aliveRef.current) onFailedRef.current();
    }
    return () => {
      if (lease) lease.release();
      setUrl(null);
    };
  }, [record]);

  if (!url) return null;

  return (
    <img
      className="rendered-slide__image"
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onLoad={(event) => {
        const image = event.currentTarget;
        const finish = () => {
          if (!aliveRef.current) return;
          const width = image.naturalWidth || record.width;
          const height = image.naturalHeight || record.height;
          onLoadedRef.current(width, height);
        };
        if (typeof image.decode === 'function') {
          image.decode().then(finish, finish);
        } else {
          finish();
        }
      }}
      onError={() => {
        if (aliveRef.current) onFailedRef.current();
      }}
    />
  );
}

/**
 * A faithful, browser-rendered thumbnail of the original slide. In the near
 * window it checks the persisted raster cache (memory synchronously, then
 * IndexedDB) and, on a hit, shows the warm `<img>` object URL without parsing
 * the deck or invoking pptx-renderer. On a miss inside the tight live band it
 * uses the existing scheduled live renderer path and captures a low-priority
 * raster for the next mount. It releases its object URL lease, handle, stage
 * children and observers when the card leaves.
 */
export const RenderedSlide = memo(function RenderedSlide({
  source,
  bytes,
  cacheKey,
  rasterWidth,
  rasterQuality,
  active,
  cacheActive = active,
  onAspect,
  onReady,
  onNotReady,
  priority = 'visible',
}: RenderedSlideProps) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<HTMLSpanElement>(null);
  const handleRef = useRef<SlideHandle | null>(null);
  const capturedKeyRef = useRef<string | null>(null);
  const [cacheState, setCacheState] = useState<CacheState | null>(() =>
    initialCacheState(cacheActive, cacheKey),
  );
  const [cachedLoadedFor, setCachedLoadedFor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{
    data: PresentationData;
    presentationKey: string;
  } | null>(null);
  const [width, setWidth] = useState(0);
  const priorityRef = useRef<RenderPriority>(priority);
  const activeTaskRef = useRef<(() => void) | null>(null);
  const [renderedFor, setRenderedFor] = useState<{
    presentation: PresentationData;
    deckId: string;
    index: number;
  } | null>(null);

  // Register near/visible cards so idle prewarming skips work already in hand.
  useEffect(() => {
    if (!cacheActive) return;
    return markThumbnailActive(cacheKey);
  }, [cacheActive, cacheKey]);

  // Fast path: synchronous memory peek first, then a deduped IDB lookup. A hit
  // never loads the presentation or invokes pptx-renderer. Runs in the wider
  // near window because cached `<img>` display is cheap.
  useEffect(() => {
    if (!cacheActive) {
      setCacheState((previous) => (previous === null ? previous : null));
      setCachedLoadedFor(null);
      return;
    }
    const hot = getThumbnailSync(cacheKey);
    if (hot) {
      setCacheState((previous) =>
        previous?.status === 'hit' &&
        previous.key === cacheKey &&
        previous.record.blob === hot.blob
          ? previous
          : { status: 'hit', key: cacheKey, record: hot },
      );
      return;
    }
    let cancelled = false;
    setCacheState((previous) =>
      previous?.status === 'checking' && previous.key === cacheKey
        ? previous
        : { status: 'checking', key: cacheKey },
    );
    void lookupThumbnail(cacheKey).then((record) => {
      if (cancelled) return;
      setCacheState(
        record
          ? { status: 'hit', key: cacheKey, record }
          : { status: 'miss', key: cacheKey },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, cacheActive]);

  const phase = cacheState !== null && cacheState.key === cacheKey ? cacheState : null;
  // Preview-only renders skip the raster cache, so a null phase means live.
  const shouldLive = active && (phase === null || phase.status === 'miss');
  const cachedRecord =
    cacheActive && phase?.status === 'hit' ? phase.record : null;

  // A failed/expired cached image falls back to the live renderer and drops the
  // bad entry so the next slide can repopulate it.
  const handleCachedFailed = useCallback(() => {
    setCachedLoadedFor(null);
    void removeThumbnail(cacheKey);
    setCacheState((previous) =>
      previous?.status === 'hit' && previous.key === cacheKey
        ? { status: 'miss', key: cacheKey }
        : previous,
    );
  }, [cacheKey]);

  const handleCachedLoaded = useCallback(
    (naturalWidth: number, naturalHeight: number) => {
      if (
        Number.isFinite(naturalWidth) &&
        Number.isFinite(naturalHeight) &&
        naturalWidth > 0 &&
        naturalHeight > 0
      ) {
        onAspect(naturalWidth / naturalHeight);
      }
      setCachedLoadedFor(cacheKey);
    },
    [cacheKey, onAspect],
  );

  useEffect(() => {
    const clearRendered = () =>
      setRenderedFor((previous) => (previous === null ? previous : null));
    if (!shouldLive) {
      clearRendered();
      setLoaded((previous) => (previous === null ? previous : null));
      return;
    }
    const cached = bytes
      ? getCachedPreviewPresentation(source.deckId)
      : getCachedPresentation(source.deckId);
    if (cached) {
      clearRendered();
      setLoaded((previous) =>
        previous?.data === cached && previous.presentationKey === source.deckId
          ? previous
          : { data: cached, presentationKey: source.deckId },
      );
      return;
    }
    let cancelled = false;
    clearRendered();
    setLoaded((previous) => (previous === null ? previous : null));
    const load = bytes
      ? loadPreviewPresentation(source.deckId, bytes)
      : loadPresentation(source.deckId);
    void load.then((data) => {
      if (cancelled || !data) return;
      setLoaded({ data, presentationKey: source.deckId });
    });
    return () => {
      cancelled = true;
    };
  }, [bytes, source.deckId, shouldLive]);

  const presentation =
    shouldLive && loaded !== null && loaded.presentationKey === source.deckId
      ? loaded.data
      : null;

  useEffect(() => {
    if (!cacheActive) return;
    if (cachedRecord) {
      const ratio = cachedRecord.width / cachedRecord.height;
      if (Number.isFinite(ratio) && ratio > 0) onAspect(ratio);
      return;
    }
    if (!presentation) return;
    const ratio = presentation.width / presentation.height;
    if (Number.isFinite(ratio) && ratio > 0) onAspect(ratio);
  }, [cacheActive, cachedRecord, presentation, onAspect]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame) frame.inert = true;
  }, []);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!active || !frame) return;
    const report = () => {
      const next = frame.getBoundingClientRect().width;
      if (!Number.isFinite(next) || next <= 0) return;
      setWidth((previous) => (Math.abs(previous - next) < 0.5 ? previous : next));
    };
    report();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', report);
      return () => window.removeEventListener('resize', report);
    }
    const observer = new ResizeObserver(report);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    priorityRef.current = priority;
    setRenderTaskPriority(activeTaskRef.current, priority);
  }, [priority]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !presentation || !active) return;
    let cancelled = false;
    let handle: SlideHandle | null = null;
    const cancel = scheduleRenderTask(
      () => {
        activeTaskRef.current = null;
        if (cancelled) return;
        handle = renderThumbnail(presentation, source.index, stage);
        if (handle) {
          handleRef.current = handle;
          setRenderedFor({
            presentation,
            deckId: source.deckId,
            index: source.index,
          });
        }
      },
      { priority: priorityRef.current },
    );
    activeTaskRef.current = cancel;
    return () => {
      cancelled = true;
      if (activeTaskRef.current === cancel) activeTaskRef.current = null;
      cancel();
      if (handleRef.current === handle) handleRef.current = null;
      handle?.dispose();
      handle = null;
      stage.replaceChildren();
    };
  }, [presentation, source.index, source.deckId, active]);

  const rendered =
    active &&
    presentation !== null &&
    renderedFor !== null &&
    renderedFor.presentation === presentation &&
    renderedFor.deckId === source.deckId &&
    renderedFor.index === source.index;

  // Capture once per live render, on an idle low-priority queue. The live
  // handle stays mounted while capture runs; leaving cancels queued work (or
  // suppresses storing a capture that was already past the clone step).
  useEffect(() => {
    if (!cacheActive || !active || !rendered || width <= 0 || !presentation) {
      capturedKeyRef.current = null;
      return;
    }
    if (capturedKeyRef.current === cacheKey) return;
    if (getThumbnailSync(cacheKey)) return;
    const liveHandle = handleRef.current;
    if (!liveHandle) return;
    capturedKeyRef.current = cacheKey;
    let cancelled = false;
    const cancelQueued = scheduleThumbnailCapture(async () => {
      if (cancelled) return;
      try {
        await liveHandle.ready;
      } catch {
        // Even if an async media task rejected, try the DOM snapshot once.
      }
      if (cancelled) return;
      await nextFrame();
      if (cancelled) return;
      await captureThumbnail(cacheKey, async (): Promise<ThumbnailImageData | null> => {
        if (cancelled) return null;
        const raster = await captureSlideRaster(liveHandle.element, {
          width: presentation.width,
          height: presentation.height,
          targetWidth: rasterWidth,
          quality: rasterQuality,
        });
        return cancelled ? null : raster;
      });
    });
    return () => {
      cancelled = true;
      cancelQueued();
    };
  }, [
    cacheActive,
    active,
    rendered,
    width,
    cacheKey,
    rasterWidth,
    rasterQuality,
    presentation,
    source.deckId,
    source.index,
  ]);

  const cachedReady = cachedRecord !== null && cachedLoadedFor === cacheKey;
  const liveReady = active && rendered && width > 0;
  const displayReady = cacheActive ? cachedReady || liveReady : liveReady;

  useEffect(() => {
    if (!displayReady) return;
    onReady();
    return () => {
      onNotReady?.();
    };
  }, [displayReady, onReady, onNotReady]);

  const scale = presentation && width > 0 ? width / presentation.width : 0;

  return (
    <span className="rendered-slide" ref={frameRef} aria-hidden>
      {cachedRecord ? (
        <CachedSlideImage
          record={cachedRecord}
          onLoaded={handleCachedLoaded}
          onFailed={handleCachedFailed}
        />
      ) : (
        <span
          className="rendered-slide__stage"
          ref={stageRef}
          style={
            presentation
              ? {
                  width: presentation.width,
                  height: presentation.height,
                  transform: `scale(${scale})`,
                  opacity: scale > 0 ? 1 : 0,
                }
              : { opacity: 0 }
          }
        />
      )}
    </span>
  );
});
