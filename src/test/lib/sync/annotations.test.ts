import { describe, expect, it } from 'vitest';
import {
  diffCollectionToOps,
  foldLayerDocuments,
  versionContentKey,
} from '../../../lib/sync/index.ts';
import type { LibraryCollection } from '../../../lib/libraries.ts';
import { makeDevice } from './helpers.ts';

function baseDevice() {
  const device = makeDevice('device-a', { now: 1_000 });
  const library = device.emit('library.create', {
    libraryId: 'lib-1',
    name: 'Library',
  });
  const slide = device.emit('slides.import', {
    libraryId: 'lib-1',
    slides: [
      {
        id: 's1',
        visual: 'text',
        version: {
          updatedAt: '2026-01-01T00:00:00.000Z',
          title: 'Speaker slide',
          body: ['Point'],
          notes: ['Speaker cue one', 'Speaker cue two'],
        },
      },
    ],
  });
  return { device, layers: [library, slide] };
}

function cloneCollection(collection: LibraryCollection): LibraryCollection {
  return JSON.parse(JSON.stringify(collection)) as LibraryCollection;
}

describe('synced notes and version annotations', () => {
  it('projects speaker notes imported with a version', () => {
    const base = baseDevice();
    const result = foldLayerDocuments(base.layers, [], { activeId: 'lib-1' });
    const version = result.collection.libraries[0]!.slides[0]!.versions[0]!;
    expect(version.notes).toEqual(['Speaker cue one', 'Speaker cue two']);
  });

  it('keeps version content identity stable when annotations change', () => {
    const base = baseDevice();
    const result = foldLayerDocuments(base.layers, [], { activeId: 'lib-1' });
    const version = result.collection.libraries[0]!.slides[0]!.versions[0]!;
    expect(
      versionContentKey({ ...version, pinned: true, note: 'Final' }),
    ).toBe(versionContentKey(version));
  });

  it('emits slide.version.annotate instead of appending a version on pin/note edits', () => {
    const base = baseDevice();
    const folded = foldLayerDocuments(base.layers, [], { activeId: 'lib-1' });
    const edited = cloneCollection(folded.collection);
    const version = edited.libraries[0]!.slides[0]!.versions[0]!;
    version.pinned = true;
    version.note = 'Client feedback';

    const ops = diffCollectionToOps(folded.state, edited, {
      deckHashes: new Map(),
    });
    expect(ops.map((op) => op.kind)).toEqual(['slide.version.annotate']);
    expect(ops[0]?.kind).toBe('slide.version.annotate');
    if (ops[0]?.kind === 'slide.version.annotate') {
      expect(ops[0].payload).toMatchObject({
        libraryId: 'lib-1',
        slideId: 's1',
        pinned: true,
        note: 'Client feedback',
      });
    }

    const writer = makeDevice('device-b', { now: 2_000 });
    const layer = writer.emitBatch(ops);
    const after = foldLayerDocuments([...base.layers, layer], [], {
      activeId: 'lib-1',
    });
    const projected = after.collection.libraries[0]!.slides[0]!.versions;
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({
      pinned: true,
      note: 'Client feedback',
      notes: ['Speaker cue one', 'Speaker cue two'],
    });

    const cleared = cloneCollection(after.collection);
    const clearedVersion = cleared.libraries[0]!.slides[0]!.versions[0]!;
    delete clearedVersion.pinned;
    delete clearedVersion.note;
    const clearOps = diffCollectionToOps(after.state, cleared, {
      deckHashes: new Map(),
    });
    expect(clearOps.map((op) => op.kind)).toEqual(['slide.version.annotate']);
    const clearLayer = makeDevice('device-c', { now: 3_000 }).emitBatch(clearOps);
    const clearedResult = foldLayerDocuments([...base.layers, layer, clearLayer], [], {
      activeId: 'lib-1',
    });
    const clearedProjected =
      clearedResult.collection.libraries[0]!.slides[0]!.versions[0]!;
    expect(clearedProjected.pinned).toBeUndefined();
    expect(clearedProjected.note).toBeUndefined();
  });
});
