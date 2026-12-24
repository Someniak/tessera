import { canonicalJson } from '../../../lib/sync/canonical.ts';
import {
  buildManifest,
  createSnapshotFile,
  foldLayerDocuments,
  foldOps,
  foldSyncDirectory,
  hashCollection,
  hashSyncState,
  InMemorySyncDirectory,
  makeLayerFileName,
  opsDirPath,
  parseLayer,
  parseManifest,
  projectCollection,
  serializeLayer,
  serializeManifest,
  snapshotPath,
  snapshotsDirPath,
  writeLayer,
  writeManifest,
  writeSnapshot,
  type SyncLayer,
  type SyncOp,
  type SyncSnapshotDocument,
} from '../../../lib/sync/index.ts';
import { applyOpInPlace } from '../../../lib/sync/apply.ts';
import { emptySyncState } from '../../../lib/sync/state.ts';
import { createRng, makeDevice, shuffle, WORKSPACE_ID } from './helpers.ts';

function mixedLayers(): SyncLayer[] {
  const base = makeDevice('base', { now: 1_000 });
  const layers: SyncLayer[] = [
    base.emit('library.create', { libraryId: 'lib-1', name: 'Library' }),
    base.emit('tag.create', {
      libraryId: 'lib-1',
      tagId: 'planning',
      title: 'Planning',
    }),
    base.emit('tag.create', { libraryId: 'lib-1', tagId: 'risk', title: 'Risk' }),
    base.emit('slides.import', {
      libraryId: 'lib-1',
      slides: [
        {
          id: 's1',
          visual: 'text',
          version: {
            updatedAt: '2026-01-01T00:00:00.000Z',
            title: 'One',
            body: ['alpha'],
          },
        },
        {
          id: 's2',
          visual: 'chart',
          version: {
            updatedAt: '2026-01-01T00:00:01.000Z',
            title: 'Two',
            body: ['beta'],
          },
        },
      ],
    }),
  ];
  const a = makeDevice('device-a', { now: 2_000 });
  const b = makeDevice('device-b', { now: 2_000 });
  layers.push(
    a.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    }),
    b.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'risk',
      source: 'auto',
      signal: 'topic',
      score: 0.7,
    }),
    a.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: {
        updatedAt: '2026-01-02T00:00:00.000Z',
        title: 'One edited',
        body: ['alpha', 'more'],
      },
    }),
    b.emit('slide.tag.suggestion.add', {
      libraryId: 'lib-1',
      slideId: 's2',
      tagId: 'risk',
      signal: 'topic',
      score: 0.5,
    }),
    a.emit('slide.classification.override', {
      libraryId: 'lib-1',
      slideId: 's1',
      role: 'content',
    }),
    b.emit('duplicate.exclude.add', {
      libraryId: 'lib-1',
      a: 's1',
      b: 's2',
    }),
    a.emit('library.rename', { libraryId: 'lib-1', name: 'Renamed' }),
  );
  return layers;
}

