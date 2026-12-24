/**
 * Preview media preparation.
 *
 * Captured geometry previews embed slide media as base64 data URLs. Original
 * slide images can be multi-megabyte camera/photo assets, so before storing a
 * preview we optionally downscale them to a bounded thumbnail-sized raster.
 *
 * The helpers are safe in both the main thread and a Web Worker:
 *   - image dimensions are parsed purely from the encoded header bytes;
 *   - already-small, vector or unrecognised inputs are kept verbatim;
 *   - transcoding uses createImageBitmap + OffscreenCanvas when available, then
 *     an <img> + DOM canvas fallback on the main thread;
 *   - if no browser raster APIs exist (jsdom/SSR/older workers) or transcoding
 *     fails, the original data URL is returned unchanged.
 *
 * The original `.pptx` package bytes are never touched; lossless export and
 * thumbnail rendering continue to use the source deck.
 */

/** Longest edge of a stored preview image, in pixels. */
export const PREVIEW_IMAGE_MAX_EDGE = 640;
/** Quality used for lossy preview encodings (WebP/JPEG). */
export const PREVIEW_IMAGE_QUALITY = 0.82;
export const PREVIEW_IMAGE_MIME = 'image/webp';
export const PREVIEW_IMAGE_FALLBACK_MIME = 'image/jpeg';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface PreviewImageTarget extends ImageDimensions {
  sourceWidth: number;
  sourceHeight: number;
  /** True when the image was larger than the configured long-edge limit. */
  downscaled: boolean;
}

export interface PreviewImageOptions {
  /** Longest output edge; defaults to {@link PREVIEW_IMAGE_MAX_EDGE}. */
  maxEdge?: number;
  /** Encoder quality in [0, 1]; defaults to {@link PREVIEW_IMAGE_QUALITY}. */
  quality?: number;
  /** Preferred output mime; defaults to WebP with JPEG/PNG fallbacks. */
  mime?: string;
}

const DOWNSCALABLE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
]);

function normalizeMime(mime: string): string {
  const clean = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  return clean === 'image/jpg' ? 'image/jpeg' : clean;
}

export function isDownscalablePreviewMime(mime: string): boolean {
  return DOWNSCALABLE_MIMES.has(normalizeMime(mime));
}

function validDimension(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Output pixel size for an image constrained to a maximum long edge. Preserves
 * aspect ratio, never upscales and rounds to whole pixels (minimum 1px).
 * Returns null for invalid source dimensions or limits.
 */
export function previewTargetDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxEdge: number = PREVIEW_IMAGE_MAX_EDGE,
): PreviewImageTarget | null {
  if (!validDimension(sourceWidth) || !validDimension(sourceHeight)) return null;
  if (!validDimension(maxEdge)) return null;
  const limit = Math.floor(maxEdge);
  if (limit < 1) return null;

  const longEdge = Math.max(sourceWidth, sourceHeight);
  if (longEdge <= limit) {
    const width = Math.max(1, Math.round(sourceWidth));
    const height = Math.max(1, Math.round(sourceHeight));
    return {
      width,
      height,
      sourceWidth,
      sourceHeight,
      downscaled: false,
    };
  }
  const scale = limit / longEdge;
  const width = Math.max(1, Math.min(limit, Math.round(sourceWidth * scale)));
  const height = Math.max(1, Math.min(limit, Math.round(sourceHeight * scale)));
  return {
    width,
    height,
    sourceWidth,
    sourceHeight,
    downscaled: true,
  };
}

function readU16BE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 2 > bytes.length) return null;
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU16LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 2 > bytes.length) return null;
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU24LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 3 > bytes.length) return null;
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16)
  );
}

