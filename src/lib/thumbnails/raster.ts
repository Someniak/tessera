import type { ThumbnailImageData } from './cache.ts';
import {
  THUMBNAIL_MAX_RASTER_WIDTH,
  THUMBNAIL_RASTER_QUALITY,
  rasterTargetWidth,
  readDevicePixelRatio,
} from './profile.ts';

export {
  THUMBNAIL_RASTER_MAX_DPR,
  THUMBNAIL_RASTER_QUALITY,
  THUMBNAIL_MIN_RASTER_WIDTH,
  THUMBNAIL_MAX_RASTER_WIDTH,
  rasterTargetWidth,
  clampRasterDpr,
} from './profile.ts';

/** Backwards-compatible alias for the former fixed target cap. */
export const THUMBNAIL_RASTER_WIDTH = THUMBNAIL_MAX_RASTER_WIDTH;

export const RASTER_PRIMARY_MIME = 'image/webp';
export const RASTER_FALLBACK_MIME = 'image/jpeg';

const TRANSPARENT_PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export interface RasterDimensions {
  width: number;
  height: number;
  scale: number;
}

export interface RasterDimensionOptions {
  /** Explicit output width override (already DPR/size adjusted). */
  targetWidth?: number;
  /** Card CSS display width, used with DPR to tune the target width. */
  cardWidth?: number;
  maxDpr?: number;
}

/**
 * Output pixel size for a captured slide. Preserves aspect ratio; without an
 * explicit targetWidth, uses the DPR-aware card-width profile clamped to the
 * sensible ~384–512px range. Returns null for invalid source geometry.
 */
export function rasterDimensions(
  sourceWidth: number,
  sourceHeight: number,
  dpr: number = 1,
  options: RasterDimensionOptions = {},
): RasterDimensions | null {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    return null;
  }
  const requestedTarget = options.targetWidth;
  const width =
    requestedTarget !== undefined &&
    Number.isFinite(requestedTarget) &&
    requestedTarget > 0
      ? Math.max(1, Math.round(requestedTarget))
      : rasterTargetWidth(options.cardWidth, dpr, {
          ...(options.maxDpr !== undefined ? { maxDpr: options.maxDpr } : {}),
        });
  const height = Math.max(1, Math.round((width * sourceHeight) / sourceWidth));
  return { width, height, scale: width / sourceWidth };
}

function requestCanvasBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    const toBlob = canvas?.toBlob;
    if (typeof toBlob !== 'function') {
      resolve(null);
      return;
    }
    try {
      toBlob.call(
        canvas,
        (blob) => resolve(blob && blob.size > 0 ? blob : null),
        mime,
        quality,
      );
    } catch {
      // Unsupported mime or tainted canvas.
      resolve(null);
    }
  });
}

export interface EncodedRaster {
  blob: Blob;
  mime: string;
}

/**
 * Encodes a canvas as WebP when the browser honours it, otherwise JPEG. Some
 * browsers ignore an unsupported WebP request and return PNG instead; that is
 * detected by checking the blob mime and also falls back to JPEG.
 */
export async function encodeCanvasRaster(
  canvas: HTMLCanvasElement,
  quality: number = THUMBNAIL_RASTER_QUALITY,
): Promise<EncodedRaster | null> {
  const webp = await requestCanvasBlob(canvas, RASTER_PRIMARY_MIME, quality);
  if (webp && webp.type === RASTER_PRIMARY_MIME) {
    return { blob: webp, mime: RASTER_PRIMARY_MIME };
  }
  const jpeg = await requestCanvasBlob(canvas, RASTER_FALLBACK_MIME, quality);
  if (jpeg && jpeg.type === RASTER_FALLBACK_MIME) {
    return { blob: jpeg, mime: RASTER_FALLBACK_MIME };
  }
  const fallback = webp ?? jpeg ?? (await requestCanvasBlob(canvas, 'image/png', quality));
  if (!fallback || fallback.size <= 0) return null;
  return { blob: fallback, mime: fallback.type || 'image/png' };
}

export interface OffscreenCanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): OffscreenCanvasRenderingContext2D | null;
  convertToBlob(options?: { type?: string; quality?: number }): Promise<Blob>;
}

export type OffscreenCanvasFactory = (
  width: number,
  height: number,
) => OffscreenCanvasLike | null;

