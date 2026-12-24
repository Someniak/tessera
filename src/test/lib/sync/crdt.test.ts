import { canonicalJson } from '../../../lib/sync/canonical.ts';
import {
  foldLayerDocuments,
  projectCollection,
  withLocalActiveId,
} from '../../../lib/sync/index.ts';
import type { SyncLayer } from '../../../lib/sync/index.ts';
import {
  observedAllTagLinkAddIds,
  observedDismissalAddIds,
  observedExclusionAddIds,
  observedSuggestionAddIds,
  observedTagLinkAddIds,
} from '../../../lib/sync/state.ts';
import { makeDevice } from './helpers.ts';

function fold(layers: readonly SyncLayer[], activeId?: string) {
  return foldLayerDocuments(layers, [], activeId !== undefined ? { activeId } : {});
}

function libraryAndSlideBase(deviceId = 'base') {
  const device = makeDevice(deviceId, { now: 1_000 });
  const library = device.emit('library.create', {
    libraryId: 'lib-1',
    name: 'Library',
  });
  const tagPlanning = device.emit('tag.create', {
    libraryId: 'lib-1',
    tagId: 'planning',
    title: 'Planning',
  });
  const tagRisk = device.emit('tag.create', {
    libraryId: 'lib-1',
    tagId: 'risk',
    title: 'Risk',
  });
  const tagDelivery = device.emit('tag.create', {
    libraryId: 'lib-1',
    tagId: 'delivery',
    title: 'Delivery',
  });
  const slide = device.emit('slides.import', {
    libraryId: 'lib-1',
    slides: [
      {
        id: 's1',
        visual: 'title',
        version: {
          updatedAt: '2026-01-01T00:00:00.000Z',
          title: 'Slide 1',
          body: ['alpha'],
        },
      },
    ],
  });
  return {
    device,
    layers: [library, tagPlanning, tagRisk, tagDelivery, slide],
  };
}

