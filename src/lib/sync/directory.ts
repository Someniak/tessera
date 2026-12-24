import { readBlobFrom, writeBlobTo, type BlobWriteResult } from './blobs.ts';

/**
 * File-system abstraction for the layered append-only sync folder. A real
 * adapter (File System Access API in 10b) implements the same methods; tests
 * use the in-memory adapter with deterministic fault injection.
 *
 * Paths are relative to the parent of `tessera-sync/`, e.g.
 * `tessera-sync/workspaces/<id>/ops/<file>.json`.
 */
export interface SyncDirectory {
  /** Immediate child names (files and directories) of a directory path. */
  list(dirPath: string): Promise<readonly string[]>;
  /** Read file bytes, or null when the file does not exist. */
  read(path: string): Promise<Uint8Array | null>;
  /**
   * Create-only immutable write. Existing identical bytes are idempotent and
   * return `exists`; differing existing bytes must throw rather than overwrite.
   */
  writeImmutable(path: string, bytes: Uint8Array): Promise<'created' | 'exists'>;
  readBlob(workspaceId: string, hash: string): Promise<Uint8Array | null>;
  writeBlob(workspaceId: string, bytes: Uint8Array): Promise<BlobWriteResult>;
}

export class ImmutableWriteError extends Error {
  constructor(readonly path: string) {
    super(`Refusing to overwrite immutable sync file: ${path}`);
    this.name = 'ImmutableWriteError';
  }
}

export class SimulatedIoError extends Error {
  constructor(readonly path: string) {
    super(`Simulated I/O failure writing ${path}`);
    this.name = 'SimulatedIoError';
  }
}

export class SimulatedWriteCrashError extends Error {
  constructor(readonly path: string) {
    super(`Simulated crash mid-write of ${path}`);
    this.name = 'SimulatedWriteCrashError';
  }
}

export type WriteFault = 'allow' | 'fail' | 'crash-temp';

export interface InMemoryFaults {
  /** Override/observe a normal immutable write. */
  beforeWrite?:
    | ((
        path: string,
        bytes: Uint8Array,
        directory: InMemorySyncDirectory,
      ) => WriteFault)
    | undefined;
  /** Mutate the listing returned by `list` (or mutate the directory itself). */
  beforeList?:
    | ((
        dirPath: string,
        entries: string[],
        directory: InMemorySyncDirectory,
      ) => readonly string[] | void)
    | undefined;
  /** Truncate/corrupt/hide a read result; null means missing. */
  beforeRead?:
    | ((
        path: string,
        bytes: Uint8Array,
        directory: InMemorySyncDirectory,
      ) => Uint8Array | null)
    | undefined;
  /**
   * When true, writes go to a pending queue invisible to readers until
   * `flushPending()` is called, simulating cloud delay/batching.
   */
  holdWrites?: boolean | undefined;
}

function cleanPath(path: string): string {
  if (path.includes('\\') || path.includes('\0')) {
    throw new Error(`Invalid sync path: ${JSON.stringify(path)}`);
  }
  const cleaned = path.replace(/^\/+/, '');
  if (cleaned === '') throw new Error('Empty sync path');
  const segments = cleaned.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`Invalid sync path: ${JSON.stringify(path)}`);
  }
  return segments.join('/');
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

/**
 * In-memory sync folder used by tests and local simulation. It enforces
 * immutable create-only writes, supports raw seeding for corrupt/junk cloud
 * artifacts, and exposes deterministic fault hooks.
 */
export class InMemorySyncDirectory implements SyncDirectory {
  private readonly files = new Map<string, Uint8Array>();
  private readonly pending = new Map<string, Uint8Array>();
  private faults: InMemoryFaults = {};

  constructor(faults: InMemoryFaults = {}) {
    this.faults = { ...faults };
  }

  setFaults(faults: InMemoryFaults | undefined): void {
    this.faults = faults ? { ...faults } : {};
  }

  clearFaults(): void {
    this.faults = {};
  }

  async list(dirPath: string): Promise<readonly string[]> {
    const prefix = cleanPath(dirPath);
    const base = `${prefix}/`;
    const names = new Set<string>();
    for (const path of this.files.keys()) {
      if (!path.startsWith(base)) continue;
      const remainder = path.slice(base.length);
      const child = remainder.split('/')[0];
      if (child !== undefined && child !== '') names.add(child);
    }
    let entries = [...names].sort();
    const hook = this.faults.beforeList;
    if (hook) {
      const replacement = hook(prefix, [...entries], this);
      if (replacement !== undefined) entries = [...replacement];
    }
    return entries;
  }