export function createOffscreenRasterCanvas(
  width: number,
  height: number,
): OffscreenCanvasLike | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  try {
    return new OffscreenCanvas(width, height) as unknown as OffscreenCanvasLike;
  } catch {
    return null;
  }
}

async function requestOffscreenBlob(
  canvas: OffscreenCanvasLike,
  mime: string,
  quality: number,
): Promise<Blob | null> {
  try {
    const blob = await canvas.convertToBlob({ type: mime, quality });
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

/**
 * Encodes an OffscreenCanvas off the main thread where the browser supports
 * convertToBlob, using the same WebP→JPEG→PNG fallback policy as the DOM
 * canvas path. Returns null so callers can fall back to a synchronous canvas.
 */
export async function encodeOffscreenRaster(
  canvas: OffscreenCanvasLike,
  quality: number = THUMBNAIL_RASTER_QUALITY,
): Promise<EncodedRaster | null> {
  const webp = await requestOffscreenBlob(canvas, RASTER_PRIMARY_MIME, quality);
  if (webp && webp.type === RASTER_PRIMARY_MIME) {
    return { blob: webp, mime: RASTER_PRIMARY_MIME };
  }
  const jpeg = await requestOffscreenBlob(canvas, RASTER_FALLBACK_MIME, quality);
  if (jpeg && jpeg.type === RASTER_FALLBACK_MIME) {
    return { blob: jpeg, mime: RASTER_FALLBACK_MIME };
  }
  const fallback = webp ?? jpeg ?? (await requestOffscreenBlob(canvas, 'image/png', quality));
  if (!fallback || fallback.size <= 0) return null;
  return { blob: fallback, mime: fallback.type || 'image/png' };
}

/** Minimal XHTML wrapper around the SVG foreignObject serialization. */
export function foreignObjectSvg(
  innerMarkup: string,
  sourceWidth: number,
  sourceHeight: number,
  outputWidth: number,
  outputHeight: number,
): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outputWidth}" height="${outputHeight}" ` +
    `viewBox="0 0 ${sourceWidth} ${sourceHeight}">` +
    `<foreignObject x="0" y="0" width="${sourceWidth}" height="${sourceHeight}">` +
    innerMarkup +
    `</foreignObject></svg>`
  );
}

function drawToDataUrl(source: CanvasImageSource): string | null {
  const sized = source as unknown as {
    naturalWidth?: number;
    naturalHeight?: number;
    width?: number;
    height?: number;
  };
  const width =
    (typeof sized.naturalWidth === 'number' && sized.naturalWidth) ||
    (typeof sized.width === 'number' ? sized.width : 0);
  const height =
    (typeof sized.naturalHeight === 'number' && sized.naturalHeight) ||
    (typeof sized.height === 'number' ? sized.height : 0);
  if (width <= 0 || height <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(source, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/png');
  return dataUrl.startsWith('data:image/') ? dataUrl : null;
}

function loadImage(src: string, timeoutMs: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('Image unavailable'));
      return;
    }
    const image = new Image();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Image load timed out'));
    }, timeoutMs);
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve(image);
      else reject(new Error('Image load failed'));
    };
    image.onload = () => finish(true);
    image.onerror = () => finish(false);
    try {
      image.src = src;
    } catch {
      finish(false);
    }
  });
}

function imageToDataUrl(source: HTMLImageElement, src: string): Promise<string | null> {
  if (src.startsWith('data:')) return Promise.resolve(src);
  if (!src.startsWith('blob:')) return Promise.resolve(null);
  if (source.complete && source.naturalWidth > 0) {
    try {
      return Promise.resolve(drawToDataUrl(source));
    } catch {
      return Promise.resolve(null);
    }
  }
  return loadImage(src, 1500)
    .then((image) => {
      try {
        return drawToDataUrl(image);
      } catch {
        return null;
      }
    })
    .catch(() => null);
}

function blobUrlToDataUrl(src: string): Promise<string | null> {
  if (!src.startsWith('blob:')) return Promise.resolve(src.startsWith('data:') ? src : null);
  return loadImage(src, 1500)
    .then((image) => {
      try {
        return drawToDataUrl(image);
      } catch {
        return null;
      }
    })
    .catch(() => null);
}

