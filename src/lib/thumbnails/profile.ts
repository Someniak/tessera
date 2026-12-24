/**
 * Raster profile constants shared by cache keys, prewarming and capture.
 * Bump THUMBNAIL_CACHE_FORMAT_VERSION whenever rasterization, encoding or the
 * cache record shape changes; width/quality are also embedded in keys so
 * dimension or quality changes invalidate entries automatically.
 */
export const THUMBNAIL_CACHE_FORMAT_VERSION = 1;
export const THUMBNAIL_RASTER_QUALITY = 0.8;
export const THUMBNAIL_RASTER_MAX_DPR = 2;
export const THUMBNAIL_MIN_RASTER_WIDTH = 384;
export const THUMBNAIL_MAX_RASTER_WIDTH = 512;
/** Reference CSS card width used when no measured width is available. */
export const THUMBNAIL_REFERENCE_CARD_WIDTH = 256;

export interface ThumbnailRasterProfile {
  /** Output raster width in pixels, clamped to ~384–512. */
  width: number;
  /** Encoder quality in (0, 1], 0.8 by default. */
  quality: number;
  formatVersion: number;
}

export interface RasterTargetOptions {
  minWidth?: number;
  maxWidth?: number;
  maxDpr?: number;
}

export function clampRasterDpr(dpr: number = 1, maxDpr: number = THUMBNAIL_RASTER_MAX_DPR): number {
  const safeMax = Number.isFinite(maxDpr) && maxDpr >= 1 ? maxDpr : THUMBNAIL_RASTER_MAX_DPR;
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return Math.min(Math.max(1, safeDpr), safeMax);
}

export function readDevicePixelRatio(): number {
  const scope = globalThis as unknown as { devicePixelRatio?: unknown };
  if (typeof scope.devicePixelRatio === 'number' && Number.isFinite(scope.devicePixelRatio)) {
    return scope.devicePixelRatio;
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.devicePixelRatio === 'number' &&
    Number.isFinite(window.devicePixelRatio)
  ) {
    return window.devicePixelRatio;
  }
  return 1;
}

/**
 * DPR-aware raster target width. Uses the card's CSS display width multiplied
 * by a capped DPR, then clamps to the comfortable thumbnail range (~384–512
 * px), so high-DPR/large cards get sharper rasters while everything stays
 * small and bounded.
 */
export function rasterTargetWidth(
  cardWidth: number = THUMBNAIL_REFERENCE_CARD_WIDTH,
  dpr: number = 1,
  options: RasterTargetOptions = {},
): number {
  const minWidth =
    options.minWidth !== undefined &&
    Number.isFinite(options.minWidth) &&
    options.minWidth > 0
      ? options.minWidth
      : THUMBNAIL_MIN_RASTER_WIDTH;
  const maxWidth =
    options.maxWidth !== undefined &&
    Number.isFinite(options.maxWidth) &&
    options.maxWidth >= minWidth
      ? options.maxWidth
      : Math.max(minWidth, THUMBNAIL_MAX_RASTER_WIDTH);
  const safeCardWidth =
    Number.isFinite(cardWidth) && cardWidth > 0
      ? cardWidth
      : THUMBNAIL_REFERENCE_CARD_WIDTH;
  const scale = clampRasterDpr(dpr, options.maxDpr ?? THUMBNAIL_RASTER_MAX_DPR);
  const raw = Math.round(safeCardWidth * scale);
  return Math.min(maxWidth, Math.max(minWidth, raw));
}

export interface ThumbnailRasterProfileOptions {
  dpr?: number;
  cardWidth?: number;
}

/** Deterministic profile for keys, lookup, capture and prewarming. */
export function thumbnailRasterProfile(
  options: ThumbnailRasterProfileOptions = {},
): ThumbnailRasterProfile {
  const dpr = options.dpr ?? readDevicePixelRatio();
  const cardWidth = options.cardWidth ?? THUMBNAIL_REFERENCE_CARD_WIDTH;
  return {
    width: rasterTargetWidth(cardWidth, dpr),
    quality: THUMBNAIL_RASTER_QUALITY,
    formatVersion: THUMBNAIL_CACHE_FORMAT_VERSION,
  };
}
