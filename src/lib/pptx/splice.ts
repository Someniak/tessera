import JSZip from 'jszip';
import { getDeck } from '../decks.ts';
import type { ExportSlide } from '../selection.ts';
import { slidePathsInOrder } from './read.ts';

/**
 * Lossless export.
 *
 * Imported slides keep a pointer to their original part. Export copies that
 * part, its layouts, master, theme, media and every other part reachable
 * through relationships into a fresh package, rewriting only relationship
 * targets. The slide XML itself is byte-for-byte the source, so PowerPoint
 * renders exactly the slide that was imported.
 */

type PartData = string | Uint8Array;
export type DeckParts = Record<string, PartData>;

const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SLIDE_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const MASTER_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster';
const PRESENTATION_TYPE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const SLIDE_CT = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const LAYOUT_CT = 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml';
const MASTER_CT = 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml';
const THEME_CT = 'application/vnd.openxmlformats-officedocument.theme+xml';
const PRESENTATION_CT =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';

interface Rel {
  id: string;
  type: string;
  target: string;
  targetMode?: string | undefined;
}

interface SourceDeck {
  id: string;
  zip: JSZip;
  slidePaths: string[];
  presentationXml: string;
  presentationRels: string;
  defaults: Map<string, string>;
  overrides: Map<string, string>;
}

function dirname(path: string): string {
  const at = path.lastIndexOf('/');
  return at === -1 ? '' : path.slice(0, at);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function extension(path: string): string {
  const name = basename(path);
  const at = name.lastIndexOf('.');
  return at === -1 ? '' : name.slice(at + 1).toLowerCase();
}

function stem(path: string): string {
  const name = basename(path);
  const at = name.lastIndexOf('.');
  return at === -1 ? name : name.slice(0, at);
}

function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** Resolves a relationship target against the part that owns it. */
function resolveTarget(partPath: string, target: string): string {
  if (target.startsWith('/')) return normalize(target);
  return normalize(`${dirname(partPath)}/${target}`);
}

function relativeTarget(fromPartPath: string, toPath: string): string {
  const from = dirname(fromPartPath).split('/').filter(Boolean);
  const to = toPath.split('/').filter(Boolean);
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared += 1;
  const up = from.length - shared;
  return `${'../'.repeat(up)}${to.slice(shared).join('/')}`;
}

function relsPathFor(partPath: string): string {
  const dir = dirname(partPath);
  return `${dir === '' ? '' : `${dir}/`}_rels/${basename(partPath)}.rels`;
}

function attr(xml: string, name: string): string | undefined {
  return new RegExp(`${name}="([^"]*)"`).exec(xml)?.[1];
}

function parseRels(xml: string): Rel[] {
  const rels: Rel[] = [];
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const body = match[1] ?? '';
    const id = attr(body, 'Id');
    const type = attr(body, 'Type');
    const target = attr(body, 'Target');
    if (!id || !type || !target) continue;
    rels.push({ id, type, target, targetMode: attr(body, 'TargetMode') });
  }
  return rels;
}

