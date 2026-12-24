import JSZip from 'jszip';
import type { ExportSlide } from '../selection.ts';
import { buildLosslessDeck, type DeckBytesLookup } from './splice.ts';
import { buildPptxParts } from './write.ts';

export const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export interface BuiltDeck {
  blob: Blob;
  /** True when the selection mixed decks with different page sizes. */
  mixedSizes: boolean;
  /** True when the deck was spliced from original slide parts. */
  lossless: boolean;
}

export interface DeckBytes {
  id: string;
  bytes: ArrayBuffer;
}

/**
 * Serialises the OOXML parts into a real .pptx blob. Imported slides are
 * spliced from their original parts, so the exported deck keeps the source
 * slide exactly. Slides without a retained source fall back to generated OOXML.
 */
export async function assembleDeck(
  slides: readonly ExportSlide[],
  lookup?: DeckBytesLookup,
): Promise<BuiltDeck> {
  const zip = new JSZip();
  const lossless = await buildLosslessDeck(slides, lookup);
  const parts: Record<string, string | Uint8Array> =
    lossless?.parts ?? buildPptxParts(slides);
  for (const [path, data] of Object.entries(parts)) {
    zip.file(path, data);
  }
  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: PPTX_MIME,
    compression: 'DEFLATE',
  });
  return {
    blob,
    mixedSizes: lossless?.mixedSizes ?? false,
    lossless: lossless !== null,
  };
}
