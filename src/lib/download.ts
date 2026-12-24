import { getDeck } from './decks.ts';
import {
  assembleDeck,
  type BuiltDeck,
  type DeckBytes,
} from './pptx/assemble.ts';
import type { ExportSlide } from './selection.ts';
import ExportWorker from './export-worker.ts?worker&inline';
import { withWorkerFallback } from './worker-task.ts';
import type { ExportWorkerRequest } from './export-worker.ts';

export type { BuiltDeck };

/** Copies original package bytes referenced by the selection for the worker. */
function deckBytesFor(slides: readonly ExportSlide[]): DeckBytes[] {
  const ids = new Set<string>();
  for (const slide of slides) {
    const deckId = slide.source?.deckId;
    if (deckId) ids.add(deckId);
  }
  const decks: DeckBytes[] = [];
  for (const id of ids) {
    const deck = getDeck(id);
    if (deck) decks.push({ id, bytes: deck.bytes });
  }
  return decks;
}

/**
 * Serialises the OOXML parts into a real .pptx blob in an inline worker so
 * large decks do not block the UI thread, with a main-thread fallback.
 */
export async function buildDeck(slides: readonly ExportSlide[]): Promise<BuiltDeck> {
  const decks = deckBytesFor(slides);
  return withWorkerFallback<ExportWorkerRequest, BuiltDeck>(
    ExportWorker,
    { slides: [...slides], decks },
    () => assembleDeck(slides, (deckId) => getDeck(deckId)?.bytes),
  );
}

export async function buildPptxBlob(slides: readonly ExportSlide[]): Promise<Blob> {
  return (await buildDeck(slides)).blob;
}

/** Triggers a browser download of a blob under the given file name. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke after the click has been processed so Safari does not cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