describe('Deterministic fold and convergence', () => {
  it('produces identical state/hash under every random permutation, interleaving and duplication', () => {
    const layers = mixedLayers();
    const reference = foldLayerDocuments(layers);
    const rng = createRng(42);

    for (let i = 0; i < 24; i += 1) {
      const shuffled = shuffle(layers, rng);
      const delivered = shuffle(
        [...shuffled, ...layers.filter(() => rng() < 0.35)],
        rng,
      );
      const result = foldLayerDocuments(delivered);
      expect(result.hash).toBe(reference.hash);
      expect(result.collectionHash).toBe(reference.collectionHash);
      expect(canonicalJson(result.collection)).toBe(
        canonicalJson(reference.collection),
      );
    }
  });

  it('applies operations order-independently at the op level too', () => {
    const layers = mixedLayers();
    const reference = foldLayerDocuments(layers);
    const ops = layers.flatMap((layer) => layer.ops);
    const rng = createRng(7);
    for (let i = 0; i < 20; i += 1) {
      const state = emptySyncState();
      const ordered = shuffle([...ops, ...ops.filter(() => rng() < 0.2)], rng);
      for (const op of ordered) applyOpInPlace(state, op);
      const collection = projectCollection(state);
      expect(hashSyncState(state)).toBe(reference.hash);
      expect(hashCollection(collection)).toBe(reference.collectionHash);
      expect(canonicalJson(collection)).toBe(canonicalJson(reference.collection));
    }
  });

  it('converges split-brain partitions when layers are exchanged in different orders', async () => {
    const layers = mixedLayers();
    const half = Math.floor(layers.length / 2);
    const clientA = new InMemorySyncDirectory();
    const clientB = new InMemorySyncDirectory();
    for (const layer of layers.slice(0, half)) await writeLayer(clientA, layer);
    for (const layer of layers.slice(half)) await writeLayer(clientB, layer);

    const localA = await foldSyncDirectory(clientA, WORKSPACE_ID);
    const localB = await foldSyncDirectory(clientB, WORKSPACE_ID);
    expect(localA.hash).not.toBe(localB.hash);

    const sharedForward = new InMemorySyncDirectory();
    sharedForward.copyFrom(clientA);
    sharedForward.copyFrom(clientB);
    const sharedReverse = new InMemorySyncDirectory();
    sharedReverse.copyFrom(clientB);
    sharedReverse.copyFrom(clientA);

    const forward = await foldSyncDirectory(sharedForward, WORKSPACE_ID);
    const reverse = await foldSyncDirectory(sharedReverse, WORKSPACE_ID);
    const reference = foldLayerDocuments(layers);
    expect(forward.hash).toBe(reference.hash);
    expect(reverse.hash).toBe(reference.hash);
    expect(canonicalJson(forward.collection)).toBe(
      canonicalJson(reverse.collection),
    );
  });

  it('replays layers idempotently and dedupes duplicate/conflicting op ids deterministically', async () => {
    const layers = mixedLayers();
    const reference = foldLayerDocuments(layers);
    const replayed = foldLayerDocuments([...layers, ...layers, ...layers]);
    expect(replayed.hash).toBe(reference.hash);
    expect(replayed.diagnostics.duplicateOps).toBe(
      layers.reduce((sum, layer) => sum + layer.ops.length, 0) * 2,
    );

    const directory = new InMemorySyncDirectory();
    for (const layer of layers) await writeLayer(directory, layer);
    const firstLayer = layers[0]!;
    const duplicateName = makeLayerFileName({
      hlc: firstLayer.hlc,
      deviceId: firstLayer.deviceId,
      seq: firstLayer.seq + 500,
    });
    directory.putRawText(
      `${opsDirPath(WORKSPACE_ID)}/${duplicateName}`,
      serializeLayer(firstLayer),
    );

    const conflictOp: SyncOp = {
      ...firstLayer.ops[0]!,
      payload: { libraryId: 'lib-1', name: 'Conflicting library name' },
    };
    const conflictLayer: SyncLayer = {
      ...firstLayer,
      ops: [conflictOp],
    };
    const conflictName = makeLayerFileName({
      hlc: firstLayer.hlc,
      deviceId: firstLayer.deviceId,
      seq: firstLayer.seq + 501,
    });
    directory.putRawText(
      `${opsDirPath(WORKSPACE_ID)}/${conflictName}`,
      serializeLayer(conflictLayer),
    );

    const forward = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(forward.diagnostics.duplicateOps).toBe(2);
    expect(forward.diagnostics.conflictingOpIds).toEqual([
      firstLayer.ops[0]!.id,
    ]);

    directory.setFaults({
      beforeList: (_dir, entries) => [...entries].reverse(),
    });
    const reverse = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(reverse.hash).toBe(forward.hash);
    expect(canonicalJson(reverse.collection)).toBe(
      canonicalJson(forward.collection),
    );

    // Idempotent foldOps with an initial state does not mutate that state.
    const initialSnapshot = foldLayerDocuments(layers.slice(0, 4));
    const initialHash = initialSnapshot.hash;
    const continued = foldOps(layers.slice(4).flatMap((l) => l.ops), {
      initial: initialSnapshot.state,
    });
    expect(continued.hash).toBe(reference.hash);
    expect(hashSyncState(initialSnapshot.state)).toBe(initialHash);
  });

  it('ignores unknown future op kinds without crashing while preserving known state', async () => {
    const baseDevice = makeDevice('device-a', { now: 1_000 });
    const knownLayer = baseDevice.emit('library.create', {
      libraryId: 'lib-1',
      name: 'Known',
    });
    const futureOp: SyncOp = {
      format: 'tessera-sync-op',
      version: 1,
      id: 'future:00000001',
      seq: 1,
      hlc: { wall: 2_000, counter: 0, deviceId: 'future-device' },
      kind: 'future.op-kind',
      payload: { anything: true },
    };
    const futureLayer: SyncLayer = {
      format: 'tessera-sync-layer',
      version: 1,
      workspaceId: WORKSPACE_ID,
      deviceId: 'future-device',
      seq: 1,
      hlc: futureOp.hlc,
      ops: [futureOp],
    };
    expect(parseLayer(serializeLayer(futureLayer)).ok).toBe(true);

    const directory = new InMemorySyncDirectory();
    await writeLayer(directory, knownLayer);
    await writeLayer(directory, futureLayer);
    const result = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(result.collection.libraries.map((lib) => lib.name)).toEqual(['Known']);
    expect(result.diagnostics.unknownOpKinds).toEqual(['future.op-kind']);
    expect(result.diagnostics.rejectedFiles).toEqual([]);
  });

  it('defers unsupported-version files, rejects truncated files, and converges once complete', async () => {
    const baseDevice = makeDevice('device-a', { now: 1_000 });
    const first = baseDevice.emit('library.create', {
      libraryId: 'lib-1',
      name: 'Library',
    });
    baseDevice.setNow(2_000);
    const second = baseDevice.emit('tag.create', {
      libraryId: 'lib-1',
      tagId: 'planning',
      title: 'Planning',
    });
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

    // Future version file must be ignored/deferred, not crash and not modified.
    const futureLayer: SyncLayer = {
      ...second,
      version: 1,
      ops: [],
    };
    const futureText = canonicalJson({
      ...futureLayer,
      version: 2,
    });
    const futureName = makeLayerFileName({
      hlc: second.hlc,
      deviceId: second.deviceId,
      seq: second.seq + 100,
    });
    const futurePath = `${opsDirPath(WORKSPACE_ID)}/${futureName}`;
    directory.putRawText(futurePath, futureText);

    // Truncated JSON and a zero-byte file at valid names.
    directory.putRawText(secondPath, secondText.slice(0, 20));
    const zeroName = makeLayerFileName({
      hlc: second.hlc,
      deviceId: second.deviceId,
      seq: second.seq + 101,
    });
    const zeroPath = `${opsDirPath(WORKSPACE_ID)}/${zeroName}`;
    directory.putRawText(zeroPath, '');

    const partial = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(partial.collection.libraries[0]!.name).toBe('Library');
    expect(partial.collection.libraries[0]!.tags).toEqual([]);
    expect(partial.diagnostics.rejectedFiles.map((r) => [r.kind, r.reason])).toEqual(
      expect.arrayContaining([
        ['unsupported', 'layer-version'],
        ['invalid', 'invalid-json'],
        ['invalid', 'empty-file'],
      ]),
    );
    expect(directory.peekRaw(futurePath)).toBeDefined();

    // Once the truncated file is completed, the fold converges to the reference.
    directory.putRawText(secondPath, secondText);
    // Zero-byte and future files are still ignored; remove the zero file or keep
    // it — it remains rejected without affecting the result.
    const complete = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(complete.hash).toBe(reference.hash);
    expect(canonicalJson(complete.collection)).toBe(
      canonicalJson(reference.collection),
    );
  });

  it('folds a snapshot base with late pre-compaction ops and offline rejoin', async () => {
    const base = makeDevice('base', { now: 1_000 });
    const pre = [
      base.emit('library.create', { libraryId: 'lib-1', name: 'Library' }),
      base.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
      }),
      base.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: {
              updatedAt: '2026-01-01T00:00:00Z',
              title: 'Base',
              body: ['a'],
            },
            tagIds: ['planning'],
          },
        ],
      }),
    ];
    const online = makeDevice('online', { now: 2_000 });
    const post = [
      online.emit('slide.tag.add', {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'risk',
        source: 'manual',
      }),
    ];
    const offline = makeDevice('offline', { now: 1_500 });
    const offlineLayers = [
      offline.emit('slide.version.append', {
        libraryId: 'lib-1',
        slideId: 's1',
        version: {
          updatedAt: '2026-01-03T00:00:00Z',
          title: 'Offline edit',
          body: ['offline'],
        },
      }),
      offline.emit('duplicate.exclude.add', {
        libraryId: 'lib-1',
        a: 's1',
        b: 's1',
      }),
    ];
    const allLayers = [...pre, ...post, ...offlineLayers];
    const reference = foldLayerDocuments(allLayers);

    const preState = foldLayerDocuments(pre).state;
    const snapshotEmitter = makeDevice('snapshot-device', {
      now: 3_000,
      startSeq: 100,
    });
    const snapshotFile = createSnapshotFile({
      emitter: snapshotEmitter.emitter,
      state: preState,
    });
    const snapshotDocument = snapshotFile.document;
    const snapshotText = snapshotFile.bytes;

    const directory = new InMemorySyncDirectory();
    await writeSnapshot(directory, {
      workspaceId: WORKSPACE_ID,
      fileName: snapshotFile.fileName,
      path: snapshotFile.path,
      bytes: snapshotText,
    });
    await writeLayer(directory, post[0]!);

    // Snapshot built from pre-ops + post ops = all online state.
    const onlineFold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(onlineFold.hash).toBe(foldLayerDocuments([...pre, ...post]).hash);

    // Late-arriving pre-compaction ops replay idempotently over the snapshot.
    for (const layer of pre) await writeLayer(directory, layer);
    const lateFold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(lateFold.hash).toBe(foldLayerDocuments([...pre, ...post]).hash);

    // Offline client rejoins with its old/local layers after compaction.
    for (const layer of offlineLayers) await writeLayer(directory, layer);
    const rejoinFold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(rejoinFold.hash).toBe(reference.hash);
    expect(canonicalJson(rejoinFold.collection)).toBe(
      canonicalJson(reference.collection),
    );

    // Fold documents accept snapshot documents directly; multiple snapshots
    // join together via set union/register max.
    const snapshotA = {
      ...snapshotDocument,
      workspaceId: WORKSPACE_ID,
    };
    const direct = foldLayerDocuments([], [snapshotA]);
    expect(direct.hash).toBe(foldLayerDocuments(pre).hash);

    const duplicateSnapshot: SyncSnapshotDocument = {
      ...snapshotDocument,
      workspaceId: WORKSPACE_ID,
    };
    const joined = foldLayerDocuments([], [snapshotA, duplicateSnapshot]);
    expect(joined.hash).toBe(direct.hash);

    // Several compacted snapshots from disjoint subsets join by CRDT union.
    const snapOneEmitter = makeDevice('snap-one', {
      now: 4_000,
      startSeq: 200,
    });
    const snapTwoEmitter = makeDevice('snap-two', {
      now: 4_100,
      startSeq: 200,
    });
    const splitStateA = foldLayerDocuments(pre.slice(0, 2)).state;
    const splitStateB = foldLayerDocuments(pre.slice(2)).state;
    const splitSnapA = createSnapshotFile({
      emitter: snapOneEmitter.emitter,
      state: splitStateA,
    }).document;
    const splitSnapB = createSnapshotFile({
      emitter: snapTwoEmitter.emitter,
      state: splitStateB,
    }).document;
    const joinedSplit = foldLayerDocuments([], [splitSnapA, splitSnapB]);
    expect(joinedSplit.hash).toBe(foldLayerDocuments(pre).hash);

    // Folding must not mutate snapshot state.
    expect(hashSyncState(snapshotDocument.state)).toBe(
      foldLayerDocuments(pre).hash,
    );
    expect(snapshotPath(WORKSPACE_ID, snapshotFile.fileName)).toBe(
      snapshotFile.path,
    );
    expect(directory.peekRaw(snapshotFile.path)).toBeDefined();
  });

  it('rejects malformed/truncated snapshots without crashing or hiding valid ops', async () => {
    const { first, second } = (() => {
      const device = makeDevice('device-a', { now: 1_000 });
      const firstLayer = device.emit('library.create', {
        libraryId: 'lib-1',
        name: 'Library',
      });
      device.setNow(2_000);
      const secondLayer = device.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
      });
      return { first: firstLayer, second: secondLayer };
    })();
    const directory = new InMemorySyncDirectory();
    await writeLayer(directory, first);
    await writeLayer(directory, second);
    const malformedName = makeLayerFileName({
      hlc: { wall: 3_000, counter: 0, deviceId: 'snap-a' },
      deviceId: 'snap-a',
      seq: 1,
    });
    const malformedPath = `${snapshotsDirPath(WORKSPACE_ID)}/${malformedName}`;
    directory.putRawText(malformedPath, '{"format":"tessera-sync-snapshot","version":1');
    const futureName = makeLayerFileName({
      hlc: { wall: 3_001, counter: 0, deviceId: 'snap-b' },
      deviceId: 'snap-b',
      seq: 1,
    });
    const futurePath = `${snapshotsDirPath(WORKSPACE_ID)}/${futureName}`;
    directory.putRawText(
      futurePath,
      canonicalJson({ format: 'tessera-sync-snapshot', version: 2 }),
    );
    const fold = await foldSyncDirectory(directory, WORKSPACE_ID);
    expect(fold.hash).toBe(foldLayerDocuments([first, second]).hash);
    expect(fold.diagnostics.rejectedFiles.map((r) => r.kind).sort()).toEqual([
      'invalid',
      'unsupported',
    ]);
    expect(directory.peekRaw(malformedPath)).toBeDefined();
    expect(directory.peekRaw(futurePath)).toBeDefined();
  });

  it('validates layer/snapshot/manifest formats and stable serialization', async () => {
    const manifest = buildManifest({
      workspaceId: WORKSPACE_ID,
      createdAt: '2026-01-01T00:00:00.000Z',
      app: 'Tessera',
    });
    const manifestText = serializeManifest(manifest);
    expect(parseManifest(manifestText)).toEqual({ ok: true, value: manifest });
    expect(parseManifest('{').ok).toBe(false);
    const futureManifest = parseManifest(
      JSON.stringify({ ...manifest, version: 2 }),
    );
    expect(futureManifest.ok).toBe(false);
    if (!futureManifest.ok) expect(futureManifest.kind).toBe('unsupported');

    const directory = new InMemorySyncDirectory();
    const written = await writeManifest(directory, WORKSPACE_ID, manifest);
    expect(written.outcome).toBe('created');
    expect(await directory.read(written.path)).not.toBeNull();

    const device = makeDevice('device-a', { now: 500 });
    const layer = device.emit('library.create', {
      libraryId: 'lib-1',
      name: 'Library',
    });
    const parsed = parseLayer(serializeLayer(layer));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual(layer);
    expect(parseLayer('').ok).toBe(false);
    expect(parseLayer('{"format":"tessera-sync-layer","version":1').ok).toBe(false);
    expect(
      parseLayer(
        JSON.stringify({
          ...layer,
          ops: [],
        }),
      ).ok,
    ).toBe(false);
    expect(snapshotsDirPath(WORKSPACE_ID)).toBe(
      `tessera-sync/workspaces/${WORKSPACE_ID}/snapshots`,
    );
  });
});
