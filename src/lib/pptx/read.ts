import JSZip from 'jszip';
import type { ImportedSlide } from '../types.ts';
import { parseColorMap, parseSlidePreview, parseThemeColors } from './preview.ts';
import { encodePreviewImage } from './preview-image.ts';
import { chartTypesFromXml, collectSlideCues } from './cues.ts';
import { hashContentBytes } from '../hash.ts';
import { normalizeSpeakerNotes } from '../versionMeta.ts';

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

export interface PresentationSection {
  name: string;
  /** Numeric slide ids (`p:sldId id="..."`) listed in the section. */
  slideIds: string[];
}

export interface ParsedPresentationSections {
  sections: PresentationSection[];
  /** Numeric presentation slide id -> section name. */
  sectionBySlideId: Record<string, string>;
}

/**
 * Parses PowerPoint 2010+ sections (`p14:sectionLst`) out of
 * `ppt/presentation.xml`. Matching is by local element name, so any namespace
 * prefix works, and missing/malformed section markup yields an empty result.
 * Section slide ids map to numeric ids on `p:sldId` in presentation order.
 */
export function parsePresentationSections(xml: string): ParsedPresentationSections {
  const sections: PresentationSection[] = [];
  const sectionBySlideId: Record<string, string> = {};
  const listRe =
    /<(?:[A-Za-z_][\w.-]*:)?sectionLst\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?sectionLst>/g;
  const sectionRe =
    /<(?:[A-Za-z_][\w.-]*:)?section\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?section>)/g;
  const slideIdRe = /<(?:[A-Za-z_][\w.-]*:)?sldId\b([^>]*?)\/?>/g;

  let listMatch: RegExpExecArray | null;
  while ((listMatch = listRe.exec(xml)) !== null) {
    const content = listMatch[1] ?? '';
    let sectionMatch: RegExpExecArray | null;
    sectionRe.lastIndex = 0;
    while ((sectionMatch = sectionRe.exec(content)) !== null) {
      const attrs = parseAttributes(sectionMatch[1] ?? '');
      const name = (attrs.get('name') ?? '').trim();
      if (name === '') continue;
      const sectionContent = sectionMatch[2] ?? '';
      const slideIds: string[] = [];
      let slideMatch: RegExpExecArray | null;
      slideIdRe.lastIndex = 0;
      while ((slideMatch = slideIdRe.exec(sectionContent)) !== null) {
        const slideAttrs = parseAttributes(slideMatch[1] ?? '');
        const id = (slideAttrs.get('id') ?? '').trim();
        if (id !== '' && !slideIds.includes(id)) slideIds.push(id);
      }
      sections.push({ name, slideIds });
      for (const id of slideIds) {
        if (!(id in sectionBySlideId)) sectionBySlideId[id] = name;
      }
    }
  }

  return { sections, sectionBySlideId };
}

interface SlideIdEntry {
  path: string;
  slideId?: string;
}

function parseSlideIdEntries(xml: string): { id?: string; rid: string }[] {
  const entries: { id?: string; rid: string }[] = [];
  const entryRe = /<(?:[A-Za-z_][\w.-]*:)?sldId\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(xml)) !== null) {
    const attrs = parseAttributes(match[1] ?? '');
    let rid: string | undefined;
    for (const [key, value] of attrs) {
      const lower = key.toLowerCase();
      if (lower !== 'id' && lower.endsWith(':id') && value !== '') {
        rid = value;
        break;
      }
    }
    if (!rid) continue;
    const id = attrs.get('id')?.trim();
    entries.push({ ...(id ? { id } : {}), rid });
  }
  return entries;
}

