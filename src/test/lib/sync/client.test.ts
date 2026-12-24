import { describe, expect, it } from 'vitest';
import { buildRepository } from '../../../data/repository.ts';
import {
  resetDecks,
  storeDeck,
  type StoredDeck,
} from '../../../lib/decks.ts';
import { fileImportedSlides } from '../../../lib/import.ts';
import type { LibraryCollection } from '../../../lib/libraries.ts';
import {
  addManualTagToLibrary,
  createTagInLibrary,
  deleteTagFromLibrary,
  renameTagInLibrary,
} from '../../../lib/tags.ts';
import {
  deleteSlidesFromLibrary,
  deleteVersionFromLibrary,
  forwardLibraryHistory,
  historyStatusOf,
  recordLibraryAction,
  restoreTrashEntryInLibrary,
  revertLibraryHistory,
} from '../../../lib/trash.ts';
import { mergeSlidesInto } from '../../../lib/duplicates.ts';
import { setIdNamespace, setSyncDeviceLabel } from '../../../lib/ids.ts';
import {
  restoreVersion,
  returnSplitVersion,
  splitVersionToNewSlide,
} from '../../../lib/versions.ts';
import {
  createMemorySyncStore,
  InMemorySyncDirectory,
  opsDirPath,
  SyncClient,
  type SyncLocalStore,
  type SyncDeckBridge,
  projectCollection,
  writeLayer,
  sha256Bytes,
  type SyncLayer,
} from '../../../lib/sync/index.ts';
import { createRng, makeDevice, shuffle, WORKSPACE_ID } from './helpers.ts';
import { hashCollection } from '../../../lib/sync/project.ts';

function memoryDeckBridge(): SyncDeckBridge & { decks: Map<string, StoredDeck> } {
  const decks = new Map<string, StoredDeck>();
  const hashes = new Map<string, string>();
  const hashOf = (deck: StoredDeck): string => {
    let hash = hashes.get(deck.id);
    if (!hash) {
      hash = sha256Bytes(new Uint8Array(deck.bytes));
      hashes.set(deck.id, hash);
    }
    return hash;
  };
  return {
    decks,
    deckHashes() {
      const out = new Map<string, string>();
      for (const deck of decks.values()) out.set(deck.id, hashOf(deck));
      return out;
    },
    blobBytes(hash) {
      for (const deck of decks.values()) {
        if (hashOf(deck) === hash) return new Uint8Array(deck.bytes);
      }
      return undefined;
    },
    hasBlobDeck(hash) {
      return decks.has(`blob-${hash}`);
    },
    ensureBlobDeck(hash, bytes, name) {
      const id = `blob-${hash}`;
      const existing = decks.get(id);
      if (existing) return { deck: existing, created: false };
      const buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      const deck: StoredDeck = {
        id,
        name,
        bytes: buffer,
        importedAt: '2026-01-01T00:00:00.000Z',
      };
      decks.set(id, deck);
      return { deck, created: true };
    },
  };
}

function makeBaseCollection(): LibraryCollection {
  resetDecks();
  const base = buildRepository(new Date('2026-01-01T00:00:00.000Z'));
  base.id = 'lib-base';
  const deck = storeDeck('base.pptx', new Uint8Array([1, 2, 3, 4]).buffer);
  const library = fileImportedSlides(base, {
    slides: [
      { title: 'One', body: ['alpha'] },
      { title: 'Two', body: ['beta'] },
    ],
    fileName: 'base.pptx',
    deckId: deck.id,
  });
  let withTags = createTagInLibrary(library, 'Planning').repository;
  withTags = createTagInLibrary(withTags, 'Risk').repository;
  withTags = createTagInLibrary(withTags, 'Delivery').repository;
  const collection = { libraries: [withTags], activeId: withTags.id };
  resetDecks();
  return collection;
}

function freshCollection(): LibraryCollection {
  const library = buildRepository(new Date('2026-01-02T00:00:00.000Z'));
  return { libraries: [library], activeId: library.id };
}

function deckBytesFor(collection: LibraryCollection, bridge: SyncDeckBridge): void {
  // Simulate pre-existing local deck bytes for imports made before connect.
  for (const library of collection.libraries) {
    for (const slide of library.slides) {
      for (const version of slide.versions) {
        const deckId = version.source?.deckId;
        if (!deckId) continue;
        const filled = (bridge as ReturnType<typeof memoryDeckBridge>);
        if (filled.decks.has(deckId)) continue;
        const buffer = new ArrayBuffer(4);
        new Uint8Array(buffer).set([1, 2, 3, 4]);
        filled.decks.set(deckId, {
          id: deckId,
          name: 'base.pptx',
          bytes: buffer,
          importedAt: '2026-01-01T00:00:00.000Z',
        });
      }
    }
  }
}

function clientFor(
  directory: InMemorySyncDirectory,
  deviceId: string,
  store: SyncLocalStore = createMemorySyncStore(),
  bridge: SyncDeckBridge = memoryDeckBridge(),
  now?: () => number,
) {
  return SyncClient.open({
    directory,
    workspaceId: WORKSPACE_ID,
    deviceId,
    store,
    decks: bridge,
    ...(now ? { now } : {}),
  });
}

