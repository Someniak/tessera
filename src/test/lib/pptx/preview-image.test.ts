import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { readPptx } from '../../../lib/pptx/read.ts';
import { buildPptxParts } from '../../../lib/pptx/write.ts';
import {
  PREVIEW_IMAGE_MAX_EDGE,
  encodePreviewImage,
  isDownscalablePreviewMime,
  parseImageDimensions,
  previewImageDataUrl,
  previewTargetDimensions,
} from '../../../lib/pptx/preview-image.ts';

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpegHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(21);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height);
  view.setUint16(9, width);
  return bytes;
}

function gifHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

function webpVp8xHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

function bmpHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(26);
  bytes.set([0x42, 0x4d], 0);
  const view = new DataView(bytes.buffer);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  return bytes;
}

describe('previewTargetDimensions', () => {
  it('bounds the long edge while preserving aspect ratio', () => {
    expect(previewTargetDimensions(4000, 2250)).toEqual({
      width: 640,
      height: 360,
      sourceWidth: 4000,
      sourceHeight: 2250,
      downscaled: true,
    });
    expect(previewTargetDimensions(1200, 2400, 640)).toMatchObject({
      width: 320,
      height: 640,
      downscaled: true,
    });
  });

  it('keeps already-small images unchanged and never upscales', () => {
    expect(previewTargetDimensions(320, 180)).toMatchObject({
      width: 320,
      height: 180,
      downscaled: false,
    });
    expect(previewTargetDimensions(640, 360)).toMatchObject({
      width: 640,
      height: 360,
      downscaled: false,
    });
    expect(previewTargetDimensions(100, 50, 640)).toMatchObject({
      width: 100,
      height: 50,
      downscaled: false,
    });
  });

  it('respects custom limits and enforces a one-pixel minimum', () => {
    expect(previewTargetDimensions(1000, 10, 100)).toMatchObject({
      width: 100,
      height: 1,
      downscaled: true,
    });
    expect(previewTargetDimensions(5000, 5000, 1000)).toMatchObject({
      width: 1000,
      height: 1000,
    });
  });

  it('returns null for invalid dimensions or limits', () => {
    expect(previewTargetDimensions(0, 100)).toBeNull();
    expect(previewTargetDimensions(100, -5)).toBeNull();
    expect(previewTargetDimensions(Number.NaN, 100)).toBeNull();
    expect(previewTargetDimensions(100, 100, 0)).toBeNull();
    expect(previewTargetDimensions(100, 100, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('parseImageDimensions', () => {
  it('reads common raster headers', () => {
    expect(parseImageDimensions(pngHeader(1920, 1080))).toEqual({ width: 1920, height: 1080 });
    expect(parseImageDimensions(jpegHeader(2048, 1536))).toEqual({ width: 2048, height: 1536 });
    expect(parseImageDimensions(gifHeader(800, 600))).toEqual({ width: 800, height: 600 });
    expect(parseImageDimensions(webpVp8xHeader(1000, 500))).toEqual({
      width: 1000,
      height: 500,
    });
    expect(parseImageDimensions(bmpHeader(700, 400))).toEqual({ width: 700, height: 400 });
  });

  it('returns null for truncated, malformed or unsupported bytes', () => {
    expect(parseImageDimensions(new Uint8Array())).toBeNull();
    expect(parseImageDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(parseImageDimensions(new TextEncoder().encode('<svg/>'))).toBeNull();
    expect(parseImageDimensions(pngHeader(0, 100))).toBeNull();
    expect(parseImageDimensions(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe('preview mime handling', () => {
  it('downscales raster formats but preserves vectors', () => {
    expect(isDownscalablePreviewMime('image/png')).toBe(true);
    expect(isDownscalablePreviewMime('IMAGE/JPG')).toBe(true);
    expect(isDownscalablePreviewMime('image/webp')).toBe(true);
    expect(isDownscalablePreviewMime('image/svg+xml')).toBe(false);
    expect(isDownscalablePreviewMime('application/octet-stream')).toBe(false);
  });
});

describe('encodePreviewImage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preserves unsupported and already-small images verbatim', async () => {
    const svg = new TextEncoder().encode('<svg/>');
    expect(await encodePreviewImage(svg, 'image/svg+xml')).toBe(
      previewImageDataUrl(svg, 'image/svg+xml'),
    );

    const small = pngHeader(120, 80);
    const original = previewImageDataUrl(small, 'image/png');
    expect(await encodePreviewImage(small, 'image/png')).toBe(original);
    expect(await encodePreviewImage(new Uint8Array(), 'image/png')).toBe(
      'data:image/png;base64,',
    );
  });

  it('falls back to the original data URL when malformed or no canvas exists', async () => {
    const truncated = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(await encodePreviewImage(truncated, 'image/png')).toBe(
      previewImageDataUrl(truncated, 'image/png'),
    );

    // A valid oversized header still falls back if decoding/raster APIs fail.
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('decode failed');
    });
    vi.stubGlobal('Image', undefined);
    const large = pngHeader(1600, 900);
    expect(await encodePreviewImage(large, 'image/png')).toBe(
      previewImageDataUrl(large, 'image/png'),
    );
  });

  it('downscales oversized images through createImageBitmap + OffscreenCanvas', async () => {
    const drawCalls: Array<[number, number, number, number]> = [];
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 1600,
      height: 900,
      close: () => {},
    }));
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return {
            fillStyle: '#ffffff',
            fillRect: () => {},
            drawImage: (
              _image: unknown,
              _dx: number,
              _dy: number,
              width: number,
              height: number,
            ) => {
              drawCalls.push([_dx, _dy, width, height]);
            },
          };
        }
        async convertToBlob(options: { type?: string; quality?: number } = {}) {
          const type = options.type ?? 'image/png';
          if (type !== 'image/webp') return new Blob([new Uint8Array([9, 9])], { type: 'image/png' });
          return new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' });
        }
      },
    );

    const large = pngHeader(1600, 900);
    const result = await encodePreviewImage(large, 'image/png');
    expect(result).toBe('data:image/webp;base64,AQIDBA==');
    expect(drawCalls).toEqual([[0, 0, PREVIEW_IMAGE_MAX_EDGE, 360]]);

    // Custom limits are honoured too.
    const smaller = await encodePreviewImage(large, 'image/png', { maxEdge: 400 });
    expect(drawCalls.at(-1)).toEqual([0, 0, 400, 225]);
    expect(smaller.startsWith('data:image/webp;base64,')).toBe(true);
  });

  it('keeps the original when transcoding would not reduce byte size', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 900, close: () => {} }));
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return {
            fillStyle: '#ffffff',
            fillRect: () => {},
            drawImage: () => {},
          };
        }
        async convertToBlob(options: { type?: string } = {}) {
          const type = options.type ?? 'image/png';
          return new Blob([new Uint8Array(4096).fill(7)], { type });
        }
      },
    );
    const large = pngHeader(1600, 900);
    expect(await encodePreviewImage(large, 'image/png')).toBe(
      previewImageDataUrl(large, 'image/png'),
    );
  });
});

