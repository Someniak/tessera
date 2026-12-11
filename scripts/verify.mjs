import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { ALL_TITLES, TMP, seedLibrary, writeDeck } from './fixtures.mjs';

const BASE = process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173/';
// The app persists to IndexedDB; tests opt out so every run starts empty.
const URL = `${BASE}${BASE.includes('?') ? '&' : '?'}fresh=1`;
const OUT = TMP;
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

const fresh = async (options) => {
  await page.goto(URL, { waitUntil: 'load' });
  await seedLibrary(page, options);
  await page.waitForSelector('.card');
};
const pressed = () => page.locator('.card[aria-pressed="true"]').count();
const cards = () => page.locator('.card').count();
const openImport = async () => {
  await page.getByRole('button', { name: 'Import', exact: true }).first().click();
  await page.waitForSelector('.drawer');
};
const openExport = async () => {
  await page.getByRole('button', { name: 'Export', exact: true }).first().click();
  await page.waitForSelector('.drawer');
};
const clearSelection = async () => {
  // Deselect every pressed card directly; group buttons are tested separately.
  for (;;) {
    const card = page.locator('.card[aria-pressed="true"]').first();
    if ((await card.count()) === 0) break;
    await card.click();
  }
};

const twoPath = await writeDeck('two-slides', ['New Topic', 'Second Topic']);
const allRevisedPath = await writeDeck('all-revised', ALL_TITLES, true);

// ---------- selection behaviour ----------
await fresh();
check('renders 9 slides', (await cards()) === 9, String(await cards()));
check('starts with nothing selected', (await pressed()) === 0, String(await pressed()));

// Tag groups, not narrative sections.
const groupTitles = await page.locator('.group__title').allTextContents();
check(
  'groups are topic tags',
  groupTitles.join('|') === 'Planning|Metrics|Risk|Delivery',
  groupTitles.join('|'),
);

await page.locator('.group__head', { hasText: 'Risk' }).getByRole('button', { name: 'Select all' }).click();
check('tag select-all adds every slide carrying it', (await pressed()) === 2, String(await pressed()));
await page.locator('.group__head', { hasText: 'Risk' }).getByRole('button', { name: 'Clear' }).click();
check('tag clear removes every slide carrying it', (await pressed()) === 0, String(await pressed()));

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
await openExport();
check('export disabled when nothing selected', await page.locator('.btn--primary.btn--block').isDisabled());
await page.locator('.dialog__close').click();