async function presentationInfo(
  zip: JSZip,
): Promise<{ entries: SlideIdEntry[]; sectionBySlideId: Record<string, string> }> {
  const sorted = Object.keys(zip.files)
    .filter((path) => SLIDE_PATH.test(path))
    .toSorted((a, b) => slideNumber(a) - slideNumber(b));
  const fallback = sorted.map((path): SlideIdEntry => ({ path }));
  const presentation = zip.file('ppt/presentation.xml');
  if (!presentation) return { entries: fallback, sectionBySlideId: {} };
  const xml = await presentation.async('string');
  const sections = parsePresentationSections(xml).sectionBySlideId;
  const idEntries = parseSlideIdEntries(xml);
  const pairFallbackWithIds = (): SlideIdEntry[] => {
    if (idEntries.length !== sorted.length) return fallback;
    return sorted.map((path, index): SlideIdEntry => {
      const id = idEntries[index]?.id;
      return id !== undefined ? { path, slideId: id } : { path };
    });
  };

  const relsPart = zip.file('ppt/_rels/presentation.xml.rels');
  if (!relsPart) {
    return { entries: pairFallbackWithIds(), sectionBySlideId: sections };
  }

  const rels = await relsPart.async('string');
  const targets = new Map<string, string>();
  for (const rel of rels.match(/<Relationship[^>]*>/g) ?? []) {
    const id = /Id="([^"]*)"/.exec(rel)?.[1];
    const target = /Target="([^"]*)"/.exec(rel)?.[1];
    if (id && target) targets.set(id, target.replace(/^\.?\//, ''));
  }

  const ordered: SlideIdEntry[] = [];
  for (const entry of idEntries) {
    const target = targets.get(entry.rid);
    if (!target) continue;
    const path = target.startsWith('ppt/') ? target : `ppt/${target}`;
    if (!zip.file(path)) continue;
    ordered.push({
      path,
      ...(entry.id !== undefined ? { slideId: entry.id } : {}),
    });
  }

  return {
    entries: ordered.length > 0 ? ordered : pairFallbackWithIds(),
    sectionBySlideId: sections,
  };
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

interface SlideRelationship {
  id: string;
  type: string;
  target: string;
  path: string;
}

function parseRelationships(xml: string): { id: string; type: string; target: string }[] {
  const out: { id: string; type: string; target: string }[] = [];
  for (const rel of xml.match(/<Relationship[^>]*>/g) ?? []) {
    const attrs = parseAttributes(rel);
    const id = (attrs.get('Id') ?? '').trim();
    const target = (attrs.get('Target') ?? '').trim();
    if (id === '' || target === '') continue;
    out.push({ id, type: (attrs.get('Type') ?? '').trim(), target });
  }
  return out;
}

async function slideRelationships(
  zip: JSZip,
  slidePath: string,
): Promise<SlideRelationship[]> {
  return partRelationships(zip, slidePath);
}

function layoutRelationshipOf(
  relationships: readonly SlideRelationship[],
): SlideRelationship | undefined {
  return relationships.find(
    (entry) =>
      /\/slideLayout$/i.test(entry.type) || /(?:^|\/)slideLayouts\//i.test(entry.path),
  );
}

interface SlideThemeContext {
  theme: Record<string, string>;
  colorMap: Record<string, string>;
}

async function slideThemeContext(
  zip: JSZip,
  relationships: readonly SlideRelationship[],
): Promise<SlideThemeContext> {
  let colorMap: Record<string, string> = {};
  let themePath: string | undefined;
  const layout = layoutRelationshipOf(relationships);
  if (layout) {
    const layoutRels = await partRelationships(zip, layout.path);
    const master = layoutRels.find(
      (entry) =>
        /\/slideMaster$/i.test(entry.type) || /(?:^|\/)slideMasters\//i.test(entry.path),
    );
    if (master) {
      const masterPart = zip.file(master.path);
      if (masterPart) colorMap = parseColorMap(await masterPart.async('string'));
      const masterRels = await partRelationships(zip, master.path);
      themePath = masterRels.find(
        (entry) => /\/theme$/i.test(entry.type) || /(?:^|\/)theme\/[^/]+\.xml$/i.test(entry.path),
      )?.path;
    }
  }
  if (!themePath) {
    // Deterministic fallback independent of zip entry ordering.
    themePath = Object.keys(zip.files)
      .filter((name) => /^ppt\/theme\/theme\d+\.xml$/.test(name))
      .sort()[0];
  }
  if (!themePath) return { theme: {}, colorMap };
  const themePart = zip.file(themePath);
  if (!themePart) return { theme: {}, colorMap };
  return {
    theme: parseThemeColors(await themePart.async('string')),
    colorMap,
  };
}

async function slideMediaMap(
  zip: JSZip,
  relationships: readonly SlideRelationship[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const rel of relationships) {
    const mime = mimeFor(rel.path);
    if (!mime) continue;
    const media = zip.file(rel.path);
    if (!media) continue;
    const bytes = await media.async('uint8array');
    out.set(rel.id, await encodePreviewImage(bytes, mime));
  }
  return out;
}

async function slideLayoutInfo(
  zip: JSZip,
  relationships: readonly SlideRelationship[],
): Promise<{ layoutName?: string; layoutType?: string }> {
  const rel = layoutRelationshipOf(relationships);
  if (!rel) return {};
  const part = zip.file(rel.path);
  if (!part) return {};
  const xml = await part.async('string');
  const opening = /<(?:[A-Za-z_][\w.-]*:)?sldLayout\b([^>]*)>/.exec(xml)?.[1] ?? '';
  const layoutType = (parseAttributes(opening).get('type') ?? '').trim();
  const cSldOpening = /<(?:[A-Za-z_][\w.-]*:)?cSld\b([^>]*)>/.exec(xml)?.[1] ?? '';
  const layoutName = (parseAttributes(cSldOpening).get('name') ?? '').trim();
  return {
    ...(layoutName !== '' ? { layoutName } : {}),
    ...(layoutType !== '' ? { layoutType } : {}),
  };
}

async function slideChartTypes(
  zip: JSZip,
  relationships: readonly SlideRelationship[],
): Promise<string[]> {
  const seen = new Set<string>();
  for (const rel of relationships) {
    const isChart =
      /\/chart$/i.test(rel.type) || /(?:^|\/)charts\/[^/]+\.xml$/i.test(rel.path);
    if (!isChart) continue;
    const part = zip.file(rel.path);
    if (!part) continue;
    const xml = await part.async('string');
    for (const type of chartTypesFromXml(xml)) seen.add(type);
  }
  return [...seen];
}

/**
 * Reads a .pptx (or .pptm) file and returns its slides in presentation order.
 * Falls back to slide-number order when relationships cannot be resolved.
 */
function relsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  const dir = slash >= 0 ? partPath.slice(0, slash) : '';
  const file = slash >= 0 ? partPath.slice(slash + 1) : partPath;
  return `${dir}/_rels/${file}.rels`;
}

