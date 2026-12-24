import {
  blobFileName,
  blobPath,
  canonicalJson,
  foldLayerDocuments,
  foldSyncDirectory,
  hashSyncState,
  ImmutableWriteError,
  InMemorySyncDirectory,
  makeLayerFileName,
  opsDirPath,
  readBlobFrom,
  serializeLayer,
  sha256Bytes,
  sha256Text,
  SimulatedIoError,
  SimulatedWriteCrashError,
  writeBlobTo,
  writeLayer,
  writeSnapshot,
  createSnapshotFile,
  type SyncLayer,
} from '../../../lib/sync/index.ts';
import { makeDevice, WORKSPACE_ID } from './helpers.ts';

function layerPair(): { first: SyncLayer; second: SyncLayer } {
  const device = makeDevice('device-a', { now: 1_000 });
  const first = device.emit('library.create', {
    libraryId: 'lib-1',
    name: 'Library',
  });
  device.setNow(2_000);
  const second = device.emit('tag.create', {
    libraryId: 'lib-1',
    tagId: 'planning',
    title: 'Planning',
  });
  return { first, second };
}

describe('Immutable directory layout and blobs', () => {
  it('enforces create-only writes and never overwrites a layer file', async () => {
    const directory = new InMemorySyncDirectory();
    const device = makeDevice('device-a', { now: 1_000 });
    const layer = device.emit('library.create', {
      libraryId: 'lib-1',
      name: 'Library',
    });
    const first = await writeLayer(directory, layer);
    expect(first.outcome).toBe('created');
    expect(first.path).toMatch(
      /^tessera-sync\/workspaces\/ws-test\/ops\/\d{15}-[0-9a-f]{8}-device-a-\d{8}\.json$/,
    );
    expect(await directory.read(first.path)).not.toBeNull();
    const original = directory.peekRaw(first.path);

    const again = await writeLayer(directory, layer);
    expect(again.outcome).toBe('exists');
    expect(await directory.read(first.path)).toEqual(original);

    const changed = serializeLayer({
      ...layer,
      ops: [
        {
          ...layer.ops[0]!,
          payload: { libraryId: 'lib-1', name: 'Changed' },
        },
      ],
    });
    await expect(
      directory.writeImmutable(first.path, new TextEncoder().encode(changed)),
    ).rejects.toBeInstanceOf(ImmutableWriteError);
    expect(directory.peekRaw(first.path)).toEqual(original);
  });

  it('stores blobs content-addressed by SHA-256 and dedupes repeated bytes', async () => {
    const directory = new InMemorySyncDirectory();
    const bytes = new TextEncoder().encode('deck bytes');
    expect(sha256Bytes(bytes)).toBe(sha256Text('deck bytes'));
    expect(sha256Text('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );

    const first = await directory.writeBlob(WORKSPACE_ID, bytes);
    expect(first.hash).toBe(sha256Bytes(bytes));
    expect(first.deduped).toBe(false);
    expect(first.fileName).toBe(`${first.hash}.pptx`);
    expect(first.path).toBe(
      `tessera-sync/workspaces/${WORKSPACE_ID}/blobs/${first.hash}.pptx`,
    );
    expect(first.path).toBe(blobPath(WORKSPACE_ID, first.hash));

    const second = await directory.writeBlob(WORKSPACE_ID, bytes);
    expect(second.deduped).toBe(true);
    expect(second.path).toBe(first.path);
    expect(Array.from((await directory.readBlob(WORKSPACE_ID, first.hash)) ?? [])).toEqual(
      Array.from(bytes),
    );
    expect(
      Array.from((await readBlobFrom(directory, WORKSPACE_ID, first.hash)) ?? []),
    ).toEqual(Array.from(bytes));

    const otherBytes = new TextEncoder().encode('other deck');
    const other = await writeBlobTo(directory, WORKSPACE_ID, otherBytes);
    expect(other.hash).not.toBe(first.hash);
    expect(other.deduped).toBe(false);
    expect(directory.allPaths().filter((path) => path.includes('/blobs/'))).toHaveLength(2);
    expect(blobFileName(first.hash)).toBe(`${first.hash}.pptx`);
    expect(() => blobFileName('not-a-hash')).toThrow();
  });

  it('writes snapshots create-only alongside ops', async () => {
    const directory = new InMemorySyncDirectory();
    const { first } = layerPair();
    await writeLayer(directory, first);
    const state = foldLayerDocuments([first]).state;
    const emitter = makeDevice('snap-device', { now: 5_000, startSeq: 50 });
    const file = createSnapshotFile({ emitter: emitter.emitter, state });
    const written = await writeSnapshot(directory, {
      workspaceId: WORKSPACE_ID,
      fileName: file.fileName,
      path: file.path,
      bytes: file.bytes,
    });
    expect(written.outcome).toBe('created');
    expect(await directory.read(file.path)).not.toBeNull();
    const fold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(fold.hash).toBe(foldLayerDocuments([first]).hash);
    expect(fold.diagnostics.snapshotsApplied).toBe(1);
  });
});

describe('Fault injection and convergence', () => {
  it('ignores partial/truncated/zero-byte files and converges once complete', async () => {
    const { first, second } = layerPair();
    const reference = foldLayerDocuments([first, second]);
    const directory = new InMemorySyncDirectory();
    await writeLayer(directory, first);
    const secondName = makeLayerFileName({
      hlc: second.hlc,
      deviceId: second.deviceId,
      seq: second.seq,
    });
    const secondPath = `${opsDirPath(WORKSPACE_ID)}/${secondName}`;
    const secondText = serializeLayer(second);

    directory.putRawText(secondPath, secondText.slice(0, secondText.length / 2));
    const partial = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(partial.collection.libraries[0]!.tags).toEqual([]);
    expect(partial.diagnostics.rejectedFiles[0]?.reason).toBe('invalid-json');

    directory.putRawText(secondPath, '');
    const zero = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(zero.diagnostics.rejectedFiles[0]?.reason).toBe('empty-file');

    // Simulate a transient read of truncated bytes, then a clean retry.
    directory.putRawText(secondPath, secondText);
    const cleanFaults = {
      beforeRead: (path: string, bytes: Uint8Array) =>
        path === secondPath ? bytes.slice(0, 8) : bytes,
    };
    directory.setFaults(cleanFaults);
    const transient = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(transient.collection.libraries[0]!.tags).toEqual([]);
    expect(transient.diagnostics.rejectedFiles).toHaveLength(1);
    directory.clearFaults();
    const complete = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(complete.hash).toBe(reference.hash);
    expect(canonicalJson(complete.collection)).toBe(
      canonicalJson(reference.collection),
    );
  });

  it('retries after a transient I/O write failure', async () => {
    const directory = new InMemorySyncDirectory({
      beforeWrite: () => 'fail',
    });
    const device = makeDevice('device-a', { now: 1_000 });
    const layer = device.emit('library.create', {
      libraryId: 'lib-1',
      name: 'Library',
    });
    await expect(writeLayer(directory, layer)).rejects.toBeInstanceOf(
      SimulatedIoError,
    );
    expect(await directory.read(opsDirPath(WORKSPACE_ID) + '/missing')).toBeNull();
    directory.clearFaults();
    const written = await writeLayer(directory, layer);
    expect(written.outcome).toBe('created');
    const fold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(fold.collection.libraries[0]!.name).toBe('Library');
  });

  it('ignores temp/lock/partial/conflict-copy files and retains them untouched', async () => {
    const { first } = layerPair();
    const directory = new InMemorySyncDirectory();
    const written = await writeLayer(directory, first);
    const opsDir = opsDirPath(WORKSPACE_ID);
    const base = written.fileName.replace('.json', '');
    const junk: Record<string, string> = {
      '.DS_Store': 'junk',
      '~$deck.pptx': 'junk',
      [`${base} (conflict copy).json`]: serializeLayer(first),
      [`${base} (1).json`]: serializeLayer(first),
      [`${base}.tmp`]: '{"partial":',
      [`${base}.lock`]: 'lock',
      [`${base}.partial`]: '{"partial":',
      'notes.txt': 'not a layer',
    };
    for (const [name, content] of Object.entries(junk)) {
      directory.putRawText(`${opsDir}/${name}`, content);
    }
    const fold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(fold.collection.libraries[0]!.name).toBe('Library');
    expect(fold.diagnostics.filesScanned).toBe(1);
    expect(fold.diagnostics.rejectedFiles).toEqual([]);
    const ignoredNames = fold.diagnostics.ignoredFiles.map((entry) => entry.name);
    for (const name of Object.keys(junk)) {
      expect(ignoredNames).toContain(name);
      expect(directory.peekRaw(`${opsDir}/${name}`)).toBeDefined();
    }
  });

  it('dedupes a duplicate layer file containing the same op id', async () => {
    const { first } = layerPair();
    const directory = new InMemorySyncDirectory();
    const written = await writeLayer(directory, first);
    const duplicateName = makeLayerFileName({
      hlc: first.hlc,
      deviceId: first.deviceId,
      seq: first.seq + 10,
    });
    directory.putRawText(
      `${opsDirPath(WORKSPACE_ID)}/${duplicateName}`,
      serializeLayer(first),
    );
    const single = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(single.diagnostics.duplicateOps).toBe(1);
    expect(single.collection.libraries[0]!.name).toBe('Library');
    const duplicateFold = foldLayerDocuments([first]);
    expect(single.hash).toBe(duplicateFold.hash);
    expect(single.collectionHash).toBe(duplicateFold.collectionHash);
    expect(directory.peekRaw(written.path)).toBeDefined();
  });

  it('converges after delayed/reordered/batched cloud delivery while clients keep writing', async () => {
    const deviceA = makeDevice('device-a', { now: 1_000 });
    const deviceB = makeDevice('device-b', { now: 1_000 });
    const layers: SyncLayer[] = [
      deviceA.emit('library.create', { libraryId: 'lib-1', name: 'Library' }),
      deviceA.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
      }),
      deviceA.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:00Z', title: 'One', body: [] },
          },
        ],
      }),
      deviceB.emit('slide.tag.add', {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        source: 'manual',
      }),
      deviceB.emit('slide.version.append', {
        libraryId: 'lib-1',
        slideId: 's1',
        version: { updatedAt: '2026-01-02T00:00:00Z', title: 'Two', body: [] },
      }),
    ];
    const reference = foldLayerDocuments(layers);

    const cloud = new InMemorySyncDirectory({ holdWrites: true });
    for (const layer of layers.slice(0, 2)) await writeLayer(cloud, layer);
    expect(await cloud.list(opsDirPath(WORKSPACE_ID))).toEqual([]);
    expect(cloud.pendingPaths()).toHaveLength(2);

    // Clients keep writing while delivery is delayed; one batch is delivered
    // before the next write arrives, the rest in reverse/reordered order.
    cloud.flushPending('reverse');
    for (const layer of layers.slice(2)) await writeLayer(cloud, layer);
    const pending = cloud.pendingPaths();
    expect(pending).toHaveLength(3);
    const delivered = cloud.flushPending((paths) => {
      const [first, ...rest] = [...paths].reverse();
      return first ? [...rest, first] : paths;
    });
    expect(delivered).toHaveLength(3);
    expect(cloud.pendingPaths()).toEqual([]);

    const fold = await foldSyncDirectory(cloud, WORKSPACE_ID);
    expect(fold.hash).toBe(reference.hash);
    expect(canonicalJson(fold.collection)).toBe(
      canonicalJson(reference.collection),
    );
  });

  it('handles a directory mutating mid-scan without crashing and converges next scan', async () => {
    const device = makeDevice('device-a', { now: 1_000 });
    const layers: SyncLayer[] = [
      device.emit('library.create', { libraryId: 'lib-1', name: 'Library' }),
      device.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
      }),
    ];
    device.setNow(2_000);
    layers.push(
      device.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'risk',
        title: 'Risk',
      }),
    );
    const reference = foldLayerDocuments(layers);
    const directory = new InMemorySyncDirectory();
    const written: string[] = [];
    for (const layer of layers) written.push((await writeLayer(directory, layer)).path);
    const opsDir = opsDirPath(WORKSPACE_ID);
    const vanished = `${opsDir}/${makeLayerFileName({
      hlc: { wall: 2, counter: 0, deviceId: 'device-z' },
      deviceId: 'device-z',
      seq: 1,
    })}`;
    const saved = directory.peekRaw(written[1]!);
    let mutated = false;
    directory.setFaults({
      beforeList: (dirPath, entries, dir) => {
        if (!mutated && dirPath === opsDir) {
          mutated = true;
          dir.removeRaw(written[1]!);
          return [...entries, vanished];
        }
        return entries;
      },
    });
    const first = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(first.collection.libraries[0]!.tags.map((tag) => tag.id)).toEqual([
      'risk',
    ]);
    expect(
      first.diagnostics.ignoredFiles.some((entry) => entry.path.endsWith(vanished.split('/').pop()!)),
    ).toBe(true);

    directory.clearFaults();
    if (saved) directory.putRaw(written[1]!, saved);
    const second = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(second.hash).toBe(reference.hash);
  });

  it('never treats a crashed temp write as committed and succeeds on retry', async () => {
    const directory = new InMemorySyncDirectory({
      beforeWrite: () => 'crash-temp',
    });
    const device = makeDevice('device-a', { now: 1_000 });
    const layer = device.emit('library.create', {
      libraryId: 'lib-1',
      name: 'Library',
    });
    const fileName = makeLayerFileName({
      hlc: layer.hlc,
      deviceId: layer.deviceId,
      seq: layer.seq,
    });
    const target = `${opsDirPath(WORKSPACE_ID)}/${fileName}`;
    await expect(writeLayer(directory, layer)).rejects.toBeInstanceOf(
      SimulatedWriteCrashError,
    );
    expect(await directory.read(target)).toBeNull();
    expect(directory.peekRaw(`${target}.tmp`)).toBeDefined();

    const afterCrash = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(afterCrash.collection.libraries).toEqual([]);
    expect(afterCrash.diagnostics.ignoredFiles).toHaveLength(1);
    expect(afterCrash.diagnostics.ignoredFiles[0]?.reason).toBe('junk-name');

    directory.clearFaults();
    const retry = await writeLayer(directory, layer);
    expect(retry.outcome).toBe('created');
    const fold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(fold.collection.libraries[0]!.name).toBe('Library');
    expect(fold.diagnostics.ignoredFiles).toHaveLength(1);
    expect(fold.hash).toBe(foldLayerDocuments([layer]).hash);
    expect(hashSyncState(fold.state)).toBe(foldLayerDocuments([layer]).hash);
  });
});
