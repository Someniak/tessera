import type { StoredDeck } from './decks.ts';
import { validateSyncState } from './sync/format.ts';
import type { SyncState } from './sync/state.ts';
import { stripSnapshots, type LibraryCollection } from './libraries.ts';
import {
  isLibraryCollection,
  isStoredDeck,
  normalizeLibraryCollection,
} from './schema.ts';

/**
 * Local persistence in IndexedDB. The app has no backend and no network, so
 * this is the only durable store: the library collection plus the original
 * `.pptx` bytes that lossless export and previews depend on.
 *
 * Two object stores share one database:
 *   state/collection — the whole LibraryCollection
 *   decks            — StoredDeck rows, keyed by id
 *
 * The same `state` store holds the optional auto-backup file handle under
 * `backupHandle`. Library snapshots are deliberately not persisted: nothing in
 * the UI reads them yet and they duplicate preview image data. See todo.md.
 */

const DB_NAME = 'tessera';
const DB_VERSION = 1;
const STATE_STORE = 'state';
const DECK_STORE = 'decks';
const COLLECTION_KEY = 'collection';
const BACKUP_KEY = 'backupHandle';
const SYNC_HANDLE_KEY = 'syncHandle';
const SYNC_STATE_PREFIX = 'syncState:';
const SYNC_STATE_VERSION = 1;
const SCHEMA_VERSION = 1;

export interface PersistedState {
  collection: LibraryCollection;
  decks: StoredDeck[];
}

export type PersistenceStatus = 'loaded' | 'empty' | 'invalid' | 'unavailable';

export interface LoadResult {
  status: PersistenceStatus;
  state: PersistedState | null;
  /** Raw stored record when `status` is `invalid`, for a recovery download. */
  raw: unknown;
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

export async function loadPersistedState(): Promise<LoadResult> {
  const db = await openDatabase();
  if (!db) return { status: 'unavailable', state: null, raw: null };
  try {
    const transaction = db.transaction([STATE_STORE, DECK_STORE], 'readonly');
    const storedRequest = transaction.objectStore(STATE_STORE).get(COLLECTION_KEY);
    const decksRequest = transaction.objectStore(DECK_STORE).getAll();
    const [stored, decks] = await Promise.all([
      asPromise(storedRequest),
      asPromise(decksRequest),
    ]);
    if (stored === undefined) return { status: 'empty', state: null, raw: null };
    if (!isStoredCollection(stored)) return { status: 'invalid', state: null, raw: stored };
    return {
      status: 'loaded',
      state: {
        collection: normalizeLibraryCollection(stored.collection),
        decks: decks.filter(isStoredDeck),
      },
      raw: stored,
    };
  } catch {
    // A failed read is treated as unavailable rather than invalid, so we never
    // offer to discard data that a retry might still read.
    return { status: 'unavailable', state: null, raw: null };
  }
}

export async function saveCollection(collection: LibraryCollection): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  const record: StoredCollection = {
    version: SCHEMA_VERSION,
    collection: stripSnapshots(collection),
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

/** Deletes specific stored deck rows once no library state references them. */
export async function deletePersistedDecks(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDatabase();
  if (!db) return;
  const transaction = db.transaction(DECK_STORE, 'readwrite');
  const store = transaction.objectStore(DECK_STORE);
  for (const id of ids) store.delete(id);
  await transactionDone(transaction);
}

/**
 * Removes only the stored collection record. Deck rows are left intact so a
 * recovery session that imported new decks does not lose them.
 */
export async function clearPersistedCollection(): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  transaction.objectStore(STATE_STORE).delete(COLLECTION_KEY);
  await transactionDone(transaction);
}

export async function loadBackupHandle(): Promise<FileSystemFileHandle | null> {
  const db = await openDatabase();
  if (!db) return null;
  try {
    const transaction = db.transaction(STATE_STORE, 'readonly');
    const value = await asPromise(transaction.objectStore(STATE_STORE).get(BACKUP_KEY));
    return isFileHandle(value) ? value : null;
  } catch {
    return null;
  }
}

export async function saveBackupHandle(handle: FileSystemFileHandle): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  transaction.objectStore(STATE_STORE).put(handle, BACKUP_KEY);
  await transactionDone(transaction);
}

export async function clearBackupHandle(): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  transaction.objectStore(STATE_STORE).delete(BACKUP_KEY);
  await transactionDone(transaction);
}

export async function loadSyncHandle(): Promise<FileSystemDirectoryHandle | null> {
  const db = await openDatabase();
  if (!db) return null;
  try {
    const transaction = db.transaction(STATE_STORE, 'readonly');
    const value = await asPromise(transaction.objectStore(STATE_STORE).get(SYNC_HANDLE_KEY));
    return isDirectoryHandle(value) ? value : null;
  } catch {
    return null;
  }
}

export async function saveSyncHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  transaction.objectStore(STATE_STORE).put(handle, SYNC_HANDLE_KEY);
  await transactionDone(transaction);
}

export async function clearSyncHandle(): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  transaction.objectStore(STATE_STORE).delete(SYNC_HANDLE_KEY);
  await transactionDone(transaction);
}

export interface StoredSyncState {
  state: SyncState;
  hash?: string | undefined;
}

interface SyncStateRecord {
  version: number;
  state: SyncState;
}

export async function loadSyncStateCache(
  workspaceId: string,
): Promise<StoredSyncState | null> {
  const db = await openDatabase();
  if (!db) return null;
  try {
    const transaction = db.transaction(STATE_STORE, 'readonly');
    const value = await asPromise(
      transaction.objectStore(STATE_STORE).get(SYNC_STATE_PREFIX + workspaceId),
    );
    if (typeof value !== 'object' || value === null) return null;
    const record = value as Partial<SyncStateRecord>;
    if (record.version !== SYNC_STATE_VERSION) return null;
    const parsed = validateSyncState(record.state);
    return parsed.ok ? { state: parsed.value } : null;
  } catch {
    return null;
  }
}

export async function saveSyncStateCache(
  workspaceId: string,
  state: SyncState,
): Promise<void> {
  const db = await openDatabase();
  if (!db) throw new Error('IndexedDB is unavailable');
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  const record: SyncStateRecord = { version: SYNC_STATE_VERSION, state };
  transaction.objectStore(STATE_STORE).put(record, SYNC_STATE_PREFIX + workspaceId);
  await transactionDone(transaction);
}

export async function clearSyncStateCache(workspaceId: string): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  const transaction = db.transaction(STATE_STORE, 'readwrite');
  transaction.objectStore(STATE_STORE).delete(SYNC_STATE_PREFIX + workspaceId);
  await transactionDone(transaction);
}

function isDirectoryHandle(value: unknown): value is FileSystemDirectoryHandle {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<FileSystemDirectoryHandle>;
  return (
    candidate.kind === 'directory' &&
    typeof candidate.name === 'string' &&
    typeof candidate.getDirectoryHandle === 'function' &&
    typeof candidate.getFileHandle === 'function'
  );
}

function isStoredCollection(value: unknown): value is StoredCollection {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredCollection>;
  return candidate.version === SCHEMA_VERSION && isLibraryCollection(candidate.collection);
}

function isFileHandle(value: unknown): value is FileSystemFileHandle {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<FileSystemFileHandle>;
  return (
    candidate.kind === 'file' &&
    typeof candidate.name === 'string' &&
    typeof candidate.createWritable === 'function'
  );
}