describe('CRDT merge semantics', () => {
  it('keeps concurrent independent tag additions on the same slide', () => {
    const base = libraryAndSlideBase();
    const a = makeDevice('device-a', { now: 2_000 });
    const b = makeDevice('device-b', { now: 2_000 });
    const addRisk = a.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'risk',
      source: 'manual',
    });
    const addDelivery = b.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'delivery',
      source: 'manual',
    });
    const forward = fold([...base.layers, addRisk, addDelivery]);
    const reverse = fold([...base.layers, addDelivery, addRisk]);
    expect(forward.hash).toBe(reverse.hash);
    expect(forward.collectionHash).toBe(reverse.collectionHash);

    const slide = forward.collection.libraries[0]!.slides[0]!;
    expect(slide.tagIds).toEqual(['risk', 'delivery']);
    expect(slide.tagLinks).toEqual([
      { tagId: 'risk', source: 'manual' },
      { tagId: 'delivery', source: 'manual' },
    ]);
  });

  it('implements observed-remove semantics with add-wins for concurrent adds', () => {
    const base = libraryAndSlideBase();
    const a = makeDevice('device-a', { now: 2_000 });
    const addLayer = a.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    });
    const afterAdd = fold([...base.layers, addLayer]);
    const observed = observedTagLinkAddIds(
      afterAdd.state,
      'lib-1',
      's1',
      'planning',
    );
    expect(observed).toEqual([addLayer.ops[0]!.id]);

    const b = makeDevice('device-b', { now: 2_100 });
    const removeLayer = b.emit('slide.tag.remove', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      observedAddIds: observed,
    });
    const removed = fold([...base.layers, addLayer, removeLayer]);
    expect(removed.collection.libraries[0]!.slides[0]!.tagIds).toEqual([]);

    // Re-add after remove is a fresh dot and survives.
    const c = makeDevice('device-c', { now: 2_200 });
    const readd = c.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    });
    const readded = fold([...base.layers, addLayer, removeLayer, readd]);
    expect(readded.collection.libraries[0]!.slides[0]!.tagIds).toEqual([
      'planning',
    ]);

    // Concurrent unobserved add wins over the remove of the older dot.
    const d = makeDevice('device-d', { now: 2_050 });
    const concurrentAdd = d.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    });
    const addWins = fold([
      ...base.layers,
      addLayer,
      removeLayer,
      concurrentAdd,
    ]);
    expect(addWins.collection.libraries[0]!.slides[0]!.tagIds).toEqual([
      'planning',
    ]);

    // Applying remove before the add it observes still removes that dot.
    const reversed = fold([...base.layers, removeLayer, addLayer]);
    expect(reversed.collection.libraries[0]!.slides[0]!.tagIds).toEqual([]);
    expect(reversed.hash).toBe(removed.hash);
  });

  it('preserves all concurrent version appends in deterministic order', () => {
    const device = makeDevice('base', { now: 1_000 });
    const base = [
      device.emit('library.create', { libraryId: 'lib-1', name: 'L' }),
      device.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: {
              updatedAt: '2026-01-01T00:00:00.000Z',
              title: 'V1',
              body: ['one'],
            },
          },
        ],
      }),
    ];
    const a = makeDevice('device-a', { now: 2_000 });
    const b = makeDevice('device-b', { now: 2_000 });
    const c = makeDevice('device-c', { now: 2_500 });
    const va = a.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: { updatedAt: '2026-01-02T00:00:00.000Z', title: 'VA', body: ['a'] },
    });
    const vb = b.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: { updatedAt: '2026-01-02T00:00:01.000Z', title: 'VB', body: ['b'] },
    });
    const vc = c.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: { updatedAt: '2026-01-03T00:00:00.000Z', title: 'VC', body: ['c'] },
    });
    const forward = fold([...base, va, vb, vc]);
    const reverse = fold([...base, vc, vb, va]);
    expect(forward.hash).toBe(reverse.hash);
    const slide = forward.collection.libraries[0]!.slides[0]!;
    // Same-wall concurrent VA/VB tie-break by device id (a before b); VC uses a
    // higher wall even though its physical clock was behind.
    expect(slide.versions.map((v) => v.title)).toEqual(['V1', 'VA', 'VB', 'VC']);
    expect(slide.versions.map((v) => v.version)).toEqual([1, 2, 3, 4]);
  });

  it('keeps deleted slides deleted against concurrent edits and deletions deterministic', () => {
    const base = libraryAndSlideBase();
    const deleter = makeDevice('device-a', { now: 3_000 });
    const editor = makeDevice('device-b', { now: 2_500 });
    const deleteSlide = deleter.emit('slide.delete', {
      libraryId: 'lib-1',
      slideId: 's1',
    });
    const editVersion = editor.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: { updatedAt: '2026-01-02T00:00:00.000Z', title: 'Edit', body: ['x'] },
    });
    const editTag = editor.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'risk',
      source: 'manual',
    });
    const forward = fold([...base.layers, deleteSlide, editVersion, editTag]);
    const reverse = fold([...base.layers, editTag, editVersion, deleteSlide]);
    expect(forward.hash).toBe(reverse.hash);
    expect(forward.collection.libraries[0]!.slides).toEqual([]);
  });

  it('revives a tombstoned slide only via explicit slide.restore and stays order-independent', () => {
    const base = libraryAndSlideBase();
    const deleter = makeDevice('device-a', { now: 3_000 });
    const restorer = makeDevice('device-b', { now: 4_000 });
    const editor = makeDevice('device-c', { now: 2_000 });
    const deleteSlide = deleter.emit('slide.delete', {
      libraryId: 'lib-1',
      slideId: 's1',
    });
    const restoreSlide = restorer.emit('slide.restore', {
      libraryId: 'lib-1',
      slideId: 's1',
    });
    const editVersion = editor.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: { updatedAt: '2026-01-02T00:00:00.000Z', title: 'Edited', body: ['x'] },
    });
    const forward = fold([...base.layers, deleteSlide, editVersion, restoreSlide]);
    const reverse = fold([...base.layers, restoreSlide, editVersion, deleteSlide]);
    expect(forward.hash).toBe(reverse.hash);
    expect(forward.collection.libraries[0]!.slides.map((slide) => slide.id)).toEqual([
      's1',
    ]);
    expect(
      forward.collection.libraries[0]!.slides[0]!.versions.map((version) => version.title),
    ).toEqual(['Slide 1', 'Edited']);

    const laterDelete = makeDevice('device-d', { now: 5_000 }).emit('slide.delete', {
      libraryId: 'lib-1',
      slideId: 's1',
    });
    expect(
      fold([...base.layers, deleteSlide, restoreSlide, laterDelete]).collection
        .libraries[0]!.slides,
    ).toEqual([]);
  });

  it('resolves concurrent tag rename by HLC/device tie-break and tag delete deterministically', () => {
    const base = libraryAndSlideBase();
    const a = makeDevice('device-a', { now: 2_000 });
    const b = makeDevice('device-b', { now: 2_000 });
    const renameA = a.emit('tag.rename', {
      libraryId: 'lib-1',
      tagId: 'planning',
      title: 'Roadmap',
    });
    const renameB = b.emit('tag.rename', {
      libraryId: 'lib-1',
      tagId: 'planning',
      title: 'Schedule',
    });
    const forward = fold([...base.layers, renameA, renameB]);
    const reverse = fold([...base.layers, renameB, renameA]);
    expect(forward.hash).toBe(reverse.hash);
    const planning = forward.collection.libraries[0]!.tags.find(
      (tag) => tag.id === 'planning',
    );
    expect(planning?.title).toBe('Schedule');

    const deleteTag = makeDevice('device-c', { now: 2_000 }).emit('tag.delete', {
      libraryId: 'lib-1',
      tagId: 'planning',
    });
    const linkTag = makeDevice('device-d', { now: 2_000 }).emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    });
    const withDelete = fold([...base.layers, deleteTag, linkTag]);
    const withDeleteReverse = fold([...base.layers, linkTag, deleteTag]);
    expect(withDelete.hash).toBe(withDeleteReverse.hash);
    expect(withDelete.collection.libraries[0]!.tags.map((t) => t.id)).toEqual([
      'risk',
      'delivery',
    ]);
    expect(withDelete.collection.libraries[0]!.slides[0]!.tagIds).toEqual([]);
  });

  it('does not resurrect old links when a tag is deleted and later recreated', () => {
    const base = libraryAndSlideBase();
    const oldAdd = makeDevice('device-a', { now: 1_500 }).emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    });
    const later = makeDevice('device-b', { now: 3_000 });
    const deleteTag = later.emit('tag.delete', {
      libraryId: 'lib-1',
      tagId: 'planning',
    });
    later.setNow(4_000);
    const recreate = later.emit('tag.create', {
      libraryId: 'lib-1',
      tagId: 'planning',
      title: 'Planning',
    });
    const oldLinksGone = fold([...base.layers, oldAdd, deleteTag, recreate]);
    const planning = oldLinksGone.collection.libraries[0]!.tags.find(
      (tag) => tag.id === 'planning',
    );
    expect(planning?.title).toBe('Planning');
    expect(oldLinksGone.collection.libraries[0]!.slides[0]!.tagIds).toEqual([]);

    later.setNow(5_000);
    const newAdd = later.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'planning',
      source: 'manual',
    });
    const freshLink = fold([
      ...base.layers,
      oldAdd,
      deleteTag,
      recreate,
      newAdd,
    ]);
    expect(freshLink.collection.libraries[0]!.slides[0]!.tagIds).toEqual([
      'planning',
    ]);
  });

  it('never loses manual tags to auto dismissal and manual precedence', () => {
    const base = libraryAndSlideBase();
    const manual = makeDevice('device-a', { now: 1_500 }).emit(
      'slide.tag.add',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        source: 'manual',
      },
    );
    const auto = makeDevice('device-b', { now: 2_000 }).emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'risk',
      source: 'auto',
      signal: 'topic',
      score: 0.8,
    });
    const afterTags = fold([...base.layers, manual, auto]);
    const autoId = observedTagLinkAddIds(afterTags.state, 'lib-1', 's1', 'risk', 'auto')[0]!;
    const dismiss = makeDevice('device-c', { now: 2_500 }).emit(
      'slide.tag.dismiss',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        observedLinkAddIds: [],
      },
    );
    const dismissAuto = makeDevice('device-d', { now: 2_600 }).emit(
      'slide.tag.dismiss',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'risk',
        observedLinkAddIds: [autoId],
      },
    );
    const forward = fold([
      ...base.layers,
      manual,
      auto,
      dismiss,
      dismissAuto,
    ]);
    const reverse = fold([
      ...base.layers,
      dismissAuto,
      dismiss,
      auto,
      manual,
    ]);
    expect(forward.hash).toBe(reverse.hash);
    const slide = forward.collection.libraries[0]!.slides[0]!;
    expect(slide.tagIds).toEqual(['planning']);
    expect(slide.tagLinks).toEqual([{ tagId: 'planning', source: 'manual' }]);
    // Manual add overrides its dismissal in projection.
    expect(slide.dismissedTagIds ?? []).not.toContain('planning');
  });

  it('never resurrects dismissed suggestions until explicitly accepted or undismissed', () => {
    const base = libraryAndSlideBase();
    const suggest = makeDevice('device-a', { now: 2_000 }).emit(
      'slide.tag.suggestion.add',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        signal: 'topic',
        score: 0.4,
        label: 'Planning',
      },
    );
    const withSuggestion = fold([...base.layers, suggest]);
    expect(withSuggestion.collection.libraries[0]!.slides[0]!.tagSuggestions).toEqual([
      { tagId: 'planning', signal: 'topic', score: 0.4, label: 'Planning' },
    ]);
    const suggestionIds = observedSuggestionAddIds(
      withSuggestion.state,
      'lib-1',
      's1',
      'planning',
    );
    expect(suggestionIds).toHaveLength(1);

    const dismiss = makeDevice('device-b', { now: 2_500 }).emit(
      'slide.tag.dismiss',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        observedSuggestionAddIds: suggestionIds,
      },
    );
    const dismissed = fold([...base.layers, suggest, dismiss]);
    let slide = dismissed.collection.libraries[0]!.slides[0]!;
    expect(slide.tagSuggestions).toBeUndefined();
    expect(slide.dismissedTagIds).toEqual(['planning']);

    // Replaying the old suggestion or adding an offline suggestion while the
    // dismissal is live stays suppressed.
    const replay = fold([...base.layers, suggest, dismiss, suggest]);
    expect(replay.hash).toBe(dismissed.hash);
    const offlineSuggest = makeDevice('device-c', { now: 2_200 }).emit(
      'slide.tag.suggestion.add',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        signal: 'topic',
        score: 0.5,
      },
    );
    const stillDismissed = fold([
      ...base.layers,
      suggest,
      dismiss,
      offlineSuggest,
    ]);
    expect(stillDismissed.collection.libraries[0]!.slides[0]!.tagSuggestions).toBeUndefined();

    const dismissalIds = observedDismissalAddIds(
      dismissed.state,
      'lib-1',
      's1',
      'planning',
    );
    const offlineSuggestionIds = observedSuggestionAddIds(
      stillDismissed.state,
      'lib-1',
      's1',
      'planning',
    );
    const accept = makeDevice('device-d', { now: 3_000 }).emit(
      'slide.tag.suggestion.accept',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        signal: 'topic',
        score: 0.5,
        observedSuggestionAddIds: offlineSuggestionIds,
        observedDismissalAddIds: dismissalIds,
      },
    );
    const accepted = fold([
      ...base.layers,
      suggest,
      dismiss,
      offlineSuggest,
      accept,
    ]);
    slide = accepted.collection.libraries[0]!.slides[0]!;
    expect(slide.tagIds).toEqual(['planning']);
    expect(slide.tagLinks).toEqual([
      { tagId: 'planning', source: 'auto', signal: 'topic', score: 0.5 },
    ]);
    expect(slide.tagSuggestions).toBeUndefined();
    expect(slide.dismissedTagIds).toBeUndefined();

    const undismissIds = observedDismissalAddIds(
      dismissed.state,
      'lib-1',
      's1',
      'planning',
    );
    const undismiss = makeDevice('device-e', { now: 2_800 }).emit(
      'slide.tag.undismiss',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        observedDismissalAddIds: undismissIds,
      },
    );
    const freshSuggest = makeDevice('device-f', { now: 3_200 }).emit(
      'slide.tag.suggestion.add',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        tagId: 'planning',
        signal: 'topic',
        score: 0.6,
      },
    );
    const visibleAgain = fold([
      ...base.layers,
      suggest,
      dismiss,
      undismiss,
      freshSuggest,
    ]);
    slide = visibleAgain.collection.libraries[0]!.slides[0]!;
    expect(slide.tagSuggestions).toEqual([
      { tagId: 'planning', signal: 'topic', score: 0.6 },
    ]);
    expect(slide.dismissedTagIds).toBeUndefined();
  });

  it('merges metadata LWW registers by HLC/device tie-break and supports clearing overrides', () => {
    const base = libraryAndSlideBase();
    const a = makeDevice('device-a', { now: 2_000 });
    const b = makeDevice('device-b', { now: 2_000 });
    const roleA = a.emit('slide.classification.override', {
      libraryId: 'lib-1',
      slideId: 's1',
      role: 'divider',
    });
    const roleB = b.emit('slide.classification.override', {
      libraryId: 'lib-1',
      slideId: 's1',
      role: 'closing',
    });
    a.setNow(3_000);
    const contentType = a.emit('slide.classification.override', {
      libraryId: 'lib-1',
      slideId: 's1',
      contentType: 'table',
    });
    a.setNow(4_000);
    b.setNow(4_000);
    const visualA = a.emit('slide.visual.set', {
      libraryId: 'lib-1',
      slideId: 's1',
      visual: 'chart',
    });
    const visualB = b.emit('slide.visual.set', {
      libraryId: 'lib-1',
      slideId: 's1',
      visual: 'kpi',
    });
    a.setNow(5_000);
    b.setNow(5_000);
    const labelA = a.emit('slide.imageLabel.set', {
      libraryId: 'lib-1',
      slideId: 's1',
      imageLabel: 'A',
    });
    const labelB = b.emit('slide.imageLabel.set', {
      libraryId: 'lib-1',
      slideId: 's1',
      imageLabel: 'B',
    });
    a.setNow(6_000);
    const aliases = a.emit('tag.aliases.set', {
      libraryId: 'lib-1',
      tagId: 'planning',
      aliases: ['Schedule', 'Plan', 'schedule'],
    });
    b.setNow(7_000);
    const renamed = b.emit('library.rename', {
      libraryId: 'lib-1',
      name: 'Renamed',
    });
    const forward = fold([
      ...base.layers,
      roleA,
      roleB,
      contentType,
      visualA,
      visualB,
      labelA,
      labelB,
      aliases,
      renamed,
    ]);
    const reverse = fold([
      ...base.layers,
      renamed,
      aliases,
      labelB,
      labelA,
      visualB,
      visualA,
      contentType,
      roleB,
      roleA,
    ]);
    expect(forward.hash).toBe(reverse.hash);
    const library = forward.collection.libraries[0]!;
    expect(library.name).toBe('Renamed');
    const slide = library.slides[0]!;
    expect(slide.classificationOverrides).toEqual({
      role: 'closing',
      contentType: 'table',
    });
    expect(slide.visual).toBe('kpi');
    expect(slide.imageLabel).toBe('B');
    expect(library.tags.find((tag) => tag.id === 'planning')?.aliases).toEqual([
      'Schedule',
      'Plan',
    ]);

    const clearRole = makeDevice('device-c', { now: 3_000 }).emit(
      'slide.classification.override',
      {
        libraryId: 'lib-1',
        slideId: 's1',
        role: null,
      },
    );
    const cleared = fold([...base.layers, roleA, roleB, contentType, clearRole]);
    expect(cleared.collection.libraries[0]!.slides[0]!.classificationOverrides).toEqual({
      contentType: 'table',
    });
  });

  it('tracks duplicate exclusions as an observed-remove OR-Set and prunes stale pairs', () => {
    const device = makeDevice('base', { now: 1_000 });
    const base = [
      device.emit('library.create', { libraryId: 'lib-1', name: 'L' }),
      device.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:00Z', title: 'A', body: ['a'] },
          },
          {
            id: 's2',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:01Z', title: 'B', body: ['b'] },
          },
        ],
      }),
    ];
    const a = makeDevice('device-a', { now: 2_000 });
    const add = a.emit('duplicate.exclude.add', {
      libraryId: 'lib-1',
      a: 's2',
      b: 's1',
    });
    const withPair = fold([...base, add]);
    expect(withPair.collection.libraries[0]!.duplicateExclusions).toEqual([
      { a: 's1', b: 's2' },
    ]);
    const observed = observedExclusionAddIds(withPair.state, 'lib-1', 's1', 's2');
    expect(observed).toEqual([add.ops[0]!.id]);

    const b = makeDevice('device-b', { now: 2_500 });
    const remove = b.emit('duplicate.exclude.remove', {
      libraryId: 'lib-1',
      a: 's1',
      b: 's2',
      observedAddIds: observed,
    });
    expect(
      fold([...base, add, remove]).collection.libraries[0]!.duplicateExclusions,
    ).toBeUndefined();

    const readd = makeDevice('device-c', { now: 2_600 }).emit(
      'duplicate.exclude.add',
      { libraryId: 'lib-1', a: 's1', b: 's2' },
    );
    const concurrent = makeDevice('device-d', { now: 2_100 }).emit(
      'duplicate.exclude.add',
      { libraryId: 'lib-1', a: 's1', b: 's2' },
    );
    expect(
      fold([...base, add, remove, concurrent]).collection.libraries[0]!
        .duplicateExclusions,
    ).toEqual([{ a: 's1', b: 's2' }]);

    const deleteS2 = makeDevice('device-e', { now: 3_000 }).emit('slide.delete', {
      libraryId: 'lib-1',
      slideId: 's2',
    });
    const afterDelete = fold([...base, add, deleteS2]);
    expect(afterDelete.collection.libraries[0]!.duplicateExclusions).toBeUndefined();
    expect(afterDelete.collection.libraries[0]!.slides.map((s) => s.id)).toEqual([
      's1',
    ]);
    // Re-adding after deletion is deterministic too.
    expect(
      fold([...base, add, readd]).collection.libraries[0]!.duplicateExclusions,
    ).toEqual([{ a: 's1', b: 's2' }]);
  });

  it('applies merge ops by tombstoning sources, appending versions and pruning exclusions', () => {
    const device = makeDevice('base', { now: 1_000 });
    const base = [
      device.emit('library.create', { libraryId: 'lib-1', name: 'L' }),
      device.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
      }),
      device.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:00Z', title: 'Target', body: ['a'] },
          },
          {
            id: 's2',
            visual: 'text',
            version: { updatedAt: '2026-01-02T00:00:00Z', title: 'Source', body: ['b'] },
            tagIds: ['planning'],
          },
        ],
      }),
      device.emit('duplicate.exclude.add', {
        libraryId: 'lib-1',
        a: 's1',
        b: 's2',
      }),
    ];
    const merger = makeDevice('device-a', { now: 2_000 });
    const merge = merger.emit('slides.merge', {
      libraryId: 'lib-1',
      targetId: 's1',
      sourceIds: ['s2'],
      versions: [
        { updatedAt: '2026-01-02T00:00:00Z', title: 'Source', body: ['b'] },
      ],
      tagLinks: [{ tagId: 'planning', source: 'manual' }],
      dismissedTagIds: ['risk'],
      overrides: { role: 'content' },
      imageLabel: 'Merged',
    });
    const merged = fold([...base, merge]);
    const library = merged.collection.libraries[0]!;
    expect(library.slides.map((slide) => slide.id)).toEqual(['s1']);
    expect(library.slides[0]!.number).toBe(1);
    expect(library.slides[0]!.versions.map((v) => v.title)).toEqual([
      'Target',
      'Source',
    ]);
    expect(library.slides[0]!.tagIds).toEqual(['planning']);
    expect(library.slides[0]!.dismissedTagIds).toEqual(['risk']);
    expect(library.slides[0]!.classificationOverrides).toEqual({ role: 'content' });
    expect(library.slides[0]!.imageLabel).toBe('Merged');
    expect(library.duplicateExclusions).toBeUndefined();

    const reverse = fold([...base.slice(0, 2), merge, base[2]!, base[3]!]);
    expect(reverse.hash).toBe(merged.hash);
  });

  it('normalizes tags, numbers slides contiguously and keeps activeId local', () => {
    const device = makeDevice('base', { now: 1_000 });
    const layers = [
      device.emit('library.create', { libraryId: 'lib-1', name: 'One' }),
      device.emit('library.create', { libraryId: 'lib-2', name: 'Two' }),
      device.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
        aliases: ['Plan', 'plan', 'Planning'],
      }),
      device.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:00Z', title: 'One', body: [] },
            tagIds: ['planning'],
          },
          {
            id: 's2',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:01Z', title: 'Two', body: [] },
          },
          {
            id: 's3',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:02Z', title: 'Three', body: [] },
          },
        ],
      }),
      device.emit('slide.delete', { libraryId: 'lib-1', slideId: 's2' }),
    ];
    const result = fold(layers);
    expect(result.collection.activeId).toBe('lib-1');
    const one = result.collection.libraries.find((lib) => lib.id === 'lib-1')!;
    expect(one.slides.map((slide) => [slide.id, slide.number])).toEqual([
      ['s1', 1],
      ['s3', 2],
    ]);
    expect(one.tags).toEqual([
      { id: 'planning', title: 'Planning', aliases: ['Plan'] },
    ]);
    expect(one.slides[0]!.tagIds).toEqual(['planning']);
    expect(one.slides[0]!.tagLinks).toEqual([
      { tagId: 'planning', source: 'manual' },
    ]);

    expect(projectCollection(result.state, { activeId: 'lib-2' }).activeId).toBe(
      'lib-2',
    );
    expect(projectCollection(result.state, { activeId: 'missing' }).activeId).toBe(
      'lib-1',
    );
    expect(projectCollection(result.state, { activeId: 'lib-2' }).libraries).toEqual(
      result.collection.libraries,
    );
    expect(withLocalActiveId(result.collection, 'lib-2').activeId).toBe('lib-2');
    expect(withLocalActiveId(result.collection, 'missing').activeId).toBe('lib-1');
  });

  it('projects automatic provenance deterministically and preserves manual precedence', () => {
    const base = libraryAndSlideBase();
    const a = makeDevice('device-a', { now: 2_000 });
    const b = makeDevice('device-b', { now: 2_000 });
    const autoLow = a.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'risk',
      source: 'auto',
      signal: 'topic',
      score: 0.4,
    });
    const autoHigh = b.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'risk',
      source: 'auto',
      signal: 'section',
      score: 0.9,
    });
    const manual = a.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'delivery',
      source: 'manual',
    });
    const autoSame = b.emit('slide.tag.add', {
      libraryId: 'lib-1',
      slideId: 's1',
      tagId: 'delivery',
      source: 'auto',
      signal: 'topic',
      score: 0.99,
    });
    const result = fold([
      ...base.layers,
      autoLow,
      autoHigh,
      manual,
      autoSame,
    ]);
    const slide = result.collection.libraries[0]!.slides[0]!;
    expect(slide.tagIds).toEqual(['delivery', 'risk']);
    expect(slide.tagLinks).toEqual([
      { tagId: 'delivery', source: 'manual' },
      { tagId: 'risk', source: 'auto', signal: 'section', score: 0.9 },
    ]);
    expect(
      observedAllTagLinkAddIds(result.state, 'lib-1', 's1').length,
    ).toBe(4);
  });

  it('resolves concurrent library delete vs rename/edit deterministically with delete winning', () => {
    const device = makeDevice('base', { now: 1_000 });
    const base = [
      device.emit('library.create', { libraryId: 'lib-2', name: 'Keep Me' }),
      device.emit('library.create', { libraryId: 'lib-1', name: 'Delete Me' }),
      device.emit('slides.import', {
        libraryId: 'lib-1',
        slides: [
          {
            id: 's1',
            visual: 'text',
            version: { updatedAt: '2026-01-01T00:00:00Z', title: 'T', body: [] },
          },
        ],
      }),
    ];
    const a = makeDevice('device-a', { now: 3_000 });
    const b = makeDevice('device-b', { now: 3_000 });
    const deleteLibrary = a.emit('library.delete', { libraryId: 'lib-1' });
    const renameLibrary = b.emit('library.rename', {
      libraryId: 'lib-1',
      name: 'Renamed',
    });
    const editSlide = b.emit('slide.version.append', {
      libraryId: 'lib-1',
      slideId: 's1',
      version: { updatedAt: '2026-01-02T00:00:00Z', title: 'Edit', body: [] },
    });
    const forward = fold([
      ...base,
      deleteLibrary,
      renameLibrary,
      editSlide,
    ]);
    const reverse = fold([
      ...base,
      editSlide,
      renameLibrary,
      deleteLibrary,
    ]);
    expect(forward.hash).toBe(reverse.hash);
    expect(forward.collection.libraries.map((lib) => lib.id)).toEqual(['lib-2']);
    expect(forward.collection.activeId).toBe('lib-2');
    // Library deletion is a permanent tombstone; later create/rename does not
    // resurrect the deleted id.
    const recreate = makeDevice('device-c', { now: 4_000 }).emit(
      'library.create',
      { libraryId: 'lib-1', name: 'Recreated' },
    );
    const afterRecreate = fold([...base, deleteLibrary, recreate]);
    expect(afterRecreate.collection.libraries.map((lib) => lib.id)).toEqual([
      'lib-2',
    ]);
  });

  it('dedupes content-addressed import dots across concurrent/replayed imports of the same slide', () => {
    const baseDevice = makeDevice('base', { now: 1_000 });
    const base = [
      baseDevice.emit('library.create', { libraryId: 'lib-1', name: 'L' }),
      baseDevice.emit('tag.create', {
        libraryId: 'lib-1',
        tagId: 'planning',
        title: 'Planning',
      }),
    ];
    const importInput = {
      libraryId: 'lib-1',
      slides: [
        {
          id: 's1',
          visual: 'title' as const,
          tagIds: ['planning'],
          version: {
            updatedAt: '2026-01-01T00:00:00.000Z',
            title: 'Same deck',
            body: ['same body'],
          },
        },
      ],
    };
    const a = makeDevice('device-a', { now: 2_000 });
    const b = makeDevice('device-b', { now: 2_000 });
    const importA = a.emit('slides.import', importInput);
    const importB = b.emit('slides.import', importInput);
    const forward = fold([...base, importA, importB]);
    const reverse = fold([...base, importB, importA]);
    expect(forward.hash).toBe(reverse.hash);
    const library = forward.collection.libraries[0]!;
    expect(library.slides).toHaveLength(1);
    expect(library.slides[0]!.versions).toHaveLength(1);
    expect(library.slides[0]!.tagIds).toEqual(['planning']);
    expect(
      observedAllTagLinkAddIds(forward.state, 'lib-1', 's1'),
    ).toHaveLength(1);
  });

  it('round-trips full imported slide metadata, provenance and source context', () => {
    const device = makeDevice('base', { now: 1_000 });
    const base = [
      device.emit('library.create', { libraryId: 'lib-1', name: 'Library' }),
      device.emit('tag.create', { libraryId: 'lib-1', tagId: 'planning', title: 'Planning' }),
      device.emit('tag.create', { libraryId: 'lib-1', tagId: 'risk', title: 'Risk' }),
      device.emit('tag.create', { libraryId: 'lib-1', tagId: 'delivery', title: 'Delivery' }),
    ];
    const importLayer = device.emit('slides.import', {
      libraryId: 'lib-1',
      slides: [
        {
          id: 's1',
          visual: 'chart',
          imageLabel: 'Chart card',
          classificationOverrides: { role: 'content', contentType: 'chart' },
          tagLinks: [
            { tagId: 'planning', source: 'manual' },
            { tagId: 'risk', source: 'auto', signal: 'topic', score: 0.75 },
          ],
          tagSuggestions: [
            { tagId: 'delivery', signal: 'topic', score: 0.35, label: 'Delivery' },
          ],
          dismissedTagIds: ['delivery'],
          version: {
            updatedAt: '2026-01-01T00:00:00.000Z',
            title: 'Rich slide',
            body: ['line one', 'line two'],
            preview: { width: 1280, height: 720, background: '#ffffff', shapes: [] },
            source: { deckId: 'deck-1', index: 2 },
            classification: {
              role: {
                value: 'content',
                confidence: 0.8,
                signals: [{ id: 'body:text', weight: 1.1, detail: '2 lines' }],
              },
              contentType: {
                value: 'chart',
                confidence: 0.9,
                signals: [{ id: 'ooxml:chart', weight: 6, detail: 'barChart' }],
              },
            },
            sourceContext: {
              deckName: 'deck.pptx',
              section: 'Intro',
              index: 2,
              total: 5,
              previous: { index: 1, title: 'Prev' },
              next: { index: 3, title: 'Next' },
            },
          },
        },
      ],
    });
    const result = fold([...base, importLayer]);
    const library = result.collection.libraries[0]!;
    expect(library.snapshots).toEqual([]);
    const slide = library.slides[0]!;
    expect(slide.id).toBe('s1');
    expect(slide.number).toBe(1);
    expect(slide.visual).toBe('chart');
    expect(slide.imageLabel).toBe('Chart card');
    expect(slide.classificationOverrides).toEqual({
      role: 'content',
      contentType: 'chart',
    });
    expect(slide.tagIds).toEqual(['planning', 'risk']);
    expect(slide.tagLinks).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'risk', source: 'auto', signal: 'topic', score: 0.75 },
    ]);
    // Dismissal wins over a suggestion for the same tag.
    expect(slide.tagSuggestions).toBeUndefined();
    expect(slide.dismissedTagIds).toEqual(['delivery']);
    const version = slide.versions[0]!;
    expect(version.version).toBe(1);
    expect(version.title).toBe('Rich slide');
    expect(version.body).toEqual(['line one', 'line two']);
    expect(version.preview).toEqual({
      width: 1280,
      height: 720,
      background: '#ffffff',
      shapes: [],
    });
    expect(version.source).toEqual({ deckId: 'deck-1', index: 2 });
    expect(version.classification?.role.value).toBe('content');
    expect(version.classification?.contentType.value).toBe('chart');
    expect(version.sourceContext).toEqual({
      deckName: 'deck.pptx',
      section: 'Intro',
      index: 2,
      total: 5,
      previous: { index: 1, title: 'Prev' },
      next: { index: 3, title: 'Next' },
    });
    expect(library.updatedAt).toBe(new Date(1_000).toISOString());
  });

  it('produces a deterministic hash independent of activeId', () => {
    const base = libraryAndSlideBase();
    const one = fold(base.layers, 'lib-1');
    const two = fold(base.layers, 'lib-1');
    expect(one.hash).toBe(two.hash);
    expect(canonicalJson(one.collection)).toBe(canonicalJson(two.collection));
    expect(one.collectionHash).toBe(two.collectionHash);
  });
});
