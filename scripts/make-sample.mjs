// Builds a small .pptx for the import screenshots using the app's own writer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { buildPptxParts } from '../src/lib/pptx/write.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'shots');

const slides = [
  { title: 'Q3 Roadmap', body: ['Pipeline rework', 'Owner: Platform team'] },
  { title: 'Budget', body: ['Infra spend up 12%', 'Headcount flat'] },
  { title: 'Risks', body: ['Vendor contract expires', 'Single owner for deploys'] },
  { title: 'Next steps', body: ['Confirm owners', 'Book rehearsal', 'Publish plan'] },
];

const zip = new JSZip();
for (const [path, xml] of Object.entries(buildPptxParts(slides))) {
  zip.file(path, xml);
}
const buffer = await zip.generateAsync({ type: 'nodebuffer' });
fs.mkdirSync(OUT_DIR, { recursive: true });
const target = path.join(OUT_DIR, 'Sample Deck.pptx');
fs.writeFileSync(target, buffer);
console.log(`${target} ${Math.round(buffer.length / 1024)}KB`);
