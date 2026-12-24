import { describe, expect, it, vi } from 'vitest';
import {
  FileSystemSyncDirectory,
  ImmutableWriteError,
  foldSyncDirectory,
  opsDirPath,
  parseLayerFileName,
  ensureSyncWorkspace,
  InMemorySyncDirectory,
  manifestPath,
  parseManifest,
  querySyncPermission,
  requestSyncPermission,
  supportsSyncFolder,
  pickSyncFolder,
  readBlobFrom,
  writeBlobTo,
  type SyncDirectoryHandleLike,
  type SyncFileHandleLike,
  type SyncWritableStream,
} from '../../../lib/sync/index.ts';
import { makeDevice, WORKSPACE_ID } from './helpers.ts';

class FakeWritable implements SyncWritableStream {
  constructor(
    private readonly file: FakeFileHandle,
    private readonly failOnWrite = false,
  ) {}
  async write(data: Uint8Array | Blob | string): Promise<void> {
    if (this.failOnWrite) throw new Error('disk full');
    let bytes: Uint8Array;
    if (typeof data === 'string') bytes = new TextEncoder().encode(data);
    else if (ArrayBuffer.isView(data)) {
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    } else bytes = new Uint8Array(await data.arrayBuffer());
    this.file.bytes = bytes;
  }
  async close(): Promise<void> {}
  async abort(): Promise<void> {}
}

class FakeFileHandle implements SyncFileHandleLike {
  kind = 'file' as const;
  bytes: Uint8Array;
  onGetFile?: (() => void) | undefined;
  constructor(
    public name: string,
    public parent: FakeDirectoryHandle,
    bytes?: Uint8Array,
    private readonly allowMove = true,
    private readonly moveErrorName?: string,
  ) {
    this.bytes = bytes ?? new Uint8Array();
  }
  async getFile(): Promise<File> {
    this.onGetFile?.();
    const buffer = new ArrayBuffer(this.bytes.byteLength);
    new Uint8Array(buffer).set(this.bytes);
    return new File([buffer], this.name);
  }
  async createWritable(): Promise<SyncWritableStream> {
    return new FakeWritable(this);
  }
  async move(newName: string): Promise<void> {
    if (this.moveErrorName) {
      throw Object.assign(new Error('move rejected'), { name: this.moveErrorName });
    }
    if (!this.allowMove) throw new Error('move unsupported');
    if (this.parent.files.has(newName) || this.parent.dirs.has(newName)) {
      throw Object.assign(new Error('exists'), { name: 'InvalidModificationError' });
    }
    this.parent.files.delete(this.name);
    this.name = newName;
    this.parent.files.set(newName, this);
  }
}

class FakeDirectoryHandle implements SyncDirectoryHandleLike {
  kind = 'directory' as const;
  files = new Map<string, FakeFileHandle>();
  dirs = new Map<string, FakeDirectoryHandle>();
  permission: PermissionState = 'granted';
  allowMove = true;
  moveErrorName?: string | undefined;
  constructor(public name = 'tessera-sync-folder') {}
  async getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<SyncDirectoryHandleLike> {
    const existing = this.dirs.get(name);
    if (existing) return existing;
    if (!options?.create) {
      throw Object.assign(new Error(`missing ${name}`), { name: 'NotFoundError' });
    }
    const created = new FakeDirectoryHandle(name);
    created.permission = this.permission;
    created.allowMove = this.allowMove;
    created.moveErrorName = this.moveErrorName;
    this.dirs.set(name, created);
    return created;
  }
  async getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<SyncFileHandleLike> {
    const existing = this.files.get(name);
    if (existing) return existing;
    if (!options?.create) {
      throw Object.assign(new Error(`missing ${name}`), { name: 'NotFoundError' });
    }
    const file = new FakeFileHandle(
      name,
      this,
      undefined,
      this.allowMove,
      this.moveErrorName,
    );
    this.files.set(name, file);
    return file;
  }
  async removeEntry(name: string): Promise<void> {
    if (this.files.delete(name)) return;
    if (this.dirs.delete(name)) return;
    throw Object.assign(new Error(`missing ${name}`), { name: 'NotFoundError' });
  }
  async *entries(): AsyncIterable<[string, SyncDirectoryHandleLike | SyncFileHandleLike]> {
    for (const [name, dir] of this.dirs) yield [name, dir];
    for (const [name, file] of this.files) yield [name, file];
  }
  async queryPermission(): Promise<PermissionState> {
    return this.permission;
  }
  async requestPermission(): Promise<PermissionState> {
    this.permission = 'granted';
    return this.permission;
  }
  allPaths(prefix = ''): string[] {
    const paths: string[] = [];
    for (const [name, file] of this.files) {
      paths.push(prefix ? `${prefix}/${name}` : name);
      void file;
    }
    for (const [name, dir] of this.dirs) {
      paths.push(...dir.allPaths(prefix ? `${prefix}/${name}` : name));
    }
    return paths.sort();
  }
}

