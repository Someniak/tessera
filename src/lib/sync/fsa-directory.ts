import {
  ImmutableWriteError,
  type SyncDirectory,
} from './directory.ts';
import { readBlobFrom, writeBlobTo, type BlobWriteResult } from './blobs.ts';

/**
 * File System Access adapter for SyncDirectory. The picked folder is the
 * parent of `tessera-sync/`; all reads and writes stay inside that folder and
 * follow the strict immutable layout. Writes are create-only: identical bytes
 * are idempotent, differing bytes throw ImmutableWriteError. Layer files are
 * staged through a hidden temp file and committed by move when the browser
 * supports FileSystemHandle.move(), otherwise written directly.
 */

export interface SyncWritableStream {
  write(data: Uint8Array | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface SyncFileHandleLike {
  kind?: 'file' | string;
  name: string;
  getFile(): Promise<File>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<SyncWritableStream>;
  move?(newName: string): Promise<void>;
}

export interface SyncDirectoryHandleLike {
  kind?: 'directory' | string;
  name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<SyncDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<SyncFileHandleLike>;
  removeEntry?(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries?(): AsyncIterable<[string, SyncDirectoryHandleLike | SyncFileHandleLike]>;
  values?(): AsyncIterable<SyncDirectoryHandleLike | SyncFileHandleLike>;
  queryPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<SyncDirectoryHandleLike>;
}

export function supportsSyncFolder(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
  );
}

export async function pickSyncFolder(): Promise<SyncDirectoryHandleLike | null> {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) return null;
  try {
    return await picker({ mode: 'readwrite' });
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
}

export async function querySyncPermission(
  handle: SyncDirectoryHandleLike,
): Promise<PermissionState> {
  const method = handle.queryPermission;
  return method ? method.call(handle, { mode: 'readwrite' }) : 'granted';
}

export async function requestSyncPermission(
  handle: SyncDirectoryHandleLike,
): Promise<PermissionState> {
  const method = handle.requestPermission;
  return method ? method.call(handle, { mode: 'readwrite' }) : 'granted';
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name?: unknown }).name;
    return typeof name === 'string' ? name : '';
  }
  return '';
}

function isNotFound(error: unknown): boolean {
  const name = errorName(error);
  return name === 'NotFoundError' || name === 'TypeMismatchError';
}

function cleanPath(path: string): string[] {
  if (path.includes('\\') || path.includes('\0')) {
    throw new Error(`Invalid sync path: ${JSON.stringify(path)}`);
  }
  const cleaned = path.replace(/^\/+/, '');
  if (cleaned === '') throw new Error('Empty sync path');
  const segments = cleaned.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`Invalid sync path: ${JSON.stringify(path)}`);
  }
  return segments;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function readFileHandle(handle: SyncFileHandleLike): Promise<Uint8Array> {
  const file = await handle.getFile();
  return new Uint8Array(await file.arrayBuffer());
}

function randomToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class FileSystemSyncDirectory implements SyncDirectory {
  readonly root: SyncDirectoryHandleLike;

  constructor(root: SyncDirectoryHandleLike) {
    this.root = root;
  }

  private async resolveDirectory(
    segments: readonly string[],
    create: boolean,
  ): Promise<SyncDirectoryHandleLike | null> {
    let current = this.root;
    for (const segment of segments) {
      try {
        current = await current.getDirectoryHandle(segment, create ? { create: true } : undefined);
      } catch (error) {
        if (!create && isNotFound(error)) return null;
        throw error;
      }
    }
    return current;
  }

  async list(dirPath: string): Promise<readonly string[]> {
    const segments = cleanPath(dirPath);
    let directory: SyncDirectoryHandleLike | null;
    try {
      directory = await this.resolveDirectory(segments, false);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    if (!directory) return [];
    const names = new Set<string>();
    try {
      if (typeof directory.entries === 'function') {
        for await (const [name] of directory.entries()) names.add(name);
      } else if (typeof directory.values === 'function') {
        for await (const entry of directory.values()) names.add(entry.name);
      }
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    return [...names].sort();
  }

  async read(path: string): Promise<Uint8Array | null> {
    const segments = cleanPath(path);
    const fileName = segments[segments.length - 1]!;
    const directory = await this.resolveDirectory(segments.slice(0, -1), false);
    if (!directory) return null;
    let handle: SyncFileHandleLike;
    try {
      handle = await directory.getFileHandle(fileName);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    return readFileHandle(handle);
  }

  async writeImmutable(
    path: string,
    bytes: Uint8Array,
  ): Promise<'created' | 'exists'> {
    const segments = cleanPath(path);
    const fileName = segments[segments.length - 1]!;
    const directory = await this.resolveDirectory(segments.slice(0, -1), true);
    if (!directory) throw new Error(`Could not resolve parent directory for ${path}`);

    const existing = await this.readExisting(directory, fileName);
    if (existing) {
      if (bytesEqual(existing, bytes)) return 'exists';
      throw new ImmutableWriteError(path);
    }

    const tempName = `.${fileName}.${randomToken()}.tmp`;
    let tempHandle: SyncFileHandleLike;
    try {
      tempHandle = await directory.getFileHandle(tempName, { create: true });
      const writable = await tempHandle.createWritable();
      try {
        await writable.write(bytes);
        await writable.close();
      } catch (error) {
        try {
          await writable.abort?.();
        } catch {
          // Best effort: the temp file is ignored by the scanner anyway.
        }
        throw error;
      }
    } catch (error) {
      await this.removeQuietly(directory, tempName);
      throw error;
    }

    try {
      if (typeof tempHandle.move === 'function') {
        try {
          await tempHandle.move(fileName);
          return 'created';
        } catch (error) {
          const raced = await this.readExisting(directory, fileName);
          if (raced) {
            if (bytesEqual(raced, bytes)) return 'exists';
            throw new ImmutableWriteError(path);
          }
          if (errorName(error) === 'NotFoundError' || errorName(error) === 'NotAllowedError') {
            throw error;
          }
          // Some implementations expose move() but reject it; fall back below.
        }
      }
      // Fallback for browsers without FileSystemHandle.move(): write the final
      // file and remove the staged temp file. The scanner ignores partial files
      // if the tab crashes mid-write.
      const target = await directory.getFileHandle(fileName, { create: true });
      const writable = await target.createWritable();
      try {
        await writable.write(bytes);
        await writable.close();
      } catch (error) {
        try {
          await writable.abort?.();
        } catch {
          // ignore
        }
        throw error;
      }
      return 'created';
    } finally {
      await this.removeQuietly(directory, tempName);
    }
  }

  private async readExisting(
    directory: SyncDirectoryHandleLike,
    fileName: string,
  ): Promise<Uint8Array | null> {
    try {
      const handle = await directory.getFileHandle(fileName);
      return await readFileHandle(handle);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  private async removeQuietly(
    directory: SyncDirectoryHandleLike,
    name: string,
  ): Promise<void> {
    if (typeof directory.removeEntry !== 'function') return;
    try {
      await directory.removeEntry(name);
    } catch {
      // Temp cleanup is best effort.
    }
  }

  async readBlob(workspaceId: string, hash: string): Promise<Uint8Array | null> {
    return readBlobFrom(this, workspaceId, hash);
  }

  async writeBlob(workspaceId: string, bytes: Uint8Array): Promise<BlobWriteResult> {
    return writeBlobTo(this, workspaceId, bytes);
  }
}

export function asSyncDirectoryHandle(
  handle: FileSystemDirectoryHandle | SyncDirectoryHandleLike,
): SyncDirectoryHandleLike {
  return handle as unknown as SyncDirectoryHandleLike;
}