function resolveFromPart(partPath: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  if (target.startsWith('ppt/')) return target;
  const slash = partPath.lastIndexOf('/');
  const base = slash >= 0 ? partPath.slice(0, slash + 1) : '';
  return resolvePath(base, target);
}

async function partRelationships(
  zip: JSZip,
  partPath: string,
): Promise<SlideRelationship[]> {
  const relsFile = zip.file(relsPathFor(partPath));
  if (!relsFile) return [];
  const rels = parseRelationships(await relsFile.async('string'));
  return rels.map((rel) => ({
    ...rel,
    path: resolveFromPart(partPath, rel.target),
  }));
}

/**
 * Fingerprints the actual slide XML plus every referenced package part
 * (layout/master/theme/media/charts/embeddings) so unchanged re-imports are
 * detected even when text extraction differs or geometry is unavailable.
 */
async function slideZipFingerprint(
  zip: JSZip,
  slidePath: string,
  partCache: Map<string, Promise<Uint8Array | null>>,
): Promise<string> {
  const readPart = (path: string): Promise<Uint8Array | null> => {
    const cached = partCache.get(path);
    if (cached) return cached;
    const file = zip.file(path);
    const promise = file ? file.async('uint8array') : Promise.resolve(null);
    partCache.set(path, promise);
    return promise;
  };
  const visited = new Set<string>();
  const digests: string[] = [];

  const visit = async (partPath: string): Promise<void> => {
    if (visited.has(partPath)) return;
    visited.add(partPath);
    const bytes = await readPart(partPath);
    if (!bytes) return;
    digests.push(hashContentBytes(bytes));
    const relsFile = zip.file(relsPathFor(partPath));
    if (!relsFile) return;
    const rels = parseRelationships(await relsFile.async('string'));
    for (const rel of rels) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(rel.target)) continue;
      await visit(resolveFromPart(partPath, rel.target));
    }
  };

  await visit(slidePath);
  return hashContentBytes(digests.sort().join('|'));
}

