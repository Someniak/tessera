import { memo, useCallback, useEffect, useState } from 'react';
import type { Slide, SlideSource, SlideVersion } from '../lib/types.ts';
import { currentVersion } from '../lib/selection.ts';
import { resolvedVisual } from '../lib/classify.ts';
import { DEFAULT_SLIDE_ASPECT, thumbnailAspect } from '../lib/thumbnail.ts';
import { useNearViewportTiers } from '../lib/viewport.ts';
import { AlertIcon, LeafIcon } from './icons.tsx';
import { SlidePreviewCanvas } from './SlidePreview.tsx';
import { RenderedSlide } from './RenderedSlide.tsx';
import {
  thumbnailCacheKey,
  thumbnailRasterProfile,
} from '../lib/thumbnails/index.ts';

interface SlideThumbProps {
  slide: Slide;
  /** Render a historical version instead of the slide's current version. */
  versionOverride?: SlideVersion | undefined;
}

/** Geometry preview mounts a little outside the viewport. */
export const THUMBNAIL_PREVIEW_MARGIN = 480;
/** Real pptx-renderer output only activates in a tight viewport band. */
export const THUMBNAIL_RENDER_MARGIN = 160;

/**
 * A rendition of the slide: the original package rendered in the browser when
 * available, otherwise the captured geometry or the stylised CSS stand-in.
 * Far from the viewport only an aspect-ratio placeholder stays in the DOM; the
 * heavy preview and rendered-slide layers mount while near and are disposed
 * again when the card scrolls away.
 */
export const SlideThumb = memo(function SlideThumb({ slide, versionOverride }: SlideThumbProps) {
  const version = versionOverride ?? currentVersion(slide);
  const rasterProfile = thumbnailRasterProfile();
  const cacheKey = thumbnailCacheKey(slide, version, { profile: rasterProfile });
  const { ref, near: tiers } = useNearViewportTiers<HTMLSpanElement>([
    THUMBNAIL_PREVIEW_MARGIN,
    THUMBNAIL_RENDER_MARGIN,
    0,
  ]);
  const near = tiers[0] ?? false;
  const renderNear = tiers[1] ?? false;
  const visible = tiers[2] ?? false;
  const [aspect, setAspect] = useState<number | null>(null);
  const [readySource, setReadySource] = useState<SlideSource | null>(null);
  const preview = version.preview;
  const source = version.source;
  const hasPreview = preview !== undefined;
  const previewAspect = hasPreview ? thumbnailAspect(preview) : null;
  const ratio = previewAspect ?? aspect ?? DEFAULT_SLIDE_ASPECT;

  const onAspect = useCallback(
    (next: number) => {
      if (hasPreview) return;
      if (!Number.isFinite(next) || next <= 0) return;
      setAspect((previous) =>
        previous !== null && Math.abs(previous - next) < 1e-4 ? previous : next,
      );
    },
    [hasPreview],
  );

  const onReady = useCallback(() => {
    if (!source) return;
    setReadySource((previous) => (previous === source ? previous : source));
  }, [source]);

  const onNotReady = useCallback(() => {
    if (!source) return;
    setReadySource((previous) => (previous === source ? null : previous));
  }, [source]);

  useEffect(() => {
    if (!near) {
      setReadySource((previous) => (previous === null ? previous : null));
    }
  }, [near]);

  // Retire the preview while a cached `<img>` or live stage is ready in the
  // near window; when the card leaves, the geometry preview takes over again.
  const renderedReady = near && source !== undefined && readySource === source;

  return (
    <span
      className="thumb-wrap"
      ref={ref}
      style={{ aspectRatio: String(ratio) }}
    >
      {!near ? (
        <span className="thumb thumb--placeholder" aria-hidden="true" />
      ) : (
        <>
          {renderedReady ? null : hasPreview ? (
            <span className="thumb thumb--preview">
              <SlidePreviewCanvas preview={preview} />
            </span>
          ) : (
            <Fallback slide={slide} title={version.title} />
          )}
          {near && source ? (
            <RenderedSlide
              source={source}
              cacheKey={cacheKey}
              rasterWidth={rasterProfile.width}
              rasterQuality={rasterProfile.quality}
              active={renderNear}
              cacheActive={near}
              priority={visible ? 'visible' : 'deferred'}
              onAspect={onAspect}
              onReady={onReady}
              onNotReady={onNotReady}
            />
          ) : null}
        </>
      )}
    </span>
  );
});