// ---------- export ----------
await page.locator('.card').nth(0).click();
await page.locator('.card').nth(1).click();
check('two selected', (await pressed()) === 2);
await openExport();
const dl1P = page.waitForEvent('download');
await page.locator('.btn--primary.btn--block').click();
const dl1 = await dl1P;
const twoPathOut = path.join(OUT, 'two.pptx');
await dl1.saveAs(twoPathOut);
const twoZip = await JSZip.loadAsync(fs.readFileSync(twoPathOut));
const twoSlides = Object.keys(twoZip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
check('latest-mode export writes 2 slides', twoSlides.length === 2, String(twoSlides.length));

// The exported slide part must be the source slide, not a rewritten one.
const planningSource = await JSZip.loadAsync(fs.readFileSync(path.join(TMP, 'planning-v1.pptx')));
const exportedFirst = await twoZip.file('ppt/slides/slide1.xml').async('string');
const sourceFirst = await planningSource.file('ppt/slides/slide1.xml').async('string');
check('export copies the source slide verbatim', exportedFirst === sourceFirst);
const exportedRels = await twoZip.file('ppt/slides/_rels/slide1.xml.rels').async('string');
const layoutTarget = /Target="([^"]*slideLayouts[^"]*)"/.exec(exportedRels)?.[1];
let resolvedLayout = null;
if (layoutTarget) {
  const part = twoZip.file(path.posix.normalize(`ppt/slides/${layoutTarget}`));
  resolvedLayout = part ? await part.async('string') : null;
}
check(
  'exported slide relationship resolves inside the package',
  resolvedLayout !== null && resolvedLayout.includes('p:sldLayout'),
);

// history mode writes superseded versions too
await fresh({ versionAll: true });
await page.locator('.card').nth(0).click();
await page.locator('.card').nth(1).click();
await openExport();
await page.selectOption('select[aria-label="Including versions"]', 'withHistory');
const dl2P = page.waitForEvent('download');
await page.locator('.btn--primary.btn--block').click();
const dl2 = await dl2P;
const histPath = path.join(OUT, 'history.pptx');
await dl2.saveAs(histPath);
const histZip = await JSZip.loadAsync(fs.readFileSync(histPath));
const histSlides = Object.keys(histZip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
// Each seeded slide carries two versions, so two selected slides write four.
check('history export writes one part per version', histSlides.length === 4, String(histSlides.length));

await page.screenshot({ path: path.join(OUT, 'main.png'), fullPage: true });

// ---------- import: versioned ----------
await fresh();
await openImport();
await page.screenshot({ path: path.join(OUT, 'import.png') });
check('import offers a tag picker', (await page.locator('#import-tag option').allInnerTexts()).join('|') === 'Unsorted|Planning|Metrics|Risk|Delivery', (await page.locator('#import-tag option').allInnerTexts()).join('|'));
await page.setInputFiles('input[type=file]', allRevisedPath);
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
// Every seeded slide was v1, so the revised deck advances each one once.
const context = perCard.find((c) => c.name.endsWith('Context'));
check('Context gained a version (v1 -> v2)', context?.v === 2, JSON.stringify(context));
check(
  'every slide advanced to v2',
  perCard.every((c) => c.v === 2),
  JSON.stringify(perCard),
);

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
  shown.length === 11 && new Set(shown).size === 11,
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

// ---------- workspace bundle ----------
await fresh();
const sessionAria = await page
  .getByRole('button', { name: /Workspace and backup/ })
  .getAttribute('aria-label');
check(
  'session-only status is shown on the Workspace button',
  /Session only/.test(sessionAria ?? ''),
  sessionAria ?? '',
);
await page.getByRole('button', { name: /Workspace and backup/ }).click();
await page.waitForSelector('#workspace-title');
check(
  'narrow drawer uses a modal backdrop',
  (await page.locator('.drawer-backdrop').count()) === 1,
  String(await page.locator('.drawer-backdrop').count()),
);
check(
  'narrow drawer is aria-modal',
  (await page.locator('.drawer').getAttribute('aria-modal')) === 'true',
  String(await page.locator('.drawer').getAttribute('aria-modal')),
);
await page.waitForTimeout(100);
await page.keyboard.press('Tab');
const tabInside = await page.evaluate(
  () => document.activeElement?.closest('.drawer') !== null,
);
await page.keyboard.press('Shift+Tab');
const shiftTabInside = await page.evaluate(
  () => document.activeElement?.closest('.drawer') !== null,
);
check(
  'modal drawer traps keyboard focus',
  tabInside && shiftTabInside,
  `${tabInside}/${shiftTabInside}`,
);
const workspaceDownload = page.waitForEvent('download');
const workers = [];
const onWorker = (worker) => workers.push(worker.url());
page.on('worker', onWorker);
await page.getByRole('button', { name: /Download workspace/ }).click();
const workspaceFile = await workspaceDownload;
page.off('worker', onWorker);
check(
  'workspace export runs in a worker',
  workers.some((url) => url.startsWith('blob:')),
  workers.join(','),
);
const workspacePath = path.join(OUT, 'workspace.zip');
await workspaceFile.saveAs(workspacePath);
await page.locator('#workspace-file').setInputFiles(workspacePath);
const workspaceToast = page.locator('.toast__text').filter({ hasText: 'Imported' });
await workspaceToast.waitFor();
check(
  'workspace import reports an imported library',
  /Imported 1 library/.test(await workspaceToast.innerText()),
  await workspaceToast.innerText(),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.drawer', { state: 'detached' });
const restoredFocus = await page.evaluate(
  () => document.activeElement?.getAttribute('aria-label') ?? '',
);
check(
  'drawer restores focus to its trigger',
  /Workspace and backup/.test(restoredFocus),
  restoredFocus,
);
await page.getByRole('button', { name: /Switch library/ }).click();
await page.waitForSelector('.library-switcher__menu');
check(
  'workspace import adds a library',
  (await page.locator('.library-switcher__item').count()) === 2,
  String(await page.locator('.library-switcher__item').count()),
);
await page.keyboard.press('Escape');
check('workspace import keeps every slide', (await cards()) === 9, String(await cards()));

// Rename the imported library, then delete it.
await page.getByRole('button', { name: /Workspace and backup/ }).click();
await page.waitForSelector('#workspace-title');
const importedName = page.getByRole('textbox', { name: /Rename Main library 2/ });
await importedName.fill('Shared deck');
await importedName.press('Enter');
await page.waitForTimeout(200);
const switcherLabel = await page
  .getByRole('button', { name: /Switch library/ })
  .getAttribute('aria-label');
check(
  'library rename updates the switcher',
  /Shared deck/.test(switcherLabel ?? ''),
  switcherLabel ?? '',
);
const importedRow = page.locator('.workspace-panel__library', {
  has: page.getByRole('textbox', { name: 'Rename Shared deck' }),
});
await importedRow.getByRole('button', { name: 'Delete' }).click();
await page.locator('.workspace-panel__confirm').getByRole('button', { name: 'Delete' }).click();
await page.waitForTimeout(200);
await page.keyboard.press('Escape');
await page.waitForSelector('.drawer', { state: 'detached' });
await page.getByRole('button', { name: /Switch library/ }).click();
await page.waitForSelector('.library-switcher__menu');
check(
  'library delete removes it',
  (await page.locator('.library-switcher__item').count()) === 1,
  String(await page.locator('.library-switcher__item').count()),
);
await page.keyboard.press('Escape');
check('library delete keeps the remaining slides', (await cards()) === 9, String(await cards()));

// ---------- persistence ----------
// The other checks opt out with ?fresh=1. This one uses the real page, imports
// a deck, reloads, and expects the library and original package to come back.
await page.setViewportSize({ width: 1600, height: 980 });
await page.goto(URL, { waitUntil: 'load' });
await page.evaluate(
  () =>
    new Promise((resolve) => {
      // A leftover connection from an earlier run can block deletion.
      const timer = setTimeout(resolve, 2000);
      const request = indexedDB.deleteDatabase('tessera');
      request.onsuccess = request.onerror = request.onblocked = () => {
        clearTimeout(timer);
        resolve();
      };
    }),
);
await page.goto(BASE, { waitUntil: 'load' });
await page.getByRole('button', { name: 'Import', exact: true }).first().click();
await page.waitForSelector('.drawer');
await page.setInputFiles('input[type=file]', twoPath);
await page.waitForSelector('.import-summary');
await page.locator('.dialog__footer .btn--primary').click();
await page.waitForTimeout(800);
const storedDecks = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(-1), 2000);
      const open = indexedDB.open('tessera');
      open.onsuccess = () => {
        const request = open.result
          .transaction('decks', 'readonly')
          .objectStore('decks')
          .count();
        request.onsuccess = () => {
          clearTimeout(timer);
          resolve(request.result);
        };
        request.onerror = () => {
          clearTimeout(timer);
          resolve(-1);
        };
      };
      open.onerror = open.onblocked = () => {
        clearTimeout(timer);
        resolve(-1);
      };
    }),
);
check('original deck bytes are persisted', storedDecks === 1, String(storedDecks));
await page.reload({ waitUntil: 'load' });
await page.waitForSelector('.card');
check('library survives a reload', (await cards()) === 2, String(await cards()));
check(
  'quiet status when browser saving works',
  (await page.locator('.save-state').count()) === 0 &&
    (await page.locator('.header__save-badge').count()) === 0,
  `${await page.locator('.save-state').count()}/${await page.locator('.header__save-badge').count()}`,
);
const persistedTitles = await page.locator('.card__name').allInnerTexts();
check(
  'persisted slides keep their titles',
  persistedTitles.join('|') === 'New Topic|Second Topic',
  persistedTitles.join('|'),
);

