/**
 * Session store for imported decks.
 *
 * Slides keep the original package around so export can copy the slide part
 * verbatim instead of rebuilding it. The store is in memory only: nothing is
 * uploaded, and a page reload starts with an empty library anyway.
 */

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
    id: `deck-${counter}`,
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

/** Test helper: forget every stored package. */
export function resetDecks(): void {
  decks.clear();
  counter = 0;
}
