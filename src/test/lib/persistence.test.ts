import { describe, expect, it } from 'vitest';
import { adoptLibraryIds, buildRepository } from '../../data/repository.ts';
import { adoptDecks, getAllDecks, pruneDecks, resetDecks, storeDeck } from '../../lib/decks.ts';
import { adoptSlideIds, fileImportedSlides } from '../../lib/import.ts';
import { loadPersistedState } from '../../lib/persistence.ts';

describe('persistence id adoption', () => {
  it('keeps new library ids ahead of restored ids', () => {
    adoptLibraryIds(['library-41']);
    expect(buildRepository().id).toBe('library-42');
  });

  it('keeps new slide ids ahead of restored ids', () => {
    adoptSlideIds([{ id: 'imported-41' }]);
    const next = fileImportedSlides(buildRepository(), {
      slides: [{ title: 'One', body: ['body'] }],
      fileName: 'one.pptx',
    });
    expect(next.slides[0]?.id).toBe('imported-42');
  });

  it('keeps new deck ids ahead of restored ids', () => {
    resetDecks();
    adoptDecks([
      { id: 'deck-7', name: 'old.pptx', bytes: new ArrayBuffer(0), importedAt: '2026-01-01' },
    ]);
    expect(storeDeck('new.pptx', new ArrayBuffer(0)).id).toBe('deck-8');
  });

  it('ignores ids with a different prefix or a bad suffix', () => {
    resetDecks();
    adoptDecks([
      { id: 'other-99', name: 'x.pptx', bytes: new ArrayBuffer(0), importedAt: '2026-01-01' },
      { id: 'deck-nope', name: 'y.pptx', bytes: new ArrayBuffer(0), importedAt: '2026-01-01' },
    ]);
    expect(storeDeck('z.pptx', new ArrayBuffer(0)).id).toBe('deck-1');
  });
});

describe('deck pruning', () => {
  it('removes decks no state references and keeps referenced ones', () => {
    resetDecks();
    const keep = storeDeck('keep.pptx', new ArrayBuffer(4));
    const drop = storeDeck('drop.pptx', new ArrayBuffer(4));
    const removed = pruneDecks(new Set([keep.id]));
    expect(removed.map((deck) => deck.id)).toEqual([drop.id]);
    expect(getAllDecks().map((deck) => deck.id)).toEqual([keep.id]);
  });
});

describe('loadPersistedState', () => {
  it('reports empty or unavailable when nothing can be read', async () => {
    const result = await loadPersistedState();
    expect(['empty', 'unavailable']).toContain(result.status);
    expect(result.state).toBeNull();
  });
});
