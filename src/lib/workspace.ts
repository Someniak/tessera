import JSZip from 'jszip';
import { BRAND } from '../brand.ts';
import { createLibraryId } from '../data/repository.ts';
import type { StoredDeck } from './decks.ts';
import { getAllDecks, storeDeck } from './decks.ts';
import { createSlideId } from './import.ts';
import { stripSnapshots, type LibraryCollection } from './libraries.ts';
import { isLibraryCollection } from './schema.ts';
import type { Slide, SlideRepository } from './types.ts';

/**
 * Portable workspace bundle: one `.zip` holding the collection, original deck
 * bytes, and a manifest. It is the backup/share format — save it to
 * SharePoint/OneDrive, or point auto-backup at a synced folder.
 *
 * Import is additive: every library in the bundle becomes a new library with
 * fresh ids, so importing a backup into an empty app restores it and importing
 * a colleague's bundle never overwrites existing work.
 */

export const WORKSPACE_FORMAT = 'tessera-workspace';
export const WORKSPACE_VERSION = 1;

interface WorkspaceManifest {
  format: string;
  version: number;
  exportedAt: string;
  app: string;
}

interface WorkspaceDeck {
  id: string;
  name: string;
  importedAt: string;
}

interface WorkspaceDocument {
  version: number;
  collection: LibraryCollection;
  decks: WorkspaceDeck[];
}

export interface WorkspaceContents {
  collection: LibraryCollection;
  decks: { id: string; name: string; importedAt: string; bytes: ArrayBuffer }[];
}

export interface ImportedWorkspace {
  collection: LibraryCollection;
  decks: StoredDeck[];
  addedLibraries: number;
  addedSlides: number;
}

/** Testable core: the zip bytes. The app wraps these in a Blob for download. */
export async function buildWorkspaceZip(collection: LibraryCollection): Promise<Uint8Array> {
  const referenced = referencedDeckIds(collection);
  const decks = getAllDecks().filter((deck) => referenced.has(deck.id));
  const included = new Set(decks.map((deck) => deck.id));
  const manifest: WorkspaceManifest = {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    app: BRAND.name,
  };
  const document: WorkspaceDocument = {
    version: WORKSPACE_VERSION,
    collection: stripMissingSources(stripSnapshots(collection), included),
    decks: decks.map(({ id, name, importedAt }) => ({ id, name, importedAt })),
  };

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('workspace.json', JSON.stringify(document, null, 2));
  for (const deck of decks) zip.file(`decks/${deck.id}.pptx`, deck.bytes);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export async function buildWorkspaceBundle(collection: LibraryCollection): Promise<Blob> {
  const bytes = await buildWorkspaceZip(collection);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer], { type: 'application/zip' });
}

export async function readWorkspaceBundle(
  input: Blob | ArrayBuffer | Uint8Array,
): Promise<WorkspaceContents> {
  const zip = await JSZip.loadAsync(input);

  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) throw new Error('This is not a Tessera workspace: manifest.json is missing.');
  const manifest = parseJson(await manifestFile.async('string'));
  if (!isManifest(manifest)) throw new Error('This is not a Tessera workspace.');
  if (manifest.version > WORKSPACE_VERSION) {
    throw new Error(`This workspace needs a newer version of ${BRAND.name}.`);
  }

  const documentFile = zip.file('workspace.json');
  if (!documentFile) throw new Error('The workspace is missing workspace.json.');
  const document = parseJson(await documentFile.async('string'));
  if (!isWorkspaceDocument(document)) throw new Error('The workspace data is not valid.');

  const decks: WorkspaceContents['decks'] = [];
  for (const meta of document.decks) {
    const entry = zip.file(`decks/${meta.id}.pptx`);
    if (!entry) throw new Error(`The workspace is missing deck ${meta.id}.`);
    decks.push({ ...meta, bytes: await entry.async('arraybuffer') });
  }

  const present = new Set(decks.map((deck) => deck.id));
  for (const id of referencedDeckIds(document.collection)) {
    if (!present.has(id)) throw new Error(`The workspace is missing deck ${id}.`);
  }

  return { collection: document.collection, decks };
}

