import JSZip from 'jszip';
import { BRAND } from '../brand.ts';
import type { StoredDeck } from './decks.ts';
import { getAllDecks } from './decks.ts';
import { stripSnapshots, type LibraryCollection } from './libraries.ts';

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

export function referencedDeckIds(collection: LibraryCollection): Set<string> {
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
