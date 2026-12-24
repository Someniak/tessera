import JSZip from 'jszip';
import { BRAND } from '../brand.ts';
import type { StoredDeck } from './decks.ts';
import { getAllDecks } from './decks.ts';
import { stripSnapshots, type LibraryCollection } from './libraries.ts';
import type { HistoryState, Slide, TrashEntry } from './types.ts';

/**
 * Pure workspace zip format, shared by the main thread and the worker. Keeping
 * this module free of React and IndexedDB lets the worker import it without
 * pulling in the UI.
 */

export const WORKSPACE_FORMAT = 'tessera-workspace';
export const WORKSPACE_VERSION = 1;

export interface WorkspaceManifest {
  format: string;
  version: number;
  exportedAt: string;
  app: string;
}

export interface WorkspaceDeck {
  id: string;
  name: string;
  importedAt: string;
}

export interface WorkspaceDocument {
  version: number;
  collection: LibraryCollection;
  decks: WorkspaceDeck[];
}

export interface WorkspaceContents {
  collection: LibraryCollection;
  decks: { id: string; name: string; importedAt: string; bytes: ArrayBuffer }[];
}

export async function buildWorkspaceZip(
  collection: LibraryCollection,
  decks: readonly StoredDeck[] = getAllDecks(),
): Promise<Uint8Array> {
  const referenced = referencedDeckIds(collection);
  const included = decks.filter((deck) => referenced.has(deck.id));
  const includedIds = new Set(included.map((deck) => deck.id));
  const manifest: WorkspaceManifest = {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    app: BRAND.name,
  };
  const document: WorkspaceDocument = {
    version: WORKSPACE_VERSION,
    collection: stripMissingSources(stripSnapshots(collection), includedIds),
    decks: included.map(({ id, name, importedAt }) => ({ id, name, importedAt })),
  };

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('workspace.json', JSON.stringify(document, null, 2));
  for (const deck of included) zip.file(`decks/${deck.id}.pptx`, deck.bytes);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

type DeckSlide = { versions: { source?: { deckId: string } | undefined }[] };

function addSlideDeckIds(ids: Set<string>, slide: DeckSlide): void {
  for (const version of slide.versions) {
    if (version.source) ids.add(version.source.deckId);
  }
}

function addTrashDeckIds(ids: Set<string>, trash: readonly TrashEntry[] | undefined): void {
  for (const entry of trash ?? []) {
    if (entry.kind === 'slide') addSlideDeckIds(ids, entry.slide);
    else if (entry.version.source) ids.add(entry.version.source.deckId);
  }
}

function addStateDeckIds(ids: Set<string>, state: HistoryState | undefined): void {
  if (!state) return;
  for (const slide of state.slides) addSlideDeckIds(ids, slide);
  addTrashDeckIds(ids, state.trash);
}

export function referencedDeckIds(collection: LibraryCollection): Set<string> {
  const ids = new Set<string>();
  for (const library of collection.libraries) {
    for (const slide of library.slides) addSlideDeckIds(ids, slide);
    addTrashDeckIds(ids, library.trash);
    addStateDeckIds(ids, library.historyBase);
    for (const entry of library.activity ?? []) addStateDeckIds(ids, entry.history);
  }
  return ids;
}

function stripSlideSources(slide: Slide, included: ReadonlySet<string>): Slide {
  return {
    ...slide,
    versions: slide.versions.map((version) => {
      if (!version.source || included.has(version.source.deckId)) return version;
      const { source: _source, ...rest } = version;
      return rest;
    }),
  };
}

function stripTrashSources(
  trash: readonly TrashEntry[],
  included: ReadonlySet<string>,
): TrashEntry[] {
  return trash.map((entry) => {
    if (entry.kind === 'slide') {
      return { ...entry, slide: stripSlideSources(entry.slide, included) };
    }
    if (!entry.version.source || included.has(entry.version.source.deckId)) {
      return entry;
    }
    const { source: _source, ...versionRest } = entry.version;
    return { ...entry, version: versionRest };
  });
}

function stripStateSources(
  state: HistoryState | undefined,
  included: ReadonlySet<string>,
): HistoryState | undefined {
  if (!state) return undefined;
  const trash = state.trash ? stripTrashSources(state.trash, included) : undefined;
  return {
    slides: state.slides.map((slide) => stripSlideSources(slide, included)),
    ...(state.duplicateExclusions !== undefined
      ? { duplicateExclusions: state.duplicateExclusions }
      : {}),
    ...(trash !== undefined ? { trash } : {}),
  };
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
    libraries: collection.libraries.map((library) => {
      const historyBase = stripStateSources(library.historyBase, included);
      const activity = library.activity?.map((entry) => {
        if (entry.history === undefined) return entry;
        const history = stripStateSources(entry.history, included);
        if (history === undefined) {
          const { history: _history, ...withoutHistory } = entry;
          return withoutHistory;
        }
        return { ...entry, history };
      });
      return {
        ...library,
        slides: library.slides.map((slide) => stripSlideSources(slide, included)),
        ...(library.trash !== undefined
          ? { trash: stripTrashSources(library.trash, included) }
          : {}),
        ...(library.historyBase !== undefined ? { historyBase } : {}),
        ...(activity !== undefined ? { activity } : {}),
      };
    }),
  };
}
