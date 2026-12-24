import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { readPptx, parsePresentationSections } from '../../../lib/pptx/read.ts';
import { buildPptxParts } from '../../../lib/pptx/write.ts';

const SECTION_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="a" xmlns:r="r" xmlns:p="p">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId3"/>
    <p:sldId id="258" r:id="rId4"/>
  </p:sldIdLst>
  <p:extLst>
    <p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">
      <p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
        <p14:section name="Opening &amp; Intro" id="{11111111-1111-1111-1111-111111111111}">
          <p14:sldIdLst>
            <p14:sldId id="256"/>
            <p14:sldId id="257"/>
          </p14:sldIdLst>
        </p14:section>
        <p14:section name="Risk" id="{22222222-2222-2222-2222-222222222222}">
          <p14:sldIdLst>
            <p14:sldId id="258"/>
          </p14:sldIdLst>
        </p14:section>
      </p14:sectionLst>
    </p:ext>
  </p:extLst>
</p:presentation>`;

describe('parsePresentationSections', () => {
  it('parses prefixed p14 section lists into sections and slide-id mappings', () => {
    const parsed = parsePresentationSections(SECTION_XML);
    expect(parsed.sections).toEqual([
      { name: 'Opening & Intro', slideIds: ['256', '257'] },
      { name: 'Risk', slideIds: ['258'] },
    ]);
    expect(parsed.sectionBySlideId).toEqual({
      '256': 'Opening & Intro',
      '257': 'Opening & Intro',
      '258': 'Risk',
    });
  });

  it('is namespace-prefix tolerant and supports single-quoted attributes', () => {
    const xml = `<pres><x:sectionLst><y:section name='Metrics &amp; KPIs'>
      <y:sldIdLst><y:sldId id='300'/></y:sldIdLst>
    </y:section></x:sectionLst></pres>`;
    const parsed = parsePresentationSections(xml);
    expect(parsed.sections).toEqual([
      { name: 'Metrics & KPIs', slideIds: ['300'] },
    ]);
    expect(parsed.sectionBySlideId['300']).toBe('Metrics & KPIs');
  });

  it('ignores missing, unnamed, empty and malformed section markup', () => {
    expect(parsePresentationSections('<p:presentation/>')).toEqual({
      sections: [],
      sectionBySlideId: {},
    });
    const xml = `<p:presentation><p14:sectionLst xmlns:p14="p14">
      <p14:section id="{no-name}"><p14:sldIdLst><p14:sldId id="1"/></p14:sldIdLst></p14:section>
      <p14:section name="Empty"/>
      <p14:section name="First"><p14:sldIdLst><p14:sldId id="2"/><p14:sldId id=""/></p14:sldIdLst></p14:section>
      <p14:section name="Duplicate"><p14:sldIdLst><p14:sldId id="2"/><p14:sldId id="3"/></p14:sldIdLst></p14:section>
    </p14:sectionLst></p:presentation>`;
    const parsed = parsePresentationSections(xml);
    expect(parsed.sections.map((section) => section.name)).toEqual([
      'Empty',
      'First',
      'Duplicate',
    ]);
    expect(parsed.sections[1]?.slideIds).toEqual(['2']);
    expect(parsed.sectionBySlideId).toEqual({ '2': 'First', '3': 'Duplicate' });
  });
});

describe('readPptx sections', () => {
  it('populates section names on imported slides in presentation order', async () => {
    const slides = [
      { title: 'Cover', body: [] },
      { title: 'Second', body: ['one'] },
      { title: 'Third', body: ['two'] },
    ];
    const parts = buildPptxParts(slides);
    parts['ppt/presentation.xml'] = `${parts['ppt/presentation.xml']!.replace(
      '</p:presentation>',
      `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">
        <p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
          <p14:section name="Intro"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section>
          <p14:section name="Body"><p14:sldIdLst><p14:sldId id="257"/><p14:sldId id="258"/></p14:sldIdLst></p14:section>
        </p14:sectionLst>
      </p:ext></p:extLst></p:presentation>`,
    )}`;

    const zip = new JSZip();
    for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
    const imported = await readPptx(await zip.generateAsync({ type: 'arraybuffer' }));
    expect(imported.map((s) => s.title)).toEqual(['Cover', 'Second', 'Third']);
    expect(imported.map((s) => s.section)).toEqual(['Intro', 'Body', 'Body']);
  });

  it('leaves section undefined when a deck has no sections', async () => {
    const zip = new JSZip();
    for (const [path, xml] of Object.entries(
      buildPptxParts([{ title: 'Only', body: ['one'] }]),
    )) {
      zip.file(path, xml);
    }
    const imported = await readPptx(await zip.generateAsync({ type: 'arraybuffer' }));
    expect(imported[0]?.section).toBeUndefined();
    expect('section' in imported[0]!).toBe(false);
  });
});