// ---------- unreadable stored data ----------
await page.goto(URL, { waitUntil: 'load' });
await page.evaluate(
  () =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      const open = indexedDB.open('tessera', 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('state')) db.createObjectStore('state');
        if (!db.objectStoreNames.contains('decks')) {
          db.createObjectStore('decks', { keyPath: 'id' });
        }
      };
      open.onsuccess = () => {
        const transaction = open.result.transaction('state', 'readwrite');
        transaction
          .objectStore('state')
          .put({ version: 1, collection: { broken: true } }, 'collection');
        transaction.oncomplete = () => {
          clearTimeout(timer);
          resolve();
        };
        transaction.onerror = () => {
          clearTimeout(timer);
          resolve();
        };
      };
      open.onerror = open.onblocked = () => {
        clearTimeout(timer);
        resolve();
      };
    }),
);
await page.goto(BASE, { waitUntil: 'load' });
await page.waitForSelector('.storage-banner');
check(
  'unreadable saved data shows a recovery banner',
  /could not be read/.test(await page.locator('.storage-banner').innerText()),
  await page.locator('.storage-banner').innerText(),
);
page.once('dialog', async (dialog) => {
  await dialog.accept();
});
await page.getByRole('button', { name: 'Start fresh' }).click();
await page.waitForSelector('.storage-banner', { state: 'detached' });
check('start fresh clears the storage warning', (await page.locator('.storage-banner').count()) === 0);

check('no page errors', errors.length === 0, errors.join(' ; '));

await browser.close();
console.log(notes.join('\n'));
if (failures.length) {
  console.log('\n--- FAILURES ---');
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
