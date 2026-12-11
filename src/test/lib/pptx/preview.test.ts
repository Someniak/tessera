import { describe, expect, it } from 'vitest';
import { parseColorMap, parseSlidePreview, parseThemeColors } from '../../../lib/pptx/preview.ts';

const CONTEXT = {
  width: 12192000,
  height: 6858000,
  theme: { lt1: '#ffffff', dk1: '#000000', accent1: '#2f6fed' },
  colorMap: { bg1: 'lt1', tx1: 'dk1' },
  media: new Map<string, string>(),
};

const SLIDE = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="a" xmlns:p="p" xmlns:r="r">
  <p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F4F6FB"/></a:solidFill></p:bgPr></p:bg>
  <p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Accent"/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="838200" y="640080"/><a:ext cx="1825625" cy="45720"/></a:xfrm>
        <a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="2F6FED"/></a:solidFill></p:spPr>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Title"/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="838200" y="914400"/><a:ext cx="10515600" cy="1371600"/></a:xfrm>
        <a:prstGeom prst="rect"/><a:noFill/></p:spPr>
      <p:txBody><a:bodyPr anchor="ctr"/><a:p><a:pPr algn="ctr"/>
        <a:r><a:rPr sz="3600" b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:rPr>
          <a:t>Quarterly plan</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

describe('parseSlidePreview', () => {
  it('captures background, boxes and text geometry', () => {
    const preview = parseSlidePreview(SLIDE, CONTEXT);
    expect(preview.background).toBe('#f4f6fb');
    expect(preview.shapes).toHaveLength(2);

    const bar = preview.shapes[0];
    expect(bar?.kind).toBe('box');
    if (bar?.kind === 'box') {
      expect(bar.fill).toBe('#2f6fed');
      expect(bar.x).toBe(838200);
      expect(bar.width).toBe(1825625);
    }

    const title = preview.shapes[1];
    expect(title?.kind).toBe('text');
    if (title?.kind === 'text') {
      expect(title.anchor).toBe('middle');
      const run = title.paragraphs[0]?.runs[0];
      expect(run?.text).toBe('Quarterly plan');
      expect(run?.size).toBe(3600);
      expect(run?.bold).toBe(true);
      expect(run?.color).toBe('#2f6fed');
      expect(title.paragraphs[0]?.align).toBe('center');
    }
  });

  it('skips shapes that cannot be placed or rendered', () => {
    const preview = parseSlidePreview(
      `<p:sld><p:cSld><p:spTree>
        <p:sp><p:spPr/></p:sp>
        <p:pic><p:blipFill><a:blip r:embed="rId9"/></p:blipFill></p:pic>
      </p:spTree></p:cSld></p:sld>`,
      CONTEXT,
    );
    expect(preview.background).toBe('#ffffff');
    expect(preview.shapes).toHaveLength(0);
  });

  it('renders images through the relationship map', () => {
    const preview = parseSlidePreview(
      `<p:sld><p:cSld><p:spTree>
        <p:pic>
          <p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="200"/></a:xfrm></p:spPr>
        </p:pic>
      </p:spTree></p:cSld></p:sld>`,
      { ...CONTEXT, media: new Map([['rId2', 'data:image/png;base64,AAAA']]) },
    );
    expect(preview.shapes[0]).toMatchObject({
      kind: 'image',
      src: 'data:image/png;base64,AAAA',
      width: 100,
      height: 200,
    });
  });

  it('captures tables as text grids', () => {
    const preview = parseSlidePreview(
      `<p:sld><p:cSld><p:spTree>
        <p:graphicFrame>
          <p:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="500"/></p:xfrm>
          <a:graphic><a:graphicData><a:tbl>
            <a:tblGrid><a:gridCol w="400"/><a:gridCol w="600"/></a:tblGrid>
            <a:tr h="250"><a:tc><a:t>A</a:t></a:tc><a:tc><a:t>B</a:t></a:tc></a:tr>
            <a:tr h="250"><a:tc><a:t>C</a:t></a:tc><a:tc><a:t>D</a:t></a:tc></a:tr>
          </a:tbl></a:graphicData></a:graphic>
        </p:graphicFrame>
      </p:spTree></p:cSld></p:sld>`,
      CONTEXT,
    );
    expect(preview.shapes[0]).toMatchObject({
      kind: 'table',
      columnWidths: [400, 600],
      rowHeights: [250, 250],
      rows: [
        ['A', 'B'],
        ['C', 'D'],
      ],
    });
  });
});

describe('theme helpers', () => {
  it('reads srgb and system theme colours', () => {
    const theme = parseThemeColors(
      `<a:theme><a:clrScheme>
        <a:dk1><a:sysClr val="windowText" lastClr="111111"/></a:dk1>
        <a:accent1><a:srgbClr val="2F6FED"/></a:accent1>
      </a:clrScheme></a:theme>`,
    );
    expect(theme.dk1).toBe('#111111');
    expect(theme.accent1).toBe('#2f6fed');
  });

  it('reads the master colour map', () => {
    expect(parseColorMap('<p:clrMap bg1="lt1" tx1="dk1" accent1="accent1"/>')).toEqual({
      bg1: 'lt1',
      tx1: 'dk1',
      accent1: 'accent1',
    });
  });
});