function listLayerPaths(directory: InMemorySyncDirectory): string[] {
  return directory
    .allPaths()
    .filter((path) => path.startsWith(`${opsDirPath(WORKSPACE_ID)}/`));
}

function listBlobPaths(directory: InMemorySyncDirectory): string[] {
  return directory
    .allPaths()
    .filter((path) => path.includes('/blobs/'));
}

describe('SyncClient two-client convergence', () => {
  it('publishes a local collection, writes deck blobs once and restores on another client', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    expect(initA.collection.libraries[0]?.slides).toHaveLength(2);
    const blobsAfterPublish = listBlobPaths(directory);
    expect(blobsAfterPublish).toHaveLength(1);
    const layersAfterPublish = listLayerPaths(directory);
    expect(layersAfterPublish.length).toBeGreaterThan(0);

    const bridgeB = memoryDeckBridge();
    const storeB = createMemorySyncStore();
    const b = await clientFor(directory, 'device-b', storeB, bridgeB);
    const initB = await b.initialize(freshCollection());
    expect(initB.adoptedRemote).toBe(true);
    expect(initB.collection.libraries[0]?.name).toBe('Main library');
    expect(initB.collection.libraries[0]?.slides.map((s) => s.versions[0]?.title)).toEqual([
      'One',
      'Two',
    ]);
    const remoteSource = initB.collection.libraries[0]?.slides[0]?.versions[0]?.source;
    expect(remoteSource?.deckId).toMatch(/^blob-/);
    expect(remoteSource?.deckId && bridgeB.decks.get(remoteSource.deckId)?.bytes.byteLength).toBe(4);

    // Another local edit emits a new small layer, not a rewritten state file,
    // and does not write the same blob again.
    const library = base.libraries[0]!;
    const tagged = addManualTagToLibrary(library, [library.slides[0]!.id], 'planning');
    const edited: LibraryCollection = {
      libraries: [tagged],
      activeId: base.activeId,
    };
    const emit = await a.syncLocal(edited);
    expect(emit.emitted).toBe(true);
    expect(emit.ops).toBe(1);
    expect(listBlobPaths(directory)).toHaveLength(blobsAfterPublish.length);
    expect(listLayerPaths(directory)).toHaveLength(layersAfterPublish.length + 1);

    // The tag appears on the second client in one poll, without a reload.
    const result = await b.poll(initB.collection);
    expect(result.changed).toBe(true);
    expect(result.collection?.libraries[0]?.slides[0]?.tagIds).toContain('planning');
  });

  it('converges concurrent offline edits from both clients without lost changes', async () => {
    const shared = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const bridgeB = memoryDeckBridge();
    deckBytesFor(base, bridgeB);

    const dirA = new InMemorySyncDirectory();
    const a = await clientFor(dirA, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    // Copy the base layers/blobs into the second client's offline folder.
    const dirB = new InMemorySyncDirectory();
    dirB.copyFrom(dirA);
    const b = await clientFor(dirB, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());
    expect(initB.adoptedRemote).toBe(true);

    const baseA = initA.collection;
    const libraryA = baseA.libraries[0]!;

    // Device A: add manual tag + rename tag offline.
    let editedA = addManualTagToLibrary(
      libraryA,
      [libraryA.slides[0]!.id],
      'planning',
    );
    editedA = renameTagInLibrary(editedA, 'planning', 'Roadmap');
    const collectionA: LibraryCollection = { libraries: [editedA], activeId: baseA.activeId };
    await a.syncLocal(collectionA);

    // Device B: create a tag, add it to slide two, and change classification override.
    let editedB = createTagInLibrary(initB.collection.libraries[0]!, 'Delivery').repository;
    editedB = addManualTagToLibrary(editedB, [editedB.slides[1]!.id], 'delivery');
    const collectionB: LibraryCollection = { libraries: [editedB], activeId: baseA.activeId };
    await b.syncLocal(collectionB);

    // Deliver each side's new files to the other in different orders.
    const pathsBeforeA = new Set(dirA.allPaths());
    const newOnA = dirA.allPaths().filter((path) => !pathsBeforeA.has(path) && false);
    // Copy all files both ways (InMemory copyFrom overwrites identical files).
    const dirB2 = new InMemorySyncDirectory();
    dirB2.copyFrom(dirA);
    dirB2.copyFrom(dirB);
    const dirA2 = new InMemorySyncDirectory();
    dirA2.copyFrom(dirB);
    dirA2.copyFrom(dirA);

    // Poll on fresh sessions with the same caches to prove deterministic merge.
    const a2 = await clientFor(dirA2, 'device-a', (a as unknown as { store: SyncLocalStore }).store, bridgeA);
    const b2 = await clientFor(dirB2, 'device-b', (b as unknown as { store: SyncLocalStore }).store, bridgeB);
    // Copy the new layers into each client's existing directory and poll.
    // (dirA2/dirB2 are used only to prove the same layer set folds identically.)
    const foldedA = await a2.poll(collectionA);
    const foldedB = await b2.poll(collectionB);
    expect(a2.getStateHash()).toBe(b2.getStateHash());
    const mergedA = foldedA.collection ?? collectionA;
    const mergedB = foldedB.collection ?? collectionB;
    const libA = mergedA.libraries[0]!;
    expect(libA.tags.find((tag) => tag.id === 'planning')?.title).toBe('Roadmap');
    expect(libA.tags.find((tag) => tag.id === 'delivery')?.title).toBe('Delivery');
    const slideOne = libA.slides.find((slide) => slide.versions[0]?.title === 'One')!;
    const slideTwo = libA.slides.find((slide) => slide.versions[0]?.title === 'Two')!;
    expect(slideOne.tagIds).toContain('planning');
    expect(slideTwo.tagIds).toContain('delivery');
    expect(hashCollection(mergedB)).toBe(hashCollection(mergedA));
    const projected = projectCollection(a2.getState());
    expect(projected.libraries[0]?.slides[0]?.tagIds).toContain('planning');
    expect(projected.libraries[0]?.slides[1]?.tagIds).toContain('delivery');
    expect(shared.allPaths()).toEqual([]);
    void initB;
    void newOnA;
    void makeDevice;
    void writeLayer;
  });

  it('preserves per-device sequence and HLC across restarts and backwards clocks', async () => {
    const directory = new InMemorySyncDirectory();
    const store = createMemorySyncStore();
    const bridge = memoryDeckBridge();
    let now = 5000;
    const base = makeBaseCollection();
    const a = await clientFor(directory, 'device-a', store, bridge, () => now);
    const init = await a.initialize(base);
    const library = init.collection.libraries[0]!;
    const tagA = addManualTagToLibrary(library, [library.slides[0]!.id], 'risk');
    await a.syncLocal({ libraries: [tagA], activeId: init.collection.activeId });
    const firstFiles = listLayerPaths(directory).sort();
    const firstNames = firstFiles.map((path) => path.split('/').pop()!);
    const maxFirstSeq = Math.max(...firstNames.map((name) => Number(name.split('-').at(-1)!.replace('.json', ''))));

    // Restart with the clock moved backwards; sequence and HLC must still advance.
    now = 100;
    const a2 = await clientFor(directory, 'device-a', store, bridge, () => now);
    const restarted = await a2.initialize({
      libraries: [tagA],
      activeId: init.collection.activeId,
    });
    const library2 = restarted.collection.libraries[0]!;
    const renamed = renameTagInLibrary(library2, 'risk', 'Threats');
    await a2.syncLocal({ libraries: [renamed], activeId: restarted.collection.activeId });
    const allNames = listLayerPaths(directory).map((path) => path.split('/').pop()!);
    const ownNames = allNames.filter((name) => name.includes('-device-a-'));
    expect(ownNames.length).toBeGreaterThan(firstNames.length);
    const maxSeq = Math.max(...ownNames.map((name) => Number(name.split('-').at(-1)!.replace('.json', ''))));
    expect(maxSeq).toBeGreaterThan(maxFirstSeq);
    const final = projectCollection(a2.getState());
    expect(final.libraries[0]?.tags.find((tag) => tag.id === 'risk')?.title).toBe('Threats');
  });

  it('ignores partial, junk and unsupported files and retries until complete', async () => {
    const directory = new InMemorySyncDirectory();
    const store = createMemorySyncStore();
    const bridge = memoryDeckBridge();
    const a = await clientFor(directory, 'device-a', store, bridge);
    const init = await a.initialize(freshCollection());
    // Seed junk and partial files in ops.
    const opsDir = opsDirPath(WORKSPACE_ID);
    directory.putRawText(`${opsDir}/.DS_Store`, 'junk');
    directory.putRawText(`${opsDir}/foo (conflict copy).json`, '{}');
    directory.putRawText(`${opsDir}/~$lock.json`, '{}');
    const dev = makeDevice('device-b', { now: 9000 });
    const layer = dev.emit('library.create', { libraryId: 'lib-new', name: 'Remote' });
    const fileName = `${String(layer.hlc.wall).padStart(15, '0')}-${layer.hlc.counter
      .toString(16)
      .padStart(8, '0')}-${layer.deviceId}-${String(layer.seq).padStart(8, '0')}.json`;
    const path = `${opsDir}/${fileName}`;
    directory.putRaw(path, new Uint8Array([0]));
    const first = await a.poll(init.collection);
    expect(first.changed).toBe(false);
    expect(a.getDiagnostics().rejectedFiles.length).toBeGreaterThanOrEqual(1);
    // Replace with truncated JSON, still ignored and not marked seen.
    directory.putRawText(path, '{"format":"tessera-sync-layer"');
    const second = await a.poll(init.collection);
    expect(second.changed).toBe(false);
    // Now complete file arrives; next poll picks it up.
    directory.putRawText(path, JSON.stringify(layer));
    const third = await a.poll(init.collection);
    expect(third.changed).toBe(true);
    expect(projectCollection(a.getState()).libraries[0]?.name).toBe('Remote');
    // Future-version file is deferred, not crashing.
    const futureName = fileName.replace('-device-b-', '-device-future-');
    directory.putRawText(
      `${opsDir}/${futureName}`,
      JSON.stringify({ ...layer, version: 2, deviceId: 'future' }),
    );
    const fourth = await a.poll(third.collection ?? init.collection);
    expect(fourth.changed).toBe(false);
  });


  it('unions local libraries from both clients when they connect to the same folder', async () => {
    const directory = new InMemorySyncDirectory();
    const collectionFor = (id: string, title: string): LibraryCollection => {
      const base = buildRepository(new Date('2026-01-01T00:00:00.000Z'));
      base.id = id;
      const library = fileImportedSlides(base, {
        slides: [{ title, body: ['body'] }],
        fileName: title + '.pptx',
      });
      return { libraries: [library], activeId: library.id };
    };
    const colA = collectionFor('lib-a', 'Alpha');
    const colB = collectionFor('lib-b', 'Beta');
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), memoryDeckBridge());
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), memoryDeckBridge());
    await a.initialize(colA);
    const initB = await b.initialize(colB);
    expect(initB.collection.libraries.map((library) => library.id).sort()).toEqual([
      'lib-a',
      'lib-b',
    ]);
    const pollA = await a.poll(colA);
    expect(pollA.changed).toBe(true);
    expect(pollA.collection?.libraries.map((library) => library.id).sort()).toEqual([
      'lib-a',
      'lib-b',
    ]);
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('emits version removes and merge hints that converge on the other client', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    // Device A removes one of two slides (delete tombstone) and removes a
    // version from the remaining slide.
    const libA = initA.collection.libraries[0]!;
    const remainingSlide = libA.slides[0]!;
    const extraVersion = {
      ...remainingSlide.versions[0]!,
      version: 2,
      title: 'One revised',
      updatedAt: '2026-02-01T00:00:00.000Z',
      body: ['alpha revised'],
    };
    const withVersion = {
      ...libA,
      slides: libA.slides.map((slide) =>
        slide.id === remainingSlide.id
          ? { ...slide, versions: [...slide.versions, extraVersion] }
          : slide,
      ),
    };
    await a.syncLocal({ libraries: [withVersion], activeId: libA.id });
    const bAfterVersion = await b.poll(initB.collection);
    const polledCollection = bAfterVersion.collection ?? initB.collection;
    expect(
      polledCollection.libraries[0]!.slides.find((slide) => slide.id === remainingSlide.id)!
        .versions.length,
    ).toBe(2);

    // Delete the extra version and the second slide.
    const afterDelete = {
      ...withVersion,
      slides: withVersion.slides
        .filter((slide) => slide.id !== libA.slides[1]!.id)
        .map((slide) =>
          slide.id === remainingSlide.id
            ? {
                ...slide,
                versions: slide.versions.filter((version) => version.title !== 'One revised'),
              }
            : slide,
        ),
    };
    await a.syncLocal({ libraries: [afterDelete], activeId: libA.id });
    const bAfterDelete = await b.poll(polledCollection);
    const finalCollection = bAfterDelete.collection ?? polledCollection;
    expect(finalCollection.libraries[0]!.slides).toHaveLength(1);
    expect(finalCollection.libraries[0]!.slides[0]!.versions).toHaveLength(1);
    expect(a.getStateHash()).toBe(b.getStateHash());

    // Merge hint: two remaining? add a second slide back locally via import op
    const addedSlide = {
      ...afterDelete,
      slides: [
        ...afterDelete.slides,
        {
          ...afterDelete.slides[0]!,
          id: 'slide-merge-source',
          versions: [
            {
              ...afterDelete.slides[0]!.versions[0]!,
              version: 1,
              title: 'One duplicate',
              updatedAt: '2026-03-01T00:00:00.000Z',
            },
          ],
        },
      ],
    };
    await a.syncLocal({ libraries: [addedSlide], activeId: libA.id });
    const bBeforeMerge = await b.poll(finalCollection);
    const mergeBase = bBeforeMerge.collection ?? finalCollection;
    // Now A merges the duplicate into the target using a merge hint.
    const merged = {
      ...addedSlide,
      slides: [
        {
          ...addedSlide.slides[0]!,
          versions: [
            ...addedSlide.slides[0]!.versions,
            {
              ...addedSlide.slides[1]!.versions[0]!,
              version: 2,
              title: 'One duplicate',
            },
          ],
        },
      ],
    };
    await a.syncLocal(
      { libraries: [merged], activeId: libA.id },
      {
        hint: {
          kind: 'merge',
          libraryId: libA.id,
          targetId: addedSlide.slides[0]!.id,
          sourceIds: ['slide-merge-source'],
        },
      },
    );
    const bAfterMerge = await b.poll(mergeBase);
    expect(bAfterMerge.collection ?? mergeBase).toBeDefined();
    expect(
      (bAfterMerge.collection ?? mergeBase).libraries[0]!.slides.map((slide) => slide.id),
    ).toEqual([addedSlide.slides[0]!.id]);
    expect(a.getStateHash()).toBe(b.getStateHash());
    // The emitted merge layer contains a slides.merge op, not a whole-state rewrite.
    const lastLayerPath = listLayerPaths(directory)
      .filter((path) => path.includes('-device-a-'))
      .sort()
      .at(-1)!;
    const layerText = new TextDecoder().decode(directory.peekRaw(lastLayerPath)!);
    expect(layerText).toContain('slides.merge');

    // Undo the merge locally (the pre-merge collection) and propagate it.
    await a.syncLocal({ libraries: [addedSlide], activeId: libA.id });
    const bAfterUndo = await b.poll(bAfterMerge.collection ?? mergeBase);
    const undone = bAfterUndo.collection ?? bAfterMerge.collection ?? mergeBase;
    expect(
      undone.libraries[0]!.slides.map((slide) => slide.id).sort(),
    ).toEqual(addedSlide.slides.map((slide) => slide.id).sort());
    expect(
      undone.libraries[0]!.slides.find((slide) => slide.id === addedSlide.slides[0]!.id)!
        .versions.map((version) => version.title),
    ).toEqual(['One']);
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('propagates local delete Undo/Trash restore back to the other client', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const slideId = libA.slides[0]!.id;
    const deleted = deleteSlidesFromLibrary(libA, [slideId]);
    expect(deleted.entries).toHaveLength(1);
    await a.syncLocal({ libraries: [deleted.repository], activeId: libA.id });
    const bAfterDelete = await b.poll(initB.collection);
    const afterDelete = bAfterDelete.collection ?? initB.collection;
    expect(afterDelete.libraries[0]!.slides.map((slide) => slide.id)).not.toContain(slideId);
    expect(afterDelete.libraries[0]!.trash?.map((entry) => entry.id)).toContain(
      deleted.entries[0]!.id,
    );

    const restored = restoreTrashEntryInLibrary(
      deleted.repository,
      deleted.entries[0]!.id,
    );
    expect(restored.restored).toBeDefined();
    await a.syncLocal({ libraries: [restored.repository], activeId: libA.id });
    const bAfterRestore = await b.poll(afterDelete);
    const afterRestore = bAfterRestore.collection ?? afterDelete;
    expect(afterRestore.libraries[0]!.trash ?? []).toEqual([]);
    expect(afterRestore.libraries[0]!.slides.map((slide) => slide.id)).toContain(slideId);
    expect(
      afterRestore.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .versions.map((version) => version.title),
    ).toEqual(['One']);
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('reconciles slide content changed before delete when a tombstoned slide is restored', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const slideId = libA.slides[0]!.id;
    const editedLib = {
      ...libA,
      slides: libA.slides.map((slide) =>
        slide.id === slideId
          ? {
              ...slide,
              versions: [
                ...slide.versions,
                {
                  version: 2,
                  updatedAt: '2026-02-01T00:00:00.000Z',
                  title: 'Offline edit',
                  body: ['changed offline'],
                },
              ],
            }
          : slide,
      ),
    };
    // Delete before the offline edit was ever emitted, so CRDT state only
    // retains the old version. The trash payload has the edited slide.
    const deleted = deleteSlidesFromLibrary(editedLib, [slideId]);
    await a.syncLocal({ libraries: [deleted.repository], activeId: libA.id });
    const bAfterDelete = await b.poll(initB.collection);
    expect(
      (bAfterDelete.collection ?? initB.collection).libraries[0]!.slides.map((s) => s.id),
    ).not.toContain(slideId);

    const restored = restoreTrashEntryInLibrary(
      deleted.repository,
      deleted.entries[0]!.id,
    );
    await a.syncLocal({ libraries: [restored.repository], activeId: libA.id });
    const bAfterRestore = await b.poll(bAfterDelete.collection ?? initB.collection);
    const afterRestore = bAfterRestore.collection ?? bAfterDelete.collection ?? initB.collection;
    expect(
      afterRestore.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .versions.map((version) => version.title),
    ).toEqual(['One', 'Offline edit']);
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('propagates version delete Undo and tag deletion revert to the other client', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const slideId = libA.slides[0]!.id;
    const tagged = addManualTagToLibrary(libA, [slideId], 'planning');
    const withVersion = {
      ...tagged,
      slides: tagged.slides.map((slide) =>
        slide.id === slideId
          ? {
              ...slide,
              versions: [
                ...slide.versions,
                {
                  version: 2,
                  updatedAt: '2026-02-01T00:00:00.000Z',
                  title: 'Two version',
                  body: ['second'],
                },
              ],
            }
          : slide,
      ),
    };
    await a.syncLocal({ libraries: [withVersion], activeId: libA.id });
    const bWithVersion = await b.poll(initB.collection);
    let bCollection = bWithVersion.collection ?? initB.collection;
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .versions.map((version) => version.title),
    ).toEqual(['One', 'Two version']);

    // Delete a version, sync, then restore it from Trash and sync again.
    const versionDeleted = deleteVersionFromLibrary(withVersion, slideId, 2);
    expect(versionDeleted.entry).toBeDefined();
    await a.syncLocal({ libraries: [versionDeleted.repository], activeId: libA.id });
    const bVersionDeleted = await b.poll(bCollection);
    bCollection = bVersionDeleted.collection ?? bCollection;
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .versions.map((version) => version.title),
    ).toEqual(['One']);

    const versionRestored = restoreTrashEntryInLibrary(
      versionDeleted.repository,
      versionDeleted.entry!.id,
    );
    await a.syncLocal({ libraries: [versionRestored.repository], activeId: libA.id });
    const bVersionRestored = await b.poll(bCollection);
    bCollection = bVersionRestored.collection ?? bCollection;
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .versions.map((version) => version.title),
    ).toEqual(['One', 'Two version']);

    // Delete a tag on A, then restore the pre-delete collection (history
    // revert/undo shape) and verify the tag plus link come back on B.
    const tagDeleted = deleteTagFromLibrary(versionRestored.repository, 'planning');
    await a.syncLocal({ libraries: [tagDeleted], activeId: libA.id });
    const bTagDeleted = await b.poll(bCollection);
    bCollection = bTagDeleted.collection ?? bCollection;
    expect(bCollection.libraries[0]!.tags.map((tag) => tag.id)).not.toContain('planning');
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!.tagIds,
    ).not.toContain('planning');

    await a.syncLocal({ libraries: [versionRestored.repository], activeId: libA.id });
    const bTagRestored = await b.poll(bCollection);
    bCollection = bTagRestored.collection ?? bCollection;
    expect(bCollection.libraries[0]!.tags.map((tag) => tag.id)).toContain('planning');
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!.tagIds,
    ).toContain('planning');
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('reverses merged target metadata, tags and versions on merge Undo', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const target = libA.slides[0]!;
    const source = libA.slides[1]!;
    const tagged = addManualTagToLibrary(libA, [source.id], 'planning');
    const enriched = {
      ...tagged,
      slides: tagged.slides.map((slide) =>
        slide.id === source.id
          ? {
              ...slide,
              visual: 'chart' as const,
              imageLabel: 'Merged label',
              classificationOverrides: { role: 'content' as const },
            }
          : slide,
      ),
    };
    await a.syncLocal({ libraries: [enriched], activeId: libA.id });
    const bBefore = await b.poll(initB.collection);
    let bCollection = bBefore.collection ?? initB.collection;

    const merged = mergeSlidesInto(enriched, target.id, [source.id]);
    expect(merged.changed).toBe(true);
    await a.syncLocal(
      { libraries: [merged.repository], activeId: libA.id },
      {
        hint: {
          kind: 'merge',
          libraryId: libA.id,
          targetId: target.id,
          sourceIds: merged.removedIds,
        },
      },
    );
    const bMerged = await b.poll(bCollection);
    bCollection = bMerged.collection ?? bCollection;
    const bTarget = bCollection.libraries[0]!.slides.find((slide) => slide.id === target.id)!;
    expect(bCollection.libraries[0]!.slides).toHaveLength(1);
    expect(bTarget.versions.map((version) => version.title)).toEqual(['One', 'Two']);
    expect(bTarget.tagIds).toContain('planning');
    expect(bTarget.classificationOverrides?.role).toBe('content');
    expect(bTarget.imageLabel).toBe('Merged label');

    // Undo the merge with the pre-merge collection.
    await a.syncLocal({ libraries: [enriched], activeId: libA.id });
    const bUndone = await b.poll(bCollection);
    const undone = bUndone.collection ?? bCollection;
    expect(undone.libraries[0]!.slides.map((slide) => slide.id).sort()).toEqual(
      [target.id, source.id].sort(),
    );
    const undoneTarget = undone.libraries[0]!.slides.find((slide) => slide.id === target.id)!;
    const undoneSource = undone.libraries[0]!.slides.find((slide) => slide.id === source.id)!;
    expect(undoneTarget.versions.map((version) => version.title)).toEqual(['One']);
    expect(undoneTarget.tagIds).toEqual([]);
    expect(undoneTarget.classificationOverrides).toBeUndefined();
    expect(undoneTarget.imageLabel).toBeUndefined();
    expect(undoneSource.tagIds).toContain('planning');
    expect(undoneSource.classificationOverrides?.role).toBe('content');
    expect(undoneSource.imageLabel).toBe('Merged label');
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('propagates split/return Undo and tag-suggestion Undo to the other client', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const slideId = libA.slides[0]!.id;
    const split = splitVersionToNewSlide(libA, slideId, 1);
    expect(split.newSlide).not.toBeNull();
    const newSlideId = split.newSlide!.id;
    await a.syncLocal({ libraries: [split.repository], activeId: libA.id });
    const bSplit = await b.poll(initB.collection);
    let bCollection = bSplit.collection ?? initB.collection;
    expect(bCollection.libraries[0]!.slides.map((slide) => slide.id)).toContain(newSlideId);

    // Undo the split locally: the new slide is tombstoned on the other client.
    await a.syncLocal({ libraries: [libA], activeId: libA.id });
    const bSplitUndone = await b.poll(bCollection);
    bCollection = bSplitUndone.collection ?? bCollection;
    expect(bCollection.libraries[0]!.slides.map((slide) => slide.id)).not.toContain(
      newSlideId,
    );

    // Redo/restore the split collection, then return the split slide, then Undo
    // the return: both the split slide deletion and its restore propagate.
    await a.syncLocal({ libraries: [split.repository], activeId: libA.id });
    const bSplitRedone = await b.poll(bCollection);
    bCollection = bSplitRedone.collection ?? bCollection;
    expect(bCollection.libraries[0]!.slides.map((slide) => slide.id)).toContain(newSlideId);

    const returned = returnSplitVersion(split.repository, slideId, 1);
    expect(returned.removedSlideId).toBe(newSlideId);
    await a.syncLocal({ libraries: [returned.repository], activeId: libA.id });
    const bReturned = await b.poll(bCollection);
    bCollection = bReturned.collection ?? bCollection;
    expect(bCollection.libraries[0]!.slides.map((slide) => slide.id)).not.toContain(
      newSlideId,
    );

    await a.syncLocal({ libraries: [split.repository], activeId: libA.id });
    const bReturnUndone = await b.poll(bCollection);
    bCollection = bReturnUndone.collection ?? bCollection;
    expect(bCollection.libraries[0]!.slides.map((slide) => slide.id)).toContain(newSlideId);

    // Suggestion pass undo: suggestions added then removed propagate cleanly.
    const suggested = {
      ...libA,
      slides: libA.slides.map((slide) =>
        slide.id === slideId
          ? {
              ...slide,
              tagSuggestions: [
                { tagId: 'risk', signal: 'vocabulary' as const, score: 0.45 },
              ],
            }
          : slide,
      ),
    };
    await a.syncLocal({ libraries: [suggested], activeId: libA.id });
    const bSuggested = await b.poll(bCollection);
    bCollection = bSuggested.collection ?? bCollection;
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .tagSuggestions,
    ).toHaveLength(1);
    await a.syncLocal({ libraries: [libA], activeId: libA.id });
    const bSuggestionUndone = await b.poll(bCollection);
    bCollection = bSuggestionUndone.collection ?? bCollection;
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!
        .tagSuggestions,
    ).toBeUndefined();
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('syncs current default version, split markers and app settings', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const first = libA.slides[0]!;
    const twoVersions = {
      ...first,
      versions: [
        ...first.versions,
        {
          version: 2,
          updatedAt: '2026-02-01T00:00:00.000Z',
          title: 'One revised',
          body: ['second'],
        },
      ],
      currentVersionNumber: 2,
    };
    const withTwoVersions = {
      ...libA,
      slides: libA.slides.map((slide) => (slide.id === first.id ? twoVersions : slide)),
    };
    await a.syncLocal({ libraries: [withTwoVersions], activeId: libA.id });
    const bTwoVersions = await b.poll(initB.collection);
    let bCollection = bTwoVersions.collection ?? initB.collection;

    const restored = restoreVersion(withTwoVersions, first.id, 1);
    expect(restored.restored).not.toBeNull();
    await a.syncLocal({ libraries: [restored.repository], activeId: libA.id });
    const bRestored = await b.poll(bCollection);
    bCollection = bRestored.collection ?? bCollection;
    const bRestoredSlide = bCollection.libraries[0]!.slides.find(
      (slide) => slide.id === first.id,
    )!;
    expect(bRestoredSlide.currentVersionNumber).toBe(1);
    expect(bRestoredSlide.versions.map((version) => version.title)).toEqual([
      'One',
      'One revised',
    ]);

    const split = splitVersionToNewSlide(restored.repository, first.id, 1);
    expect(split.newSlide).not.toBeNull();
    const splitCollection = { libraries: [split.repository], activeId: libA.id };
    await a.syncLocal(splitCollection);
    const bSplit = await b.poll(bCollection);
    bCollection = bSplit.collection ?? bCollection;
    const bSplitSource = bCollection.libraries[0]!.slides.find(
      (slide) => slide.id === first.id,
    )!;
    const bSplitNew = bCollection.libraries[0]!.slides.find(
      (slide) => slide.id === split.newSlide!.id,
    )!;
    expect(bSplitSource.versions.find((version) => version.version === 1)?.movedOffTo?.slideId).toBe(
      split.newSlide!.id,
    );
    expect(bSplitNew.splitFrom?.sourceSlideId).toBe(first.id);

    const returned = returnSplitVersion(split.repository, first.id, 1);
    expect(returned.removedSlideId).toBe(split.newSlide!.id);
    await a.syncLocal({ libraries: [returned.repository], activeId: libA.id });
    const bReturned = await b.poll(bCollection);
    bCollection = bReturned.collection ?? bCollection;
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === first.id)!
        .versions.find((version) => version.version === 1)?.movedOffTo,
    ).toBeUndefined();
    expect(
      bCollection.libraries[0]!.slides.some((slide) => slide.id === split.newSlide!.id),
    ).toBe(false);

    const withSettings: LibraryCollection = {
      ...bCollection,
      classifierSettings: { boilerplateRoles: ['title', 'legal'] },
      autoTagSettings: { sectionAutoTag: false, ignoredSectionNames: ['Board Pack'] },
    };
    await a.syncLocal(withSettings);
    const bSettings = await b.poll(bCollection);
    bCollection = bSettings.collection ?? bCollection;
    expect(bCollection.classifierSettings).toEqual({ boilerplateRoles: ['title', 'legal'] });
    expect(bCollection.autoTagSettings).toEqual({
      sectionAutoTag: false,
      ignoredSectionNames: ['Board Pack'],
    });
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('syncs changelog action entries and activity removal on local undo', async () => {
    setIdNamespace('device-a');
    setSyncDeviceLabel('Blue Fox 42');
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const slideId = libA.slides[0]!.id;
    const tagged = addManualTagToLibrary(libA, [slideId], 'planning');
    const withAction = recordLibraryAction(
      libA,
      tagged,
      'Tag added: Planning',
      'tag',
      new Date('2026-02-01T00:00:00.000Z'),
    );
    const actionCollection = { ...initA.collection, libraries: [withAction] };
    await a.syncLocal(actionCollection);
    const bAction = await b.poll(initB.collection);
    let bCollection = bAction.collection ?? initB.collection;
    expect(bCollection.libraries[0]!.activity?.map((entry) => entry.message)).toContain(
      'Tag added: Planning',
    );
    expect(
      bCollection.libraries[0]!.activity?.find((entry) => entry.message === 'Tag added: Planning')
        ?.kind,
    ).toBe('tag');
    const bActionEntry = bCollection.libraries[0]!.activity?.find(
      (entry) => entry.message === 'Tag added: Planning',
    );
    expect(bActionEntry?.originDeviceId).toBe('device-a');
    expect(bActionEntry?.originDeviceLabel).toBe('Blue Fox 42');
    expect(bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!.tagIds).toContain(
      'planning',
    );
    expect(historyStatusOf(bCollection.libraries[0]!).canRevert).toBe(true);

    // Undo locally (restore pre-action collection): activity and content leave both windows.
    await a.syncLocal({ libraries: [libA], activeId: libA.id });
    const bUndo = await b.poll(bCollection);
    bCollection = bUndo.collection ?? bCollection;
    expect(
      (bCollection.libraries[0]!.activity ?? []).some(
        (entry) => entry.message === 'Tag added: Planning',
      ),
    ).toBe(false);
    expect(
      bCollection.libraries[0]!.slides.find((slide) => slide.id === slideId)!.tagIds,
    ).not.toContain('planning');
    expect(a.getStateHash()).toBe(b.getStateHash());
    setIdNamespace(undefined);
    setSyncDeviceLabel(undefined);
  });

  it('syncs revert and forward history cursor with changelog content', async () => {
    const directory = new InMemorySyncDirectory();
    const base = makeBaseCollection();
    const bridgeA = memoryDeckBridge();
    deckBytesFor(base, bridgeA);
    const a = await clientFor(directory, 'device-a', createMemorySyncStore(), bridgeA);
    const initA = await a.initialize(base);
    const bridgeB = memoryDeckBridge();
    const b = await clientFor(directory, 'device-b', createMemorySyncStore(), bridgeB);
    const initB = await b.initialize(freshCollection());

    const libA = initA.collection.libraries[0]!;
    const slideId = libA.slides[0]!.id;
    const tagged = addManualTagToLibrary(libA, [slideId], 'planning');
    const first = recordLibraryAction(
      libA,
      tagged,
      'Tag added: Planning',
      'tag',
      new Date('2026-03-01T00:00:00.000Z'),
    );
    const deleted = deleteSlidesFromLibrary(first, [libA.slides[1]!.id], new Date('2026-03-02T00:00:00.000Z'));
    await a.syncLocal({ libraries: [deleted.repository], activeId: libA.id });
    const bAfterActions = await b.poll(initB.collection);
    let bCollection = bAfterActions.collection ?? initB.collection;
    expect(bCollection.libraries[0]!.activity).toHaveLength(2);

    // Revert one action on A; B gets both content and the same cursor/undone state.
    const reverted = revertLibraryHistory(
      deleted.repository,
      new Date('2026-03-03T00:00:00.000Z'),
    );
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.historyCursor).toBe(1);
    await a.syncLocal({ libraries: [reverted.repository], activeId: libA.id });
    const bReverted = await b.poll(bCollection);
    bCollection = bReverted.collection ?? bCollection;
    expect(bCollection.libraries[0]!.historyCursor).toBe(1);
    expect(
      bCollection.libraries[0]!.slides.map((slide) => slide.id),
    ).toContain(libA.slides[1]!.id);
    expect(historyStatusOf(bCollection.libraries[0]!).canForward).toBe(true);

    // Forward back to the tip; B's cursor clears too.
    const forwarded = forwardLibraryHistory(
      reverted.repository,
      new Date('2026-03-04T00:00:00.000Z'),
    );
    expect(forwarded.changed).toBe(true);
    await a.syncLocal({ libraries: [forwarded.repository], activeId: libA.id });
    const bForwarded = await b.poll(bCollection);
    bCollection = bForwarded.collection ?? bCollection;
    expect(bCollection.libraries[0]!.historyCursor).toBeUndefined();
    expect(
      bCollection.libraries[0]!.slides.map((slide) => slide.id),
    ).not.toContain(libA.slides[1]!.id);
    expect(a.getStateHash()).toBe(b.getStateHash());
  });

  it('folds layers identically under shuffled delivery', async () => {
    const base = makeBaseCollection();
    const bridge = memoryDeckBridge();
    deckBytesFor(base, bridge);
    const d1 = new InMemorySyncDirectory();
    const a = await clientFor(d1, 'device-a', createMemorySyncStore(), bridge);
    const init = await a.initialize(base);
    const lib = init.collection.libraries[0]!;
    const edited = addManualTagToLibrary(lib, [lib.slides[0]!.id], 'delivery');
    await a.syncLocal({ libraries: [edited], activeId: init.collection.activeId });
    const layers: SyncLayer[] = [];
    for (const path of listLayerPaths(d1)) {
      const bytes = d1.peekRaw(path)!;
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as SyncLayer;
      layers.push(parsed);
    }
    const rng = createRng(11);
    for (let i = 0; i < 5; i += 1) {
      const dir = new InMemorySyncDirectory();
      for (const layer of shuffle(layers, rng)) await writeLayer(dir, layer);
      const client = await clientFor(dir, `device-z${i}`, createMemorySyncStore(), memoryDeckBridge());
      const result = await client.initialize(freshCollection());
      expect(result.collection.libraries[0]?.slides[0]?.tagIds).toContain('delivery');
    }
  });
});
