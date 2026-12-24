import JSZip from 'jszip';
import { BRAND } from '../brand.ts';
import { createLibraryId } from '../data/repository.ts';
import type { StoredDeck } from './decks.ts';
import { getAllDecks, storeDeck } from './decks.ts';
import { createSlideId } from './import.ts';
import type { LibraryCollection } from './libraries.ts';
import {
  isLibraryCollection,
  normalizeLibraryCollection,
  normalizeSlideForStorage,
} from './schema.ts';
import type {
  ActivityEntry,
  HistoryState,
  Slide,
  SlideRepository,
  SlideVersion,
  TrashEntry,
} from './types.ts';
import { normalizeTag } from './tags.ts';
import { remapDuplicateExclusions } from './duplicates.ts';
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
 * bytes, and a manifest. It is the manual archive, transfer and fallback
 * format; live shared editing uses the sync folder instead.
 *
 * Import is additive: every library in the bundle becomes a new library with
 * fresh ids, so importing a bundle into an empty app restores it and importing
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

  return { collection: normalizeLibraryCollection(document.collection), decks };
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
    const slideIdMap = new Map<string, string>();
    for (const oldId of collectSlideIds(source)) {
      slideIdMap.set(oldId, createSlideId());
    }
    const slides = source.slides.map((slide) =>
      remapSlideWithMap(slide, slideIdMap, deckIds),
    );
    const trash = (source.trash ?? []).map((entry) =>
      remapTrashEntry(entry, slideIdMap, deckIds),
    );
    const activity = (source.activity ?? []).map((entry) =>
      remapActivityEntry(entry, slideIdMap, deckIds),
    );
    const historyBase = remapHistoryState(source.historyBase, slideIdMap, deckIds);
    const historyCursor =
      typeof source.historyCursor === 'number' && Number.isFinite(source.historyCursor)
        ? Math.min(Math.max(0, Math.floor(source.historyCursor)), activity.length)
        : undefined;
    const exclusions = remapDuplicateExclusions(source.duplicateExclusions, slideIdMap);
    addedSlides += slides.length;
    imported.push({
      id: createLibraryId(),
      name,
      updatedAt: at,
      tags: source.tags.map((tag) => normalizeTag({ ...tag })),
      slides,
      ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
      ...(trash.length > 0 ? { trash } : {}),
      ...(activity.length > 0 ? { activity } : {}),
      ...(historyBase !== undefined ? { historyBase } : {}),
      ...(historyCursor !== undefined && historyCursor < activity.length
        ? { historyCursor }
        : {}),
      snapshots: [],
    });
  }

  const classifierSettings =
    existing.classifierSettings ?? contents.collection.classifierSettings;
  const autoTagSettings =
    existing.autoTagSettings ?? contents.collection.autoTagSettings;
  return {
    collection: {
      libraries: [...base, ...imported],
      activeId: imported[0]?.id ?? existing.activeId,
      ...(classifierSettings !== undefined ? { classifierSettings } : {}),
      ...(autoTagSettings !== undefined ? { autoTagSettings } : {}),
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

function remapSlide(
  slide: Slide,
  deckIds: ReadonlyMap<string, string>,
  mappedId?: string,
): Slide {
  const normalized = normalizeSlideForStorage(slide);
  const {
    tagIds,
    tagLinks,
    tagSuggestions,
    dismissedTagIds,
    versions,
    ...rest
  } = normalized;
  return {
    ...rest,
    id: mappedId ?? createSlideId(),
    tagIds: [...tagIds],
    ...(tagLinks !== undefined
      ? { tagLinks: tagLinks.map((link) => ({ ...link })) }
      : {}),
    ...(tagSuggestions !== undefined
      ? { tagSuggestions: tagSuggestions.map((suggestion) => ({ ...suggestion })) }
      : {}),
    ...(dismissedTagIds !== undefined
      ? { dismissedTagIds: [...dismissedTagIds] }
      : {}),
    versions: versions.map((version) => remapVersionReferences(version, deckIds)),
  };
}

function collectSlideIds(library: SlideRepository): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined): void => {
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };
  const addSlides = (slides: readonly Slide[] | undefined): void => {
    for (const slide of slides ?? []) add(slide.id);
  };
  const addTrash = (trash: readonly TrashEntry[] | undefined): void => {
    for (const entry of trash ?? []) {
      if (entry.kind === 'slide') add(entry.slide.id);
    }
  };
  const addState = (state: HistoryState | undefined): void => {
    if (!state) return;
    addSlides(state.slides);
    addTrash(state.trash);
  };
  addSlides(library.slides);
  addTrash(library.trash);
  addState(library.historyBase);
  for (const entry of library.activity ?? []) addState(entry.history);
  return ids;
}

