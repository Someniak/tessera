import JSZip from 'jszip';
import { buildPptxParts } from '../lib/pptx/write.ts';
import type { ExportSlide } from '../lib/selection.ts';

const MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** Serialises the OOXML parts into a real .pptx blob. */
export async function buildPptxBlob(slides: readonly ExportSlide[]): Promise<Blob> {
  const zip = new JSZip();
  for (const [path, xml] of Object.entries(buildPptxParts(slides))) {
    zip.file(path, xml);
  }
  return zip.generateAsync({ type: 'blob', mimeType: MIME, compression: 'DEFLATE' });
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