describe('FileSystemSyncDirectory adapter', () => {
  it('creates nested directories, reads/writes bytes and enforces create-only semantics', async () => {
    const root = new FakeDirectoryHandle();
    const adapter = new FileSystemSyncDirectory(root);
    expect(await adapter.list('tessera-sync/workspaces')).toEqual([]);
    expect(await adapter.read('missing/file.json')).toBeNull();

    const path = `${opsDirPath(WORKSPACE_ID)}/layer.json`;
    const bytes = new TextEncoder().encode('{"hello":"world"}');
    expect(await adapter.writeImmutable(path, bytes)).toBe('created');
    expect(Array.from(await adapter.read(path) ?? [])).toEqual(Array.from(bytes));
    expect(await adapter.writeImmutable(path, bytes)).toBe('exists');
    await expect(
      adapter.writeImmutable(path, new TextEncoder().encode('different')),
    ).rejects.toBeInstanceOf(ImmutableWriteError);
    expect(Array.from(await adapter.read(path) ?? [])).toEqual(Array.from(bytes));

    const names = await adapter.list(opsDirPath(WORKSPACE_ID));
    expect(names).toEqual(['layer.json']);
    // No committed temp files remain after a successful write.
    expect(root.allPaths().some((entry) => entry.includes('.tmp'))).toBe(false);

    await expect(adapter.read('../escape.json')).rejects.toThrow(/Invalid sync path/);
  });

  it('writes through temp files and supports the no-move fallback', async () => {
    const root = new FakeDirectoryHandle();
    root.allowMove = false;
    const adapter = new FileSystemSyncDirectory(root);
    const path = `${opsDirPath(WORKSPACE_ID)}/fallback.json`;
    const bytes = new TextEncoder().encode('{"ok":true}');
    expect(await adapter.writeImmutable(path, bytes)).toBe('created');
    expect(Array.from(await adapter.read(path) ?? [])).toEqual(Array.from(bytes));
    expect(root.allPaths().some((entry) => entry.includes('.tmp'))).toBe(false);
  });

  it('falls back to direct writes when move() rejects with NotAllowedError', async () => {
    const root = new FakeDirectoryHandle();
    root.moveErrorName = 'NotAllowedError';
    const adapter = new FileSystemSyncDirectory(root);
    const path = `${opsDirPath(WORKSPACE_ID)}/move-denied.json`;
    const bytes = new TextEncoder().encode('{"ok":true}');
    expect(await adapter.writeImmutable(path, bytes)).toBe('created');
    expect(Array.from(await adapter.read(path) ?? [])).toEqual(Array.from(bytes));
    expect(await adapter.writeImmutable(path, bytes)).toBe('exists');
    expect(root.allPaths().some((entry) => entry.includes('.tmp'))).toBe(false);
  });

  it('dedupes content-addressed blobs and folds only valid layer files', async () => {
    const root = new FakeDirectoryHandle();
    const adapter = new FileSystemSyncDirectory(root);
    const deck = new Uint8Array([10, 20, 30, 40]);
    const first = await writeBlobTo(adapter, WORKSPACE_ID, deck);
    const second = await adapter.writeBlob(WORKSPACE_ID, deck);
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    expect(second.hash).toBe(first.hash);
    expect(Array.from(await readBlobFrom(adapter, WORKSPACE_ID, first.hash) ?? [])).toEqual(Array.from(deck));

    const device = makeDevice('device-a', { now: 1000 });
    const layer = device.emit('library.create', { libraryId: 'lib-1', name: 'Synced' });
    const { writeLayer, serializeLayer, makeLayerFileName } = await import(
      '../../../lib/sync/index.ts'
    );
    await writeLayer(adapter, layer);
    const fileName = makeLayerFileName({
      hlc: layer.hlc,
      deviceId: layer.deviceId,
      seq: layer.seq,
    });
    expect(parseLayerFileName(fileName)).toBeDefined();
    const ops = opsDirPath(WORKSPACE_ID);
    await adapter.writeImmutable(`${ops}/.hidden.tmp`, new TextEncoder().encode('x'));
    await adapter.writeImmutable(
      `${ops}/layer (conflict copy).json`,
      new TextEncoder().encode('{}'),
    );
    const result = await foldSyncDirectory(adapter, WORKSPACE_ID);
    expect(result.collection.libraries.map((library) => library.name)).toEqual(['Synced']);
    expect(result.diagnostics.ignoredFiles.length).toBeGreaterThanOrEqual(2);
    void serializeLayer;
  });

  it('handles cloud placeholder/read failures gracefully through foldSyncDirectory', async () => {
    const root = new FakeDirectoryHandle();
    const adapter = new FileSystemSyncDirectory(root);
    const device = makeDevice('device-a', { now: 2000 });
    const layer = device.emit('library.create', { libraryId: 'lib-1', name: 'Later' });
    const { writeLayer, serializeLayer, makeLayerFileName } = await import(
      '../../../lib/sync/index.ts'
    );
    await writeLayer(adapter, layer);
    const dir = await root.getDirectoryHandle('tessera-sync')
      .then((d) => d.getDirectoryHandle('workspaces'))
      .then((d) => d.getDirectoryHandle(WORKSPACE_ID))
      .then((d) => d.getDirectoryHandle('ops'));
    const opsDir = dir as unknown as FakeDirectoryHandle;
    const placeholderName = makeLayerFileName({
      hlc: { ...layer.hlc, wall: 3000 },
      deviceId: 'device-cloud',
      seq: 1,
    });
    const placeholder = new FakeFileHandle(placeholderName, opsDir);
    placeholder.onGetFile = () => {
      throw Object.assign(new Error('cloud placeholder unavailable'), { name: 'NotReadableError' });
    };
    opsDir.files.set(placeholderName, placeholder);
    await expect(adapter.read(`${opsDirPath(WORKSPACE_ID)}/${placeholderName}`)).rejects.toThrow(
      /placeholder/,
    );
    const result = await foldSyncDirectory(adapter, WORKSPACE_ID);
    expect(result.collection.libraries.map((library) => library.name)).toEqual(['Later']);
    expect(
      result.diagnostics.ignoredFiles.some((entry) => entry.name === placeholderName),
    ).toBe(true);

    // Once the cloud file finishes downloading, the next scan picks it up.
    placeholder.onGetFile = undefined;
    const complete = { ...layer, deviceId: 'device-cloud', hlc: { ...layer.hlc, wall: 3000 } };
    placeholder.bytes = new TextEncoder().encode(serializeLayer(complete));
    const next = await foldSyncDirectory(adapter, WORKSPACE_ID);
    expect(next.collection.libraries.map((library) => library.name)).toContain('Later');
  });


  it('reuses an existing workspace manifest and creates a deterministic one on an empty folder', async () => {
    const directory = new InMemorySyncDirectory();
    const created = await ensureSyncWorkspace(directory, { folderName: 'Shared Sync' });
    expect(created.created).toBe(true);
    expect(created.workspaceId).toMatch(/^ws-shared-sync-[0-9a-f]{8}$/);
    const bytes = await directory.read(manifestPath(created.workspaceId));
    expect(bytes).not.toBeNull();
    const parsed = parseManifest(bytes!);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.workspaceId).toBe(created.workspaceId);

    const second = await ensureSyncWorkspace(directory, { folderName: 'Different Name' });
    expect(second).toEqual({ workspaceId: created.workspaceId, created: false });

    // The manifest is immutable and parseable by the strict layout.
    expect(directory.allPaths()).toEqual([manifestPath(created.workspaceId)]);
  });

  it('returns null from read for missing files and never overwrites existing bytes', async () => {
    const root = new FakeDirectoryHandle();
    const adapter = new FileSystemSyncDirectory(root);
    const path = `${opsDirPath(WORKSPACE_ID)}/layer.json`;
    expect(await adapter.read(path)).toBeNull();
    await adapter.writeImmutable(path, new TextEncoder().encode('a'));
    expect(Array.from((await adapter.read(path))!)).toEqual([97]);
    await expect(adapter.writeImmutable(path, new TextEncoder().encode('b'))).rejects.toBeInstanceOf(
      ImmutableWriteError,
    );
  });

  it('reports permission state and picker support through browser helpers', async () => {
    const root = new FakeDirectoryHandle();
    root.permission = 'prompt';
    expect(await querySyncPermission(root)).toBe('prompt');
    expect(await requestSyncPermission(root)).toBe('granted');
    expect(await querySyncPermission(root)).toBe('granted');

    const pickerWindow = window as unknown as { showDirectoryPicker?: unknown };
    const previous = pickerWindow.showDirectoryPicker;
    try {
      (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn(
        async () => root,
      );
      expect(supportsSyncFolder()).toBe(true);
      expect(await pickSyncFolder()).toBe(root);
      (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn(
        async () => {
          throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
        },
      );
      expect(await pickSyncFolder()).toBeNull();
      (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker = undefined;
      expect(supportsSyncFolder()).toBe(false);
    } finally {
      pickerWindow.showDirectoryPicker = previous;
    }
  });
});
