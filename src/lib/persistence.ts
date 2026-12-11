import type { StoredDeck } from './decks.ts';
import type { LibraryCollection } from './libraries.ts';

/**
 * Local persistence in IndexedDB. The app has no backend and no network, so
 * this is the only durable store: the library collection plus the original
 * `.pptx` bytes that lossless export and previews depend on.
 *
 * Two object stores share one database:
 *   state/collection — the whole LibraryCollection
 *   decks            — StoredDeck rows, keyed by id
 *
 * Library snapshots are deliberately not persisted: nothing in the UI reads
 * them yet and they duplicate preview image data. See todo.md.
 */

const DB_NAME = 'tessera';
const DB_VERSION = 1;
const STATE_STORE = 'state';
const DECK_STORE = 'decks';
const COLLECTION_KEY = 'collection';
const SCHEMA_VERSION = 1;

export interface PersistedState {
  collection: LibraryCollection;
  decks: StoredDeck[];
}

interface StoredCollection {
  version: number;
  collection: LibraryCollection;
}

let database: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (database) return database;
  database = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE);
      if (!db.objectStoreNames.contains(DECK_STORE)) {
        db.createObjectStore(DECK_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return database;
}

function asPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB aborted'));
  });
}

export async function loadPersistedState(): Promise<PersistedState | null> {
  const db = await openDatabase();
  if (!db) return null;
  try {
    const transaction = db.transaction([STATE_STORE, DECK_STORE], 'readonly');
    const storedRequest = transaction.objectStore(STATE_STORE).get(COLLECTION_KEY);
    const decksRequest = transaction.objectStore(DECK_STORE).getAll();
    const [stored, decks] = await Promise.all([
      asPromise(storedRequest),
      asPromise(decksRequest),
    ]);
    if (!isStoredCollection(stored)) return null;
    return {
      collection: stored.collection,
      decks: decks.filter(isStoredDeck),
    };
  } catch {
    return null;
  }
}

export async function saveCollection(collection: LibraryCollection): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  const record: StoredCollection = {
    version: SCHEMA_VERSION,
    collection: forStorage(collection),
  };
  transaction.objectStore(STATE_STORE).put(record, COLLECTION_KEY);
  await transactionDone(transaction);
}

export async function saveDeck(deck: StoredDeck): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(DECK_STORE, 'readwrite');
  transaction.objectStore(DECK_STORE).put(deck);
  await transactionDone(transaction);
}

/** Snapshots are dropped on write; see the module comment. */
function forStorage(collection: LibraryCollection): LibraryCollection {
  return {
    ...collection,
    libraries: collection.libraries.map((library) => ({ ...library, snapshots: [] })),
  };
}

function isStoredCollection(value: unknown): value is StoredCollection {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredCollection>;
  return candidate.version === SCHEMA_VERSION && isCollection(candidate.collection);
}

function isCollection(value: unknown): value is LibraryCollection {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<LibraryCollection>;
  return (
    typeof candidate.activeId === 'string' &&
    Array.isArray(candidate.libraries) &&
    candidate.libraries.length > 0 &&
    candidate.libraries.every(isLibrary)
  );
}

function isLibrary(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.tags) &&
    candidate.tags.every(isTag) &&
    Array.isArray(candidate.slides) &&
    candidate.slides.every(isSlide) &&
    Array.isArray(candidate.snapshots)
  );
}

function isTag(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === 'string' && typeof candidate.title === 'string';
}

function isSlide(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.number === 'number' &&
    Array.isArray(candidate.tagIds) &&
    Array.isArray(candidate.versions) &&
    candidate.versions.length > 0
  );
}

function isStoredDeck(value: unknown): value is StoredDeck {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredDeck>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    candidate.bytes instanceof ArrayBuffer &&
    typeof candidate.importedAt === 'string'
  );
}