function Fallback({ slide, title }: { slide: Slide; title: string }) {
  const visual = resolvedVisual(slide);
  return (
    <span className="thumb" data-visual={visual}>
      {visual === 'image' ? (
        <span className="thumb__image">{slide.imageLabel ?? title}</span>
      ) : (
        <Content visual={visual} title={title} />
      )}
    </span>
  );
}

function Content({ visual, title }: { visual: Slide['visual']; title: string }) {
  switch (visual) {
    case 'title':
      return (
        <>
          <span className="thumb__label">{title}</span>
          <span className="thumb__line thumb__line--short" />
          <svg className="thumb__wave" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
            <path d="M0 40V16c22 0 34 16 56 16s26-10 44-10v18Z" fill="#cfdff7" />
            <path d="M0 40V26c18 0 30 14 52 14s30-6 48-6v6Z" fill="#9dc0ee" />
          </svg>
        </>
      );

    case 'agenda':
      return (
        <span className="thumb__agenda">
          <span className="thumb__label">{title}</span>
          {[0, 1, 2].map((i) => (
            <span className="thumb__agenda-row" key={i}>
              <span className="thumb__dot" />
              <span className="thumb__line" style={{ width: `${70 - i * 12}%` }} />
            </span>
          ))}
        </span>
      );

    case 'chart':
      return (
        <>
          <span className="thumb__label">{title}</span>
          <span className="thumb__bars">
            {[38, 58, 46, 78].map((h, i) => (
              <span className="thumb__bar" key={i} style={{ height: `${h}%` }} />
            ))}
          </span>
        </>
      );

    case 'donut':
      return (
        <span className="thumb__agenda-row">
          <span className="thumb__donut" />
          <span style={{ flex: 1 }}>
            <span className="thumb__line" />
            <span className="thumb__line thumb__line--short" style={{ marginTop: 5 }} />
          </span>
        </span>
      );

    case 'warning':
      return (
        <span className="thumb__agenda-row">
          <span className="thumb__icon thumb__icon--warning">
            <AlertIcon size={15} strokeWidth={2.2} />
          </span>
          <span style={{ flex: 1 }}>
            <span className="thumb__line" />
            <span className="thumb__line thumb__line--short" style={{ marginTop: 5 }} />
          </span>
        </span>
      );

    case 'leaf':
      return (
        <span className="thumb__agenda-row">
          <span className="thumb__icon thumb__icon--leaf">
            <LeafIcon size={15} strokeWidth={2.2} />
          </span>
          <span style={{ flex: 1 }}>
            <span className="thumb__line" />
            <span className="thumb__line thumb__line--short" style={{ marginTop: 5 }} />
          </span>
        </span>
      );

    case 'gantt':
      return (
        <>
          <span className="thumb__label">{title}</span>
          <span className="thumb__gantt">
            <span className="thumb__gantt-row" style={{ width: '46%' }} />
            <span className="thumb__gantt-row" style={{ width: '72%', marginLeft: '14%' }} />
            <span className="thumb__gantt-row" style={{ width: '54%', marginLeft: '30%' }} />
          </span>
        </>
      );

    case 'checklist':
      return (
        <>
          <span className="thumb__label">{title}</span>
          {[0, 1, 2].map((i) => (
            <span className="thumb__check-row" key={i}>
              ✓<span className="thumb__line" style={{ width: `${78 - i * 14}%` }} />
            </span>
          ))}
        </>
      );

    case 'table':
      return (
        <>
          <span className="thumb__label">{title}</span>
          <span className="thumb__table">
            {[0, 1, 2].map((row) => (
              <span className="thumb__table-row" key={row}>
                <span />
                <span />
                <span />
              </span>
            ))}
          </span>
        </>
      );

    case 'kpi':
      return (
        <>
          <span className="thumb__label">{title}</span>
          <span className="thumb__kpi-row">
            <span className="thumb__kpi" />
            <span className="thumb__kpi" />
            <span className="thumb__kpi" />
          </span>
        </>
      );

    case 'quote':
      return (
        <>
          <span className="thumb__quote-mark">“</span>
          <span className="thumb__quote">{title}</span>
          <span className="thumb__line thumb__line--short" />
        </>
      );

    default:
      return (
        <>
          <span className="thumb__label">{title}</span>
          <span className="thumb__rule" />
          <span className="thumb__line" />
          <span className="thumb__line" style={{ width: '84%' }} />
          <span className="thumb__line thumb__line--short" style={{ width: '58%' }} />
        </>
      );
  }
}
