import type { SlideCues, SlidePreview } from '../types.ts';

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const attributeRe =
    /([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attributeRe.exec(source)) !== null) {
    const name = match[1]!;
    const value = decodeXml(match[2] ?? match[3] ?? '');
    attributes.set(name, value);
  }
  return attributes;
}

function uniqueNonEmpty(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (value === '' || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function textFontSizes(preview: SlidePreview): {
  titleFontSize?: number;
  maxFontSize?: number;
  bodyFontSizes?: number[];
} {
  const sizesByShape: number[][] = [];
  for (const shape of preview.shapes) {
    if (shape.kind !== 'text') continue;
    const sizes: number[] = [];
    for (const paragraph of shape.paragraphs) {
      for (const run of paragraph.runs) {
        if (run.text.trim() !== '' && run.size !== undefined && Number.isFinite(run.size)) {
          sizes.push(run.size);
        }
      }
    }
    if (sizes.length > 0) sizesByShape.push(sizes);
  }
  const all = sizesByShape.flat();
  if (all.length === 0) return {};
  const titleSizes = sizesByShape[0] ?? [];
  const body = sizesByShape.slice(1).flat();
  const titleFontSize = titleSizes.length > 0 ? Math.max(...titleSizes) : undefined;
  return {
    ...(titleFontSize !== undefined ? { titleFontSize } : {}),
    maxFontSize: Math.max(...all),
    ...(body.length > 0 ? { bodyFontSizes: uniqueNumbers(body) } : {}),
  };
}

function uniqueNumbers(values: readonly number[]): number[] {
  return [...new Set(values)].toSorted((a, b) => b - a);
}

function countOccurrences(xml: string, pattern: RegExp): number {
  return [...xml.matchAll(pattern)].length;
}

export interface SlideCueOptions {
  layoutName?: string | undefined;
  layoutType?: string | undefined;
  chartTypes?: readonly string[] | undefined;
  slideIndex?: number | undefined;
  slideCount?: number | undefined;
}

/**
 * Extracts deterministic classification cues from a slide part, its layout and
 * chart relationships, and the captured preview geometry.
 */
export function collectSlideCues(
  xml: string,
  preview: SlidePreview | undefined,
  options: SlideCueOptions = {},
): SlideCues {
  const placeholders: string[] = [];
  for (const match of xml.matchAll(/<p:ph\b([^>]*?)\/?>/g)) {
    const attrs = parseAttributes(match[1] ?? '');
    const type = (attrs.get('type') ?? 'body').trim();
    if (type !== '') placeholders.push(type);
  }

  const shapeNames: string[] = [];
  for (const match of xml.matchAll(/<p:cNvPr\b([^>]*?)>/g)) {
    const attrs = parseAttributes(match[1] ?? '');
    const name = (attrs.get('name') ?? '').trim();
    if (name !== '') shapeNames.push(name);
  }

  const tableCount = countOccurrences(xml, /<a:tbl\b/g);
  const pictureCount = countOccurrences(xml, /<p:pic\b/g);
  const chartReferenceCount = countOccurrences(
    xml,
    /<(?:[A-Za-z_][\w.-]*:)?chart\b/g,
  );
  const chartGraphicCount = countOccurrences(
    xml,
    /graphicData\b[^>]*uri="[^"]*\/chart"/g,
  );
  const chartTypes = uniqueNonEmpty(options.chartTypes ?? []);
  const hasChart = chartReferenceCount > 0 || chartGraphicCount > 0 || chartTypes.length > 0;
  const hiddenMatch = /<p:sld\b([^>]*)>/.exec(xml);
  const hidden =
    hiddenMatch !== null &&
    (parseAttributes(hiddenMatch[1] ?? '').get('show') === '0' ||
      parseAttributes(hiddenMatch[1] ?? '').get('show') === 'false');

  const layoutName = options.layoutName?.trim();
  const layoutType = options.layoutType?.trim();
  const font = preview ? textFontSizes(preview) : {};

  return {
    ...(layoutName ? { layoutName } : {}),
    ...(layoutType ? { layoutType } : {}),
    ...(placeholders.length > 0 ? { placeholders: uniqueNonEmpty(placeholders) } : {}),
    ...(shapeNames.length > 0 ? { shapeNames: uniqueNonEmpty(shapeNames).slice(0, 40) } : {}),
    ...(hasChart ? { hasChart: true } : {}),
    ...(chartTypes.length > 0 ? { chartTypes } : {}),
    ...(tableCount > 0 ? { hasTable: true } : {}),
    ...(pictureCount > 0 ? { hasPicture: true } : {}),
    ...(options.slideIndex !== undefined ? { slideIndex: options.slideIndex } : {}),
    ...(options.slideCount !== undefined ? { slideCount: options.slideCount } : {}),
    ...(font.titleFontSize !== undefined ? { titleFontSize: font.titleFontSize } : {}),
    ...(font.maxFontSize !== undefined ? { maxFontSize: font.maxFontSize } : {}),
    ...(font.bodyFontSizes !== undefined ? { bodyFontSizes: font.bodyFontSizes } : {}),
    ...(hidden ? { hidden: true } : {}),
  };
}

const CHART_TYPE_TAGS = [
  'barChart',
  'bar3DChart',
  'lineChart',
  'line3DChart',
  'pieChart',
  'pie3DChart',
  'doughnutChart',
  'areaChart',
  'area3DChart',
  'scatterChart',
  'bubbleChart',
  'radarChart',
  'stockChart',
  'surfaceChart',
  'surface3DChart',
  'ofPieChart',
] as const;

/** Chart element names (e.g. `barChart`, `doughnutChart`) in a chart part. */
export function chartTypesFromXml(xml: string): string[] {
  const found: string[] = [];
  for (const tag of CHART_TYPE_TAGS) {
    if (new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${tag}\\b`).test(xml)) found.push(tag);
  }
  return found;
}