async function flattenBackgroundImages(liveRoot: HTMLElement, clone: HTMLElement): Promise<void> {
  const liveStyled = Array.from(
    liveRoot.querySelectorAll<HTMLElement>('[style]'),
  );
  const cloneStyled = Array.from(clone.querySelectorAll<HTMLElement>('[style]'));
  const elements: Array<{ live: HTMLElement; target: HTMLElement }> = [
    { live: liveRoot, target: clone },
  ];
  const limit = Math.min(liveStyled.length, cloneStyled.length);
  for (let index = 0; index < limit; index += 1) {
    const live = liveStyled[index];
    const target = cloneStyled[index];
    if (live && target) elements.push({ live, target });
  }
  for (const { live, target } of elements) {
    const value = live.style?.backgroundImage;
    if (!value || !value.includes('blob:')) continue;
    let next = value;
    const urls = [...value.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)];
    for (const match of urls) {
      const url = match[2] ?? '';
      if (!url.startsWith('blob:')) continue;
      const dataUrl = await blobUrlToDataUrl(url);
      next = next.split(match[0]).join(dataUrl ? `url("${dataUrl}")` : 'none');
    }
    try {
      target.style.backgroundImage = next;
    } catch {
      target.style.backgroundImage = 'none';
    }
  }
}

async function flattenImages(liveRoot: HTMLElement, clone: HTMLElement): Promise<void> {
  const liveImages = Array.from(liveRoot.querySelectorAll('img'));
  const cloneImages = Array.from(clone.querySelectorAll('img'));
  const limit = Math.min(liveImages.length, cloneImages.length);
  for (let index = 0; index < limit; index += 1) {
    const live = liveImages[index];
    const target = cloneImages[index];
    if (!live || !target) continue;
    const src = live.getAttribute('src') ?? '';
    if (src === '' || src.startsWith('data:')) continue;
    const dataUrl = await imageToDataUrl(live, src);
    if (dataUrl) target.setAttribute('src', dataUrl);
    else target.setAttribute('src', TRANSPARENT_PIXEL);
  }
}

const XLINK_NS = 'http://www.w3.org/1999/xlink';

async function flattenHrefAttributes(clone: HTMLElement): Promise<void> {
  const elements = [clone, ...Array.from(clone.querySelectorAll('*'))];
  for (const element of elements) {
    const href = element.getAttribute('href');
    if (href && href.startsWith('blob:')) {
      const dataUrl = await blobUrlToDataUrl(href);
      if (dataUrl) element.setAttribute('href', dataUrl);
    }
    const xlinkHref =
      typeof element.getAttributeNS === 'function'
        ? element.getAttributeNS(XLINK_NS, 'href')
        : null;
    if (xlinkHref && xlinkHref.startsWith('blob:')) {
      const dataUrl = await blobUrlToDataUrl(xlinkHref);
      if (dataUrl) element.setAttributeNS(XLINK_NS, 'xlink:href', dataUrl);
    }
  }
}

function replaceCanvases(liveRoot: HTMLElement, clone: HTMLElement): void {
  const liveCanvases = Array.from(liveRoot.querySelectorAll('canvas'));
  const cloneCanvases = Array.from(clone.querySelectorAll('canvas'));
  const limit = Math.min(liveCanvases.length, cloneCanvases.length);
  for (let index = 0; index < limit; index += 1) {
    const live = liveCanvases[index];
    const target = cloneCanvases[index];
    if (!live || !target) continue;
    let dataUrl: string | null = null;
    try {
      const candidate = live.toDataURL('image/png');
      dataUrl = candidate.startsWith('data:image/') ? candidate : null;
    } catch {
      dataUrl = null;
    }
    if (!dataUrl) {
      target.remove();
      continue;
    }
    const image = document.createElement('img');
    for (const attribute of Array.from(target.attributes)) {
      image.setAttribute(attribute.name, attribute.value);
    }
    image.setAttribute('src', dataUrl);
    target.replaceWith(image);
  }
}

/**
 * Clones the live renderer DOM into self-contained XHTML markup: canvases
 * (charts/shape effects) become inline PNG data URLs, blob-backed images and
 * CSS backgrounds become data URLs, and image hrefs are flattened. Throws only
 * if cloning/serialization itself is unavailable; callers fall back to the
 * live renderer by skipping the cache write.
 */