function remapSlideWithMap(
  slide: Slide,
  slideIdMap: ReadonlyMap<string, string>,
  deckIds: ReadonlyMap<string, string>,
): Slide {
  const mappedId = slideIdMap.get(slide.id);
  return remapSplitReferences(remapSlide(slide, deckIds, mappedId), slideIdMap);
}

function remapHistoryState(
  state: HistoryState | undefined,
  slideIdMap: ReadonlyMap<string, string>,
  deckIds: ReadonlyMap<string, string>,
): HistoryState | undefined {
  if (!state) return undefined;
  const exclusions = remapDuplicateExclusions(state.duplicateExclusions, slideIdMap);
  const trash = (state.trash ?? []).map((entry) =>
    remapTrashEntry(entry, slideIdMap, deckIds),
  );
  return {
    slides: state.slides.map((slide) => remapSlideWithMap(slide, slideIdMap, deckIds)),
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
    ...(trash.length > 0 ? { trash } : {}),
  };
}

function remapActivityEntry(
  entry: ActivityEntry,
  slideIdMap: ReadonlyMap<string, string>,
  deckIds: ReadonlyMap<string, string>,
): ActivityEntry {
  const mappedSlideId = entry.slideId ? slideIdMap.get(entry.slideId) : undefined;
  const history = remapHistoryState(entry.history, slideIdMap, deckIds);
  const { history: _oldHistory, ...rest } = entry;
  return {
    ...rest,
    ...(mappedSlideId !== undefined ? { slideId: mappedSlideId } : {}),
    ...(history !== undefined ? { history } : {}),
  };
}

function remapTrashEntry(
  entry: TrashEntry,
  slideIdMap: ReadonlyMap<string, string>,
  deckIds: ReadonlyMap<string, string>,
): TrashEntry {
  if (entry.kind === 'slide') {
    const mappedExclusions = remapDuplicateExclusions(entry.duplicateExclusions, slideIdMap);
    const { duplicateExclusions: _oldExclusions, ...rest } = entry;
    return {
      ...rest,
      slide: remapSlideWithMap(entry.slide, slideIdMap, deckIds),
      ...(mappedExclusions.length > 0 ? { duplicateExclusions: mappedExclusions } : {}),
    };
  }
  const mappedSourceId = slideIdMap.get(entry.sourceSlideId) ?? `orphaned-${entry.id}`;
  const mappedVersion = remapVersionReferences(entry.version, deckIds, slideIdMap);
  const { splitFrom, ...metaRest } = entry.slideMeta;
  const mappedSplitFrom =
    splitFrom && slideIdMap.has(splitFrom.sourceSlideId)
      ? { ...splitFrom, sourceSlideId: slideIdMap.get(splitFrom.sourceSlideId)! }
      : undefined;
  return {
    ...entry,
    sourceSlideId: mappedSourceId,
    version: mappedVersion,
    slideMeta: {
      ...metaRest,
      ...(mappedSplitFrom !== undefined ? { splitFrom: mappedSplitFrom } : {}),
    },
  };
}

function remapVersionReferences(
  version: SlideVersion,
  deckIds: ReadonlyMap<string, string>,
  slideIdMap?: ReadonlyMap<string, string>,
): SlideVersion {
  const { source, movedOffTo, ...versionRest } = version;
  const mappedSource = source ? deckIds.get(source.deckId) : undefined;
  const mappedMovedOffTo = movedOffTo
    ? slideIdMap?.get(movedOffTo.slideId)
    : undefined;
  return {
    ...versionRest,
    body: [...version.body],
    ...(source && mappedSource ? { source: { ...source, deckId: mappedSource } } : {}),
    ...(movedOffTo && mappedMovedOffTo
      ? { movedOffTo: { ...movedOffTo, slideId: mappedMovedOffTo } }
      : {}),
  };
}

function remapSplitReferences(
  slide: Slide,
  slideIdMap: ReadonlyMap<string, string>,
): Slide {
  const { splitFrom, versions, ...rest } = slide;
  const mappedSource = splitFrom ? slideIdMap.get(splitFrom.sourceSlideId) : undefined;
  return {
    ...rest,
    ...(splitFrom && mappedSource
      ? { splitFrom: { ...splitFrom, sourceSlideId: mappedSource } }
      : {}),
    versions: versions.map((version) => {
      if (!version.movedOffTo) return version;
      const mappedTarget = slideIdMap.get(version.movedOffTo.slideId);
      if (!mappedTarget) {
        const { movedOffTo: _moved, ...versionRest } = version;
        return versionRest;
      }
      return {
        ...version,
        movedOffTo: { ...version.movedOffTo, slideId: mappedTarget },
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
