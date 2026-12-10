import type {
  PreviewParagraph,
  PreviewRun,
  PreviewShape,
  SlidePreview,
} from '../types.ts';

/**
 * Geometry captured from a slide part, in the slide's own EMU space. The
 * thumbnail renderer scales it, so positions and sizes stay faithful to the
 * source deck without re-implementing PowerPoint's layout engine.
 */

const EMU_PER_POINT = 12700;
const DEFAULT_INSET = 91440;

export interface PreviewContext {
  width: number;
  height: number;
  /** Theme colour name -> #rrggbb. */
  theme: Record<string, string>;
  /** Scheme name overrides from the slide master's clrMap. */
  colorMap: Record<string, string>;
  /** Per-slide relationship id -> image data URL. */
  media: Map<string, string>;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attr(xml: string, name: string): string | undefined {
  return new RegExp(`${name}="([^"]*)"`).exec(xml)?.[1];
}

function numAttr(xml: string, name: string): number | undefined {
  const raw = attr(xml, name);
  return raw === undefined || raw === '' ? undefined : Number(raw);
}

/** Theme colour scheme, used to resolve `schemeClr` values. */
export function parseThemeColors(xml: string): Record<string, string> {
  const scheme = /<a:clrScheme[\s\S]*?<\/a:clrScheme>/.exec(xml)?.[0] ?? '';
  const colors: Record<string, string> = {};
  const entry = /<a:(dk1|lt1|dk2|lt2|accent[1-6]|hlink|folHlink)>([\s\S]*?)<\/a:\1>/g;
  for (const match of scheme.matchAll(entry)) {
    const name = match[1] ?? '';
    const body = match[2] ?? '';
    const srgb = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(body)?.[1];
    const sys = /<a:sysClr[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(body)?.[1];
    const value = srgb ?? sys;
    if (name && value) colors[name] = `#${value.toLowerCase()}`;
  }
  return colors;
}

/** The master's `clrMap`, e.g. bg1 -> lt1, tx1 -> dk1. */
export function parseColorMap(xml: string): Record<string, string> {
  const map = /<p:clrMap[^>]*>/.exec(xml)?.[0] ?? '';
  const out: Record<string, string> = {};
  for (const match of map.matchAll(/(\w+)="(\w+)"/g)) {
    const from = match[1];
    const to = match[2];
    if (from && to && from !== 'xmlns') out[from] = to;
  }
  return out;
}

function colorFrom(xml: string, ctx: PreviewContext): string | undefined {
  const srgb = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(xml)?.[1];
  if (srgb) return `#${srgb.toLowerCase()}`;
  const scheme = /<a:schemeClr val="([^"]+)"/.exec(xml)?.[1];
  if (scheme) {
    const base = ctx.colorMap[scheme] ?? scheme;
    return ctx.theme[base] ?? ctx.theme[scheme];
  }
  return undefined;
}