export async function serializeSlideMarkup(
  liveRoot: HTMLElement,
  sourceWidth: number,
  sourceHeight: number,
): Promise<string> {
  const clone = liveRoot.cloneNode(true) as HTMLElement;
  await flattenBackgroundImages(liveRoot, clone);
  await flattenImages(liveRoot, clone);
  await flattenHrefAttributes(clone);
  replaceCanvases(liveRoot, clone);
  clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  clone.style.width = `${sourceWidth}px`;
  clone.style.height = `${sourceHeight}px`;
  if (!clone.style.backgroundColor && !clone.style.background) {
    clone.style.backgroundColor = '#ffffff';
  }
  return new XMLSerializer().serializeToString(clone);
}

export interface CaptureSlideOptions {
  width?: number;
  height?: number;
  dpr?: number;
  cardWidth?: number;
  targetWidth?: number;
  maxDpr?: number;
  quality?: number;
  /** Injectable for tests; defaults to OffscreenCanvas when available. */
  createOffscreenCanvas?: OffscreenCanvasFactory;
}

function styleDimension(value: string): number | null {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Rasterizes a rendered slide DOM to a WebP/JPEG blob at thumbnail resolution.
 * Every failure mode (missing DOM APIs, foreignObject refusal, tainted canvas,
 * unsupported toBlob, null encode) simply returns null: the live renderer and
 * geometry preview remain the fallback and nothing is cached.
 */
export async function captureSlideRaster(
  liveRoot: HTMLElement | null | undefined,
  options: CaptureSlideOptions = {},
): Promise<ThumbnailImageData | null> {
  if (!liveRoot || typeof document === 'undefined') return null;
  const sourceWidth =
    options.width ??
    styleDimension(liveRoot.style?.width ?? '') ??
    (Number.isFinite(liveRoot.offsetWidth) && liveRoot.offsetWidth > 0
      ? liveRoot.offsetWidth
      : 0);
  const sourceHeight =
    options.height ??
    styleDimension(liveRoot.style?.height ?? '') ??
    (Number.isFinite(liveRoot.offsetHeight) && liveRoot.offsetHeight > 0
      ? liveRoot.offsetHeight
      : 0);
  const deviceDpr = options.dpr ?? readDevicePixelRatio();
  const dimensions = rasterDimensions(sourceWidth, sourceHeight, deviceDpr, {
    ...(options.targetWidth !== undefined ? { targetWidth: options.targetWidth } : {}),
    ...(options.cardWidth !== undefined ? { cardWidth: options.cardWidth } : {}),
    ...(options.maxDpr !== undefined ? { maxDpr: options.maxDpr } : {}),
  });
  if (!dimensions) return null;
  const quality = options.quality ?? THUMBNAIL_RASTER_QUALITY;

  let svgUrl: string | null = null;
  try {
    const markup = await serializeSlideMarkup(liveRoot, sourceWidth, sourceHeight);
    const svg = foreignObjectSvg(
      markup,
      sourceWidth,
      sourceHeight,
      dimensions.width,
      dimensions.height,
    );
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return null;
    }
    svgUrl = URL.createObjectURL(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
    );
    const image = await loadImage(svgUrl, 4000);

    let encoded: EncodedRaster | null = null;
    const makeOffscreen = options.createOffscreenCanvas ?? createOffscreenRasterCanvas;
    const offscreen = makeOffscreen(dimensions.width, dimensions.height);
    if (offscreen) {
      try {
        const offscreenContext = offscreen.getContext('2d');
        if (offscreenContext) {
          offscreenContext.fillStyle = '#ffffff';
          offscreenContext.fillRect(0, 0, dimensions.width, dimensions.height);
          offscreenContext.drawImage(
            image,
            0,
            0,
            dimensions.width,
            dimensions.height,
          );
          encoded = await encodeOffscreenRaster(offscreen, quality);
        }
      } catch {
        encoded = null;
      }
    }

    if (!encoded) {
      const canvas = document.createElement('canvas');
      canvas.width = dimensions.width;
      canvas.height = dimensions.height;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, dimensions.width, dimensions.height);
      context.drawImage(image, 0, 0, dimensions.width, dimensions.height);
      encoded = await encodeCanvasRaster(canvas, quality);
    }

    if (!encoded || encoded.blob.size <= 0) return null;
    return {
      blob: encoded.blob,
      mime: encoded.mime,
      width: dimensions.width,
      height: dimensions.height,
      bytes: encoded.blob.size,
    };
  } catch {
    return null;
  } finally {
    if (svgUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(svgUrl);
      } catch {
        // Ignore revoke failures.
      }
    }
  }
}
