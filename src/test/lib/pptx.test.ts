import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { buildDeck, buildPptxBlob } from '../../lib/download.ts';
import { parseNotesXml, readPptx } from '../../lib/pptx/read.ts';
import { buildPptxParts } from '../../lib/pptx/write.ts';
import type { ExportSlide } from '../../lib/selection.ts';

const SLIDES: ExportSlide[] = [
  { title: 'Project Plan', body: ['Quarterly delivery plan', 'Owner: Platform team'] },
  { title: 'Risks & <Escapes>', body: ['Single owner', 'No rollback rehearsal'] },
];

const REQUIRED_PARTS = [
  '[Content_Types].xml',
  '_rels/.rels',
  'ppt/presentation.xml',
  'ppt/_rels/presentation.xml.rels',
  'ppt/slideMasters/slideMaster1.xml',
  'ppt/slideLayouts/slideLayout1.xml',
  'ppt/theme/theme1.xml',
  'ppt/slides/slide1.xml',
  'ppt/slides/_rels/slide1.xml.rels',
  'ppt/slides/slide2.xml',
];

describe('buildPptxParts', () => {
  it('produces every part a PowerPoint reader needs', () => {
    const parts = buildPptxParts(SLIDES);
    for (const path of REQUIRED_PARTS) {
      expect(Object.keys(parts), `missing ${path}`).toContain(path);
    }
  });

  it('writes one slide part and a relationship per slide', () => {
    const parts = buildPptxParts(SLIDES);
    const slides = Object.keys(parts).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
    expect(slides).toHaveLength(2);
    expect(parts['ppt/_rels/presentation.xml.rels']).toContain('slide2.xml');
  });

  it('lists every slide in the content types and slide id list', () => {
    const parts = buildPptxParts(SLIDES);
    expect(parts['[Content_Types].xml']).toContain('/ppt/slides/slide2.xml');
    expect(parts['ppt/presentation.xml']).toContain('r:id="rId3"');
  });

  it('escapes XML metacharacters in slide text', () => {
    const xml = buildPptxParts(SLIDES)['ppt/slides/slide2.xml'] ?? '';
    expect(xml).toContain('Risks &amp; &lt;Escapes&gt;');
    expect(xml).not.toContain('<Escapes>');
  });
});

describe('slide XML content fingerprints', () => {
  async function zipFromParts(parts: Record<string, string>): Promise<Blob> {
    const zip = new JSZip();
    for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
    return zip.generateAsync({ type: 'blob' });
  }

  it('hashes identical zip content identically and changes when slide XML changes', async () => {
    const first = await readPptx(await zipFromParts(buildPptxParts(SLIDES)));
    const second = await readPptx(await zipFromParts(buildPptxParts(SLIDES)));
    expect(first[0]?.contentHash).toBeTruthy();
    expect(first[0]?.contentHash).toBe(second[0]?.contentHash);

    const changedSlides: ExportSlide[] = [
      { title: 'Project Plan', body: ['Quarterly delivery plan', 'Owner: Platform team'] },
      { title: 'Risks & <Escapes>', body: ['Different body'] },
    ];
    const changed = await readPptx(await zipFromParts(buildPptxParts(changedSlides)));
    expect(changed[0]?.contentHash).toBe(first[0]?.contentHash);
    expect(changed[1]?.contentHash).not.toBe(first[1]?.contentHash);
  });
});