  async read(path: string): Promise<Uint8Array | null> {
    const cleaned = cleanPath(path);
    const stored = this.files.get(cleaned);
    if (!stored) return null;
    let bytes = copyBytes(stored);
    const hook = this.faults.beforeRead;
    if (hook) {
      const replacement = hook(cleaned, bytes, this);
      if (replacement === null) return null;
      bytes = copyBytes(replacement);
    }
    return bytes;
  }

  async writeImmutable(
    path: string,
    bytes: Uint8Array,
  ): Promise<'created' | 'exists'> {
    const cleaned = cleanPath(path);
    const existing = this.files.get(cleaned) ?? this.pending.get(cleaned);
    if (existing) {
      if (bytesEqual(existing, bytes)) return 'exists';
      throw new ImmutableWriteError(cleaned);
    }
    const fault = this.faults.beforeWrite
      ? this.faults.beforeWrite(cleaned, copyBytes(bytes), this)
      : 'allow';
    if (fault === 'fail') throw new SimulatedIoError(cleaned);
    if (fault === 'crash-temp') {
      // Simulate a crash after writing a partial temp file: the committed path
      // never appears, and the temp file is ignored by the layer scanner.
      const partial = bytes.slice(0, Math.max(1, Math.floor(bytes.length / 2)));
      this.files.set(`${cleaned}.tmp`, copyBytes(partial));
      throw new SimulatedWriteCrashError(cleaned);
    }
    if (this.faults.holdWrites) {
      this.pending.set(cleaned, copyBytes(bytes));
    } else {
      this.files.set(cleaned, copyBytes(bytes));
    }
    return 'created';
  }

  async readBlob(workspaceId: string, hash: string): Promise<Uint8Array | null> {
    return readBlobFrom(this, workspaceId, hash);
  }

  async writeBlob(workspaceId: string, bytes: Uint8Array): Promise<BlobWriteResult> {
    return writeBlobTo(this, workspaceId, bytes);
  }

  /** Queue of delayed writes, when `holdWrites` is enabled. */
  pendingPaths(): string[] {
    return [...this.pending.keys()].sort();
  }

  /**
   * Commit delayed writes in deterministic order (`sorted`, `reverse` or a
   * caller-supplied ordering function). Simulates batched cloud delivery.
   */
  flushPending(
    order:
      | 'sorted'
      | 'reverse'
      | ((paths: readonly string[]) => readonly string[]) = 'sorted',
  ): string[] {
    let paths = [...this.pending.keys()].sort();
    if (order === 'reverse') paths = [...paths].reverse();
    else if (typeof order === 'function') paths = [...order(paths)];
    const delivered: string[] = [];
    for (const path of paths) {
      const bytes = this.pending.get(path);
      if (!bytes) continue;
      const existing = this.files.get(path);
      if (existing) {
        if (!bytesEqual(existing, bytes)) {
          // Delayed copy conflicts with a committed file; keep committed file.
          this.pending.delete(path);
          continue;
        }
      } else {
        this.files.set(path, bytes);
      }
      this.pending.delete(path);
      delivered.push(path);
    }
    return delivered;
  }

  /**
   * Seed raw bytes directly, bypassing immutability/faults. Tests use this to
   * simulate partial downloads, junk files, conflict copies or external cloud
   * delivery into the folder.
   */
  putRaw(path: string, bytes: Uint8Array | string): void {
    const cleaned = cleanPath(path);
    const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : copyBytes(bytes);
    this.files.set(cleaned, data);
  }

  putRawText(path: string, text: string): void {
    this.putRaw(path, new TextEncoder().encode(text));
  }

  /** Remove a raw file (simulates external deletion/cleanup in tests). */
  removeRaw(path: string): boolean {
    return this.files.delete(cleanPath(path));
  }

  /** Sorted list of every committed file path, for exchange/simulation tests. */
  allPaths(): string[] {
    return [...this.files.keys()].sort();
  }

  /** Copy every committed file from `source` into this directory. */
  copyFrom(source: InMemorySyncDirectory, prefix = ''): number {
    let copied = 0;
    for (const path of source.allPaths()) {
      if (prefix !== '' && !path.startsWith(prefix)) continue;
      const bytes = source.peekRaw(path);
      if (!bytes) continue;
      this.files.set(path, copyBytes(bytes));
      copied += 1;
    }
    return copied;
  }

  /** Synchronous raw inspection (returns a copy). */
  peekRaw(path: string): Uint8Array | undefined {
    const stored = this.files.get(cleanPath(path));
    return stored ? copyBytes(stored) : undefined;
  }
}