/**
 * Adds the bundle's libraries to the collection with fresh library, slide and
 * deck ids. Existing libraries are untouched.
 */
export function mergeWorkspace(
  existing: LibraryCollection,
  contents: WorkspaceContents,
  now: Date = new Date(),
): ImportedWorkspace {
  const at = now.toISOString();
  const deckIds = new Map<string, string>();
  const decks: StoredDeck[] = [];
  for (const deck of contents.decks) {
    const stored = storeDeck(deck.name, deck.bytes);
    deckIds.set(deck.id, stored.id);
    decks.push(stored);
  }

  const usedNames = new Set(existing.libraries.map((library) => library.name));
  const imported: SlideRepository[] = [];
  let addedSlides = 0;

  for (const source of contents.collection.libraries) {
    const name = uniqueLibraryName(usedNames, source.name);
    usedNames.add(name);
    const slides = source.slides.map((slide) => remapSlide(slide, deckIds));
    addedSlides += slides.length;
    imported.push({
      id: createLibraryId(),
      name,
      updatedAt: at,
      tags: source.tags.map((tag) => ({ ...tag })),
      slides,
      snapshots: [],
    });
  }

  return {
    collection: {
      libraries: [...existing.libraries, ...imported],
      activeId: imported[0]?.id ?? existing.activeId,
    },
    decks,
    addedLibraries: imported.length,
    addedSlides,
  };
}

function remapSlide(slide: Slide, deckIds: ReadonlyMap<string, string>): Slide {
  return {
    ...slide,
    id: createSlideId(),
    tagIds: [...slide.tagIds],
    versions: slide.versions.map((version) => {
      const { source, ...rest } = version;
      const mapped = source ? deckIds.get(source.deckId) : undefined;
      return {
        ...rest,
        body: [...version.body],
        ...(source && mapped ? { source: { ...source, deckId: mapped } } : {}),
      };
    }),
  };
}

function referencedDeckIds(collection: LibraryCollection): Set<string> {
  const ids = new Set<string>();
  for (const library of collection.libraries) {
    for (const slide of library.slides) {
      for (const version of slide.versions) {
        if (version.source) ids.add(version.source.deckId);
      }
    }
  }
  return ids;
}

/**
 * Drops source pointers whose deck is not in the bundle. This can happen if a
 * deck failed to persist; the slide still exports via generated OOXML, and the
 * bundle stays valid for import.
 */
function stripMissingSources(
  collection: LibraryCollection,
  included: ReadonlySet<string>,
): LibraryCollection {
  return {
    ...collection,
    libraries: collection.libraries.map((library) => ({
      ...library,
      slides: library.slides.map((slide) => ({
        ...slide,
        versions: slide.versions.map((version) => {
          if (!version.source || included.has(version.source.deckId)) return version;
          const { source, ...rest } = version;
          return rest;
        }),
      })),
    })),
  };
}

function uniqueLibraryName(used: ReadonlySet<string>, name: string): string {
  const base = name.trim() || 'Imported library';
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('The workspace contains invalid JSON.');
  }
}

function isManifest(value: unknown): value is WorkspaceManifest {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<WorkspaceManifest>;
  return candidate.format === WORKSPACE_FORMAT && typeof candidate.version === 'number';
}

function isWorkspaceDocument(value: unknown): value is WorkspaceDocument {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<WorkspaceDocument>;
  return (
    candidate.version === WORKSPACE_VERSION &&
    isLibraryCollection(candidate.collection) &&
    Array.isArray(candidate.decks) &&
    candidate.decks.every(isWorkspaceDeck)
  );
}

function isWorkspaceDeck(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.importedAt === 'string'
  );
}