/** Extracts speaker-notes lines from a PowerPoint notesSlide part. */
export function parseNotesXml(xml: string): string[] {
  const shapes = xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) ?? [];
  const lines: string[] = [];
  for (const shape of shapes) {
    const ph = /<(?:[A-Za-z_][\w.-]*:)?ph\b([^>]*?)\/?>/.exec(shape)?.[1] ?? '';
    const type = (parseAttributes(ph).get('type') ?? '').trim().toLowerCase();
    if (
      type === 'sldimg' ||
      type === 'sldnum' ||
      type === 'hdr' ||
      type === 'ftr' ||
      type === 'dt'
    ) {
      continue;
    }
    lines.push(...paragraphsOf(shape));
  }
  return normalizeSpeakerNotes(lines) ?? [];
}

async function slideNotes(
  zip: JSZip,
  relationships: readonly SlideRelationship[],
): Promise<string[] | undefined> {
  const rel = relationships.find(
    (entry) =>
      /\/notesSlide$/i.test(entry.type) || /(?:^|\/)notesSlides\//i.test(entry.path),
  );
  if (!rel) return undefined;
  const part = zip.file(rel.path);
  if (!part) return undefined;
  const notes = parseNotesXml(await part.async('string'));
  return notes.length > 0 ? notes : undefined;
}

export async function readPptx(file: Blob | ArrayBuffer): Promise<ImportedSlide[]> {
  const zip = await JSZip.loadAsync(file);

  const { entries, sectionBySlideId } = await presentationInfo(zip);
  const size = await slideSize(zip);
  const partCache = new Map<string, Promise<Uint8Array | null>>();
  const themeCache = new Map<string, SlideThemeContext>();
  const slides: ImportedSlide[] = [];

  for (const [entryIndex, entry] of entries.entries()) {
    const path = entry.path;
    const part = zip.file(path);
    if (!part) continue;
    const xml = await part.async('string');
    const relationships = await slideRelationships(zip, path);
    const layoutKey = layoutRelationshipOf(relationships)?.path ?? '';
    let themeContext = themeCache.get(layoutKey);
    if (!themeContext) {
      themeContext = await slideThemeContext(zip, relationships);
      themeCache.set(layoutKey, themeContext);
    }
    const parsed = parseSlideXml(xml);
    const preview = parseSlidePreview(xml, {
      width: size.cx,
      height: size.cy,
      theme: themeContext.theme,
      colorMap: themeContext.colorMap,
      media: await slideMediaMap(zip, relationships),
    });
    const layout = await slideLayoutInfo(zip, relationships);
    const chartTypes = await slideChartTypes(zip, relationships);
    const notes = await slideNotes(zip, relationships);
    const contentHash = await slideZipFingerprint(zip, path, partCache);
    const cues = collectSlideCues(xml, preview, {
      ...layout,
      ...(chartTypes.length > 0 ? { chartTypes } : {}),
      slideIndex: entryIndex,
      slideCount: entries.length,
    });
    const section = entry.slideId
      ? sectionBySlideId[entry.slideId]
      : undefined;
    slides.push({
      ...parsed,
      preview,
      cues,
      contentHash,
      ...(notes ? { notes } : {}),
      ...(section ? { section } : {}),
    });
  }

  if (slides.length === 0) {
    throw new Error('No slides found in that file. Is this a PowerPoint presentation?');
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
  const { entries } = await presentationInfo(zip);
  return entries.map((entry) => entry.path);
}

function slideNumber(path: string): number {
  return Number(SLIDE_PATH.exec(path)?.[1] ?? 0);
}
