import { assembleDeck, type BuiltDeck, type DeckBytes } from './pptx/assemble.ts';
import type { ExportSlide } from './selection.ts';
import { serveWorker, type WorkerScope } from './worker-task.ts';

export interface ExportWorkerRequest {
  slides: ExportSlide[];
  /** Original package bytes referenced by lossless slides, copied by postMessage. */
  decks: DeckBytes[];
}

const scope = self as unknown as WorkerScope<ExportWorkerRequest, BuiltDeck>;

serveWorker(scope, ({ slides, decks }) => {
  const byId = new Map(decks.map((deck) => [deck.id, deck.bytes]));
  return assembleDeck(slides, (deckId) => byId.get(deckId));
});
