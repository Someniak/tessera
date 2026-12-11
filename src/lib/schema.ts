import type { StoredDeck } from './decks.ts';
import type { LibraryCollection } from './libraries.ts';

/** Shape checks shared by IndexedDB hydration and workspace bundle imports. */
export function isLibraryCollection(value: unknown): value is LibraryCollection {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<LibraryCollection>;
  return (
    typeof candidate.activeId === 'string' &&
    Array.isArray(candidate.libraries) &&
    candidate.libraries.length > 0 &&
    candidate.libraries.every(isLibrary)
  );
}

export function isStoredDeck(value: unknown): value is StoredDeck {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredDeck>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    candidate.bytes instanceof ArrayBuffer &&
    typeof candidate.importedAt === 'string'
  );
}

function isLibrary(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.tags) &&
    candidate.tags.every(isTag) &&
    Array.isArray(candidate.slides) &&
    candidate.slides.every(isSlide) &&
    Array.isArray(candidate.snapshots)
  );
}

function isTag(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === 'string' && typeof candidate.title === 'string';
}

function isSlide(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.number === 'number' &&
    Array.isArray(candidate.tagIds) &&
    Array.isArray(candidate.versions) &&
    candidate.versions.length > 0
  );
}
