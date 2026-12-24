import { afterEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { getDeck, resetDecks, storeDeck } from '../../../lib/decks.ts';
import type { ExportSlide } from '../../../lib/selection.ts';
import { assembleDeck } from '../../../lib/pptx/assemble.ts';
import { buildLosslessDeck } from '../../../lib/pptx/splice.ts';
import { buildPptxParts } from '../../../lib/pptx/write.ts';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
  0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
  0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00,
  0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const IMAGE_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

function pictureXml(): string {
  return `<p:pic><p:nvPicPr><p:cNvPr id="20" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr><a:xfrm><a:off x="838200" y="914400"/><a:ext cx="1825625" cy="914400"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

async function sourceDeck(): Promise<{ deckId: string; slideXml: string }> {
  const parts = buildPptxParts([{ title: 'Kept slide', body: ['Exact formatting'] }]);
  const slideXml = parts['ppt/slides/slide1.xml'] ?? '';
  parts['ppt/slides/slide1.xml'] = slideXml.replace('</p:spTree>', `${pictureXml()}</p:spTree>`);
  parts['ppt/slides/_rels/slide1.xml.rels'] = (
    parts['ppt/slides/_rels/slide1.xml.rels'] ?? ''
  ).replace(
    '</Relationships>',
    `<Relationship Id="rId2" Type="${IMAGE_REL}" Target="../media/image1.png"/></Relationships>`,
  );
  parts['[Content_Types].xml'] = (parts['[Content_Types].xml'] ?? '').replace(
    '</Types>',
    '<Default Extension="png" ContentType="image/png"/></Types>',
  );

  const zip = new JSZip();
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  zip.file('ppt/media/image1.png', PNG);
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const deck = storeDeck('source.pptx', bytes);
  return { deckId: deck.id, slideXml: parts['ppt/slides/slide1.xml'] ?? '' };
}

describe('buildLosslessDeck', () => {
  afterEach(() => resetDecks());

  it('copies the original slide part byte for byte', async () => {
    const { deckId, slideXml } = await sourceDeck();
    const slides: ExportSlide[] = [
      { title: 'Kept slide', body: [], source: { deckId, index: 0 } },
    ];
    const built = await buildLosslessDeck(slides);
    expect(built).not.toBeNull();
    if (!built) return;
    const parts = built.parts;
    expect(parts['ppt/slides/slide1.xml']).toBe(slideXml);
  });

  it('carries the layout, master, theme and media the slide depends on', async () => {
    const { deckId } = await sourceDeck();
    const built = await buildLosslessDeck([
      { title: 'Kept slide', body: [], source: { deckId, index: 0 } },
    ]);
    expect(built).not.toBeNull();
    if (!built) return;
    const parts = built.parts;
    const paths = Object.keys(parts);
    expect(paths.some((path) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(path))).toBe(true);
    expect(paths.some((path) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(path))).toBe(true);
    expect(paths.some((path) => /^ppt\/theme\/theme\d+\.xml$/.test(path))).toBe(true);
    expect(paths.some((path) => /^ppt\/media\/.+\.png$/.test(path))).toBe(true);
    expect(paths).toContain('ppt/slides/_rels/slide1.xml.rels');
    expect(parts['ppt/slides/_rels/slide1.xml.rels']).toContain('media/');
  });

  it('every relationship target exists and content types cover every part', async () => {
    const { deckId } = await sourceDeck();
    const built = await buildLosslessDeck([
      { title: 'Kept slide', body: [], source: { deckId, index: 0 } },
    ]);
    if (!built) throw new Error('expected parts');
    const parts = built.parts;
    const paths = new Set(Object.keys(parts));

    for (const path of paths) {
      if (!path.endsWith('.rels')) continue;
      const xml = parts[path];
      if (typeof xml !== 'string') continue;
      const base = path.replace(/_rels\/[^/]+$/, '');
      for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
        const body = match[1] ?? '';
        if (body.includes('TargetMode="External"')) continue;
        const target = /Target="([^"]*)"/.exec(body)?.[1];
        if (!target) continue;
        const resolved = target.startsWith('/')
          ? target.slice(1)
          : new URL(target, `https://x/${base}`).pathname.slice(1);
        expect(paths.has(resolved), `${path} -> ${target}`).toBe(true);
      }
    }

    const contentTypes = parts['[Content_Types].xml'];
    expect(typeof contentTypes).toBe('string');
    if (typeof contentTypes !== 'string') return;
    const extensions = new Set(
      [...contentTypes.matchAll(/<Default Extension="([^"]+)"/g)].map((m) => m[1]),
    );
    const overrides = new Set(
      [...contentTypes.matchAll(/<Override PartName="\/([^"]+)"/g)].map((m) => m[1]),
    );
    for (const path of paths) {
      if (overrides.has(path)) continue;
      const ext = path.split('.').pop() ?? '';
      expect(extensions.has(ext), `${path} is not covered`).toBe(true);
    }
  });

  it('falls back when a slide has no retained source', async () => {
    expect(await buildLosslessDeck([{ title: 'Generated', body: [] }])).toBeNull();
  });

  it('builds a lossless deck from an explicit deck-bytes lookup', async () => {
    const { deckId, slideXml } = await sourceDeck();
    const bytes = getDeck(deckId)?.bytes;
    const built = await assembleDeck(
      [{ title: 'Kept slide', body: [], source: { deckId, index: 0 } }],
      (id) => (id === deckId ? bytes : undefined),
    );

    expect(built.lossless).toBe(true);
    expect(built.mixedSizes).toBe(false);
    const zip = await JSZip.loadAsync(built.blob);
    const written = zip.file('ppt/slides/slide1.xml');
    expect(written).not.toBeNull();
    expect(await written!.async('string')).toBe(slideXml);
  });

  it('writes one slide part per selected slide, in plan order', async () => {
    const { deckId } = await sourceDeck();
    const built = await buildLosslessDeck([
      { title: 'First', body: [], source: { deckId, index: 0 } },
      { title: 'Second', body: [], source: { deckId, index: 0 } },
    ]);
    if (!built) throw new Error('expected parts');
    const parts = built.parts;
    expect(parts['ppt/slides/slide1.xml']).toBe(parts['ppt/slides/slide2.xml']);
    const rels = parts['ppt/_rels/presentation.xml.rels'];
    expect(rels).toContain('slide1.xml');
    expect(rels).toContain('slide2.xml');
  });
});
