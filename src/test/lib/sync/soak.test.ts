import { canonicalJson } from '../../../lib/sync/canonical.ts';
import {
  applyOpInPlace,
  emptySyncState,
  foldLayerDocuments,
  hashSyncState,
  projectCollection,
  type OpPayloadMap,
  type SyncLayer,
} from '../../../lib/sync/index.ts';
import { createRng, makeDevice, shuffle, type TestDevice } from './helpers.ts';

function assertInvariants(collection: ReturnType<typeof projectCollection>): void {
  if (collection.libraries.length === 0) {
    expect(collection.activeId).toBe('');
  } else {
    expect(collection.libraries.some((lib) => lib.id === collection.activeId)).toBe(true);
  }
  for (const library of collection.libraries) {
    expect(typeof library.id).toBe('string');
    expect(new Set(library.tags.map((tag) => tag.id)).size).toBe(library.tags.length);
    for (const tag of library.tags) {
      expect(tag.title.trim()).not.toBe('');
      if (tag.aliases) {
        expect(new Set(tag.aliases.map((a) => a.toLowerCase())).size).toBe(
          tag.aliases.length,
        );
      }
    }
    expect(library.slides.map((slide) => slide.number)).toEqual(
      library.slides.map((_, index) => index + 1),
    );
    const slideIds = new Set(library.slides.map((slide) => slide.id));
    const appliedTags = new Set(library.tags.map((tag) => tag.id));
    for (const slide of library.slides) {
      expect(slide.versions.length).toBeGreaterThan(0);
      expect(slide.versions.map((v) => v.version)).toEqual(
        slide.versions.map((_, index) => index + 1),
      );
      expect(new Set(slide.tagIds).size).toBe(slide.tagIds.length);
      for (const tagId of slide.tagIds) expect(appliedTags.has(tagId)).toBe(true);
      if (slide.tagLinks) {
        expect(slide.tagLinks.map((link) => link.tagId)).toEqual(slide.tagIds);
      }
      const dismissed = new Set(slide.dismissedTagIds ?? []);
      for (const suggestion of slide.tagSuggestions ?? []) {
        expect(slide.tagIds).not.toContain(suggestion.tagId);
        expect(dismissed.has(suggestion.tagId)).toBe(false);
      }
      expect(new Set(slide.dismissedTagIds ?? []).size).toBe(
        (slide.dismissedTagIds ?? []).length,
      );
    }
    for (const pair of library.duplicateExclusions ?? []) {
      expect(pair.a < pair.b).toBe(true);
      expect(slideIds.has(pair.a)).toBe(true);
      expect(slideIds.has(pair.b)).toBe(true);
    }
    const pairs = library.duplicateExclusions ?? [];
    const keys = pairs.map((pair) => `${pair.a}\u0000${pair.b}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([...keys].sort());
  }
}

describe('Randomised soak/property tests', () => {
  it('converges and preserves invariants across long random multi-client histories and delivery orders', () => {
    const rng = createRng(20260101);
    const devices: TestDevice[] = [
      makeDevice('soak-a', { now: 10_000 }),
      makeDevice('soak-b', { now: 15_000 }),
      makeDevice('soak-c', { now: 5_000 }),
    ];
    const allLayers: SyncLayer[] = [];

    const base = devices[0]!;
    allLayers.push(
      base.emit('library.create', { libraryId: 'lib-1', name: 'Soak Library' }),
      base.emit('tag.create', { libraryId: 'lib-1', tagId: 't1', title: 'Tag One' }),
      base.emit('tag.create', { libraryId: 'lib-1', tagId: 't2', title: 'Tag Two' }),
      base.emit('tag.create', { libraryId: 'lib-1', tagId: 't3', title: 'Tag Three' }),
      base.emit('slides.import', {
        libraryId: 'lib-1',
        slides: ['s1', 's2', 's3'].map((id, index) => ({
          id,
          visual: index === 0 ? 'title' : index === 1 ? 'chart' : 'text',
          version: {
            updatedAt: `2026-01-01T00:00:0${index}Z`,
            title: `Slide ${index + 1}`,
            body: [`body ${index}`],
          },
          ...(index === 0 ? { tagIds: ['t1'] } : {}),
        })),
      }),
    );
    const baseManualAdd = base.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's2',
      tagId: 't2',
      source: 'manual',
    });
    allLayers.push(baseManualAdd);
    const manualAddId = baseManualAdd.ops[0]!.id;
    const baseSuggestion = base.emit('slide.tag.suggestion.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 't3',
      signal: 'topic',
      score: 0.45,
    });
    allLayers.push(baseSuggestion);
    const suggestionAddId = baseSuggestion.ops[0]!.id;

    const slideIds = ['s1', 's2', 's3'];
    const tagIds = ['t1', 't2', 't3'];
    const signals = ['section', 'divider', 'vocabulary', 'topic', 'similarity'] as const;
    const roles = ['title', 'agenda', 'divider', 'content', 'closing', 'legal', 'team'] as const;
    const contentTypes = ['text', 'chart', 'table', 'image', 'kpi', 'quote'] as const;
    const visuals = ['title', 'agenda', 'image', 'chart', 'donut', 'warning', 'leaf', 'gantt', 'checklist', 'table', 'kpi', 'quote', 'text'] as const;

    const pick = <T,>(values: readonly T[]): T => values[Math.floor(rng() * values.length)]!;

    const emitRandom = (device: TestDevice, index: number): void => {
      // Physical clock jumps both backwards and forwards.
      device.jumpNow(Math.floor(rng() * 1_200) - 400);
      const kind = Math.floor(rng() * 11);
      const libraryId = 'lib-1';
      const slideId = pick(slideIds);
      const tagId = pick(tagIds);
      let payload: { kind: keyof OpPayloadMap; payload: OpPayloadMap[keyof OpPayloadMap] };
      switch (kind) {
        case 0:
          payload = {
            kind: 'library.rename',
            payload: { libraryId, name: `Library ${index}` },
          };
          break;
        case 1:
          payload = {
            kind: 'tag.rename',
            payload: { libraryId, tagId, title: `Renamed ${index}` },
          };
          break;
        case 2:
          payload = {
            kind: 'tag.aliases.set',
            payload: {
              libraryId,
              tagId,
              aliases: [`Alias ${index}`, `Other ${index % 3}`],
            },
          };
          break;
        case 3:
          payload = {
            kind: 'slide.version.append',
            payload: {
              libraryId,
              slideId,
              version: {
                updatedAt: `2026-02-01T00:00:${String(index % 60).padStart(2, '0')}Z`,
                title: `Version ${index}`,
                body: [`line ${index}`],
              },
            },
          };
          break;
        case 4: {
          const auto = rng() < 0.5;
          payload = {
            kind: 'slide.tag.add',
            payload: {
              libraryId,
              slideId,
              tagId,
              source: auto ? 'auto' : 'manual',
              ...(auto
                ? {
                    signal: pick(signals),
                    score: Math.round(rng() * 10_000) / 10_000,
                  }
                : {}),
            },
          };
          break;
        }
        case 5:
          payload = {
            kind: 'slide.tag.suggestion.add',
            payload: {
              libraryId,
              slideId,
              tagId,
              signal: pick(signals),
              score: Math.round(rng() * 10_000) / 10_000,
              label: `Suggest ${index}`,
            },
          };
          break;
        case 6: {
          const field = rng() < 0.5 ? 'role' : 'contentType';
          payload =
            field === 'role'
              ? {
                  kind: 'slide.classification.override',
                  payload: {
                    libraryId,
                    slideId,
                    role: rng() < 0.2 ? null : pick(roles),
                  },
                }
              : {
                  kind: 'slide.classification.override',
                  payload: {
                    libraryId,
                    slideId,
                    contentType: rng() < 0.2 ? null : pick(contentTypes),
                  },
                };
          break;
        }
        case 7:
          payload = {
            kind: 'slide.visual.set',
            payload: { libraryId, slideId, visual: pick(visuals) },
          };
          break;
        case 8:
          payload = {
            kind: 'slide.imageLabel.set',
            payload: {
              libraryId,
              slideId,
              imageLabel: rng() < 0.2 ? null : `Label ${index}`,
            },
          };
          break;
        case 9: {
          const other = pick(slideIds.filter((id) => id !== slideId));
          payload = {
            kind: 'duplicate.exclude.add',
            payload: { libraryId, a: slideId, b: other },
          };
          break;
        }
        default:
          payload = {
            kind: 'tag.aliases.set',
            payload: { libraryId, tagId, aliases: [] },
          };
          break;
      }
      const layer = device.emit(payload.kind, payload.payload as never);
      allLayers.push(layer);
    };

    for (let i = 0; i < 48; i += 1) {
      const device = devices[Math.floor(rng() * devices.length)]!;
      emitRandom(device, i);
    }

    // Fixed observed-remove and dismissal operations referencing known add ids.
    const remover = devices[1]!;
    remover.jumpNow(2_000);
    allLayers.push(
      remover.emit('slide.tag.remove', {
        libraryId: 'lib-1',
        slideId: 's2',
        tagId: 't2',
        observedAddIds: [manualAddId],
      }),
    );
    const dismisser = devices[2]!;
    dismisser.jumpNow(3_000);
    allLayers.push(
      dismisser.emit('slide.tag.dismiss', {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 't3',
        observedSuggestionAddIds: [suggestionAddId],
      }),
    );

    // Emitter HLCs must remain strictly monotonic per device despite clock jumps.
    for (const device of devices) {
      for (let i = 1; i < device.layers.length; i += 1) {
        const prev = device.layers[i - 1]!.hlc;
        const next = device.layers[i]!.hlc;
        expect(
          next.wall > prev.wall ||
            (next.wall === prev.wall &&
              (next.counter > prev.counter ||
                (next.counter === prev.counter && next.deviceId > prev.deviceId))),
        ).toBe(true);
      }
    }

    const reference = foldLayerDocuments(allLayers);
    assertInvariants(reference.collection);

    // Deliver layers in random order with duplicates; after every merge the
    // incremental client state, projection and invariants must agree with a
    // fresh deterministic fold of everything delivered so far.
    const delivery = shuffle(allLayers, rng);
    const withDuplicates = shuffle(
      [...delivery, ...allLayers.filter(() => rng() < 0.25)],
      rng,
    );
    let incrementalState = emptySyncState();
    const appliedOpIds = new Set<string>();
    const delivered: SyncLayer[] = [];

    withDuplicates.forEach((layer, step) => {
      delivered.push(layer);
      for (const op of layer.ops) {
        if (appliedOpIds.has(op.id)) continue;
        appliedOpIds.add(op.id);
        applyOpInPlace(incrementalState, op);
      }
      if (step % 3 === 0 || step === withDuplicates.length - 1) {
        const fresh = foldLayerDocuments(delivered);
        expect(hashSyncState(incrementalState)).toBe(fresh.hash);
        expect(canonicalJson(projectCollection(incrementalState))).toBe(
          canonicalJson(fresh.collection),
        );
        assertInvariants(fresh.collection);

        const reverse = foldLayerDocuments([...delivered].reverse());
        expect(reverse.hash).toBe(fresh.hash);
        expect(reverse.collectionHash).toBe(fresh.collectionHash);
      }
    });

    const finalA = foldLayerDocuments(withDuplicates);
    const finalB = foldLayerDocuments(shuffle(allLayers, rng));
    expect(finalA.hash).toBe(reference.hash);
    expect(finalB.hash).toBe(reference.hash);
    expect(finalA.collectionHash).toBe(reference.collectionHash);
    assertInvariants(finalA.collection);
  });
});