function readU32BE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  return (
    ((bytes[offset] ?? 0) * 0x1000000 +
      ((bytes[offset + 1] ?? 0) << 16) +
      ((bytes[offset + 2] ?? 0) << 8) +
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  return (
    ((bytes[offset] ?? 0) +
      ((bytes[offset + 1] ?? 0) << 8) +
      ((bytes[offset + 2] ?? 0) << 16) +
      (bytes[offset + 3] ?? 0) * 0x1000000) >>>
    0
  );
}

function readI32LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  const value =
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24);
  return value | 0;
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || !signature.every((value, index) => bytes[index] === value)) {
    return null;
  }
  if (!matchesAscii(bytes, 12, 'IHDR')) return null;
  const width = readU32BE(bytes, 16);
  const height = readU32BE(bytes, 20);
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  return { width, height };
}

function gifDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) return null;
  if (!matchesAscii(bytes, 0, 'GIF87a') && !matchesAscii(bytes, 0, 'GIF89a')) return null;
  const width = readU16LE(bytes, 6);
  const height = readU16LE(bytes, 8);
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  return { width, height };
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker === 0xc0 ||
    marker === 0xc1 ||
    marker === 0xc2 ||
    marker === 0xc3 ||
    marker === 0xc5 ||
    marker === 0xc6 ||
    marker === 0xc7 ||
    marker === 0xc9 ||
    marker === 0xca ||
    marker === 0xcb ||
    marker === 0xcd ||
    marker === 0xce ||
    marker === 0xcf
  );
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    let marker = bytes[offset + 1] ?? 0;
    offset += 2;
    while (marker === 0xff) {
      if (offset >= bytes.length) return null;
      marker = bytes[offset] ?? 0;
      offset += 1;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = readU16BE(bytes, offset);
    if (length === null || length < 2) return null;
    if (isJpegSofMarker(marker)) {
      if (length < 7) return null;
      const height = readU16BE(bytes, offset + 3);
      const width = readU16BE(bytes, offset + 5);
      if (height === null || width === null || width <= 0 || height <= 0) return null;
      return { width, height };
    }
    offset += length;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 30) return null;
  if (!matchesAscii(bytes, 0, 'RIFF') || !matchesAscii(bytes, 8, 'WEBP')) return null;

  if (matchesAscii(bytes, 12, 'VP8X')) {
    const width = readU24LE(bytes, 24);
    const height = readU24LE(bytes, 27);
    if (width === null || height === null) return null;
    return { width: width + 1, height: height + 1 };
  }
  if (matchesAscii(bytes, 12, 'VP8L')) {
    if (bytes[20] !== 0x2f) return null;
    const bits = readU32LE(bytes, 21);
    if (bits === null) return null;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    if (width <= 1 || height <= 1) return null;
    return { width, height };
  }
  if (matchesAscii(bytes, 12, 'VP8 ')) {
    if (
      bytes[23] !== 0x9d ||
      bytes[24] !== 0x01 ||
      bytes[25] !== 0x2a
    ) {
      return null;
    }
    const width = readU16LE(bytes, 26);
    const height = readU16LE(bytes, 28);
    if (width === null || height === null) return null;
    const actualWidth = width & 0x3fff;
    const actualHeight = height & 0x3fff;
    if (actualWidth <= 0 || actualHeight <= 0) return null;
    return { width: actualWidth, height: actualHeight };
  }
  return null;
}

function bmpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 26 || !matchesAscii(bytes, 0, 'BM')) return null;
  const width = readI32LE(bytes, 18);
  const height = readI32LE(bytes, 22);
  if (width === null || height === null) return null;
  const actualWidth = Math.abs(width);
  const actualHeight = Math.abs(height);
  if (actualWidth <= 0 || actualHeight <= 0) return null;
  return { width: actualWidth, height: actualHeight };
}

/**
 * Reads pixel dimensions from PNG, JPEG, GIF, WebP or BMP header bytes.
 * Returns null for truncated, malformed or unsupported inputs.
 */
export function parseImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  return (
    pngDimensions(bytes) ??
    gifDimensions(bytes) ??
    jpegDimensions(bytes) ??
    webpDimensions(bytes) ??
    bmpDimensions(bytes)
  );
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += BASE64_ALPHABET[first >> 2] ?? '';
    output +=
      BASE64_ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)] ?? '';
    output +=
      second === undefined
        ? '='
        : (BASE64_ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)] ?? '');
    output += third === undefined ? '=' : (BASE64_ALPHABET[third & 0x3f] ?? '');
  }
  return output;
}

