import { useEffect, useRef, useState } from 'react';
import type { PresentationData, SlideHandle } from '@aiden0z/pptx-renderer';
import { loadPresentation, renderThumbnail } from '../lib/render.ts';
import type { SlideSource } from '../lib/types.ts';

interface RenderedSlideProps {
  source: SlideSource;
  /** Reports the source slide's aspect ratio so the card can match it. */
  onAspect: (ratio: number) => void;
}

/**
 * A faithful, browser-rendered thumbnail of the original slide. It is layered
 * over the captured geometry, and only mounts when the card approaches the
 * viewport so a large library does not parse and draw every slide at once.
 */
export function RenderedSlide({ source, onAspect }: RenderedSlideProps) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const stageRef = useRef<HTMLSpanElement>(null);
  const [presentation, setPresentation] = useState<PresentationData | null>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '320px' },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void loadPresentation(source.deckId).then((loaded) => {
      if (cancelled || !loaded) return;
      setPresentation(loaded);
      onAspect(loaded.width / loaded.height);
    });
    return () => {
      cancelled = true;
    };
  }, [source.deckId, visible, onAspect]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame) frame.inert = true;
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !presentation || !visible) return;
    let handle: SlideHandle | null = null;
    handle = renderThumbnail(presentation, source.index, stage);
    return () => {
      handle?.dispose();
      stage.replaceChildren();
    };
  }, [presentation, source.index, visible]);

  const scale = presentation && width > 0 ? width / presentation.width : 0;

  return (
    <span className="rendered-slide" ref={frameRef} aria-hidden>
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
    </span>
  );
}
