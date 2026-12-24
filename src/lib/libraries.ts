import { buildRepository } from '../data/repository.ts';
import type { SlideRepository } from './types.ts';
import type { ClassifierSettings } from './classify.ts';
import type { AutoTagSettings } from './autotag.ts';

/**
 * The app can hold several independent libraries. The collection tracks them
 * all plus which one is on screen. Switching library only changes the active
 * id — each library keeps its own slides, tags and snapshot history, so nothing
 * is shared or copied between them.
 */
export interface LibraryCollection {
  libraries: SlideRepository[];
  activeId: string;
  /** App-level auto-classifier configuration; defaults when omitted. */
  classifierSettings?: ClassifierSettings | undefined;
  /** App-level auto-tag configuration; defaults when omitted. */
  autoTagSettings?: AutoTagSettings | undefined;
}

export function createCollection(now: Date = new Date()): LibraryCollection {
  const first = buildRepository(now);
  return { libraries: [first], activeId: first.id };
}

/**
 * Copies a collection without in-memory snapshot history. Snapshots duplicate
 * preview data and no UI reads them, so persistence and workspace bundles drop
 * them rather than carrying the cost.
 */
export function stripSnapshots(collection: LibraryCollection): LibraryCollection {
  return {
    ...collection,
    libraries: collection.libraries.map((library) => ({ ...library, snapshots: [] })),
  };
}

export function activeLibrary(collection: LibraryCollection): SlideRepository {
  return (
    collection.libraries.find((library) => library.id === collection.activeId) ??
    collection.libraries[0]!
  );
}

/** Applies a change to the active library only. */
export function updateActive(
  collection: LibraryCollection,
  change: (library: SlideRepository) => SlideRepository,
): LibraryCollection {
  return {
    ...collection,
    libraries: collection.libraries.map((library) =>
      library.id === collection.activeId ? change(library) : library,
    ),
  };
}

export function selectLibrary(collection: LibraryCollection, id: string): LibraryCollection {
  return collection.libraries.some((library) => library.id === id)
    ? { ...collection, activeId: id }
    : collection;
}

/** Creates an empty library and makes it active. */
export function addLibrary(
  collection: LibraryCollection,
  name: string,
  now: Date = new Date(),
): LibraryCollection {
  const library = buildRepository(now, name);
  return { libraries: [...collection.libraries, library], activeId: library.id };
}

/** Renames one library. Empty names are ignored. */
export function renameLibrary(
  collection: LibraryCollection,
  id: string,
  name: string,
  now: Date = new Date(),
): LibraryCollection {
  const trimmed = name.trim();
  if (!trimmed || !collection.libraries.some((library) => library.id === id)) {
    return collection;
  }
  return {
    ...collection,
    libraries: collection.libraries.map((library) =>
      library.id === id ? { ...library, name: trimmed, updatedAt: now.toISOString() } : library,
    ),
  };
}

/** Removes one library; the last library is never removed. */
export function removeLibrary(
  collection: LibraryCollection,
  id: string,
): LibraryCollection {
  if (collection.libraries.length <= 1) return collection;
  const libraries = collection.libraries.filter((library) => library.id !== id);
  if (libraries.length === collection.libraries.length) return collection;
  return {
    ...collection,
    libraries,
    activeId:
      collection.activeId === id ? libraries[0]!.id : collection.activeId,
  };
}
