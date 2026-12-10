// Shared browser-test fixtures. The app starts empty, so each run builds the
// library it needs by importing generated .pptx decks through the real UI.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { buildPptxParts } from '../src/lib/pptx/write.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TMP = path.join(ROOT, 'tmp');

/**
 * Topic buckets used by the browser checks. Importing each deck under its tag
 * gives the same grouped library shape the UI is designed around:
 * Planning 4, Metrics 2, Risk 2, Delivery 1.
 */
export const LIBRARY_GROUPS = [
  { tag: 'planning', titles: ['Project Plan', 'Agenda', 'Context', 'Roadmap'] },
  { tag: 'metrics', titles: ['Current state', 'Key findings'] },
  { tag: 'risk', titles: ['Risks', 'Opportunities'] },
  { tag: 'delivery', titles: ['Next steps'] },
];

export const ALL_TITLES = LIBRARY_GROUPS.flatMap((group) => group.titles);

function slidesFor(titles, revised) {
  return titles.map((title) => ({
    title,
    body: revised ? [`${title} overview`, `${title} follow-up`] : [`${title} overview`],
  }));
}

/** Writes a valid .pptx for the given titles using the app's own writer. */
export async function writeDeck(name, titles, revised = false) {
  fs.mkdirSync(TMP, { recursive: true });
  const zip = new JSZip();
  for (const [part, xml] of Object.entries(buildPptxParts(slidesFor(titles, revised)))) {
    zip.file(part, xml);
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  const file = path.join(TMP, `${name}.pptx`);
  fs.writeFileSync(file, buffer);
  return file;
}

/** Drives the import dialog once. */
export async function importDeck(page, file, options = {}) {
  const { tag = 'unsorted', versioning = 'replace', position = 'end' } = options;
  await page.getByRole('button', { name: 'Import', exact: true }).first().click();
  await page.waitForSelector('.drawer');
  await page.setInputFiles('input[type=file]', file);
  await page.waitForSelector('.import-summary', { timeout: 15_000 });
  await page.selectOption('#import-tag', tag);
  await page.selectOption('#import-versioning', versioning);
  await page.selectOption('#import-position', position);
  await page.locator('.dialog__footer .btn--primary').click();
  await page.waitForTimeout(450);
}

/**
 * Imports the standard library. `versionAll` gives every slide a second
 * version, so history-mode export has superseded versions to write.
 */
export async function seedLibrary(page, { versionAll = false } = {}) {
  for (const group of LIBRARY_GROUPS) {
    await importDeck(page, await writeDeck(`${group.tag}-v1`, group.titles), { tag: group.tag });
    if (versionAll) {
      await importDeck(page, await writeDeck(`${group.tag}-v2`, group.titles, true), {
        tag: group.tag,
        versioning: 'newVersions',
      });
    }
  }
}
