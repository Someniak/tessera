import { useCallback, useState } from 'react';
import type { Slide } from '../lib/types.ts';
import { currentVersion } from '../lib/selection.ts';
import { AlertIcon, LeafIcon } from './icons.tsx';
import { SlidePreviewCanvas } from './SlidePreview.tsx';
import { RenderedSlide } from './RenderedSlide.tsx';

interface SlideThumbProps {
  slide: Slide;
}

/** A rendition of the slide: the original package rendered in the browser when
 *  available, otherwise the captured geometry or the stylised CSS stand-in. */
export function SlideThumb({ slide }: SlideThumbProps) {
  const version = currentVersion(slide);
  const [aspect, setAspect] = useState<number | null>(null);
  const onAspect = useCallback((ratio: number) => setAspect(ratio), []);

  return (
    <span
      className="thumb-wrap"
      style={aspect === null ? undefined : { aspectRatio: String(aspect) }}
    >
      {version.preview ? (
        <span className="thumb thumb--preview">
          <SlidePreviewCanvas preview={version.preview} />
        </span>
      ) : (
        <Fallback slide={slide} title={version.title} />
      )}
      {version.source ? <RenderedSlide source={version.source} onAspect={onAspect} /> : null}
    </span>
  );
}

function Fallback({ slide, title }: { slide: Slide; title: string }) {
  return (
    <span className="thumb" data-visual={slide.visual}>
      {slide.visual === 'image' ? (
        <span className="thumb__image">{slide.imageLabel ?? title}</span>
      ) : (
        <Content slide={slide} title={title} />
      )}
    </span>
  );
}

function Content({ slide, title }: { slide: Slide; title: string }) {
  switch (slide.visual) {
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
