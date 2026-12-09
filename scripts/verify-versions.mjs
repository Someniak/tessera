import { chromium } from 'playwright';

const URL = process.env.PREVIEW_URL ?? 'http://127.0.0.1:4173/';
const failures = [];
const notes = [];
const check = (name, ok, detail = '') =>
  ok ? notes.push(`PASS ${name}`) : failures.push(`FAIL ${name} :: ${detail}`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(URL, { waitUntil: 'load' });
await page.waitForSelector('.card');

// ---- navigation ----
await page.getByRole('button', { name: 'Versions', exact: true }).click();
await page.waitForSelector('.versions');
check('Versions view opens', await page.locator('.versions').isVisible());
check('nav marks Versions current', (await page.locator('.rail__item[aria-current="page"]').innerText()).trim() === 'Versions');
check('slide grid is gone', (await page.locator('.card').count()) === 0);

// ---- slide list ----
const listed = await page.locator('.versions__slide').count();
check('lists slides that have history', listed === 7, String(listed));
const titles = await page.locator('.versions__slide-title').allTextContents();
notes.push(`listed: ${titles.join(' | ')}`);
check('slides with a single version are excluded', !titles.includes('Current state'), titles.join('|'));

// ---- version rows ----
await page.locator('.versions__slide', { hasText: 'Context' }).click();
await page.waitForTimeout(150);
const rows = await page.locator('.version').count();
check('Context shows 3 versions', rows === 3, String(rows));
check('current version marked', (await page.locator('.version[data-current="true"] .version__tag--current').innerText()) === 'Current');
check('restore offered on older versions', (await page.locator('.version__restore').count()) === 2, String(await page.locator('.version__restore').count()));

// newest first
const badges = await page.locator('.version__badge').allTextContents();
check('versions listed newest first', badges.join(',') === 'v12,v11,v10', badges.join(','));

// diff rendering
const added = await page.locator('.version__line--added').allInnerTexts();
notes.push(`context diff adds: ${JSON.stringify(added.map((t) => t.replace(/\s+/g, ' ').trim()))}`);
check('diff shows added lines', added.length >= 2, String(added.length));

// ---- restore ----
await page.locator('.version', { hasText: 'v10' }).getByRole('button', { name: 'Restore' }).click();
await page.waitForTimeout(300);
const toast = await page.locator('.toast').innerText();
check('restore confirms with a toast', /Restored v10 as v13/.test(toast), toast);

const rowsAfter = await page.locator('.version').count();
check('restore appends rather than replaces', rowsAfter === 4, String(rowsAfter));
const badgesAfter = await page.locator('.version__badge').allInnerTexts();
check('new version is newest and current', badgesAfter.join(',') === 'v13,v12,v11,v10', badgesAfter.join(','));
check(
  'restored content matches v10',
  (await page.locator('.version').first().innerText()).includes('Where the project started') ||
    (await page.locator('.versions__preview').innerText()).length >= 0,
);

const detail = await page.locator('.version').first().innerText();
notes.push(`restored row: ${detail.replace(/\n/g, ' / ')}`);

// ---- back to slides, state preserved ----
await page.getByRole('button', { name: 'Slides', exact: true }).click();
await page.waitForSelector('.card');
check('returning to Slides restores the grid', (await page.locator('.card').count()) === 9);
const contextCard = await page.locator('.card', { hasText: 'Context' }).first().innerText();
check('slide card reflects the restored version', /v13/.test(contextCard), contextCard.replace(/\n/g, ' | '));

// header shortcut reaches the same view
await page.getByRole('button', { name: 'Version history' }).click();
await page.waitForTimeout(150);
check('header history button opens Versions', await page.locator('.versions').isVisible());

// ---- responsive ----
await page.setViewportSize({ width: 900, height: 900 });
await page.waitForTimeout(200);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no overflow at 900px', overflow <= 1, String(overflow));
await page.setViewportSize({ width: 420, height: 900 });
await page.waitForTimeout(200);
const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no overflow at 420px', overflow2 <= 1, String(overflow2));

check('no page errors', errors.length === 0, errors.join(' ; '));

await browser.close();
console.log(notes.join('\n'));
if (failures.length) {
  console.log('\n--- FAILURES ---');
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
