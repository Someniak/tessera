import type { SlidePreview } from './types.ts';

/** Slide thumbnails default to the usual widescreen 16:9 box. */
export const DEFAULT_SLIDE_ASPECT = 16 / 9;

type PreviewDimensions = Pick<SlidePreview, 'width' | 'height'>;

/**
 * Aspect ratio used by the lightweight thumbnail placeholder and card frame.
 * Captured preview geometry knows the real page size (4:3 decks, mixed-size
 * libraries); without valid geometry the card stays on 16:9.
 */
export function thumbnailAspect(preview?: PreviewDimensions | null): number {
  if (!preview) return DEFAULT_SLIDE_ASPECT;
  const { width, height } = preview;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return DEFAULT_SLIDE_ASPECT;
  }
  return width / height;
}
