import JSZip from 'jszip';
import { buildPptxParts } from './pptx/write.ts';
import { buildLosslessDeck } from './pptx/splice.ts';
import type { ExportSlide } from './selection.ts';

const MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

export interface BuiltDeck {
  blob: Blob;
  /** True when the selection mixed decks with different page sizes. */
  mixedSizes: boolean;
  /** True when the deck was spliced from original slide parts. */
  lossless: boolean;
}

/**
 * Serialises the OOXML parts into a real .pptx blob. Imported slides are
 * spliced from their original parts, so the exported deck keeps the source
 * slide exactly. Slides without a retained source fall back to generated OOXML.
 */
export async function buildDeck(slides: readonly ExportSlide[]): Promise<BuiltDeck> {
  const zip = new JSZip();
  const lossless = await buildLosslessDeck(slides);
  const parts: Record<string, string | Uint8Array> = lossless?.parts ?? buildPptxParts(slides);
  for (const [path, data] of Object.entries(parts)) {
    zip.file(path, data);
  }
  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: MIME,
    compression: 'DEFLATE',
  });
  return {
    blob,
    mixedSizes: lossless?.mixedSizes ?? false,
    lossless: lossless !== null,
  };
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
