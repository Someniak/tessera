import { BRAND } from '../brand.ts';
import type { SlideRepository, Tag } from '../lib/types.ts';
import { numericSuffix } from '../lib/ids.ts';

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

/**
 * A brand-new, empty library. Nothing is persisted, so every load starts here;
 * slides arrive by import. Libraries are independent, so each one owns its own
 * slides, tags and snapshot history.
 */
export function buildRepository(now: Date = new Date(), name: string = BRAND.libraryName): SlideRepository {
  counter += 1;
  return {
    id: `library-${counter}`,
    name,
    updatedAt: now.toISOString(),
    tags: DEFAULT_TAGS.map((tag) => ({ ...tag })),
    slides: [],
    snapshots: [],
  };
}
