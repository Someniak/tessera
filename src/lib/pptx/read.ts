import JSZip from 'jszip';
import type { ImportedSlide } from '../types.ts';

const SLIDE_PATH = /^ppt\/slides\/slide(\d+)\.xml$/;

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
export async function readPptx(file: Blob): Promise<ImportedSlide[]> {
  const zip = await JSZip.loadAsync(file);

  const order = await slideOrder(zip);
  const slides: ImportedSlide[] = [];

  for (const path of order) {
    const part = zip.file(path);
    if (!part) continue;
    slides.push(parseSlideXml(await part.async('string')));
  }

  if (slides.length === 0) {
    throw new Error('No slides found in that file. Is it a PowerPoint presentation?');
  }
  return slides;
}

async function slideOrder(zip: JSZip): Promise<string[]> {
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
