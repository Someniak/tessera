import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openToolPanel, seedLibrary, writeDeck } from './fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173/';
// Screenshot runs start from an empty library, like the browser checks.
const URL = `${BASE}${BASE.includes('?') ? '&' : '?'}fresh=1`;
const OUT = path.join(ROOT, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });

const shot = async (name) => {
  await page.waitForTimeout(250);
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`${name}.png ${Math.round(fs.statSync(file).size / 1024)}KB`);
};

const fresh = async (options) => {
  await page.goto(URL, { waitUntil: 'load' });
  await seedLibrary(page, options);
  await page.waitForSelector('.card');
};

const openTool = (tool) => openToolPanel(page, tool);

// 1 — default workspace (calm toolbar, tools closed, grid immediately visible)
await fresh();
await shot('01-workspace');

// 2 — all-versions export mode
await page.getByRole('button', { name: 'Export', exact: true }).first().click();
await page.waitForSelector('#selection-order');
await page.locator('#selection-order').getByRole('button', { name: 'Export slides' }).click();
await page.waitForSelector('.drawer');
await page.selectOption('select[aria-label="Including versions"]', 'withHistory');
await shot('02-export-all-versions');
await page.locator('.dialog__close').click();

// 3 — selected-only filter
await fresh();
await page.locator('.card__meta').nth(0).click();
await page.locator('.card__meta').nth(1).click();
await page.locator('.scope-switch__btn[data-scope="selected"]').click();
await shot('03-selected-filter');

// 4 — list layout with a whole tag selected
await fresh();
await page.locator('.group__head', { hasText: 'Metrics' }).getByRole('button', { name: 'Select all' }).click();
await page.getByRole('button', { name: 'List layout' }).click();
await shot('04-list-layout');
await page.getByRole('button', { name: 'Grid layout' }).click();

// 4b — the flat pool, no grouping
await fresh();
await page.locator('.toolbar__toggle', { hasText: 'Grouped' }).click();
await shot('05-ungrouped');

// 5 — empty library
await page.goto(URL, { waitUntil: 'load' });
await page.waitForSelector('.empty');
await shot('06-empty-library');

// 6 — import review and summary with Undo
const samplePath = await writeDeck('sample-deck', ['Sample Deck', 'Second Slide']);
await page.locator('#import-file').setInputFiles(samplePath);
await page.waitForSelector('.import-review', { timeout: 10_000 });
await shot('07a-import-review');
await page.locator('.import-review__actions .btn--primary').click();
await page.waitForSelector('.toast__text', { timeout: 10_000 });
await page.waitForTimeout(250);
await shot('07-import-summary');

// 7 — after a successful import
await page.locator('.toast__close').click();
await page.waitForTimeout(250);
await shot('08-after-import');

// 8 — Tags & Topics panel on the Tags tab
await fresh();
await openTool('topics');
await page.waitForSelector('#topics-panel');
await page.locator('.tags-topics__tabs [data-taxonomy-tab="tags"]').click();
await page.waitForSelector('.tag-manager__row');
await shot('09-tag-manager');
await page.locator('.tools-panel__close').click();

// 9 — review inbox with inline suggestion chips on the card
await fresh({ review: true });
await shot('10-review-inbox');

// 10 — top-level multi-select filter menu with hide boilerplate and an active tag filter
await fresh();
await page.locator('.menu-select[data-filter="tag"] .menu-select__trigger').click();
await page.waitForSelector('.menu-select__menu');
await shot('11a-filters-menu');
await page.keyboard.press('Escape');
await page.getByRole('button', { name: 'Hide boilerplate', exact: true }).click();
await page.locator('.menu-select[data-filter="tag"] .menu-select__trigger').click();
await page
  .locator('.menu-select[data-filter="tag"] .menu-select__option[data-value="planning"]')
  .click();
await page.keyboard.press('Escape');
await shot('11-boilerplate-and-context');

// 11 — manual classification editor on a card
await fresh();
const detailsCard = page.locator('.card').filter({
  has: page.locator('.card__name', { hasText: /^Agenda$/ }),
});
await detailsCard.hover();
await detailsCard.getByRole('button', { name: 'Edit details for Agenda' }).click();
await page.locator('.details-editor__popover').waitFor();
await shot('12-details-editor');

// 12 — Tags & Topics panel with aggregated suggested tags
await fresh({ review: true });
await openTool('topics');
await page.waitForSelector('#topics-panel');
await page.locator('.tags-topics__tabs [data-taxonomy-tab="suggestions"]').click();
await page.waitForSelector('.tag-manager__suggestions');
await shot('13-tag-manager-suggestions');
await page.locator('.tools-panel__close').click();

// 13 — duplicate review inside Assistant with diffs and provenance
await fresh({ duplicates: true });
await openTool('assistant');
await page.waitForSelector('#duplicates-panel');
await shot('15-duplicates');

// 14 — selection assistant with candidates, coverage hints and warnings
await fresh({ duplicates: true });
await page
  .locator('.card')
  .filter({ has: page.locator('.card__name', { hasText: /^Context$/ }) })
  .locator('.card__meta')
  .click();
await openTool('assistant');
await page.waitForSelector('#selection-assistant');
await shot('16-selection-assistant');

// 15 — unified selection order panel with reordered items
await fresh();
for (const title of ['Risks', 'Current state', 'Next steps']) {
  await page
    .locator('.card')
    .filter({ has: page.locator('.card__name', { hasText: new RegExp(`^${title}$`) }) })
    .locator('.card__meta')
    .click();
}
await openTool('shortlist');
await page.waitForSelector('#selection-order');
await page.locator('#selection-order').getByRole('button', { name: 'Move Current state up' }).click();
await shot('17-selection-order');

// 16 — narrow viewport
await page.setViewportSize({ width: 720, height: 1100 });
await fresh();
await shot('14-narrow');

await browser.close();
