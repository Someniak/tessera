import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@aiden0z/pptx-renderer', () => ({
  parseZipLazyMedia: vi.fn(async () => ({})),
  buildPresentation: vi.fn(() => ({
    width: 100,
    height: 75,
    slides: [],
  })),
  renderSlide: vi.fn(),
}));

import { resetDecks, storeDeck } from '../../lib/decks.ts';
import {
  getCachedPresentation,
  loadPresentation,
  MAX_CACHED_PRESENTATIONS,
  prunePresentationCache,
  resetPresentationCache,
} from '../../lib/render.ts';

describe('parsed presentation cache', () => {
  beforeEach(() => {
    resetDecks();
    resetPresentationCache();
  });

  it('evicts the least recently used parsed deck past the cache limit', async () => {
    const decks = Array.from({ length: MAX_CACHED_PRESENTATIONS + 2 }, (_, index) =>
      storeDeck(`deck-${index}.pptx`, new ArrayBuffer(4)),
    );
    for (let index = 0; index < MAX_CACHED_PRESENTATIONS; index += 1) {
      expect(await loadPresentation(decks[index]!.id)).not.toBeNull();
    }
    // Touch deck 0 so deck 1 becomes the oldest entry.
    expect(getCachedPresentation(decks[0]!.id)).not.toBeNull();
    expect(await loadPresentation(decks[MAX_CACHED_PRESENTATIONS]!.id)).not.toBeNull();

    expect(getCachedPresentation(decks[1]!.id)).toBeNull();
    expect(getCachedPresentation(decks[0]!.id)).not.toBeNull();
    expect(getCachedPresentation(decks[MAX_CACHED_PRESENTATIONS]!.id)).not.toBeNull();
  });

  it('prunes parsed presentations for decks no longer referenced', async () => {
    const keep = storeDeck('keep.pptx', new ArrayBuffer(4));
    const drop = storeDeck('drop.pptx', new ArrayBuffer(4));
    await loadPresentation(keep.id);
    await loadPresentation(drop.id);

    prunePresentationCache(new Set([keep.id]));
    expect(getCachedPresentation(keep.id)).not.toBeNull();
    expect(getCachedPresentation(drop.id)).toBeNull();
  });
});