/** Builds a self-contained image data URL without touching the network. */
export function previewImageDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${normalizeMime(mime)};base64,${bytesToBase64(bytes)}`;
}

interface PreviewCanvas2D {
  fillStyle: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(
    image: CanvasImageSource,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number,
  ): void;
}

interface PreviewOffscreenCanvas {
  getContext(contextId: '2d'): PreviewCanvas2D | null;
  convertToBlob(options?: { type?: string; quality?: number }): Promise<Blob>;
}

interface PreviewDomCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): PreviewCanvas2D | null;
  toDataURL(type?: string, quality?: number): string;
}

interface DecodedSource {
  image: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

interface EncodedPreview {
  dataUrl: string;
  mime: string;
  byteLength: number;
}

function createOffscreenCanvas(
  width: number,
  height: number,
): PreviewOffscreenCanvas | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  try {
    return new OffscreenCanvas(width, height) as unknown as PreviewOffscreenCanvas;
  } catch {
    return null;
  }
}

function createDomCanvas(width: number, height: number): PreviewDomCanvas | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as PreviewDomCanvas;
  } catch {
    return null;
  }
}

async function decodeWithBitmap(blob: Blob): Promise<DecodedSource | null> {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(blob);
    if (bitmap.width <= 0 || bitmap.height <= 0) {
      bitmap.close?.();
      return null;
    }
    return {
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close(),
    };
  } catch {
    return null;
  }
}

function decodeWithImageElement(blob: Blob): Promise<DecodedSource | null> {
  if (
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let url: string;
    try {
      url = URL.createObjectURL(blob);
    } catch {
      resolve(null);
      return;
    }
    const image = new Image();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (source: DecodedSource | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (source) {
        resolve(source);
      } else {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures.
        }
        resolve(null);
      }
    };
    timer = setTimeout(() => finish(null), 2000);
    image.onload = () => {
      if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
        finish(null);
        return;
      }
      finish({
        image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        close: () => {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // Ignore revoke failures.
          }
        },
      });
    };
    image.onerror = () => finish(null);
    try {
      image.src = url;
    } catch {
      finish(null);
    }
  });
}

async function decodeSource(blob: Blob): Promise<DecodedSource | null> {
  const bitmap = await decodeWithBitmap(blob);
  if (bitmap) return bitmap;
  return decodeWithImageElement(blob);
}

function blobToBytes(blob: Blob): Promise<Uint8Array | null> {
  return blob
    .arrayBuffer()
    .then((buffer) => (buffer.byteLength > 0 ? new Uint8Array(buffer) : null))
    .catch(() => null);
}

function dataUrlByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const payload = dataUrl.slice(comma + 1);
  let padding = 0;
  if (payload.endsWith('==')) padding = 2;
  else if (payload.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

function drawSource(
  context: PreviewCanvas2D,
  source: CanvasImageSource,
  width: number,
  height: number,
  opaque: boolean,
): void {
  if (opaque) {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(source, 0, 0, width, height);
}

async function encodeOffscreen(
  source: CanvasImageSource,
  dimensions: ImageDimensions,
  types: readonly { mime: string; opaque: boolean }[],
  quality: number,
): Promise<EncodedPreview | null> {
  for (const { mime, opaque } of types) {
    const canvas = createOffscreenCanvas(dimensions.width, dimensions.height);
    if (!canvas) return null;
    try {
      const context = canvas.getContext('2d');
      if (!context) return null;
      drawSource(context, source, dimensions.width, dimensions.height, opaque);
      const blob = await canvas.convertToBlob({ type: mime, quality });
      if (!blob || blob.size <= 0) continue;
      const actualMime = normalizeMime(blob.type || mime);
      if (actualMime !== mime) continue;
      const bytes = await blobToBytes(blob);
      if (!bytes) continue;
      return {
        dataUrl: previewImageDataUrl(bytes, actualMime),
        mime: actualMime,
        byteLength: bytes.byteLength,
      };
    } catch {
      // Try the next encoding or fall back to the original image.
    }
  }
  return null;
}

function encodeDomCanvas(
  source: CanvasImageSource,
  dimensions: ImageDimensions,
  types: readonly { mime: string; opaque: boolean }[],
  quality: number,
): EncodedPreview | null {
  for (const { mime, opaque } of types) {
    const canvas = createDomCanvas(dimensions.width, dimensions.height);
    if (!canvas) return null;
    try {
      const context = canvas.getContext('2d');
      if (!context) return null;
      drawSource(context, source, dimensions.width, dimensions.height, opaque);
      const dataUrl = canvas.toDataURL(mime, quality);
      const prefix = `data:${mime};base64,`;
      if (!dataUrl.startsWith(prefix)) continue;
      return {
        dataUrl,
        mime,
        byteLength: dataUrlByteLength(dataUrl),
      };
    } catch {
      // Try the next encoding or fall back to the original image.
    }
  }
  return null;
}

function encodingAttempts(primaryMime: string): { mime: string; opaque: boolean }[] {
  const attempts: { mime: string; opaque: boolean }[] = [];
  const add = (mime: string, opaque: boolean) => {
    if (!attempts.some((entry) => entry.mime === mime)) attempts.push({ mime, opaque });
  };
  const primary = normalizeMime(primaryMime);
  if (primary.startsWith('image/')) add(primary, primary !== 'image/png' && primary !== 'image/webp');
  add(PREVIEW_IMAGE_MIME, false);
  add(PREVIEW_IMAGE_FALLBACK_MIME, true);
  add('image/png', false);
  return attempts;
}

async function transcodePreviewImage(
  bytes: Uint8Array,
  mime: string,
  target: PreviewImageTarget,
  quality: number,
  primaryMime: string,
): Promise<EncodedPreview | null> {
  if (typeof Blob === 'undefined') return null;
  let blob: Blob;
  try {
    const copy = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    blob = new Blob([copy], { type: mime });
  } catch {
    return null;
  }
  const source = await decodeSource(blob);
  if (!source) return null;
  try {
    const dimensions = { width: target.width, height: target.height };
    const attempts = encodingAttempts(primaryMime);
    const offscreen = await encodeOffscreen(source.image, dimensions, attempts, quality);
    if (offscreen) return offscreen;
    return encodeDomCanvas(source.image, dimensions, attempts, quality);
  } finally {
    try {
      source.close?.();
    } catch {
      // Ignore cleanup failures.
    }
  }
}

/**
 * Converts raw slide media bytes into a data URL, downscaling oversized
 * raster images to at most `maxEdge` pixels on the long edge. Preserves the
 * original encoding when the image is already small, uses an unsupported
 * vector format, has unreadable dimensions, has no browser raster APIs, or
 * when the re-encoded preview would not actually be smaller.
 */
export async function encodePreviewImage(
  bytes: Uint8Array,
  mime: string,
  options: PreviewImageOptions = {},
): Promise<string> {
  const original = previewImageDataUrl(bytes, mime);
  if (bytes.byteLength === 0 || !isDownscalablePreviewMime(mime)) return original;

  const dimensions = parseImageDimensions(bytes);
  if (!dimensions) return original;

  const maxEdge = options.maxEdge ?? PREVIEW_IMAGE_MAX_EDGE;
  const target = previewTargetDimensions(dimensions.width, dimensions.height, maxEdge);
  if (!target || !target.downscaled) return original;

  const rawQuality = options.quality ?? PREVIEW_IMAGE_QUALITY;
  const quality = Number.isFinite(rawQuality)
    ? Math.min(1, Math.max(0, rawQuality))
    : PREVIEW_IMAGE_QUALITY;

  const encoded = await transcodePreviewImage(
    bytes,
    normalizeMime(mime),
    target,
    quality,
    options.mime ?? PREVIEW_IMAGE_MIME,
  );
  if (!encoded) return original;
  if (encoded.byteLength <= 0 || encoded.byteLength >= bytes.byteLength) return original;
  return encoded.dataUrl;
}
