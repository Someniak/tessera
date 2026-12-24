import { BRAND } from '../brand.ts';
import type { SlideRepository, Tag } from '../lib/types.ts';
import { generatedId, numericSuffix } from '../lib/ids.ts';

/**
 * Topic tags available for filing slides. These are library configuration, not
 * sample content: a fresh library has the buckets but no slides in them.
 */
export const DEFAULT_TAGS: readonly Tag[] = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  { id: 'delivery', title: 'Delivery' },
];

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
 * A brand-new, empty library. The default tags are configuration, not content;
 * slides arrive by import or workspace import.
 */
export function buildRepository(now: Date = new Date(), name: string = BRAND.libraryName): SlideRepository {
  return {
    id: createLibraryId(),
    name,
    updatedAt: now.toISOString(),
    tags: DEFAULT_TAGS.map((tag) => ({ ...tag })),
    slides: [],
    snapshots: [],
  };
}
