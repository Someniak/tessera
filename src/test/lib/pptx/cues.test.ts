import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildPptxParts } from '../../../lib/pptx/write.ts';
import { chartTypesFromXml, collectSlideCues } from '../../../lib/pptx/cues.ts';
import { readPptx } from '../../../lib/pptx/read.ts';
import { classifyImportedSlide } from '../../../lib/classify.ts';

async function zipParts(parts: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('readPptx cues', () => {
  it('captures layout, shape names, font sizes and deck position', async () => {
    const slides = await readPptx(
      await zipParts(
        buildPptxParts([
          { title: 'Cover', body: ['Subtitle'] },
          { title: 'Details', body: ['First point'] },
        ]),
      ),
    );
    expect(slides).toHaveLength(2);
    const cues = slides[0]?.cues;
    expect(cues).toMatchObject({
      layoutName: 'Blank',
      layoutType: 'blank',
      slideIndex: 0,
      slideCount: 2,
      titleFontSize: 3600,
    });
    expect(cues?.shapeNames).toEqual(expect.arrayContaining(['Title', 'Body']));
    expect(cues?.hasChart).toBeUndefined();
    expect(cues?.hasTable).toBeUndefined();
    expect(cues?.hasPicture).toBeUndefined();
    expect(slides[1]?.cues?.slideIndex).toBe(1);

    const classified = classifyImportedSlide(slides[0]!, { index: 0, total: 2 });
    expect(classified.role.value).toBe('title');
    expect(classified.version.contentType.value).toBe('text');
  });

  it('captures table and picture cues from slide XML', () => {
    const xml = `<p:sld xmlns:a="a" xmlns:p="p" xmlns:r="r">
      <p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="50"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:rPr sz="3200"/><a:t>Table slide</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:pic><p:nvPicPr><p:cNvPr id="3" name="Photo"/></p:nvPicPr></p:pic>
        <p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="500" cy="300"/></p:xfrm>
          <a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:t>A</a:t></a:tc></a:tr></a:tbl>
          </a:graphicData></a:graphic></p:graphicFrame>
      </p:spTree></p:cSld>
    </p:sld>`;
    const cues = collectSlideCues(xml, undefined);
    expect(cues.hasTable).toBe(true);
    expect(cues.hasPicture).toBe(true);
    expect(cues.shapeNames).toEqual(expect.arrayContaining(['Title', 'Photo']));
  });

  it('captures chart type from the related chart part, including doughnut charts', async () => {
    const parts = buildPptxParts([{ title: 'Share', body: ['By channel'] }]);
    parts['ppt/slides/_rels/slide1.xml.rels'] = `<?xml version="1.0"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
      </Relationships>`;
    parts['ppt/charts/chart1.xml'] = `<?xml version="1.0"?>
      <c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
        <c:chart><c:plotArea><c:doughnutChart><c:ser><c:val><c:numLit><c:pt idx="0"><c:v>60</c:v></c:pt></c:numLit></c:val></c:ser></c:doughnutChart></c:plotArea></c:chart>
      </c:chartSpace>`;
    parts['ppt/slides/slide1.xml'] = (parts['ppt/slides/slide1.xml'] ?? '').replace(
      '</p:spTree>',
      `<p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="9" name="Chart"/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="5000000" cy="3000000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame></p:spTree>`,
    );

    const slides = await readPptx(await zipParts(parts));
    expect(slides[0]?.cues?.hasChart).toBe(true);
    expect(slides[0]?.cues?.chartTypes).toEqual(['doughnutChart']);
    const classified = classifyImportedSlide(slides[0]!, { index: 0, total: 1 });
    expect(classified.version.contentType.value).toBe('chart');
    expect(classified.visual).toBe('donut');
  });
});

describe('chartTypesFromXml', () => {
  it('recognizes common chart element names in a deterministic order', () => {
    expect(
      chartTypesFromXml(
        '<c:chartSpace><c:barChart/><c:lineChart/><c:doughnutChart/></c:chartSpace>',
      ),
    ).toEqual(['barChart', 'lineChart', 'doughnutChart']);
  });
});
