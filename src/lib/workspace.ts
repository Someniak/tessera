import JSZip from 'jszip';
import { BRAND } from '../brand.ts';
import { createLibraryId } from '../data/repository.ts';
import type { StoredDeck } from './decks.ts';
import { getAllDecks, storeDeck } from './decks.ts';
import { createSlideId } from './import.ts';
import type { LibraryCollection } from './libraries.ts';
import { isLibraryCollection } from './schema.ts';
import type { Slide, SlideRepository } from './types.ts';
import {
  WORKSPACE_FORMAT,
  WORKSPACE_VERSION,
  buildWorkspaceZip,
  referencedDeckIds,
  type WorkspaceContents,
  type WorkspaceDocument,
  type WorkspaceManifest,
} from './workspace-format.ts';
import WorkspaceWorker from './workspace-worker.ts?worker&inline';

export { WORKSPACE_FORMAT, WORKSPACE_VERSION, buildWorkspaceZip };
export type { WorkspaceContents };

/**
 * Portable workspace bundle: one `.zip` holding the collection, original deck
 * bytes, and a manifest. It is the backup/share format — save it to
 * SharePoint/OneDrive, or point auto-backup at a synced folder.
 *
 * Import is additive: every library in the bundle becomes a new library with
 * fresh ids, so importing a backup into an empty app restores it and importing
 * a colleague's bundle never overwrites existing work.
 */

export interface ImportedWorkspace {
  collection: LibraryCollection;
  decks: StoredDeck[];
  addedLibraries: number;
  addedSlides: number;
}

export async function buildWorkspaceBundle(collection: LibraryCollection): Promise<Blob> {
  const decks = getAllDecks();
  let bytes: Uint8Array;
  try {
    bytes = await buildInWorker(collection, decks);
  } catch {
    // A worker can be unavailable (older browser, CSP, etc.); stay functional.
    bytes = await buildWorkspaceZip(collection, decks);
  }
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
 * deck ids. Existing libraries are untouched, except that the untouched default
 * empty library is replaced on a restore into a fresh app.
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

  const only = existing.libraries.length === 1 ? existing.libraries[0] : undefined;
  const blank =
    only !== undefined &&
    only.name === BRAND.libraryName &&
    only.slides.length === 0 &&
    only.snapshots.length === 0;
  const base = blank ? [] : existing.libraries;
  const usedNames = new Set(base.map((library) => library.name));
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
      libraries: [...base, ...imported],
      activeId: imported[0]?.id ?? existing.activeId,
    },
    decks,
    addedLibraries: imported.length,
    addedSlides,
  };
}

function buildInWorker(
  collection: LibraryCollection,
  decks: StoredDeck[],
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const worker = new WorkspaceWorker();
    worker.onmessage = (event: MessageEvent<{ ok: boolean; bytes?: Uint8Array; message?: string }>) => {
      worker.terminate();
      if (event.data.ok && event.data.bytes) resolve(event.data.bytes);
      else reject(new Error(event.data.message ?? 'Workspace zip failed.'));
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || 'Workspace worker failed.'));
    };
    worker.postMessage({ collection, decks });
  });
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
