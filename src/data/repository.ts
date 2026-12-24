import { BRAND } from '../brand.ts';
import type { SlideRepository } from '../lib/types.ts';
import { generatedId, numericSuffix } from '../lib/ids.ts';

let counter = 0;

/** Keeps new library ids ahead of ids restored from local storage. */
export function adoptLibraryIds(ids: readonly string[]): void {
  for (const id of ids) counter = Math.max(counter, numericSuffix(id, 'library-'));
}

export function createLibraryId(): string {
  counter += 1;
  return generatedId('library', counter);
}

/**
 * A brand-new, empty library with an empty tag vocabulary. Tags grow from user
 * actions, accepted suggestions and section evolution; slides arrive by import
 * or workspace import. Existing libraries keep whatever tags they stored.
 */
export function buildRepository(now: Date = new Date(), name: string = BRAND.libraryName): SlideRepository {
  return {
    id: createLibraryId(),
    name,
    updatedAt: now.toISOString(),
    tags: [],
    slides: [],
    snapshots: [],
  };
}
