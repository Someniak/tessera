import JSZip from 'jszip';
import type { ImportedSlide } from '../types.ts';
import { parseColorMap, parseSlidePreview, parseThemeColors } from './preview.ts';

const SLIDE_PATH = /^ppt\/slides\/slide(\d+)\.xml$/;
const DEFAULT_SLIDE_SIZE = { cx: 12192000, cy: 6858000 };

/**
 * Pulls the visible text out of a `<p:sp>` shape. Each `<a:p>` paragraph
 * becomes one entry; runs inside a paragraph are concatenated.
 */
function paragraphsOf(shapeXml: string): string[] {
  const out: string[] = [];
  const paraRe = /<a:p>([\s\S]*?)<\/a:p>|<a:p\/>/g;
  let para: RegExpExecArray | null;
  while ((para = paraRe.exec(shapeXml)) !== null) {
    const inner = para[1] ?? '';
    let text = '';
    const runRe = /<a:t>([\s\S]*?)<\/a:t>/g;
    let run: RegExpExecArray | null;
    while ((run = runRe.exec(inner)) !== null) text += decodeXml(run[1] ?? '');
    out.push(text);
  }
  return out;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Exported for tests: turns one slide part into a title plus body lines. */
export function parseSlideXml(xml: string): ImportedSlide {
  const shapes = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? [];

  const groups = shapes
    .map((shape) => {
      const name = /<p:cNvPr[^>]*name="([^"]*)"/.exec(shape)?.[1] ?? '';
      return { name, lines: paragraphsOf(shape).filter((line) => line.trim() !== '') };
    })
    .filter((g) => g.lines.length > 0);

  // Prefer shapes the exporter names explicitly; fall back to document order.
  const titleShape =
    groups.find((g) => /title/i.test(g.name)) ??
    groups.find((g) => !/body|accent/i.test(g.name));

  const title = titleShape?.lines[0] ?? 'Untitled slide';

  const body: string[] = [];
  for (const group of groups) {
    if (group === titleShape) {
      body.push(...group.lines.slice(1));
    } else if (!/accent/i.test(group.name)) {
      body.push(...group.lines);
    }
  }

  return { title, body };
}

/**
 * Reads a .pptx (or .pptm) file and returns its slides in presentation order.
 * Falls back to slide-number order when relationships cannot be resolved.
 */
export async function readPptx(file: Blob | ArrayBuffer): Promise<ImportedSlide[]> {
  const zip = await JSZip.loadAsync(file);

  const order = await slidePathsInOrder(zip);
  const size = await slideSize(zip);
  const theme = await themeColors(zip);
  const colorMap = await masterColorMap(zip);
  const slides: ImportedSlide[] = [];

  for (const path of order) {
    const part = zip.file(path);
    if (!part) continue;
    const xml = await part.async('string');
    const parsed = parseSlideXml(xml);
    const preview = parseSlidePreview(xml, {
      width: size.cx,
      height: size.cy,
      theme,
      colorMap,
      media: await slideMedia(zip, path),
    });
    slides.push({ ...parsed, preview });
  }

  if (slides.length === 0) {
    throw new Error('No slides found in that file. Is it a PowerPoint presentation?');
  }
  return slides;
}

async function slideSize(zip: JSZip): Promise<{ cx: number; cy: number }> {
  const part = zip.file('ppt/presentation.xml');
  if (!part) return DEFAULT_SLIDE_SIZE;
  const xml = await part.async('string');
  const match = /<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(xml);
  if (!match) return DEFAULT_SLIDE_SIZE;
  return { cx: Number(match[1]), cy: Number(match[2]) };
}

async function themeColors(zip: JSZip): Promise<Record<string, string>> {
  const path = Object.keys(zip.files).find((name) => /^ppt\/theme\/theme\d+\.xml$/.test(name));
  if (!path) return {};
  const part = zip.file(path);
  if (!part) return {};
  return parseThemeColors(await part.async('string'));
}

async function masterColorMap(zip: JSZip): Promise<Record<string, string>> {
  const path = Object.keys(zip.files).find((name) =>
    /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(name),
  );
  if (!path) return {};
  const part = zip.file(path);
  if (!part) return {};
  return parseColorMap(await part.async('string'));
}

/** Resolves a slide's image relationships into data URLs. */
async function slideMedia(zip: JSZip, slidePath: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const relsPath = slidePath.replace(/slides\/([^/]+)$/, 'slides/_rels/$1.rels');
  const relsPart = zip.file(relsPath);
  if (!relsPart) return out;

  const rels = await relsPart.async('string');
  for (const rel of rels.match(/<Relationship[^>]*>/g) ?? []) {
    const id = /Id="([^"]*)"/.exec(rel)?.[1];
    const target = /Target="([^"]*)"/.exec(rel)?.[1];
    if (!id || !target) continue;
    const mediaPath = resolvePath('ppt/slides/', target);
    const media = zip.file(mediaPath);
    if (!media) continue;
    const mime = mimeFor(mediaPath);
    if (!mime) continue;
    out.set(id, `data:${mime};base64,${await media.async('base64')}`);
  }
  return out;
}

function resolvePath(base: string, target: string): string {
  const parts = `${base}${target}`.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function mimeFor(path: string): string | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    case 'webp':
      return 'image/webp';
    default:
      return undefined;
  }
}

export async function slidePathsInOrder(zip: JSZip): Promise<string[]> {
  const sorted = Object.keys(zip.files)
    .filter((path) => SLIDE_PATH.test(path))
    .toSorted((a, b) => slideNumber(a) - slideNumber(b));
  const presentation = zip.file('ppt/presentation.xml');
  if (!presentation) return sorted;

  const relsPart = zip.file('ppt/_rels/presentation.xml.rels');
  if (!relsPart) return sorted;

  const rels = await relsPart.async('string');
  const targets = new Map<string, string>();
  for (const rel of rels.match(/<Relationship[^>]*>/g) ?? []) {
    const id = /Id="([^"]*)"/.exec(rel)?.[1];
    const target = /Target="([^"]*)"/.exec(rel)?.[1];
    if (id && target) targets.set(id, target.replace(/^\.?\//, ''));
  }

  const xml = await presentation.async('string');
  const ordered: string[] = [];
  for (const entry of xml.match(/<p:sldId[^>]*>/g) ?? []) {
    const rid = /r:id="([^"]*)"/.exec(entry)?.[1];
    if (!rid) continue;
    const target = targets.get(rid);
    if (!target) continue;
    const path = target.startsWith('ppt/') ? target : `ppt/${target}`;
    if (zip.file(path)) ordered.push(path);
  }

  return ordered.length > 0 ? ordered : sorted;
}

function slideNumber(path: string): number {
  return Number(SLIDE_PATH.exec(path)?.[1] ?? 0);
}