describe('pptx round-trip', () => {
  it('reads back the slides written by the exporter', async () => {
    const blob = await buildPptxBlob(SLIDES);
    const imported = await readPptx(blob);

    expect(imported).toHaveLength(2);
    expect(imported[0]?.title).toBe('Project Plan');
    expect(imported[0]?.body).toEqual(['Quarterly delivery plan', 'Owner: Platform team']);
    expect(imported[1]?.title).toBe('Risks & <Escapes>');
    expect(imported[0]?.preview?.shapes.length).toBeGreaterThan(0);
  });

  it('produces a non-empty zip container', async () => {
    const blob = await buildPptxBlob(SLIDES);
    expect(blob.size).toBeGreaterThan(1000);
    const zip = await JSZip.loadAsync(blob);
    expect(Object.keys(zip.files).length).toBeGreaterThanOrEqual(REQUIRED_PARTS.length);
  });

  it('handles an empty deck without throwing', async () => {
    const blob = await buildPptxBlob([]);
    await expect(readPptx(blob)).rejects.toThrow(/No slides found/);
  });

  it('preserves BuiltDeck fields when falling back from a failed worker', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('Worker blocked');
        }
      },
    );
    const built = await buildDeck(SLIDES);

    expect(built.lossless).toBe(false);
    expect(built.mixedSizes).toBe(false);
    expect(built.blob.type).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    const zip = await JSZip.loadAsync(built.blob);
    expect(Object.keys(zip.files)).toContain('ppt/slides/slide2.xml');
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('readPptx ordering', () => {
  it('follows presentation.xml order rather than file names', async () => {
    const parts = buildPptxParts(SLIDES);
    const reordered = { ...parts };
    // Swap the display order of the two slides.
    reordered['ppt/presentation.xml'] = (parts['ppt/presentation.xml'] ?? '').replace(
      '<p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/>',
      '<p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/>',
    );

    const zip = new JSZip();
    for (const [path, xml] of Object.entries(reordered)) zip.file(path, xml);
    const imported = await readPptx(await zip.generateAsync({ type: 'blob' }));

    expect(imported.map((s) => s.title)).toEqual(['Risks & <Escapes>', 'Project Plan']);
  });

  it('rejects a zip that contains no slides', async () => {
    const zip = new JSZip();
    zip.file('hello.txt', 'not a deck');
    const blob = await zip.generateAsync({ type: 'blob' });
    await expect(readPptx(blob)).rejects.toThrow(/No slides found/);
  });

  it('parses speaker notes and ignores slide-number placeholders', async () => {
    const parts = buildPptxParts([{ title: 'Speaker deck', body: ['Point'] }]);
    parts['ppt/slides/_rels/slide1.xml.rels'] = (
      parts['ppt/slides/_rels/slide1.xml.rels'] ?? ''
    ).replace(
      '</Relationships>',
      '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    );
    const notesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Talk about the roadmap</a:t></a:r></a:p><a:p><a:r><a:t>Mention the risks</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Slide Number Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" idx="10"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:fld id="1" type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;
    expect(parseNotesXml(notesXml)).toEqual([
      'Talk about the roadmap',
      'Mention the risks',
    ]);
    parts['ppt/notesSlides/notesSlide1.xml'] = notesXml;
    const zip = new JSZip();
    for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
    const imported = await readPptx(await zip.generateAsync({ type: 'blob' }));
    expect(imported[0]?.notes).toEqual([
      'Talk about the roadmap',
      'Mention the risks',
    ]);
  });

  it('resolves each slide theme through its layout and master relationships', async () => {
    const parts = buildPptxParts([{ title: 'Themed', body: ['Point'] }]);
    parts['ppt/slides/slide1.xml'] = (parts['ppt/slides/slide1.xml'] ?? '').replace(
      '<a:srgbClr val="1F2A44"/>',
      '<a:schemeClr val="accent1"/>',
    );
    const otherTheme = (parts['ppt/theme/theme1.xml'] ?? '').replace(
      '<a:accent1><a:srgbClr val="2F6FED"/></a:accent1>',
      '<a:accent1><a:srgbClr val="FF0000"/></a:accent1>',
    );
    expect(otherTheme).not.toBe(parts['ppt/theme/theme1.xml']);
    parts['ppt/theme/theme2.xml'] = otherTheme;

    const readWithThemeOrder = async (themeFirst: string): Promise<string | undefined> => {
      const zip = new JSZip();
      const entries = Object.entries(parts);
      const theme2 = entries.find(([path]) => path === 'ppt/theme/theme2.xml')!;
      const rest = entries.filter(([path]) => path !== 'ppt/theme/theme2.xml');
      if (themeFirst === 'ppt/theme/theme2.xml') {
        zip.file(theme2[0], theme2[1]);
        for (const [path, xml] of rest) zip.file(path, xml);
      } else {
        for (const [path, xml] of rest) zip.file(path, xml);
        zip.file(theme2[0], theme2[1]);
      }
      const imported = await readPptx(await zip.generateAsync({ type: 'blob' }));
      const titleShape = imported[0]?.preview?.shapes.find(
        (shape) =>
          shape.kind === 'text' &&
          shape.paragraphs.some((p) => p.runs.some((run) => run.text === 'Themed')),
      );
      if (titleShape?.kind !== 'text') return undefined;
      return titleShape.paragraphs[0]?.runs[0]?.color;
    };

    expect(await readWithThemeOrder('ppt/theme/theme2.xml')).toBe('#2f6fed');
    expect(await readWithThemeOrder('ppt/theme/theme1.xml')).toBe('#2f6fed');
  });
});
