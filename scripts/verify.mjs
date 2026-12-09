import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL = process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173/';
const OUT = path.join(ROOT, 'tmp');
fs.mkdirSync(OUT, { recursive: true });

const failures = [];
const notes = [];
const check = (name, ok, detail = '') =>
  ok ? notes.push(`PASS ${name}`) : failures.push(`FAIL ${name} :: ${detail}`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 980 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const fresh = async () => {
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForSelector('.card');
};
const pressed = () => page.locator('.card[aria-pressed="true"]').count();
const cards = () => page.locator('.card').count();
const openImport = async () => {
  await page.getByRole('button', { name: 'Import', exact: true }).first().click();
  await page.waitForSelector('.dialog');
};
const clearSelection = async () => {
  // Deselect every pressed card directly; group buttons are tested separately.
  for (;;) {
    const card = page.locator('.card[aria-pressed="true"]').first();
    if ((await card.count()) === 0) break;
    await card.click();
  }
};

// ---------- selection behaviour ----------
await fresh();
check('renders 9 slides', (await cards()) === 9, String(await cards()));
check('4 pre-selected like the design', (await pressed()) === 4, String(await pressed()));

// Tag groups, not narrative sections.
const groupTitles = await page.locator('.group__title').allTextContents();
check(
  'groups are topic tags',
  groupTitles.join('|') === 'Planning|Metrics|Risk|Delivery',
  groupTitles.join('|'),
);

await page.locator('.group__head', { hasText: 'Risk' }).getByRole('button', { name: 'Select all' }).click();
check('tag select-all adds every slide carrying it', (await pressed()) === 5, String(await pressed()));
await page.locator('.group__head', { hasText: 'Risk' }).getByRole('button', { name: 'Clear' }).click();
check('tag clear removes every slide carrying it', (await pressed()) === 3, String(await pressed()));

// Grouping toggle flattens the pool without losing slides.
const groupsBefore = await page.locator('.group__title').count();
await page.locator('.pill', { hasText: 'Grouped' }).click();
await page.waitForTimeout(150);
check('ungrouped view hides group headings', (await page.locator('.group__title').count()) === 0);
check('ungrouped view keeps every slide', (await cards()) === 9, String(await cards()));
await page.locator('.pill', { hasText: 'Ungrouped' }).click();
await page.waitForTimeout(150);
check('regrouping restores headings', (await page.locator('.group__title').count()) === groupsBefore);

await clearSelection();
check('selection cleared', (await pressed()) === 0, String(await pressed()));
check('export disabled when nothing selected', await page.locator('.btn--primary.btn--block').isDisabled());

// ---------- export ----------
await page.locator('.card').nth(0).click();
await page.locator('.card').nth(1).click();
check('two selected', (await pressed()) === 2);
const dl1P = page.waitForEvent('download');
await page.locator('.btn--primary.btn--block').click();
const dl1 = await dl1P;
const twoPath = path.join(OUT, 'two.pptx');
await dl1.saveAs(twoPath);
const twoZip = await JSZip.loadAsync(fs.readFileSync(twoPath));
const twoSlides = Object.keys(twoZip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
check('latest-mode export writes 2 slides', twoSlides.length === 2, String(twoSlides.length));

// history mode writes superseded versions too
await fresh();
await page.selectOption('select[aria-label="Including versions"]', 'withHistory');
const dl2P = page.waitForEvent('download');
await page.locator('.btn--primary.btn--block').click();
const dl2 = await dl2P;
const histPath = path.join(OUT, 'history.pptx');
await dl2.saveAs(histPath);
const histZip = await JSZip.loadAsync(fs.readFileSync(histPath));
const histSlides = Object.keys(histZip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
// Default selection is slides 1, 3, 5 and 6 which together hold 9 versions.
check('history export writes one part per version', histSlides.length === 9, String(histSlides.length));

await page.screenshot({ path: path.join(OUT, 'main.png'), fullPage: true });

// ---------- import: versioned ----------
await fresh();
await openImport();
await page.screenshot({ path: path.join(OUT, 'import.png') });
check('import offers a tag picker', (await page.locator('#import-tag option').allInnerTexts()).join('|') === 'Unsorted|Planning|Metrics|Risk|Delivery', (await page.locator('#import-tag option').allInnerTexts()).join('|'));
await page.setInputFiles('input[type=file]', histPath);
await page.waitForSelector('.import-summary', { timeout: 5000 });
const summary = await page.locator('.import-summary').innerText();
check('summary counts parsed slides', /\b9\b/.test(summary), summary);
await page.selectOption('#import-versioning', 'newVersions');
const beforeVersioned = await cards();
await page.locator('.dialog__footer .btn--primary').click();
await page.waitForTimeout(400);
check(
  'versioned import adds no slides',
  (await cards()) === beforeVersioned,
  `${beforeVersioned} -> ${await cards()}`,
);

const perCard = await page.evaluate(() =>
  [...document.querySelectorAll('.card')].map((c) => ({
    name: c.querySelector('.card__name')?.textContent?.trim() ?? '',
    v: Number((c.querySelector('.card__version')?.textContent ?? 'v0').slice(1)),
  })),
);
notes.push(`cards after versioned import: ${JSON.stringify(perCard)}`);
// "Context" holds three versions and appears three times in the history
// export, so it advances from v12 to v15; "Key findings" holds two.
const context = perCard.find((c) => c.name.endsWith('Context'));
check('Context gained three versions (v12 -> v15)', context?.v === 15, JSON.stringify(context));
const keyFindings = perCard.find((c) => c.name.endsWith('Key findings'));
check('Key findings gained two versions', keyFindings?.v === 14, JSON.stringify(keyFindings));
const agenda = perCard.find((c) => c.name.endsWith('Agenda'));
check('Agenda untouched (not in export)', agenda?.v === 11, JSON.stringify(agenda));
check('pool version advanced', (await page.locator('.header__chip').innerText()).trim() !== 'v12 (current)');

// ---------- import: new slides at start ----------
await fresh();
await openImport();
await page.setInputFiles('input[type=file]', twoPath);
await page.waitForSelector('.import-summary');
await page.selectOption('#import-versioning', 'replace');
await page.selectOption('#import-position', 'start');
await page.locator('.dialog__footer .btn--primary').click();
await page.waitForTimeout(400);
check('two slides added', (await cards()) === 11, String(await cards()));

// In the grouped view each slide appears once; check the pool is complete.
const shown = await page.evaluate(() =>
  [...document.querySelectorAll('.card')].map((c) => Number(c.dataset.slideNumber)),
);
check(
  'every pool slide shown exactly once',
  shown.length === 11 && [...shown].toSorted((a, b) => a - b).join(',') === shown.toSorted((a, b) => a - b).join(',') && new Set(shown).size === 11,
  JSON.stringify(shown),
);
check('numbers are contiguous', shown.toSorted((a, b) => a - b).every((n, i) => n === i + 1), JSON.stringify(shown));

// ---------- import: rejects bad input ----------
await fresh();
await openImport();
const junk = path.join(OUT, 'junk.txt');
fs.writeFileSync(junk, 'hello');
await page.setInputFiles('input[type=file]', junk);
await page.waitForSelector('.alert');
check('rejects non-pptx', /\.pptx/.test(await page.locator('.alert').innerText()));

const empty = path.join(OUT, 'empty.pptx');
const z = new JSZip();
z.file('readme.txt', 'nothing');
fs.writeFileSync(empty, await z.generateAsync({ type: 'nodebuffer' }));
await page.setInputFiles('input[type=file]', empty);
await page.waitForTimeout(400);
check('rejects pptx without slides', /No slides found/.test(await page.locator('.alert').innerText()));

// ---------- responsive ----------
await fresh();
await page.setViewportSize({ width: 900, height: 900 });
await page.waitForTimeout(200);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal overflow at 900px', overflow <= 1, String(overflow));
await page.setViewportSize({ width: 420, height: 900 });
await page.waitForTimeout(200);
const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal overflow at 420px', overflow2 <= 1, String(overflow2));

check('no page errors', errors.length === 0, errors.join(' ; '));

await browser.close();
console.log(notes.join('\n'));
if (failures.length) {
  console.log('\n--- FAILURES ---');
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
