import type { ThumbnailCacheRecord, ThumbnailStore } from './cache.ts';

/**
 * Separate derived-cache database. Library/workspace data lives in `tessera`
 * and sync/backup bundles never see this store; losing it merely means the
 * next render repopulates thumbnails from the original deck bytes.
 */
export const THUMBNAIL_DB_NAME = 'tessera-thumbnails';
export const THUMBNAIL_DB_VERSION = 1;
export const THUMBNAIL_STORE_NAME = 'thumbnails';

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
      request = indexedDB.open(THUMBNAIL_DB_NAME, THUMBNAIL_DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(THUMBNAIL_STORE_NAME)) {
        db.createObjectStore(THUMBNAIL_STORE_NAME, { keyPath: 'key' });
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

function isRecord(value: unknown): value is ThumbnailCacheRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ThumbnailCacheRecord>;
  return (
    typeof candidate.key === 'string' &&
    typeof candidate.blob === 'object' &&
    candidate.blob !== null &&
    typeof (candidate.blob as Blob).size === 'number' &&
    typeof candidate.mime === 'string' &&
    typeof candidate.width === 'number' &&
    typeof candidate.height === 'number' &&
    typeof candidate.bytes === 'number' &&
    typeof candidate.createdAt === 'number' &&
    typeof candidate.lastUsedAt === 'number'
  );
}

/** IndexedDB adapter; every method degrades to an empty/no-op result on error. */
export function createIndexedDbThumbnailStore(): ThumbnailStore {
  return {
    async get(key: string): Promise<ThumbnailCacheRecord | undefined> {
      try {
        const db = await openDatabase();
        if (!db) return undefined;
        const transaction = db.transaction(THUMBNAIL_STORE_NAME, 'readonly');
        const result = await asPromise(
          transaction.objectStore(THUMBNAIL_STORE_NAME).get(key),
        );
        return isRecord(result) && result.key === key ? result : undefined;
      } catch {
        return undefined;
      }
    },
    async put(record: ThumbnailCacheRecord): Promise<void> {
      try {
        const db = await openDatabase();
        if (!db) return;
        const transaction = db.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
        transaction.objectStore(THUMBNAIL_STORE_NAME).put(record);
        await transactionDone(transaction);
      } catch {
        // Quota/abort errors leave the memory cache in charge.
      }
    },
    async delete(key: string): Promise<void> {
      try {
        const db = await openDatabase();
        if (!db) return;
        const transaction = db.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
        transaction.objectStore(THUMBNAIL_STORE_NAME).delete(key);
        await transactionDone(transaction);
      } catch {
        // Ignore storage failures.
      }
    },
    async list(): Promise<ThumbnailCacheRecord[]> {
      try {
        const db = await openDatabase();
        if (!db) return [];
        const transaction = db.transaction(THUMBNAIL_STORE_NAME, 'readonly');
        const result = await asPromise(
          transaction.objectStore(THUMBNAIL_STORE_NAME).getAll(),
        );
        return Array.isArray(result) ? result.filter(isRecord) : [];
      } catch {
        return [];
      }
    },
    async clear(): Promise<void> {
      try {
        const db = await openDatabase();
        if (!db) return;
        const transaction = db.transaction(THUMBNAIL_STORE_NAME, 'readwrite');
        transaction.objectStore(THUMBNAIL_STORE_NAME).clear();
        await transactionDone(transaction);
      } catch {
        // Ignore storage failures.
      }
    },
  };
}
