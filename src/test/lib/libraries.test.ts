import { describe, expect, it } from 'vitest';
import type { Slide } from '../../lib/types.ts';
import {
  activeLibrary,
  addLibrary,
  createCollection,
  removeLibrary,
  renameLibrary,
  selectLibrary,
  updateActive,
} from '../../lib/libraries.ts';

const NOW = new Date('2026-05-01T10:00:00Z');

const slide: Slide = {
  id: 's1',
  number: 1,
  tagIds: [],
  visual: 'text',
  versions: [{ version: 1, updatedAt: NOW.toISOString(), title: 'One', body: ['a'] }],
};

describe('libraries', () => {
  it('starts with one empty active library', () => {
    const collection = createCollection(NOW);
    expect(collection.libraries).toHaveLength(1);
    expect(activeLibrary(collection).slides).toEqual([]);
    expect(activeLibrary(collection).id).toBe(collection.activeId);
  });

  it('adds a new empty library and makes it active', () => {
    const collection = addLibrary(createCollection(NOW), 'Second', NOW);
    expect(collection.libraries).toHaveLength(2);
    expect(activeLibrary(collection).name).toBe('Second');
    expect(activeLibrary(collection).slides).toEqual([]);
  });

  it('keeps libraries isolated: slides never leak across them', () => {
    const two = addLibrary(createCollection(NOW), 'Second', NOW);
    const withSlide = updateActive(two, (library) => ({
      ...library,
      slides: [slide],
    }));

    // The first library is still empty.
    const firstId = two.libraries[0]!.id;
    const back = selectLibrary(withSlide, firstId);
    expect(activeLibrary(back).slides).toEqual([]);

    // The second still has the slide.
    const secondId = two.activeId;
    const second = selectLibrary(withSlide, secondId);
    expect(activeLibrary(second).slides).toEqual([slide]);
  });

  it('updateActive only touches the active library', () => {
    const two = addLibrary(createCollection(NOW), 'Second', NOW);
    const renamed = updateActive(two, (library) => ({ ...library, name: 'Renamed' }));
    expect(renamed.libraries[0]!.name).not.toBe('Renamed');
    expect(activeLibrary(renamed).name).toBe('Renamed');
  });

  it('ignores selecting an unknown library', () => {
    const collection = createCollection(NOW);
    expect(selectLibrary(collection, 'nope')).toBe(collection);
  });

  it('renames a library and ignores empty names', () => {
    const collection = createCollection(NOW);
    const id = collection.activeId;
    const renamed = renameLibrary(collection, id, '  Team library  ', NOW);
    expect(activeLibrary(renamed).name).toBe('Team library');
    expect(renameLibrary(renamed, id, '   ', NOW)).toBe(renamed);
  });

  it('removes a library but never the last one', () => {
    const two = addLibrary(createCollection(NOW), 'Second', NOW);
    const firstId = two.libraries[0]!.id;
    const removed = removeLibrary(two, firstId);
    expect(removed.libraries).toHaveLength(1);
    expect(removed.activeId).toBe(removed.libraries[0]!.id);
    expect(removeLibrary(removed, removed.libraries[0]!.id)).toBe(removed);
  });
});
