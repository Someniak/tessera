import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedLibrary } from './fixtures.mjs';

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

// 1 — default workspace
await fresh();
await shot('01-workspace');

// 2 — all-versions export mode
await page.getByRole('button', { name: 'Export', exact: true }).first().click();
await page.waitForSelector('.drawer');
await page.selectOption('select[aria-label="Including versions"]', 'withHistory');
await shot('02-export-all-versions');
await page.locator('.dialog__close').click();

// 3 — selected-only filter
await fresh();
await page.locator('.card').nth(0).click();
await page.locator('.card').nth(1).click();
await page.locator('.pill', { hasText: 'Selected' }).click();
await shot('03-selected-filter');

// 4 — list layout with a whole tag selected
await fresh();
await page.locator('.group__head', { hasText: 'Metrics' }).getByRole('button', { name: 'Select all' }).click();
await page.getByRole('button', { name: 'List layout' }).click();
await shot('04-list-layout');
await page.getByRole('button', { name: 'Grid layout' }).click();

// 4b — the flat pool, no grouping
await fresh();
await page.locator('.pill', { hasText: 'Grouped' }).click();
await shot('05-ungrouped');

// 5 — import dialog, empty
await fresh();
await page.getByRole('button', { name: 'Import', exact: true }).first().click();
await page.waitForSelector('.drawer');
await shot('06-import-dialog');

// 6 — import dialog with a parsed file
const samplePath = path.join(OUT, 'Sample Deck.pptx');
await page.setInputFiles('input[type=file]', samplePath);
await page.waitForSelector('.import-summary', { timeout: 10000 });
await shot('07-import-ready');

// 7 — after a successful import
await page.selectOption('#import-versioning', 'replace');
await page.selectOption('#import-position', 'start');
await page.locator('.dialog__footer .btn--primary').click();
await page.waitForTimeout(500);
await shot('08-after-import');

// 8 — narrow viewport
await page.setViewportSize({ width: 720, height: 1100 });
await fresh();
await shot('11-narrow');

await browser.close();