function serializeRels(rels: readonly Rel[]): string {
  const entries = rels
    .map(
      (rel) =>
        `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${rel.target}"${
          rel.targetMode ? ` TargetMode="${rel.targetMode}"` : ''
        }/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELS_NS}">${entries}</Relationships>`;
}

interface ContentTypes {
  defaults: Map<string, string>;
  overrides: Map<string, string>;
}

function parseContentTypes(xml: string): ContentTypes {
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  for (const match of xml.matchAll(/<Default\b([^>]*)\/?>/g)) {
    const body = match[1] ?? '';
    const ext = attr(body, 'Extension')?.toLowerCase();
    const type = attr(body, 'ContentType');
    if (ext && type) defaults.set(ext, type);
  }
  for (const match of xml.matchAll(/<Override\b([^>]*)\/?>/g)) {
    const body = match[1] ?? '';
    const part = attr(body, 'PartName');
    const type = attr(body, 'ContentType');
    if (part && type) overrides.set(part.replace(/^\//, ''), type);
  }
  return { defaults, overrides };
}

/** Looks up original package bytes by deck id, for main-thread or worker export. */
export type DeckBytesLookup = (deckId: string) => ArrayBuffer | undefined;

function defaultDeckBytes(deckId: string): ArrayBuffer | undefined {
  return getDeck(deckId)?.bytes;
}

async function loadSource(
  deckId: string,
  lookup: DeckBytesLookup,
): Promise<SourceDeck | null> {
  const bytes = lookup(deckId);
  if (!bytes) return null;
  const zip = await JSZip.loadAsync(bytes);
  const presentation = zip.file('ppt/presentation.xml');
  const presentationRels = zip.file('ppt/_rels/presentation.xml.rels');
  const contentTypes = zip.file('[Content_Types].xml');
  if (!presentation || !presentationRels || !contentTypes) return null;
  const parsedTypes = parseContentTypes(await contentTypes.async('string'));
  return {
    id: deckId,
    zip,
    slidePaths: await slidePathsInOrder(zip),
    presentationXml: await presentation.async('string'),
    presentationRels: await presentationRels.async('string'),
    defaults: parsedTypes.defaults,
    overrides: parsedTypes.overrides,
  };
}

function contentTypeFor(source: SourceDeck, path: string): string | undefined {
  return (
    source.overrides.get(path) ??
    (/^ppt\/slides\//.test(path)
      ? SLIDE_CT
      : /^ppt\/slideLayouts\//.test(path)
        ? LAYOUT_CT
        : /^ppt\/slideMasters\//.test(path)
          ? MASTER_CT
          : /^ppt\/theme\//.test(path)
            ? THEME_CT
            : undefined)
  );
}

function replaceList(xml: string, tag: string, inner: string): string {
  const re = new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`);
  if (re.test(xml)) return xml.replace(re, `<${tag}>${inner}</${tag}>`);
  const selfClosing = new RegExp(`<${tag}/>`);
  if (selfClosing.test(xml)) return xml.replace(selfClosing, `<${tag}>${inner}</${tag}>`);
  if (inner === '') return xml;
  return xml.replace('</p:presentation>', `<${tag}>${inner}</${tag}></p:presentation>`);
}

class DeckBuilder {
  private readonly parts = new Map<string, PartData>();
  private readonly copied = new Map<string, string>();
  private readonly defaults = new Map<string, string>();
  private readonly overrides = new Map<string, string>();
  private readonly counters = new Map<string, number>();
  private readonly sourceSlides = new Map<string, string>();
  private readonly masters = new Map<string, { path: string; rId: string }>();
  private layoutId = 2147483649;
  private masterCount = 0;
  private slideOrder: string[] = [];

  constructor(sources: readonly SourceDeck[]) {
    for (const source of sources) {
      for (const [ext, type] of source.defaults) {
        if (!this.defaults.has(ext)) this.defaults.set(ext, type);
      }
    }
    this.defaults.set('rels', 'application/vnd.openxmlformats-package.relationships+xml');
    this.defaults.set('xml', 'application/xml');
  }

  private next(dir: string): number {
    const value = (this.counters.get(dir) ?? 0) + 1;
    this.counters.set(dir, value);
    return value;
  }

  private allocate(sourcePath: string): string {
    const dir = dirname(sourcePath);
    const ext = extension(sourcePath);
    const name = stem(sourcePath);
    const n = this.next(dir);
    const conventional: Record<string, string> = {
      'ppt/slideLayouts': 'slideLayout',
      'ppt/slideMasters': 'slideMaster',
      'ppt/theme': 'theme',
      'ppt/media': 'image',
      'ppt/notesSlides': 'notesSlide',
    };
    const prefix = conventional[dir];
    if (prefix) return ext === '' ? `${dir}/${prefix}${n}` : `${dir}/${prefix}${n}.${ext}`;
    return ext === '' ? `${dir}/${name}-${n}` : `${dir}/${name}-${n}.${ext}`;
  }

  private sourceKey(source: SourceDeck, path: string): string {
    return `${source.id}:${path}`;
  }

  private registerMaster(newPath: string): void {
    if (this.masters.has(newPath)) return;
    this.masterCount += 1;
    this.masters.set(newPath, { path: newPath, rId: `rIdMaster${this.masterCount}` });
  }

  private async copyPart(source: SourceDeck, sourcePath: string): Promise<string | null> {
    const key = this.sourceKey(source, sourcePath);
    const existing = this.copied.get(key);
    if (existing) return existing;
    const file = source.zip.file(sourcePath);
    if (!file) return null;

    const newPath = this.allocate(sourcePath);
    this.copied.set(key, newPath);

    if (/\.(xml|rels)$/i.test(sourcePath)) {
      let xml = await file.async('string');
      // Layout ids live in the master and must stay unique across merged masters.
      if (/^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(sourcePath)) {
        xml = xml.replace(/<p:sldLayoutId id="\d+"/g, () => {
          this.layoutId += 1;
          return `<p:sldLayoutId id="${this.layoutId}"`;
        });
        this.registerMaster(newPath);
      }
      this.parts.set(newPath, xml);
    } else {
      this.parts.set(newPath, await file.async('uint8array'));
    }

    const contentType = contentTypeFor(source, sourcePath);
    if (contentType) this.overrides.set(newPath, contentType);

    await this.copyRelationships(source, sourcePath, newPath);
    return newPath;
  }

  private async copyRelationships(
    source: SourceDeck,
    sourcePath: string,
    newPath: string,
  ): Promise<void> {
    const relsFile = source.zip.file(relsPathFor(sourcePath));
    if (!relsFile) return;
    const rels = parseRels(await relsFile.async('string'));
    const kept: Rel[] = [];

    for (const rel of rels) {
      if (rel.targetMode === 'External') {
        kept.push(rel);
        continue;
      }
      // Notes are not part of a composed deck; dropping the relationship also
      // stops the notes part and its master from being carried along.
      if (/\/notesSlide$/.test(rel.type)) continue;

      const absolute = resolveTarget(sourcePath, rel.target);
      if (/^ppt\/slides\/slide\d+\.xml$/.test(absolute)) {
        const mapped = this.sourceSlides.get(this.sourceKey(source, absolute));
        if (!mapped) continue;
        kept.push({ ...rel, target: relativeTarget(newPath, mapped) });
        continue;
      }

      const target = await this.copyPart(source, absolute);
      if (!target) continue;
      kept.push({ ...rel, target: relativeTarget(newPath, target) });
    }

    this.parts.set(relsPathFor(newPath), serializeRels(kept));
  }

  async addSlide(source: SourceDeck, sourcePath: string, newPath: string): Promise<void> {
    const file = source.zip.file(sourcePath);
    if (!file) throw new Error(`Missing slide part ${sourcePath}`);
    this.parts.set(newPath, await file.async('string'));
    const contentType = contentTypeFor(source, sourcePath);
    if (contentType) this.overrides.set(newPath, contentType);
    const key = this.sourceKey(source, sourcePath);
    if (!this.sourceSlides.has(key)) this.sourceSlides.set(key, newPath);
    await this.copyRelationships(source, sourcePath, newPath);
  }

  setSlideOrder(paths: readonly string[]): void {
    this.slideOrder = [...paths];
  }

  presentation(base: SourceDeck): string {
    let xml = base.presentationXml;
    const slides = this.slideOrder
      .map((_, index) => `<p:sldId id="${256 + index}" r:id="rIdSlide${index + 1}"/>`)
      .join('');
    xml = replaceList(xml, 'p:sldIdLst', slides);
    const masters = [...this.masters.values()]
      .map(
        (entry, index) =>
          `<p:sldMasterId id="${2147483648 + index}" r:id="${entry.rId}"/>`,
      )
      .join('');
    xml = replaceList(xml, 'p:sldMasterIdLst', masters);
    xml = xml.replace(/<p:notesMasterIdLst>[\s\S]*?<\/p:notesMasterIdLst>/, '');
    xml = xml.replace(/<p:notesMasterIdLst\/>/, '');
    xml = xml.replace(/<p:handoutMasterIdLst>[\s\S]*?<\/p:handoutMasterIdLst>/, '');
    xml = xml.replace(/<p:handoutMasterIdLst\/>/, '');
    // Sections and other extension blocks reference the original slide ids, so
    // they cannot survive renumbering.
    xml = xml.replace(/<p:extLst>[\s\S]*?<\/p:extLst>/, '');
    return xml;
  }

  async presentationRelationships(base: SourceDeck): Promise<string> {
    const presentationPath = 'ppt/presentation.xml';
    const kept: Rel[] = [];
    for (const rel of parseRels(base.presentationRels)) {
      if (rel.type === SLIDE_TYPE || rel.type === MASTER_TYPE) continue;
      if (/\/notesMaster$/.test(rel.type) || /\/handoutMaster$/.test(rel.type)) continue;
      if (rel.targetMode === 'External') {
        kept.push(rel);
        continue;
      }
      const absolute = resolveTarget(presentationPath, rel.target);
      const target = await this.copyPart(base, absolute);
      if (!target) continue;
      kept.push({ ...rel, target: relativeTarget(presentationPath, target) });
    }

    for (const entry of this.masters.values()) {
      kept.push({
        id: entry.rId,
        type: MASTER_TYPE,
        target: relativeTarget(presentationPath, entry.path),
      });
    }

    this.slideOrder.forEach((path, index) => {
      kept.push({
        id: `rIdSlide${index + 1}`,
        type: SLIDE_TYPE,
        target: relativeTarget(presentationPath, path),
      });
    });

    return serializeRels(kept);
  }

  contentTypes(): string {
    this.overrides.set('ppt/presentation.xml', PRESENTATION_CT);
    const defaults = [...this.defaults.entries()]
      .map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`)
      .join('');
    const overrides = [...this.overrides.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([path, type]) => `<Override PartName="/${path}" ContentType="${type}"/>`)
      .join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults}${overrides}</Types>`;
  }

  rootRels(): string {
    return serializeRels([
      { id: 'rId1', type: PRESENTATION_TYPE, target: 'ppt/presentation.xml' },
    ]);
  }

  ensure(path: string, data: PartData): void {
    if (!this.parts.has(path)) this.parts.set(path, data);
  }

  toParts(): DeckParts {
    return Object.fromEntries(this.parts);
  }
}

/**
 * Builds a package from original slide parts. Returns null when any slide has
 * no retained source, so the caller can fall back to generated slides.
 */
export interface LosslessDeck {
  parts: DeckParts;
  /** True when the selection mixes decks with different page sizes. */
  mixedSizes: boolean;
}

function slideSizeOf(source: SourceDeck): string {
  const match = /<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(source.presentationXml);
  return match ? `${match[1]}x${match[2]}` : '';
}

export async function buildLosslessDeck(
  slides: readonly ExportSlide[],
  lookup: DeckBytesLookup = defaultDeckBytes,
): Promise<LosslessDeck | null> {
  if (slides.length === 0) return null;
  if (slides.some((slide) => !slide.source)) return null;

  const cache = new Map<string, SourceDeck | null>();
  const load = async (id: string): Promise<SourceDeck | null> => {
    if (!cache.has(id)) cache.set(id, await loadSource(id, lookup));
    return cache.get(id) ?? null;
  };

  const sources: SourceDeck[] = [];
  const seen = new Set<string>();
  for (const slide of slides) {
    const pointer = slide.source;
    if (!pointer) return null;
    const source = await load(pointer.deckId);
    if (!source) return null;
    if (!seen.has(source.id)) {
      seen.add(source.id);
      sources.push(source);
    }
  }

  const base = sources[0];
  if (!base) return null;
  const sizes = new Set(sources.map(slideSizeOf).filter(Boolean));
  const builder = new DeckBuilder(sources);
  const slidePaths: string[] = [];

  for (const [index, slide] of slides.entries()) {
    const pointer = slide.source;
    if (!pointer) return null;
    const source = await load(pointer.deckId);
    if (!source) return null;
    const sourcePath = source.slidePaths[pointer.index];
    if (!sourcePath) return null;
    const newPath = `ppt/slides/slide${index + 1}.xml`;
    slidePaths.push(newPath);
    await builder.addSlide(source, sourcePath, newPath);
  }

  builder.setSlideOrder(slidePaths);
  builder.ensure('_rels/.rels', builder.rootRels());
  builder.ensure('ppt/presentation.xml', builder.presentation(base));
  builder.ensure(
    'ppt/_rels/presentation.xml.rels',
    await builder.presentationRelationships(base),
  );
  builder.ensure('[Content_Types].xml', builder.contentTypes());

  return { parts: builder.toParts(), mixedSizes: sizes.size > 1 };
}