describe('readPptx preview media', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function imageDeckZip(): Promise<ArrayBuffer> {
    const parts = buildPptxParts([{ title: 'Photo deck', body: ['Size', 'Media'] }]);
    parts['ppt/slides/_rels/slide1.xml.rels'] = (
      parts['ppt/slides/_rels/slide1.xml.rels'] ?? ''
    ).replace(
      '</Relationships>',
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>',
    );
    parts['ppt/slides/slide1.xml'] = (parts['ppt/slides/slide1.xml'] ?? '').replace(
      '</p:spTree>',
      `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="200"/></a:xfrm></p:spPr>
      </p:pic></p:spTree>`,
    );
    const zip = new JSZip();
    for (const [part, xml] of Object.entries(parts)) zip.file(part, xml);
    zip.file('ppt/media/image1.png', pngHeader(1600, 900));
    return zip.generateAsync({ type: 'arraybuffer' });
  }

  it('downscales preview image shapes without mutating the input package', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1600, height: 900, close: () => {} }));
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return {
            fillStyle: '#ffffff',
            fillRect: () => {},
            drawImage: () => {},
          };
        }
        async convertToBlob(options: { type?: string } = {}) {
          const type = options.type ?? 'image/png';
          return new Blob([new Uint8Array([1, 2, 3, 4])], { type });
        }
      },
    );
    const bytes = await imageDeckZip();
    const before = new Uint8Array(bytes.slice(0));
    const imported = await readPptx(bytes);
    expect(new Uint8Array(bytes)).toEqual(before);

    const shapes = imported[0]?.preview?.shapes ?? [];
    const image = shapes.find((shape) => shape.kind === 'image');
    expect(image?.kind).toBe('image');
    if (image?.kind === 'image') {
      expect(image.src).toBe('data:image/webp;base64,AQIDBA==');
    }
  });

  it('keeps full-resolution preview media when no browser raster APIs exist', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    vi.stubGlobal('OffscreenCanvas', undefined);
    vi.stubGlobal('Image', undefined);
    const bytes = await imageDeckZip();
    const imported = await readPptx(bytes);
    const image = imported[0]?.preview?.shapes.find((shape) => shape.kind === 'image');
    expect(image?.kind).toBe('image');
    if (image?.kind === 'image') {
      expect(image.src).toMatch(/^data:image\/png;base64,/);
    }
  });
});
