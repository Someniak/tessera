/**
 * Session store for imported decks.
 *
 * Slides keep the original package around so export can copy the slide part
 * verbatim instead of rebuilding it. The store is in memory at runtime and is
 * hydrated from IndexedDB on load, so a reload keeps the originals.
 */
import { generatedId, numericSuffix } from './ids.ts';

export interface StoredDeck {
  id: string;
  name: string;
  bytes: ArrayBuffer;
  importedAt: string;
}

const decks = new Map<string, StoredDeck>();
let counter = 0;

export function storeDeck(name: string, bytes: ArrayBuffer): StoredDeck {
  counter += 1;
  const deck: StoredDeck = {
    id: generatedId('deck', counter),
    name,
    bytes,
    importedAt: new Date().toISOString(),
  };
  decks.set(deck.id, deck);
  return deck;
}

export function getDeck(id: string): StoredDeck | undefined {
  return decks.get(id);
}

/** Every package currently held in memory, for workspace export. */
export function getAllDecks(): StoredDeck[] {
  return [...decks.values()];
}

/** Removes decks no slide, trash entry or history state references. */
export function pruneDecks(referencedIds: ReadonlySet<string>): StoredDeck[] {
  const removed: StoredDeck[] = [];
  for (const [id, deck] of [...decks.entries()]) {
    if (referencedIds.has(id)) continue;
    decks.delete(id);
    removed.push(deck);
  }
  return removed;
}

/** Restores persisted decks and keeps new deck ids clear of stored ones. */
export function adoptDecks(entries: readonly StoredDeck[]): void {
  decks.clear();
  counter = 0;
  for (const entry of entries) {
    decks.set(entry.id, entry);
    counter = Math.max(counter, numericSuffix(entry.id, 'deck-'));
  }
}

/**
 * Stores or reuses a deck under a deterministic id (for sync blobs and other
 * content-addressed sources). Existing identical entries are kept untouched.
 */
export function ensureDeckWithId(
  id: string,
  name: string,
  bytes: ArrayBuffer,
  importedAt: string = new Date().toISOString(),
): { deck: StoredDeck; created: boolean } {
  const existing = decks.get(id);
  if (existing) return { deck: existing, created: false };
  const deck: StoredDeck = { id, name, bytes, importedAt };
  decks.set(id, deck);
  return { deck, created: true };
}

/** Test helper: forget every stored package. */
export function resetDecks(): void {
  decks.clear();
  counter = 0;
}