/** First solid fill in a fragment, ignoring the shape's outline. */
function fillOf(spPr: string, ctx: PreviewContext): string | undefined {
  const withoutLine = spPr.split(/<a:ln[ >]/)[0] ?? spPr;
  return colorFrom(withoutLine, ctx);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function parseXfrm(xml: string): Box | undefined {
  const xfrm = /<[ap]:xfrm[^>]*>([\s\S]*?)<\/[ap]:xfrm>/.exec(xml)?.[1];
  if (!xfrm) return undefined;
  const off = /<a:off x="(-?\d+)" y="(-?\d+)"/.exec(xfrm);
  const ext = /<a:ext cx="(\d+)" cy="(\d+)"/.exec(xfrm);
  if (!off || !ext) return undefined;
  return { x: Number(off[1]), y: Number(off[2]), width: Number(ext[1]), height: Number(ext[2]) };
}

function fallbackBox(index: number, ctx: PreviewContext): Box {
  if (index === 0) {
    return {
      x: ctx.width * 0.06,
      y: ctx.height * 0.12,
      width: ctx.width * 0.88,
      height: ctx.height * 0.22,
    };
  }
  return {
    x: ctx.width * 0.06,
    y: ctx.height * 0.4,
    width: ctx.width * 0.88,
    height: ctx.height * 0.46,
  };
}

function parseParagraphs(txBody: string, ctx: PreviewContext): PreviewParagraph[] {
  const paras = txBody.match(/<a:p>[\s\S]*?<\/a:p>|<a:p\/>/g) ?? [];
  return paras.map((para) => {
    if (para === '<a:p/>') return { runs: [] };
    const pPr = /<a:pPr[^>]*>[\s\S]*?<\/a:pPr>|<a:pPr[^>]*\/>/.exec(para)?.[0] ?? '';
    const alignAttr = attr(pPr, 'algn');
    const align =
      alignAttr === 'ctr' ? 'center' : alignAttr === 'r' ? 'right' : 'left';
    const level = numAttr(pPr, 'lvl') ?? 0;
    const bulletChar = /<a:buChar char="([^"]*)"/.exec(pPr)?.[1];
    const bullet =
      bulletChar !== undefined
        ? decodeXml(bulletChar)
        : /<a:buAutoNum/.test(pPr)
          ? '1.'
          : undefined;
    const spaceBefore = /<a:spcBef>[\s\S]*?<a:spcPts val="(\d+)"/.exec(pPr)?.[1];

    const runs: PreviewRun[] = [];
    const runRe = /<a:r>([\s\S]*?)<\/a:r>|<a:fld[^>]*>([\s\S]*?)<\/a:fld>|<a:br\/>/g;
    for (const match of para.matchAll(runRe)) {
      if (match[0] === '<a:br/>') {
        runs.push({ text: '\n' });
        continue;
      }
      const runXml = match[1] ?? match[2] ?? '';
      const text = [...runXml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
        .map((t) => decodeXml(t[1] ?? ''))
        .join('');
      if (text === '') continue;
      const rPr = /<a:rPr[^>]*>[\s\S]*?<\/a:rPr>|<a:rPr[^>]*\/>/.exec(runXml)?.[0] ?? '';
      runs.push({
        text,
        size: numAttr(rPr, 'sz'),
        bold: attr(rPr, 'b') === '1',
        italic: attr(rPr, 'i') === '1',
        underline: attr(rPr, 'u') === 'sng',
        color: colorFrom(rPr, ctx),
      });
    }

    return {
      runs,
      align: align === 'left' ? undefined : align,
      level,
      bullet,
      spaceBefore: spaceBefore === undefined ? undefined : Number(spaceBefore),
    };
  });
}

function parseTextShape(xml: string, index: number, ctx: PreviewContext): PreviewShape | null {
  const txBody = /<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(xml)?.[1];
  if (!txBody) return null;

  const paragraphs = parseParagraphs(txBody, ctx);
  const hasText = paragraphs.some((p) => p.runs.some((r) => r.text.trim() !== ''));
  if (!hasText) return null;

  const bodyPr = /<a:bodyPr([^>]*)>/.exec(xml)?.[1] ?? '';
  const anchorAttr = attr(bodyPr, 'anchor');
  const anchor =
    anchorAttr === 'ctr' ? 'middle' : anchorAttr === 'b' ? 'bottom' : 'top';
  const fontScale = /<a:normAutofit[^>]*fontScale="(\d+)"/.exec(xml)?.[1];
  if (fontScale) {
    const scale = Number(fontScale) / 100_000;
    for (const para of paragraphs) {
      for (const run of para.runs) {
        if (run.size !== undefined) run.size = Math.round(run.size * scale);
      }
    }
  }

  const box = parseXfrm(xml) ?? fallbackBox(index, ctx);
  const spPr = /<p:spPr>([\s\S]*?)<\/p:spPr>/.exec(xml)?.[1] ?? '';

  return {
    kind: 'text',
    ...box,
    paragraphs,
    anchor,
    padding: {
      left: numAttr(bodyPr, 'lIns') ?? DEFAULT_INSET,
      top: numAttr(bodyPr, 'tIns') ?? DEFAULT_INSET,
      right: numAttr(bodyPr, 'rIns') ?? DEFAULT_INSET,
      bottom: numAttr(bodyPr, 'bIns') ?? DEFAULT_INSET,
    },
    fill: fillOf(spPr, ctx),
  };
}

function parseBoxShape(xml: string, ctx: PreviewContext): PreviewShape | null {
  const spPr = /<p:spPr>([\s\S]*?)<\/p:spPr>/.exec(xml)?.[1] ?? '';
  const box = parseXfrm(xml);
  if (!box) return null;

  const ln = /<a:ln([^>]*)>([\s\S]*?)<\/a:ln>/.exec(spPr);
  const fill = fillOf(spPr, ctx);
  const lineColor = ln ? colorFrom(ln[2] ?? '', ctx) : undefined;
  const lineWidth = ln ? numAttr(ln[1] ?? '', 'w') : undefined;
  const preset = /<a:prstGeom prst="([^"]+)"/.exec(spPr)?.[1];

  if (!fill && !lineColor) return null;

  return {
    kind: 'box',
    ...box,
    fill,
    lineColor,
    lineWidth,
    shape: preset === 'ellipse' ? 'ellipse' : 'rect',
    radius: preset === 'roundRect' ? 0.08 : undefined,
  };
}

function parseImageShape(xml: string, ctx: PreviewContext): PreviewShape | null {
  const box = parseXfrm(xml);
  if (!box) return null;
  const rid =
    /<a:blip[^>]*r:embed="([^"]+)"/.exec(xml)?.[1] ??
    /<a:blip[^>]*r:link="([^"]+)"/.exec(xml)?.[1];
  const src = rid ? ctx.media.get(rid) : undefined;
  if (!src) return null;
  return { kind: 'image', ...box, src };
}

function parseTableShape(xml: string, ctx: PreviewContext): PreviewShape | null {
  const tbl = /<a:tbl>[\s\S]*?<\/a:tbl>/.exec(xml)?.[0];
  if (!tbl) return null;

  const columnWidths = [...tbl.matchAll(/<a:gridCol w="(\d+)"/g)].map((m) => Number(m[1]));
  const rowHeights: number[] = [];
  const rows: string[][] = [];
  for (const row of tbl.matchAll(/<a:tr[^>]*h="(\d+)"[^>]*>([\s\S]*?)<\/a:tr>/g)) {
    rowHeights.push(Number(row[1]));
    const cells = [...(row[2] ?? '').matchAll(/<a:tc[\s\S]*?<\/a:tc>/g)].map((cell) =>
      [...cell[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
        .map((t) => decodeXml(t[1] ?? ''))
        .join(' '),
    );
    rows.push(cells);
  }
  if (rows.length === 0) return null;

  const box = parseXfrm(xml) ?? fallbackBox(1, ctx);
  return { kind: 'table', ...box, columnWidths, rowHeights, rows };
}

/**
 * Turns a slide part into a renderable preview. Unknown constructs (charts,
 * SmartArt, group transforms) are skipped; whatever can be positioned is kept.
 */
export function parseSlidePreview(xml: string, ctx: PreviewContext): SlidePreview {
  const backgroundBlock = /<p:bg>[\s\S]*?<\/p:bg>/.exec(xml)?.[0] ?? '';
  const background = colorFrom(backgroundBlock, ctx) ?? '#ffffff';

  const shapes: PreviewShape[] = [];
  const shapeRe =
    /<p:sp>[\s\S]*?<\/p:sp>|<p:pic>[\s\S]*?<\/p:pic>|<p:graphicFrame>[\s\S]*?<\/p:graphicFrame>/g;
  let textIndex = 0;

  for (const match of xml.matchAll(shapeRe)) {
    const block = match[0];
    if (block.startsWith('<p:pic')) {
      const image = parseImageShape(block, ctx);
      if (image) shapes.push(image);
      continue;
    }
    if (block.startsWith('<p:graphicFrame')) {
      const table = parseTableShape(block, ctx);
      if (table) shapes.push(table);
      continue;
    }

    const text = parseTextShape(block, textIndex, ctx);
    if (text) {
      textIndex += 1;
      shapes.push(text);
      continue;
    }
    const box = parseBoxShape(block, ctx);
    if (box) shapes.push(box);
  }

  return { width: ctx.width, height: ctx.height, background, shapes };
}

/** Font size as a fraction of slide width, for CSS container units. */
export function fontSizeFraction(size: number | undefined, slideWidth: number): number {
  const points = (size ?? 1800) / 100;
  return points / (slideWidth / EMU_PER_POINT);
}
