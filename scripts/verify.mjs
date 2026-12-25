import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  ALL_TITLES,
  TMP,
  openToolPanel,
  seedLibrary,
  toolButton,
  writeDeck,
  writeDeckWithNotes,
  writeImageDeck,
  writeImportFolder,
  writeSectionedDeck,
} from './fixtures.mjs';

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
const externalRequests = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('request', (request) => {
  const url = request.url();
  if (!/^https?:/i.test(url)) return;
  try {
    if (new globalThis.URL(url).origin !== new globalThis.URL(BASE).origin) {
      externalRequests.push(url);
    }
  } catch {
    externalRequests.push(url);
  }
});

const fresh = async (options) => {
  await page.goto(URL, { waitUntil: 'load' });
  await seedLibrary(page, options);
  await page.waitForSelector('.card');
};
const pressed = () => page.locator('.card[data-selected="true"]').count();
const cards = () => page.locator('.card').count();
const cardWithTitle = (title) =>
  page.locator('.card').filter({
    has: page.locator('.card__name', { hasText: new RegExp(`^${title}$`) }),
  });
const confirmImportReview = async (target = page, options = {}) => {
  await target.waitForSelector('.import-review', { timeout: 15_000 });
  if (options.uncheckSkip) {
    const checkbox = target.locator('.import-review__toggle input');
    if (await checkbox.isEnabled()) await checkbox.uncheck();
  }
  const primary = target.locator('.import-review__actions .btn--primary');
  if (await primary.isDisabled()) {
    await target.locator('.import-review__actions .btn--ghost').click();
  } else {
    await primary.click();
  }
  await target.waitForSelector('.import-review', { state: 'detached' });
  await target.waitForTimeout(450);
};
const importFiles = async (files, options = {}) => {
  const target = options.target ?? page;
  await target.locator('#import-file').setInputFiles(files);
  await target.waitForSelector('.import-review, .toast--error', { timeout: 15_000 });
  if ((await target.locator('.import-review').count()) > 0) {
    await confirmImportReview(target, options);
  } else {
    await target.waitForTimeout(300);
  }
};
const openExportPanel = async () => {
  await page.getByRole('button', { name: 'Export', exact: true }).first().click();
  await page.waitForSelector('#selection-order');
};
const openExport = async () => {
  await openExportPanel();
  await page.locator('#selection-order').getByRole('button', { name: 'Export slides' }).click();
  await page.waitForSelector('.drawer');
  if ((await page.locator('#tools-panel').count()) > 0) {
    await page.waitForSelector('#tools-panel', { state: 'detached' });
  }
};
const clearSelection = async () => {
  // Deselect every pressed card directly; group buttons are tested separately.
  for (;;) {
    const card = page.locator('.card[data-selected="true"] .card__meta').first();
    if ((await card.count()) === 0) break;
    await card.click();
  }
};
const syncRoot = (name) => {
  const root = path.join(TMP, name);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  return root;
};

const installFakeSyncFolder = async (page, rootDir, folderName = 'Shared Sync') => {
  await page.exposeFunction('__tesseraSyncFs', async (op, payload) => {
    const target = payload?.path;
    if (op === 'kind') {
      try {
        const stat = fs.statSync(target);
        return stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null;
      } catch {
        return null;
      }
    }
    if (op === 'list') {
      try {
        return fs
          .readdirSync(target, { withFileTypes: true })
          .map((entry) => ({
            name: entry.name,
            kind: entry.isDirectory() ? 'directory' : 'file',
          }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      } catch (error) {
        if (error && error.code === 'ENOENT') return [];
        throw error;
      }
    }
    if (op === 'read') {
      try {
        return fs.readFileSync(target).toString('base64');
      } catch (error) {
        if (error && error.code === 'ENOENT') return null;
        throw error;
      }
    }
    if (op === 'write') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(payload.base64, 'base64'));
      return true;
    }
    if (op === 'move') {
      if (fs.existsSync(payload.to)) {
        const error = new Error('Target exists');
        error.name = 'InvalidModificationError';
        throw error;
      }
      fs.renameSync(payload.from, payload.to);
      return true;
    }
    if (op === 'remove') {
      fs.rmSync(target, { recursive: true, force: true });
      return true;
    }
    if (op === 'mkdir') {
      fs.mkdirSync(target, { recursive: true });
      return true;
    }
    throw new Error('Unknown fake sync op: ' + op);
  });
  await page.addInitScript(({ root, folder }) => {
    const call = (op, payload) => window.__tesseraSyncFs(op, payload);
    const toBase64 = (bytes) => {
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    };
    const fromBase64 = (text) => {
      const binary = atob(text);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bytes;
    };
    const makeError = (name, message) => {
      const error = new Error(message);
      error.name = name;
      return error;
    };
    const join = (base, name) => base.replace(/\/+$/, '') + '/' + name;
    class FakeWritable {
      constructor(filePath) {
        this.filePath = filePath;
        this.parts = [];
      }
      async write(data) {
        if (typeof data === 'string') this.parts.push(new TextEncoder().encode(data));
        else if (data instanceof Uint8Array) this.parts.push(new Uint8Array(data));
        else if (data && typeof data.arrayBuffer === 'function') {
          this.parts.push(new Uint8Array(await data.arrayBuffer()));
        } else this.parts.push(new Uint8Array(data));
      }
      async close() {
        const total = this.parts.reduce((sum, part) => sum + part.length, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const part of this.parts) {
          out.set(part, offset);
          offset += part.length;
        }
        await call('write', { path: this.filePath, base64: toBase64(out) });
      }
      async abort() {
        this.parts = [];
      }
    }
    class FakeFileHandle {
      constructor(filePath, name) {
        this.kind = 'file';
        this.name = name;
        this.filePath = filePath;
      }
      async getFile() {
        const encoded = await call('read', { path: this.filePath });
        if (encoded === null) throw makeError('NotFoundError', 'missing file');
        return new File([fromBase64(encoded)], this.name);
      }
      async createWritable() {
        return new FakeWritable(this.filePath);
      }
      async move(newName) {
        const parent = this.filePath.slice(0, this.filePath.lastIndexOf('/'));
        const nextPath = join(parent, newName);
        await call('move', { from: this.filePath, to: nextPath });
        this.filePath = nextPath;
        this.name = newName;
      }
    }
    class FakeDirectoryHandle {
      constructor(dirPath, name) {
        this.kind = 'directory';
        this.name = name;
        this.dirPath = dirPath;
      }
      async queryPermission() {
        return 'granted';
      }
      async requestPermission() {
        return 'granted';
      }
      async getDirectoryHandle(name, options = {}) {
        const dirPath = join(this.dirPath, name);
        const kind = await call('kind', { path: dirPath });
        if (kind === 'file') throw makeError('TypeMismatchError', 'not a directory');
        if (kind === 'directory') return new FakeDirectoryHandle(dirPath, name);
        if (!options.create) throw makeError('NotFoundError', 'missing directory');
        await call('mkdir', { path: dirPath });
        return new FakeDirectoryHandle(dirPath, name);
      }
      async getFileHandle(name, options = {}) {
        const filePath = join(this.dirPath, name);
        const kind = await call('kind', { path: filePath });
        if (kind === 'directory') throw makeError('TypeMismatchError', 'not a file');
        if (kind === 'file') return new FakeFileHandle(filePath, name);
        if (!options.create) throw makeError('NotFoundError', 'missing file');
        return new FakeFileHandle(filePath, name);
      }
      async removeEntry(name) {
        await call('remove', { path: join(this.dirPath, name) });
      }
      async *entries() {
        const entries = await call('list', { path: this.dirPath });
        for (const entry of entries) {
          const entryPath = join(this.dirPath, entry.name);
          yield [
            entry.name,
            entry.kind === 'directory'
              ? new FakeDirectoryHandle(entryPath, entry.name)
              : new FakeFileHandle(entryPath, entry.name),
          ];
        }
      }
    }
    window.showDirectoryPicker = async () => new FakeDirectoryHandle(root, folder);
  }, { root: rootDir, folder: folderName });
};

const listFilesRecursive = (root) => {
  const out = [];
  const walk = (dir, prefix) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(root, '');
  return out.sort();
};

const waitForCards = async (page, titles, timeout = 12_000) => {
  await page.waitForFunction(
    (expected) => {
      const names = [...document.querySelectorAll('.card__name')].map((el) => el.textContent?.trim());
      return expected.every((title) => names.includes(title));
    },
    titles,
    { timeout },
  );
};


const openFilterMenu = async (filter) => {
  const trigger = page.locator(`.menu-select[data-filter="${filter}"] .menu-select__trigger`);
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await page.waitForSelector(`.menu-select[data-filter="${filter}"] .menu-select__menu`);
};
const toggleFilterMenuOption = async (filter, value) => {
  await openFilterMenu(filter);
  await page
    .locator(`.menu-select[data-filter="${filter}"] .menu-select__option[data-value="${value}"]`)
    .click();
  await page.waitForTimeout(80);
};
const closeFilterMenu = async () => {
  if ((await page.locator('.menu-select__menu').count()) > 0) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);
  }
};
const chooseFilterMenu = async (filter, value) => {
  await toggleFilterMenuOption(filter, value);
  await closeFilterMenu();
  await page.waitForTimeout(60);
};
const filterMenuOptionTexts = async (filter) => {
  await openFilterMenu(filter);
  const texts = await page
    .locator(`.menu-select[data-filter="${filter}"] .menu-select__option`)
    .allInnerTexts();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  return texts.map((text) => text.trim());
};
const toolsButton = (tool) => toolButton(page, tool);
const openTaxonomyTab = async (tab) => {
  const button = page.locator(`.tags-topics__tabs [data-taxonomy-tab="${tab}"]`);
  if ((await button.getAttribute('aria-selected')) !== 'true') {
    await button.click();
    await page.waitForTimeout(60);
  }
  await page.waitForSelector('#tags-topics-panel');
};
const openTool = async (tool) => {
  await openToolPanel(page, tool);
  if (tool === 'topics') {
    await page.waitForSelector('#topics-panel');
    await openTaxonomyTab('topics');
  }
};
const openTagsTopics = async (tab = 'topics') => {
  await openTool('topics');
  await openTaxonomyTab(tab);
};
const closeToolsPanel = async () => {
  if ((await page.locator('#tools-panel').count()) > 0) {
    await page.locator('.tools-panel__close').click();
    await page.waitForSelector('#tools-panel', { state: 'detached' });
  }
};

const twoPath = await writeDeck('two-slides', ['New Topic', 'Second Topic']);
const twoRevisedPath = await writeDeck('two-revised', ['New Topic', 'Second Topic'], true);
const syncBPath = await writeDeck('sync-b', ['Alpha', 'Beta']);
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
await page.locator('.toolbar__toggle', { hasText: 'Grouped' }).click();
await page.waitForTimeout(150);
check('ungrouped view hides group headings', (await page.locator('.group__title').count()) === 0);
check('ungrouped view keeps every slide', (await cards()) === 9, String(await cards()));
await page.locator('.toolbar__toggle', { hasText: 'Ungrouped' }).click();
await page.waitForTimeout(150);
check('regrouping restores headings', (await page.locator('.group__title').count()) === groupsBefore);

await clearSelection();
check('selection cleared', (await pressed()) === 0, String(await pressed()));
await openExportPanel();
check(
  'export panel opens from the header and blocks export when nothing selected',
  (await page.locator('#selection-order').isVisible()) &&
    (await page.locator('#selection-order').getByRole('button', { name: 'Export slides' }).isDisabled()),
);
await page.keyboard.press('Escape');

// ---------- thumbnail hover preview and click lightbox ----------
await fresh();
const previewCard = cardWithTitle('Project Plan');
const previewFrame = previewCard.locator('.card__frame');
await previewFrame.hover();
await page.waitForSelector('.slide-hover-preview');
const previewPositions = await page.evaluate(() => {
  const frame = document.querySelector('.card__frame')?.getBoundingClientRect();
  const preview = document.querySelector('.slide-hover-preview')?.getBoundingClientRect();
  return frame && preview
    ? {
        frameLeft: frame.left,
        frameRight: frame.right,
        previewLeft: preview.left,
        previewRight: preview.right,
      }
    : null;
});
check(
  'hovering a slide picture shows a larger preview next to it',
  (await page.locator('.slide-hover-preview').isVisible()) &&
    (await page.locator('.slide-hover-preview .thumb-wrap').count()) === 1 &&
    previewPositions !== null &&
    (previewPositions.previewLeft >= previewPositions.frameRight ||
      previewPositions.previewRight <= previewPositions.frameLeft),
  JSON.stringify(previewPositions),
);
await page.mouse.move(0, 0);
await page.waitForSelector('.slide-hover-preview', { state: 'detached' });
check(
  'hover preview disappears directly when the pointer leaves',
  (await page.locator('.slide-hover-preview').count()) === 0,
);
await previewFrame.click();
await page.waitForSelector('.slide-lightbox');
check(
  'clicking a slide picture opens the preview dialog without selecting it',
  (await page.locator('.slide-lightbox__dialog').isVisible()) &&
    (await pressed()) === 0 &&
    (await previewCard.getAttribute('data-selected')) === 'false' &&
    (await page.locator('.slide-lightbox__title').innerText()) === 'Project Plan' &&
    (await page.locator('.slide-lightbox__nav--prev').isDisabled()) &&
    (await page.locator('.slide-lightbox__nav--next').isEnabled()),
  `${await pressed()} selected`,
);
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(80);
check(
  'right arrow previews the next slide',
  (await page.locator('.slide-lightbox__title').innerText()) === 'Agenda',
  await page.locator('.slide-lightbox__title').innerText(),
);
await page.keyboard.press('ArrowLeft');
await page.waitForTimeout(80);
check(
  'left arrow previews the previous slide',
  (await page.locator('.slide-lightbox__title').innerText()) === 'Project Plan',
  await page.locator('.slide-lightbox__title').innerText(),
);
await page.locator('.slide-lightbox__nav--next').click();
await page.waitForTimeout(80);
check(
  'next button previews the next slide',
  (await page.locator('.slide-lightbox__title').innerText()) === 'Agenda',
  await page.locator('.slide-lightbox__title').innerText(),
);
await page.locator('.slide-lightbox__nav--prev').click();
await page.waitForTimeout(80);
check(
  'previous button previews the previous slide',
  (await page.locator('.slide-lightbox__title').innerText()) === 'Project Plan',
  await page.locator('.slide-lightbox__title').innerText(),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });
check(
  'Escape closes the slide preview dialog',
  (await page.locator('.slide-lightbox').count()) === 0,
);

// ---------- slide version history and compare ----------
await fresh({ versionAll: true });
const versionCard = cardWithTitle('Current state');
check(
  'multi-version cards expose a compare versions action',
  (await versionCard.getByRole('button', { name: /Compare versions of Current state/ }).count()) === 1 &&
    (await versionCard.locator('.card__compare-trigger').count()) === 1 &&
    (await versionCard.locator('.card__compare-trigger svg').count()) === 1,
);
await versionCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
check(
  'lightbox shows version strip with deck history and active deck highlight',
  (await page.locator('.slide-lightbox__version-chip').count()) === 2 &&
    (await page.locator('.slide-lightbox__version-chip.is-active').innerText()) === 'v2' &&
    (await page.locator('.slide-lightbox__version-chip.is-current').count()) === 1 &&
    (await page.locator('.slide-lightbox__version-chip.is-current').innerText()) === 'v2' &&
    (await page.locator('.slide-lightbox__version-chip.is-current').getAttribute('aria-label')) ===
      'v2 (current)' &&
    (await page.locator('.slide-lightbox__version-chip.is-in-active-deck').count()) === 1 &&
    (await page.locator('.slide-lightbox__version-chip.is-in-active-deck').innerText()) === 'v2' &&
    (await page.locator('.slide-lightbox__version-chip[data-deck="metrics-v2.pptx"]').count()) === 1 &&
    (await page.locator('.slide-lightbox__decks').count()) === 1 &&
    /metrics-v1\.pptx/.test(await page.locator('.slide-lightbox__decks').innerText()) &&
    /metrics-v2\.pptx/.test(await page.locator('.slide-lightbox__decks').innerText()) &&
    /metrics-v2\.pptx/.test(
      await page.locator('.slide-lightbox__deck-chip.is-active').innerText(),
    ) &&
    /metrics-v2\.pptx/.test(await page.locator('.slide-lightbox__meta').innerText()),
);
await page.locator('.slide-lightbox__version-chip').first().click();
await page.waitForTimeout(80);
check(
  'version chip browses to an earlier version and highlights its deck and dependent versions',
  (await page.locator('.slide-lightbox__version-chip.is-active').innerText()) === 'v1' &&
    /v1/.test(await page.locator('.slide-lightbox__meta').innerText()) &&
    (await page.locator('.slide-lightbox__version-chip.is-in-active-deck').count()) === 1 &&
    (await page.locator('.slide-lightbox__version-chip.is-in-active-deck').innerText()) === 'v1' &&
    /metrics-v1\.pptx/.test(
      await page.locator('.slide-lightbox__deck-chip.is-active').innerText(),
    ),
  await page.locator('.slide-lightbox__meta').innerText(),
);
const singleDialogHeight = await page.locator('.slide-lightbox__dialog').evaluate(
  (element) => element.getBoundingClientRect().height,
);
await page.locator('.slide-lightbox__compare-toggle').click();
await page.waitForSelector('.slide-lightbox__compare');
const compareDialogHeight = await page.locator('.slide-lightbox__dialog').evaluate(
  (element) => element.getBoundingClientRect().height,
);
check(
  'lightbox keeps the same modal height in single and compare modes',
  Math.abs(singleDialogHeight - compareDialogHeight) <= 1,
  `${singleDialogHeight} -> ${compareDialogHeight}`,
);
check(
  'compare mode shows before and after panes with selectors',
  (await page.locator('.slide-lightbox__pane').count()) === 2 &&
    (await page.locator('select[aria-label="Before version"]').count()) === 1 &&
    (await page.locator('select[aria-label="After version"]').count()) === 1 &&
    (await page.locator('.slide-lightbox__highlight-toggle input').isDisabled()) &&
    (await page.locator('.slide-lightbox__text-diff').isVisible()),
  await page.locator('.slide-lightbox__meta').innerText(),
);
await page.locator('.slide-lightbox__compare-toggle').click();
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });
await versionCard.getByRole('button', { name: /Compare versions of Current state/ }).click();
await page.waitForSelector('.slide-lightbox__compare');
check(
  'card compare action opens the lightbox directly in compare mode',
  (await page.locator('.slide-lightbox__pane').count()) === 2,
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });

// Single-version cards keep the same compare/preview button and open the slide.
await fresh();
const singleCompareCard = cardWithTitle('Project Plan');
await singleCompareCard.getByRole('button', { name: 'Preview Project Plan' }).click();
await page.waitForSelector('.slide-lightbox');
check(
  'single-version cards keep the compare button and open preview',
  (await singleCompareCard.locator('.card__compare-trigger').count()) === 1 &&
    (await page.locator('.slide-lightbox__title').innerText()) === 'Project Plan' &&
    (await page.locator('.slide-lightbox__compare').count()) === 0,
  `${await singleCompareCard.locator('.card__compare-trigger').count()} button(s)`,
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });

// ---------- restore previous version as current ----------
await fresh({ versionAll: true });
// Keep a stable reference to the original slide: splitting creates another
// card with the same title.
const restoreCard = page.locator('.card[data-slide-number="5"]');
await restoreCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
await page.locator('.slide-lightbox__version-chip').first().click();
await page.waitForTimeout(80);
check(
  'older version shows separated restore, split and compare action buttons',
  (await page.locator('.slide-lightbox__toolbar-actions .slide-lightbox__restore').count()) === 1 &&
    (await page.locator('.slide-lightbox__restore').getAttribute('aria-label')) ===
      'Restore v1 as current' &&
    (await page.locator('.slide-lightbox__split').count()) === 1 &&
    (await page.locator('.slide-lightbox__split').getAttribute('aria-label')) ===
      'Split v1 into a new slide' &&
    (await page.locator('.slide-lightbox__compare-toggle').count()) === 1 &&
    (await page.locator('.slide-lightbox__restore svg').count()) === 1 &&
    (await page.locator('.slide-lightbox__split svg').count()) === 1 &&
    (await page.locator('.slide-lightbox__compare-toggle svg').count()) === 1,
);
await page.locator('.slide-lightbox__restore').click();
await page.waitForTimeout(250);
const restoreToast = await page.locator('.toast__text').innerText();
check(
  'restoring selects the old version as current without adding or removing versions',
  /Restored v1 as current/.test(restoreToast) &&
    /Earlier versions were kept/.test(restoreToast) &&
    (await page.locator('.slide-lightbox__version-chip').allInnerTexts()).join('|') ===
      'v1|v2' &&
    (await page.locator('.slide-lightbox__version-chip.is-active').innerText()) === 'v1' &&
    (await page.locator('.slide-lightbox__version-chip.is-current').innerText()) === 'v1',
  restoreToast,
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });
check(
  'restored version becomes the card current version',
  (await restoreCard.locator('.card__version').innerText()) === 'v1' &&
    /2 versions/.test(await restoreCard.locator('.card__provenance').innerText()),
);
await page.locator('.toast__action').click();
await page.waitForTimeout(200);
check(
  'restore Undo restores the previous version list',
  (await restoreCard.locator('.card__version').innerText()) === 'v2' &&
    /2 versions/.test(await restoreCard.locator('.card__provenance').innerText()),
  await restoreCard.locator('.card__provenance').innerText(),
);
await restoreCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
await page.locator('.slide-lightbox__version-chip').first().click();
await page.waitForTimeout(80);
await page.locator('.slide-lightbox__split').click();
await page.waitForTimeout(250);
const splitToast = await page.locator('.toast__text').innerText();
check(
  'split marks the source version moved off in gray with a return option',
  (await page.locator('.slide-lightbox__version-chip.is-moved-off').innerText()) === 'v1' &&
    /slide #10/.test(await page.locator('.slide-lightbox__slide-banner').innerText()) &&
    /Moved off/i.test(await page.locator('.slide-lightbox__slide-banner').innerText()) &&
    (await page.locator('.slide-lightbox__moved-off-stamp').innerText()).toLowerCase() ===
      'moved off' &&
    /no longer part of this slide/.test(
      await page.locator('.slide-lightbox__slide-banner').innerText(),
    ) &&
    (await page.locator('.slide-lightbox__banner-open').count()) === 1 &&
    (await page.locator('.slide-lightbox__banner-open').getAttribute('aria-label')) ===
      'Open slide #10' &&
    (await page.locator('.slide-lightbox__banner-return').count()) === 1 &&
    (await page.locator('.slide-lightbox__banner-return').getAttribute('aria-label')) ===
      'Return split slide' &&
    (await page.locator('.slide-lightbox__banner-action svg').count()) === 2,
  await page.locator('.slide-lightbox__slide-banner').innerText(),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });
check(
  'split creates a separate single-version slide and leaves the original intact',
  /Split v1 into new slide/.test(splitToast) &&
    (await cards()) === 10 &&
    (await restoreCard.locator('.card__version').innerText()) === 'v2' &&
    (await page.locator('.card[data-slide-number="10"]').locator('.card__version').innerText()) === 'v1' &&
    (await page.locator('.card[data-slide-number="10"] .card__provenance').count()) === 0,
  splitToast,
);
await page.locator('.toast__action').click();
await page.waitForTimeout(200);
check(
  'split Undo removes the new slide and keeps the original history',
  (await cards()) === 9 &&
    (await restoreCard.locator('.card__version').innerText()) === 'v2',
);
await restoreCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
await page.locator('.slide-lightbox__version-chip').first().click();
await page.waitForTimeout(80);
await page.locator('.slide-lightbox__split').click();
await page.waitForTimeout(250);
await page.locator('.slide-lightbox__banner-open').click();
await page.waitForTimeout(150);
check(
  'open slide jumps straight to the split slide',
  /Slide 10/.test(await page.locator('.slide-lightbox__meta').innerText()) &&
    /Split off/i.test(await page.locator('.slide-lightbox__slide-banner').innerText()),
  await page.locator('.slide-lightbox__meta').innerText(),
);
await page.locator('.slide-lightbox__banner-return').click();
await page.waitForTimeout(250);
const returnToast = await page.locator('.toast__text').innerText();
check(
  'returning the split slide removes the copy and clears the moved-off flag',
  /Returned split slide/.test(returnToast) &&
    (await cards()) === 9 &&
    (await page.locator('.slide-lightbox').count()) === 0,
  returnToast,
);

// ---------- export ----------
await page.locator('.card__meta').nth(0).click();
await page.locator('.card__meta').nth(1).click();
check('two selected', (await pressed()) === 2);
await openExport();
const exportWorkers = [];
const onExportWorker = (worker) => exportWorkers.push(worker.url());
page.on('worker', onExportWorker);
const dl1P = page.waitForEvent('download');
await page.locator('.btn--primary.btn--block').click();
const dl1 = await dl1P;
page.off('worker', onExportWorker);
check(
  'deck export runs in a worker',
  exportWorkers.some((url) => url.startsWith('blob:')),
  exportWorkers.join(','),
);
const twoPathOut = path.join(OUT, 'two.pptx');
await dl1.saveAs(twoPathOut);
const twoZip = await JSZip.loadAsync(fs.readFileSync(twoPathOut));
const twoSlides = Object.keys(twoZip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
check('latest-mode export writes 2 slides', twoSlides.length === 2, String(twoSlides.length));

// The exported slide part must be the source slide, not a rewritten one.
const planningSource = await JSZip.loadAsync(fs.readFileSync(path.join(TMP, 'planning-v2.pptx')));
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
const provenanceBadges = page.locator('.card__provenance');
check(
  'cards show multi-version and multi-deck provenance',
  (await provenanceBadges.count()) === 9 &&
    (await provenanceBadges.first().innerText()) === '2 versions · 2 decks',
  `${await provenanceBadges.count()} :: ${await provenanceBadges.first().innerText()}`,
);
await page.locator('.card__meta').nth(0).click();
await page.locator('.card__meta').nth(1).click();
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

// ---------- import: zero-question, automatic versioning ----------
await fresh();
const beforeVersioned = await cards();
await page.getByRole('button', { name: 'Import', exact: true }).first().click();
await page.waitForSelector('.import-menu__popover');
const chooserPromise = page.waitForEvent('filechooser');
await page.locator('.import-menu__popover').getByRole('menuitem', { name: /Files/ }).click();
const chooser = await chooserPromise;
check('Import opens a multi-file picker directly', await chooser.isMultiple(), 'multiple not set');
await chooser.setFiles(allRevisedPath);
await page.waitForSelector('.import-review', { timeout: 15_000 });
await page.waitForFunction(
  () => {
    const first = document.querySelector('.import-review__slide--changed');
    if (!first) return false;
    return (
      [...first.querySelectorAll('.rendered-slide__stage')].filter(
        (stage) => stage.childElementCount > 0,
      ).length === 2
    );
  },
  undefined,
  { timeout: 15_000 },
);
const renderedReviewPreviews = await page
  .locator('.import-review__shot-frame .rendered-slide__stage')
  .evaluateAll((stages) => stages.filter((stage) => stage.childElementCount > 0).length);
const firstReviewSlide = page.locator('.import-review__slide--changed').first();
const firstReviewRendered = await firstReviewSlide
  .locator('.rendered-slide__stage')
  .evaluateAll((stages) => stages.filter((stage) => stage.childElementCount > 0).length);
check(
  'import review previews render the real slide package on both sides',
  renderedReviewPreviews >= 2 &&
    firstReviewRendered === 2 &&
    (await firstReviewSlide.locator('.import-review__shot-fallback').count()) === 0,
  `${renderedReviewPreviews} rendered · first slide ${firstReviewRendered}`,
);
check(
  'import review opens with changed slides before applying',
  (await page.locator('.import-review__stat[data-status="new"] strong').innerText()) === '0' &&
    (await page.locator('.import-review__stat[data-status="changed"] strong').innerText()) === '9' &&
    (await page.locator('.import-review__stat[data-status="unchanged"] strong').innerText()) === '0',
  await page.locator('.import-review__summary').innerText(),
);
check(
  'import review shows side-by-side existing and incoming previews for changed slides',
  (await page.locator('.import-review__slide--changed').count()) === 9 &&
    (await page.locator('.import-review__slide--changed .import-review__shot').count()) === 18 &&
    (await page.locator('.import-review__actions .btn--primary').innerText()).includes('Import 9 slides'),
  `${await page.locator('.import-review__slide--changed').count()} changed · ${await page.locator('.import-review__shot').count()} previews`,
);
await page.screenshot({ path: path.join(OUT, 'import-review.png') });
await confirmImportReview(page);
await page.waitForSelector('.toast__text', { timeout: 15_000 });
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, 'import.png') });
const summary = await page.locator('.toast__text').innerText();
check(
  'import summary reports files, added and versioned counts',
  /Imported 1 file/.test(summary) && /0 slides added/.test(summary) && /9 versions appended/.test(summary),
  summary,
);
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

// ---------- import: appends new slides untagged ----------
await fresh();
await importFiles(twoPath);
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
check(
  'new slides land in the leading Needs review group',
  (await page.locator('.group__title').allTextContents()).at(0) === 'Needs review' &&
    shown.toSorted((a, b) => a - b).slice(-2).join(',') === '10,11',
  JSON.stringify(shown),
);

// ---------- import: multi-file batch summary and Undo ----------
await fresh();
const importWorkers = [];
const onImportWorker = (worker) => importWorkers.push(worker.url());
page.on('worker', onImportWorker);
await page.locator('#import-file').setInputFiles([twoPath, allRevisedPath]);
await page.waitForSelector('.import-review', { timeout: 15_000 });
page.off('worker', onImportWorker);
check(
  'import parsing runs in a worker',
  importWorkers.some((url) => url.startsWith('blob:')),
  importWorkers.join(','),
);
await confirmImportReview(page);
const batchSummary = await page.locator('.toast__text').innerText();
check(
  'multi-file summary counts added slides and appended versions',
  /Imported 2 files/.test(batchSummary) &&
    /2 slides added/.test(batchSummary) &&
    /9 versions appended/.test(batchSummary),
  batchSummary,
);
check('multi-file import adds the new slides', (await cards()) === 11, String(await cards()));
await page.locator('.toast__action').click();
await page.waitForTimeout(300);
check('Undo restores the pre-import slide count', (await cards()) === 9, String(await cards()));
const undoCards = await page.evaluate(() =>
  [...document.querySelectorAll('.card')].map((c) => ({
    name: c.querySelector('.card__name')?.textContent?.trim() ?? '',
    v: Number((c.querySelector('.card__version')?.textContent ?? 'v0').slice(1)),
  })),
);
check(
  'Undo restores the pre-import versions',
  undoCards.every((c) => c.v === 1) && !undoCards.some((c) => c.name === 'New Topic'),
  JSON.stringify(undoCards),
);

// ---------- import review: per-slide inclusion and enlarge preview ----------
await fresh();
await page.locator('#import-file').setInputFiles(twoPath);
await page.waitForSelector('.import-review', { timeout: 15_000 });
check(
  'import review exposes per-slide inclusion checkboxes',
  (await page.locator('.import-review__include input').count()) === 2 &&
    (await page.locator('.import-review__include input:checked').count()) === 2,
);
await page.locator('.import-review__shot-frame--button').first().click();
await page.waitForSelector('.import-review-lightbox');
check(
  'clicking a review preview opens a large preview modal',
  (await page.locator('.import-review-lightbox__dialog').count()) === 1 &&
    /New Topic|Second Topic/.test(
      await page.locator('.import-review-lightbox__title').innerText(),
    ),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.import-review-lightbox', { state: 'detached' });
check(
  'closing the large preview keeps the import review open',
  (await page.locator('.import-review').count()) === 1,
);
await page.getByRole('checkbox', { name: 'Exclude slide Second Topic' }).click();
check(
  'excluding a slide updates the planned import count',
  (await page.locator('.import-review__actions .btn--primary').innerText()).includes(
    'Import 1 slide',
  ),
  await page.locator('.import-review__actions .btn--primary').innerText(),
);
await confirmImportReview(page);
await page.waitForSelector('.toast__text', { timeout: 15_000 });
const partialSummary = await page.locator('.toast__text').innerText();
check(
  'per-slide exclusion imports only the included slides',
  (await cards()) === 10 &&
    /1 slide added/.test(partialSummary) &&
    (await cardWithTitle('New Topic').count()) === 1 &&
    (await cardWithTitle('Second Topic').count()) === 0,
  `${partialSummary} :: ${await cards()} cards`,
);
await page.locator('.toast__action').click();
await page.waitForTimeout(250);
check('per-slide import Undo restores the pool', (await cards()) === 9);

// ---------- import: PowerPoint sections auto-create and apply tags ----------
await fresh();
const sectionedPath = await writeSectionedDeck(
  'sectioned-deck',
  [
    { title: 'Highlights', body: ['First point'] },
    { title: 'Next steps', body: ['Second point'] },
    { title: 'Mitigations', body: ['Third point'] },
    { title: 'Placeholder notes', body: ['Fourth point'] },
  ],
  [
    { name: 'Executive Summary', slideIndexes: [0, 1] },
    { name: 'Risk', slideIndexes: [2] },
    { name: 'Section 1', slideIndexes: [3] },
  ],
);
await page.locator('#import-file').setInputFiles(sectionedPath);
await page.waitForSelector('.import-review', { timeout: 15_000 });
const reviewTags = await page.locator('.import-review__tag').allInnerTexts();
check(
  'import review lists tags to add and omits ignored section names',
  reviewTags.some((tag) => /Executive Summary/.test(tag)) &&
    reviewTags.some((tag) => /^Risk/.test(tag)) &&
    !reviewTags.some((tag) => /Section 1/.test(tag)),
  reviewTags.join('|'),
);
await confirmImportReview(page);
check(
  'importing a sectioned deck creates a normalized tag for the new section',
  (await page.locator('.group__title').allTextContents()).includes('Executive Summary'),
  (await page.locator('.group__title').allTextContents()).join('|'),
);
const executiveGroup = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Executive Summary$/ }),
});
const executiveCards = executiveGroup.locator('.card');
check(
  'every slide in a repeated PowerPoint section gets the section tag',
  (await executiveCards.count()) === 2 &&
    (await executiveCards.allInnerTexts()).every((text) => /Executive Summary/.test(text)),
  String(await executiveCards.count()),
);
const sectionChip = executiveCards
  .first()
  .locator('.card__tag', { hasText: 'Executive Summary' });
check(
  'auto-applied section tags carry section provenance',
  (await sectionChip.count()) === 1 &&
    (await sectionChip.getAttribute('data-tag-source')) === 'auto' &&
    /Auto-tagged from section/.test((await sectionChip.getAttribute('title')) ?? ''),
  `${await sectionChip.count()} :: ${(await sectionChip.getAttribute('title')) ?? ''}`,
);
check(
  'existing matching section tags are reused instead of duplicated',
  (await page.locator('.group__title').allTextContents()).filter((title) => title === 'Risk')
    .length === 1 && (await cardWithTitle('Mitigations').getByText('Risk').count()) > 0,
);
await openTagsTopics('tags');
check(
  'section import adds only meaningful new tags to the vocabulary',
  (await page.locator('.tag-manager__row').count()) === 5 &&
    (await page.locator('.tag-manager__row[data-tag-id="executive-summary"]').count()) === 1 &&
    (await page.locator('.tag-manager__row[data-tag-id="risk"]').count()) === 1 &&
    (await page.locator('.tag-manager__row[data-tag-id="section-1"]').count()) === 0,
  String(await page.locator('.tag-manager__row').count()),
);
await page.getByRole('tab', { name: /Suggestions/ }).click();
check(
  'generic placeholder section names produce neither a tag nor a suggestion',
  (await page.locator('.tag-manager__suggestion[data-tag-id="section-1"]').count()) === 0 &&
    (await page.locator('.tag-manager__suggestion[data-tag-id="default-section"]').count()) === 0,
);
await closeToolsPanel();
const reviewSectionGroup = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Needs review$/ }),
});
check(
  'generic placeholder section names leave slides needing review with clean cards',
  (await reviewSectionGroup.locator('.card__name').allInnerTexts()).includes(
    'Placeholder notes',
  ) &&
    (await page.locator('.card .card__suggestions').count()) === 0,
  (await reviewSectionGroup.locator('.card__name').allInnerTexts()).join('|'),
);
await openTool('assistant');
await page.waitForSelector('#selection-assistant');
const placeholderSuggestionSection = page.locator(
  '#selection-assistant .assistant-section--suggestions',
);
check(
  'generic placeholder section names produce no Assistant suggestions',
  (await placeholderSuggestionSection
    .locator('.assistant-suggestion[data-tag-id="section-1"]')
    .count()) === 0 &&
    (await placeholderSuggestionSection
      .locator('.assistant-suggestion[data-tag-id="default-section"]')
      .count()) === 0,
  await placeholderSuggestionSection.innerText(),
);
await toolsButton('assistant').click();
await page.waitForSelector('#selection-assistant', { state: 'detached' });
await page.locator('#import-file').setInputFiles(sectionedPath);
await page.waitForSelector('.import-review', { timeout: 15_000 });
check(
  're-import review marks unchanged slides and skips them by default',
  (await page.locator('.import-review__slide--unchanged').count()) === 4 &&
    (await page.locator('.import-review__toggle input').isChecked()) &&
    (await page.locator('.import-review__actions .btn--primary').isDisabled()),
  `${await page.locator('.import-review__slide--unchanged').count()} unchanged · ${await page.locator('.import-review__actions .btn--primary').innerText()}`,
);
await page.locator('.import-review__toggle input').uncheck();
check(
  'including unchanged slides re-enables the import action',
  (await page.locator('.import-review__actions .btn--primary').innerText()).includes(
    'Import 4 slides',
  ),
);
await confirmImportReview(page);
check(
  're-importing a sectioned deck does not duplicate tags or slides',
  (await cards()) === 13 &&
    (await page.locator('.group__title').allTextContents()).filter(
      (title) => title === 'Executive Summary',
    ).length === 1,
  `${await cards()} cards :: ${(await page.locator('.group__title').allTextContents()).join('|')}`,
);

// ---------- import: rejects bad input ----------
await fresh();
const junk = path.join(OUT, 'junk.txt');
fs.writeFileSync(junk, 'hello');
await importFiles(junk);
await page.waitForSelector('.toast--error .toast__text');
check('rejects non-pptx', /\.pptx/.test(await page.locator('.toast--error .toast__text').innerText()));

const empty = path.join(OUT, 'empty.pptx');
const z = new JSZip();
z.file('readme.txt', 'nothing');
fs.writeFileSync(empty, await z.generateAsync({ type: 'nodebuffer' }));
await importFiles(empty);
const emptyError = page.locator('.toast--error .toast__text').filter({ hasText: 'No slides found' });
await emptyError.waitFor({ timeout: 5000 });
check('rejects pptx without slides', /No slides found/.test(await emptyError.innerText()));

await page.locator('#import-file').setInputFiles([twoPath, junk]);
await page.waitForSelector('.import-review', { timeout: 15_000 });
check(
  'import review reports skipped files alongside valid ones',
  /junk\.txt/.test(await page.locator('.import-review__failures').innerText()),
  await page.locator('.import-review__failures').innerText(),
);
await confirmImportReview(page);
const mixedSummary = await page.locator('.toast__text').innerText();
check(
  'one bad file does not block valid files',
  /Imported 1 file/.test(mixedSummary) &&
    /2 slides added/.test(mixedSummary) &&
    /Skipped 1 file/.test(mixedSummary) &&
    /\.pptx/.test(mixedSummary) &&
    (await cards()) === 11,
  `${mixedSummary} :: ${await cards()}`,
);

// ---------- import: folder scan (recursive, filtered, fallback input) ----------
await fresh();
const folderPath = await writeImportFolder('import-folder', [
  { path: 'a-deck.PPTX', titles: ALL_TITLES, revised: true },
  { path: 'nested/b-deck.pptm', titles: ['Folder New', 'Folder Second'] },
  { path: 'nested/~$lock.pptx', titles: ['Should ignore'] },
  { path: 'notes.txt', content: 'ignore me' },
  { path: '.hidden/secret.pptx', titles: ['Should ignore'] },
]);
check(
  'header has one Import menu with Files and Folder choices',
  (await page.locator('.header').getByRole('button', { name: 'Import folder' }).count()) === 0 &&
    (await page.locator('.header').getByRole('button', { name: 'Import', exact: true }).count()) === 1,
);
await page.getByRole('button', { name: 'Import', exact: true }).click();
await page.waitForSelector('.import-menu__popover');
check(
  'single Import menu offers Files and Folder',
  (await page.locator('.import-menu__popover [role="menuitem"]').count()) === 2 &&
    (await page.locator('.import-menu__popover').innerText()).includes('Folder'),
  await page.locator('.import-menu__popover').innerText(),
);
await page.keyboard.press('Escape');
await page.locator('#import-folder').setInputFiles(folderPath);
await page.waitForSelector('.import-review', { timeout: 15_000 });
await confirmImportReview(page);
const folderSummary = await page.locator('.toast__text').innerText();
check(
  'folder import scans nested decks in sorted order and ignores junk',
  /Imported 2 files/.test(folderSummary) &&
    /2 slides added/.test(folderSummary) &&
    /9 versions appended/.test(folderSummary) &&
    (await cards()) === 11,
  `${folderSummary} :: ${await cards()}`,
);

const emptyFolder = await writeImportFolder('empty-import-folder', [
  { path: 'notes.txt', content: 'no decks here' },
  { path: '~$temp.pptx', titles: ['Ignored temp'] },
]);
await page.locator('#import-folder').setInputFiles(emptyFolder);
await page.waitForTimeout(600);
check(
  'folder with no presentations reports a non-blocking message',
  /No \.pptx or \.pptm presentations/.test(await page.locator('.toast__text').innerText()),
  await page.locator('.toast__text').innerText(),
);

// ---------- tag vocabulary manager ----------
await fresh();
await openFilterMenu('tag');
check(
  'tag filter has no settings entry and tags live under the header Tags & Topics tool',
  (await page.locator('.menu-select[data-filter="tag"] .menu-select__option[data-value="__manage__"]').count()) === 0 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__option', { hasText: 'Manage tags' }).count()) === 0 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__menu[aria-multiselectable="true"]').count()) === 1 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__check').count()) > 3 &&
    (await page.getByRole('button', { name: 'Tags', exact: true }).count()) === 0 &&
    (await page.locator('.toolbar__tags-btn').count()) === 0 &&
    (await page.getByRole('button', { name: 'Tags & Topics', exact: true }).count()) === 1,
);
await page.keyboard.press('Escape');
await page.waitForTimeout(80);
await openTagsTopics('tags');
check(
  'tag manager opens with the seeded vocabulary',
  (await page.locator('.tag-manager__row').count()) === 4,
  String(await page.locator('.tag-manager__row').count()),
);

await page.getByRole('textbox', { name: 'New tag name' }).fill('Board Pack');
await page.getByRole('button', { name: 'Create tag' }).click();
await page.waitForTimeout(150);
check(
  'tag manager creates a new tag',
  (await page.locator('.tag-manager__row').count()) === 5 &&
    (await page.getByRole('textbox', { name: 'Rename tag Board Pack' }).count()) === 1,
  String(await page.locator('.tag-manager__row').count()),
);

await page.getByRole('textbox', { name: 'New tag name' }).fill('  board   pack ');
await page.getByRole('button', { name: 'Create tag' }).click();
await page.waitForTimeout(100);
check(
  'tag manager rejects duplicate normalized names',
  (await page.locator('.tag-manager__row').count()) === 5,
  String(await page.locator('.tag-manager__row').count()),
);

const renameMetrics = page.getByRole('textbox', { name: 'Rename tag Metrics' });
await renameMetrics.fill('KPIs');
await renameMetrics.press('Enter');
await page.waitForTimeout(150);
check(
  'rename keeps the tag and updates its label',
  (await page.locator('.tag-manager__row').count()) === 5 &&
    (await page.getByRole('textbox', { name: 'Aliases for KPIs' }).count()) === 1,
);

const aliasesInput = page.getByRole('textbox', { name: 'Aliases for KPIs' });
await aliasesInput.fill('KPIs, scorecard, measures');
await aliasesInput.press('Enter');
await page.waitForTimeout(150);
const aliasValue = await page.getByRole('textbox', { name: 'Aliases for KPIs' }).inputValue();
check(
  'aliases normalize and save',
  /scorecard/.test(aliasValue) && /measures/.test(aliasValue),
  aliasValue,
);

await page.getByRole('button', { name: 'Delete tag Board Pack' }).click();
await page.waitForTimeout(100);
check(
  'deleting an unused tag needs no confirmation',
  (await page.locator('.tag-manager__confirm').count()) === 0 &&
    (await page.locator('.tag-manager__row').count()) === 4,
  String(await page.locator('.tag-manager__row').count()),
);

await page.getByRole('button', { name: 'Delete tag Risk' }).click();
check(
  'deleting a tag in use asks for confirmation',
  (await page.locator('.tag-manager__confirm').count()) === 1,
);
await page.locator('.tag-manager__confirm').getByRole('button', { name: 'Cancel' }).click();
check(
  'cancel keeps the tag',
  (await page.locator('.tag-manager__row').count()) === 4,
  String(await page.locator('.tag-manager__row').count()),
);
await page.getByRole('button', { name: 'Delete tag Risk' }).click();
await page.locator('.tag-manager__confirm').getByRole('button', { name: 'Delete' }).click();
await page.waitForTimeout(150);
check(
  'confirm deletes the tag from the vocabulary',
  (await page.locator('.tag-manager__row').count()) === 3 &&
    (await page.getByRole('textbox', { name: 'Rename tag Risk' }).count()) === 0,
  String(await page.locator('.tag-manager__row').count()),
);
await closeToolsPanel();
const titlesAfterTagDelete = await page.locator('.group__title').allTextContents();
check(
  'renamed tag updates groups and deleted tag is purged from slides',
  titlesAfterTagDelete.includes('KPIs') &&
    !titlesAfterTagDelete.includes('Metrics') &&
    !titlesAfterTagDelete.includes('Risk') &&
    titlesAfterTagDelete[0] === 'Needs review' &&
    (await cardWithTitle('Risks').locator('.card__tag', { hasText: 'Risk' }).count()) === 0,
  titlesAfterTagDelete.join('|'),
);

// ---------- inline tagging on cards ----------
await fresh();
const planCard = cardWithTitle('Project Plan');
await planCard.getByRole('button', { name: 'Remove tag Planning' }).click();
await page.waitForTimeout(150);
check('removing a chip does not toggle selection', (await pressed()) === 0);
check(
  'removing the only tag moves the slide to Needs review',
  (await page.locator('.group__title').first().textContent()) === 'Needs review' &&
    (await planCard.locator('.card__tag', { hasText: 'Planning' }).count()) === 0,
);

await planCard.getByRole('button', { name: 'Edit tags for Project Plan' }).click();
await planCard
  .locator('.tag-picker__popover')
  .getByRole('button', { name: 'Add Planning' })
  .click();
await page.waitForTimeout(150);
check(
  'inline picker adds an existing tag as manual provenance',
  (await planCard.locator('.card__tag', { hasText: 'Planning' }).count()) === 1 &&
    (await planCard
      .locator('.card__tag', { hasText: 'Planning' })
      .getAttribute('data-tag-source')) === 'manual',
);

await planCard.getByRole('button', { name: 'Edit tags for Project Plan' }).click();
await planCard
  .locator('.tag-picker__popover')
  .getByRole('textbox', { name: 'New tag name' })
  .fill('Roadmap');
await planCard
  .locator('.tag-picker__popover')
  .getByRole('button', { name: 'Create and add' })
  .click();
await page.waitForTimeout(150);
const tagMenuOptions = await filterMenuOptionTexts('tag');
check(
  'inline create-and-add creates and applies a new tag',
  (await planCard.locator('.card__tag', { hasText: 'Roadmap' }).count()) === 1 &&
    tagMenuOptions.includes('Roadmap'),
  tagMenuOptions.join('|'),
);

const agendaCard = cardWithTitle('Agenda');
await agendaCard.getByRole('button', { name: 'Edit tags for Agenda' }).click();
await agendaCard.locator('.tag-picker__popover').waitFor();
await page.waitForTimeout(50);
await page.keyboard.press('Escape');
await page.waitForTimeout(100);
const activeAfterEscape = await page.evaluate(
  () => document.activeElement?.getAttribute('aria-label') ?? '',
);
check(
  'tag picker closes on Escape and restores focus',
  (await page.locator('.tag-picker__popover').count()) === 0 &&
    activeAfterEscape === 'Edit tags for Agenda',
  activeAfterEscape,
);

// ---------- bulk tagging ----------
await fresh();
await cardWithTitle('Project Plan').locator('.card__meta').click();
await cardWithTitle('Current state').locator('.card__meta').click();
check('two slides selected for bulk tagging', (await pressed()) === 2);
const toolbarFiltersBox = await page.locator('.toolbar__filters').boundingBox();
const toolbarActionsBox = await page.locator('.toolbar__actions').boundingBox();
check(
  'toolbar separates selection actions on the left from filters on the right',
  toolbarFiltersBox !== null &&
    toolbarActionsBox !== null &&
    toolbarActionsBox.x < toolbarFiltersBox.x &&
    /2 selected/.test(await page.locator('.toolbar__selection-count').innerText()) &&
    /Clear/.test(await page.locator('.toolbar__actions').innerText()),
  `${JSON.stringify(toolbarFiltersBox)} :: ${JSON.stringify(toolbarActionsBox)}`,
);
await page.getByRole('button', { name: 'Tag 2 selected slides' }).click();
const bulkPopover = page.locator('.toolbar .tag-picker__popover');
check(
  'bulk picker shows partial tag state',
  (await bulkPopover.getByText('1 of 2').count()) >= 1 &&
    (await bulkPopover.getByRole('button', { name: 'Add Planning to all' }).count()) === 1,
);
await bulkPopover.getByRole('button', { name: 'Add Planning to all' }).click();
await page.waitForTimeout(150);
check(
  'bulk add applies the tag to every selected slide',
  (await cardWithTitle('Current state').locator('.card__tag', { hasText: 'Planning' }).count()) === 1,
);
await bulkPopover.getByRole('textbox', { name: 'New tag name' }).fill('Shared');
await bulkPopover.getByRole('button', { name: 'Create and add' }).click();
await page.waitForTimeout(150);
check(
  'bulk create-and-add applies a new tag to the selection',
  (await cardWithTitle('Project Plan').locator('.card__tag', { hasText: 'Shared' }).count()) === 1 &&
    (await cardWithTitle('Current state').locator('.card__tag', { hasText: 'Shared' }).count()) === 1,
);
await bulkPopover.getByRole('button', { name: 'Remove Shared' }).click();
await page.waitForTimeout(150);
check(
  'bulk remove removes the tag from the selection',
  (await cardWithTitle('Project Plan').locator('.card__tag', { hasText: 'Shared' }).count()) === 0 &&
    (await cardWithTitle('Current state').locator('.card__tag', { hasText: 'Shared' }).count()) === 0 &&
    (await pressed()) === 2,
);
await page.keyboard.press('Escape');

// ---------- bulk classification and bulk trash ----------
await page.getByRole('button', { name: 'Classify 2 selected slides' }).click();
const bulkClassify = page.locator('.toolbar .bulk-classify__popover');
await bulkClassify.waitFor();
await bulkClassify.getByRole('combobox', { name: 'Bulk role' }).selectOption('content');
await bulkClassify
  .getByRole('combobox', { name: 'Bulk content type' })
  .selectOption('chart');
await bulkClassify.getByRole('button', { name: 'Apply to 2' }).click();
await page.waitForTimeout(180);
check(
  'bulk classification applies overrides to every selected slide',
  (await cardWithTitle('Project Plan').getAttribute('data-role')) === 'content' &&
    (await cardWithTitle('Project Plan').getAttribute('data-role-source')) === 'manual' &&
    (await cardWithTitle('Project Plan').getAttribute('data-content-type')) === 'chart' &&
    (await cardWithTitle('Current state').getAttribute('data-role')) === 'content' &&
    (await cardWithTitle('Current state').getAttribute('data-content-type')) === 'chart' &&
    (await cardWithTitle('Agenda').getAttribute('data-role-source')) === 'auto',
  `${await cardWithTitle('Project Plan').getAttribute('data-role')}/${await cardWithTitle('Project Plan').getAttribute('data-content-type')}`,
);
await page.getByRole('button', { name: 'Move 2 selected slides to Trash' }).click();
await page.waitForTimeout(250);
check(
  'bulk trash moves every selected slide to Trash with Undo',
  (await cards()) === 7 &&
    /Moved 2 slides to Trash/.test(await page.locator('.toast__text').innerText()),
  `${await cards()} cards :: ${await page.locator('.toast__text').innerText()}`,
);
await page.locator('.toast__action').click();
await page.waitForTimeout(300);
check(
  'bulk trash Undo restores the slides and their classification overrides',
  (await cards()) === 9 &&
    (await cardWithTitle('Project Plan').getAttribute('data-role')) === 'content' &&
    (await cardWithTitle('Current state').getAttribute('data-content-type')) === 'chart',
);

// ---------- speaker notes ----------
const notesPath = await writeDeckWithNotes('speaker-notes', [
  {
    title: 'Speaker deck',
    body: ['Delivery body line'],
    notes: ['Remember the confidential roadmap cue', 'Close with next steps'],
  },
]);
await fresh();
await importFiles(notesPath);
await page.locator('.search input').fill('confidential roadmap');
await page.waitForTimeout(250);
check(
  'speaker notes are searchable from the library search',
  (await cards()) === 1 && (await cardWithTitle('Speaker deck').count()) === 1,
  `${await cards()} cards`,
);
await page.locator('.search input').fill('');
await page.waitForTimeout(200);
const notesCard = cardWithTitle('Speaker deck');
await notesCard.getByRole('button', { name: 'Edit details for Speaker deck' }).click();
const notesDetails = notesCard.locator(
  '.details-editor__notes[data-section="speaker-notes"]',
);
check(
  'card details show speaker notes',
  (await notesDetails.count()) === 1 &&
    /confidential roadmap cue/.test(await notesDetails.innerText()),
  await notesDetails.innerText(),
);
await page.keyboard.press('Escape');
await notesCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
const lightboxNotes = page.locator('.slide-lightbox__notes');
check(
  'slide lightbox shows speaker notes for the selected version',
  (await lightboxNotes.count()) === 1 &&
    /confidential roadmap cue/.test(await lightboxNotes.innerText()) &&
    /Close with next steps/.test(await lightboxNotes.innerText()),
  await lightboxNotes.innerText(),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });

// ---------- version pins and annotations ----------
await fresh({ versionAll: true });
const annotateCard = cardWithTitle('Project Plan');
await annotateCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
await page.locator('.slide-lightbox__pin-btn').click();
await page.waitForTimeout(160);
const noteInput = page.locator('.slide-lightbox__note-field input');
await noteInput.fill('Client feedback');
await noteInput.press('Enter');
await page.waitForTimeout(200);
check(
  'version strip supports pinning and short notes',
  (await page.locator('.slide-lightbox__version-chip.is-current.is-pinned').count()) === 1 &&
    /pinned/.test(
      (await page.locator('.slide-lightbox__version-chip.is-current').getAttribute('aria-label')) ?? '',
    ) &&
    /Client feedback/.test(
      (await page.locator('.slide-lightbox__version-chip.is-current').getAttribute('title')) ?? '',
    ),
  `${await page.locator('.slide-lightbox__version-chip.is-current').getAttribute('aria-label')} :: ${await page.locator('.slide-lightbox__version-chip.is-current').getAttribute('title')}`,
);
await page.locator('.slide-lightbox__pin-btn').click();
await page.waitForTimeout(160);
check(
  'unpinning a version clears its pinned state',
  (await page.locator('.slide-lightbox__version-chip.is-current.is-pinned').count()) === 0 &&
    (await page.locator('.slide-lightbox__pin-btn').getAttribute('aria-pressed')) === 'false',
);
await page.locator('.slide-lightbox__pin-btn').click();
await page.waitForTimeout(160);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });
check(
  'pinned version marker surfaces on the card',
  (await annotateCard.locator('.card__version-pin').count()) === 1 &&
    /Client feedback/.test(
      (await annotateCard.locator('.card__version-pin').getAttribute('title')) ?? '',
    ),
  (await annotateCard.locator('.card__version-pin').getAttribute('title')) ?? '',
);
const cardPinButton = annotateCard.locator('.card__pin-trigger');
check(
  'card star button is always available for the current version',
  (await cardPinButton.count()) === 1 &&
    (await cardPinButton.getAttribute('aria-pressed')) === 'true' &&
    (await annotateCard.locator('.card__pin-trigger').count()) === 1,
);
await annotateCard.getByRole('button', { name: 'Unpin v2 of Project Plan' }).click();
await page.waitForTimeout(200);
check(
  'card star action unpins the version while keeping its note',
  (await annotateCard.locator('.card__version-pin').count()) === 0 &&
    (await cardPinButton.count()) === 1 &&
    (await cardPinButton.getAttribute('aria-pressed')) === 'false' &&
    (await cardPinButton.getAttribute('aria-label')) === 'Pin v2 of Project Plan' &&
    /Client feedback/.test(
      (await annotateCard.locator('.card__version-note').getAttribute('title')) ?? '',
    ),
  (await annotateCard.locator('.card__version-note').getAttribute('title')) ?? '',
);
await annotateCard.getByRole('button', { name: 'Pin v2 of Project Plan' }).click();
await page.waitForTimeout(200);
check(
  'card star action can re-pin the version',
  (await annotateCard.locator('.card__version-pin').count()) === 1 &&
    (await cardPinButton.getAttribute('aria-pressed')) === 'true' &&
    (await cardPinButton.getAttribute('aria-label')) === 'Unpin v2 of Project Plan',
);
await page.locator('.header__history').click();
await page.waitForSelector('#history-title');
await page.getByRole('tab', { name: /Changelog/ }).click();
check(
  'version annotation actions appear in the changelog',
  /Pinned v2 of “Project Plan”/.test(
    await page.locator('.history-activity').innerText(),
  ) &&
    /Unpinned v2 of “Project Plan”/.test(
      await page.locator('.history-activity').innerText(),
    ) &&
    /Version note updated on v2 of “Project Plan”/.test(
      await page.locator('.history-activity').innerText(),
    ),
  await page.locator('.history-activity').innerText(),
);
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });

// ---------- group-level tagging ----------
await fresh();
const planningGroup = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Planning$/ }),
});
await planningGroup.getByRole('button', { name: 'Tag Planning group' }).click();
const groupPopover = planningGroup.locator('.tag-picker__popover');
await groupPopover.getByRole('button', { name: 'Add Risk' }).click();
await page.waitForTimeout(150);
check(
  'group tag action applies to every slide in the group',
  (await planningGroup.locator('.card__tag', { hasText: 'Risk' }).count()) === 4,
  String(await planningGroup.locator('.card__tag', { hasText: 'Risk' }).count()),
);
await page.keyboard.press('Escape');
await planningGroup.getByRole('button', { name: 'Tag Planning group' }).click();
await planningGroup
  .locator('.tag-picker__popover')
  .getByRole('button', { name: 'Remove Risk' })
  .click();
await page.waitForTimeout(150);
check(
  'group tag action can remove a tag from the group',
  (await planningGroup.locator('.card__tag', { hasText: 'Risk' }).count()) === 0,
);
await page.keyboard.press('Escape');

// ---------- classification, source context and filters ----------
await fresh();
const classifiedPlanCard = cardWithTitle('Project Plan');
const planContext = await classifiedPlanCard.locator('.card__context').innerText();
check(
  'card shows section and slide position without the source deck filename',
  /planning-v1\.pptx/.test(planContext) === false &&
    /Strategy/.test(planContext) &&
    /Slide 1 of 4/.test(planContext),
  planContext,
);
const planContextTitle = await classifiedPlanCard.locator('.card__context').getAttribute('title');
check(
  'source context tooltip includes the next slide title',
  /Next slide 2: Agenda/.test(planContextTitle ?? ''),
  planContextTitle ?? '',
);
check(
  'card exposes role and content-type classification with tooltip',
  (await classifiedPlanCard.getAttribute('data-role')) === 'title' &&
    (await classifiedPlanCard.getAttribute('data-content-type')) === 'text' &&
    /Title/.test((await classifiedPlanCard.locator('.card__classification').innerText()) ?? ''),
  `${await classifiedPlanCard.getAttribute('data-role')} / ${await classifiedPlanCard.getAttribute('data-content-type')}`,
);
const planClassificationTitle = await classifiedPlanCard
  .locator('.card__classification')
  .getAttribute('title');
check(
  'classification hover text shows source and confidence',
  /Role: Title · Auto \d+%/.test(planClassificationTitle ?? '') &&
    /Content: Text · Auto \d+%/.test(planClassificationTitle ?? ''),
  planClassificationTitle ?? '',
);

check(
  'toolbar filters keep only filter controls without source filters or tag settings',
  (await page.locator('.toolbar__filter-group .menu-select').count()) === 2 &&
    (await page.locator('.toolbar__filter-group .menu-select[data-filter="tag"]').count()) === 1 &&
    (await page.locator('.toolbar__filter-group .menu-select[data-filter="type"]').count()) === 1 &&
    (await page.locator('.toolbar__filter-group .menu-select[data-filter="deck"], .toolbar__filter-group .menu-select[data-filter="section"]').count()) === 0 &&
    (await page.locator('.toolbar__filter-group select').count()) === 0 &&
    (await page.locator('.toolbar__filter-group').getByRole('button', { name: 'Tags', exact: true }).count()) === 0 &&
    (await page.locator('.toolbar__filter-group .toolbar__tags-btn').count()) === 0 &&
    (await page.locator('.toolbar__filter-group').getByRole('button', { name: 'Hide boilerplate', exact: true }).count()) === 1 &&
    (await page.locator('.filters-trigger, .filters-popover').count()) === 0 &&
    (await page.locator('.toolbar__filter-group .filter__label').count()) === 0,
);
await openFilterMenu('tag');
check(
  'filter dropdown opens a styled multi-select listbox menu',
  (await page.locator('.menu-select[data-filter="tag"] .menu-select__menu[role="listbox"][aria-multiselectable="true"]').count()) === 1 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__option').count()) > 3 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__option.is-selected').count()) === 0 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__value').innerText()).trim() ===
      'All tags',
  await page.locator('.menu-select[data-filter="tag"] .menu-select__menu').innerText(),
);
await page.keyboard.press('ArrowDown');
await page.waitForTimeout(50);
const focusedMenuOption = await page.evaluate(
  () => document.activeElement?.textContent?.trim() ?? '',
);
await page.keyboard.press('Escape');
await page.waitForTimeout(80);
const menuFocusReturned = await page.evaluate(
  () =>
    document.activeElement?.classList.contains('menu-select__trigger') === true &&
    document.querySelector('.menu-select__menu') === null,
);
check(
  'custom filter menu supports arrow navigation and Escape focus return',
  /^Planning$/.test(focusedMenuOption) && menuFocusReturned,
  `${focusedMenuOption} :: ${menuFocusReturned}`,
);

const filterGroupBefore = await page.locator('.toolbar__filter-group').boundingBox();
{
  await openFilterMenu('tag');
  await toggleFilterMenuOption('tag', 'planning');
  await toggleFilterMenuOption('tag', 'metrics');
  check(
    'tag menu supports multi-select and stays open while toggling options',
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__menu').count()) === 1 &&
      (await page.locator('.menu-select[data-filter="tag"] .menu-select__option[aria-selected="true"]').count()) === 2 &&
      (await page.locator('.menu-select[data-filter="tag"] .menu-select__value').innerText()).trim() ===
        '2 tags',
    await page.locator('.menu-select[data-filter="tag"] .menu-select__value').innerText(),
  );
  await closeFilterMenu();
  const filterGroupAfter = await page.locator('.toolbar__filter-group').boundingBox();
  check(
    'multi-select tag facet matches any selected tag without moving the filter menu',
    (await cards()) === 6 &&
      (await page.locator('.toolbar__clear-filters').isEnabled()) &&
      filterGroupBefore !== null &&
      filterGroupAfter !== null &&
      Math.abs(filterGroupBefore.x - filterGroupAfter.x) <= 0.5 &&
      Math.abs(filterGroupBefore.width - filterGroupAfter.width) <= 0.5,
    `${await cards()} cards :: ${JSON.stringify(filterGroupBefore)} -> ${JSON.stringify(filterGroupAfter)}`,
  );
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await page.waitForTimeout(150);
  check(
    'Clear filters clears multi-select dropdowns and search',
    (await cards()) === 9 &&
      (await page.locator('.menu-select[data-filter="tag"] .menu-select__value').innerText()).trim() ===
        'All tags' &&
      (await page.locator('.toolbar__clear-filters').isDisabled()),
    `${await cards()} cards`,
  );
}

await page.locator('input[type="search"]').fill('Current');
await page.waitForTimeout(180);
check(
  'ranked search narrows the pool',
  (await cards()) === 1 && (await cardWithTitle('Current state').count()) === 1,
  String(await cards()),
);
await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
await page.waitForTimeout(150);
check(
  'Clear filters clears search after ranked search narrows the pool',
  (await cards()) === 9 &&
    (await page.locator('.menu-select[data-filter="tag"] .menu-select__value').innerText()).trim() ===
      'All tags' &&
    (await page.locator('.menu-select[data-filter="type"] .menu-select__value').innerText()).trim() ===
      'All types' &&
    (await page.locator('input[type="search"]').inputValue()) === '',
  String(await cards()),
);

const hideBoilerplate = page.getByRole('button', {
  name: 'Hide boilerplate',
  exact: true,
});
check(
  'hide boilerplate is off by default',
  (await hideBoilerplate.getAttribute('aria-pressed')) === 'false' &&
    (await cards()) === 9,
  String(await cards()),
);
await hideBoilerplate.click();
await page.waitForTimeout(150);
check(
  'hide boilerplate hides title, agenda, divider, closing and legal slides',
  (await cards()) === 7 &&
    (await cardWithTitle('Project Plan').count()) === 0 &&
    (await cardWithTitle('Agenda').count()) === 0 &&
    (await cardWithTitle('Risks').count()) === 1,
  String(await cards()),
);
await hideBoilerplate.click();
await page.waitForTimeout(150);
await page.locator('input[type="search"]').fill('Agenda');
await page.waitForTimeout(180);
check(
  'boilerplate stays searchable while hide boilerplate is off',
  (await cards()) === 1 && (await cardWithTitle('Agenda').count()) === 1,
  String(await cards()),
);
await page.locator('input[type="search"]').fill('');
await page.waitForTimeout(120);

// ---------- tags & topics explorer ----------
await fresh();
check(
  'tools panel starts closed and Tags & Topics lives in the header',
  (await page.locator('#tools-panel').count()) === 0 &&
    (await toolsButton('topics').count()) === 1 &&
    (await page.getByRole('button', { name: 'Tags & Topics', exact: true }).count()) === 1 &&
    (await page.locator('.toolbar .tool-btn', { hasText: /^Topics$/ }).count()) === 0 &&
    (await page.locator('#topics-panel').count()) === 0 &&
    (await page.locator('.topics-active').count()) === 0,
);
await openTool('topics');
await page.waitForSelector('#topics-panel');
check(
  'merged panel exposes Topics, Tags and Suggestions tabs',
  (await page.locator('.tags-topics__tabs [role="tab"]').count()) === 3 &&
    (await page.locator('.tags-topics__tabs [data-taxonomy-tab="topics"]').getAttribute('aria-selected')) === 'true' &&
    /^Topics/.test(
      (await page.locator('.tags-topics__tabs [data-taxonomy-tab="topics"]').innerText()) ?? '',
    ) &&
    /^Tags/.test(
      (await page.locator('.tags-topics__tabs [data-taxonomy-tab="tags"]').innerText()) ?? '',
    ) &&
    /^Suggestions/.test(
      (await page.locator('.tags-topics__tabs [data-taxonomy-tab="suggestions"]').innerText()) ??
        '',
    ),
  await page.locator('.tags-topics__tabs').innerText(),
);
const topicChips = page.locator('#topics-panel .topic-chip[data-topic-phrase]');
const topicPhrases = await topicChips.evaluateAll((chips) =>
  chips.map((chip) => chip.getAttribute('data-topic-phrase') ?? ''),
);
const topicCounts = await page
  .locator('#topics-panel .topic-chip__count')
  .allInnerTexts();
const topicsText = await page.locator('#topics-panel').innerText();
check(
  'topics appear immediately from current slide text without tags',
  (await topicChips.count()) === 4 &&
    topicPhrases.join('|') ===
      'Delivery Risks|Launch Readiness|Retention Metrics|Rollout Milestones' &&
    topicCounts.every((count) => count.trim() === '2') &&
    !/agenda|overview|confidential|footer/i.test(
      topicPhrases.join('|'),
    ),
  `${topicPhrases.join('|')} :: ${topicCounts.join(',')}`,
);
check(
  'topic list shows readable phrase hints and screen-reader labels',
  /Salient phrases derived from the current slide text/.test(topicsText) &&
    /Offline phrase index/.test(topicsText) &&
    (await topicChips.first().getAttribute('aria-pressed')) === 'false' &&
    (await topicChips.first().getAttribute('aria-label')) === 'Delivery Risks, 2 slides',
  topicsText.slice(0, 200),
);
const rolloutChip = page.locator(
  '#topics-panel .topic-chip[data-topic-phrase="Rollout Milestones"]',
);
const launchChip = page.locator(
  '#topics-panel .topic-chip[data-topic-phrase="Launch Readiness"]',
);
const retentionChip = page.locator(
  '#topics-panel .topic-chip[data-topic-phrase="Retention Metrics"]',
);
await rolloutChip.hover();
await page.waitForSelector('.topic-preview');
const rolloutPreview = await page.locator('.topic-preview').innerText();
check(
  'hovering a topic previews matching slides',
  /2 matching slides/i.test(rolloutPreview) &&
    /Context/.test(rolloutPreview) &&
    /Roadmap/.test(rolloutPreview),
  rolloutPreview,
);
await page.mouse.move(0, 0);
await page.waitForSelector('.topic-preview', { state: 'detached' });
await rolloutChip.focus();
check(
  'keyboard focus shows the same topic preview',
  (await page.locator('.topic-preview').innerText()).includes('Context'),
);
await rolloutChip.click();
await page.waitForTimeout(150);
check(
  'clicking a topic filters the library to matching slides',
  (await cards()) === 2 &&
    (await cardWithTitle('Context').count()) === 1 &&
    (await cardWithTitle('Roadmap').count()) === 1 &&
    (await rolloutChip.getAttribute('aria-pressed')) === 'true' &&
    (await page.locator('.topics-active .topic-chip').count()) === 1,
  `${await cards()} cards`,
);
await launchChip.click();
await page.waitForTimeout(150);
check(
  'combining topic chips intersects results (AND) and narrows the pool',
  (await cards()) === 1 &&
    (await cardWithTitle('Context').count()) === 1 &&
    (await page.locator('.topics-active .topic-chip').count()) === 2 &&
    /1 visible slide · 2 active topics/.test(
      await page.locator('.topics-panel__visible').innerText(),
    ),
  `${await cards()} cards :: ${await page.locator('.topics-panel__visible').innerText()}`,
);
await page
  .locator('.topics-active')
  .getByRole('button', { name: 'Remove topic Launch Readiness' })
  .click();
await page.waitForTimeout(150);
check(
  'clearing one active topic chip restores the wider topic result',
  (await cards()) === 2 &&
    (await page.locator('.topics-active .topic-chip').count()) === 1 &&
    (await launchChip.getAttribute('aria-pressed')) === 'false',
  `${await cards()} cards`,
);
await page.locator('.topics-active__clear').click();
await page.waitForTimeout(150);
check(
  'clearing all active topics restores the full library',
  (await cards()) === 9 &&
    (await page.locator('.topics-active').count()) === 0 &&
    (await rolloutChip.getAttribute('aria-pressed')) === 'false',
  String(await cards()),
);
await retentionChip.click();
await page.waitForTimeout(150);
await page
  .locator('#topics-panel')
  .getByRole('button', { name: 'Select all visible (2)' })
  .click();
await page.waitForTimeout(150);
check(
  'select all visible selects every slide in the current topic result',
  (await cards()) === 2 &&
    (await pressed()) === 2 &&
    (await cardWithTitle('Current state').getAttribute('data-selected')) === 'true' &&
    (await cardWithTitle('Key findings').getAttribute('data-selected')) === 'true',
  `${await pressed()} selected / ${await cards()} cards`,
);
await page
  .locator('#topics-panel')
  .getByRole('button', { name: 'Clear visible selection (2)' })
  .click();
await page.waitForTimeout(150);
check(
  'clearing the visible selection keeps the topic filter and deselects all',
  (await pressed()) === 0 && (await cards()) === 2,
  `${await pressed()} selected / ${await cards()} cards`,
);
await page.locator('.topics-active__clear').click();
await page.waitForTimeout(120);
await launchChip.click();
await page.waitForTimeout(120);
// Close the right-hand tools panel so the right-aligned filters are clear.
await toolsButton('topics').click();
await page.waitForSelector('#tools-panel', { state: 'detached' });
await chooseFilterMenu('tag', 'metrics');
check(
  'topic filtering composes with the existing tag filter',
  (await cards()) === 1 &&
    (await cardWithTitle('Current state').count()) === 1 &&
    (await page.locator('.topics-active .topic-chip').count()) === 1,
  `${await cards()} cards`,
);
await page.locator('input[type="search"]').fill('Current');
await page.waitForTimeout(180);
check(
  'topic filtering composes with tag and search filters',
  (await cards()) === 1 && (await cardWithTitle('Current state').count()) === 1,
  `${await cards()} cards`,
);
await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
await page.waitForTimeout(180);
check(
  'Clear filters clears topic filters together with the other filters',
  (await cards()) === 9 &&
    (await page.locator('.topics-active').count()) === 0 &&
    (await page.locator('input[type="search"]').inputValue()) === '',
  `${await cards()} cards`,
);
await openTool('topics');
await page.waitForSelector('#topics-panel');
check(
  'Reset also clears the pressed state of topic chips',
  (await page
    .locator('#topics-panel .topic-chip[data-topic-phrase="Launch Readiness"]')
    .getAttribute('aria-pressed')) === 'false',
);
await toolsButton('topics').click();
await page.waitForSelector('#tools-panel', { state: 'detached' });
const cspMeta = await page
  .locator('meta[http-equiv="Content-Security-Policy"]')
  .getAttribute('content');
check(
  'topics explorer keeps strict CSP and no external requests',
  /connect-src 'none'/.test(cspMeta ?? '') && externalRequests.length === 0,
  `${cspMeta ?? 'missing CSP'} :: ${externalRequests.join(', ')}`,
);

// ---------- duplicate detection, keep separate and merge in Assistant ----------
await fresh({ duplicates: true });
check('duplicate seed renders extra slides', (await cards()) === 11, String(await cards()));
const assistantPill = toolsButton('assistant');
check(
  'Assistant and Export live in the header with no separate Duplicates tool',
  (await toolsButton('duplicates').count()) === 0 &&
    (await page.locator('.toolbar .tool-btn').count()) === 0 &&
    (await page.locator('.header__assistant').count()) === 1 &&
    (await page.locator('.header__export').count()) === 1 &&
    (await assistantPill.locator('.tool-btn__count').innerText()) === '2',
  await assistantPill.innerText(),
);
await assistantPill.click();
await page.waitForSelector('#selection-assistant');
await page.waitForSelector('#duplicates-panel');
check(
  'wide tools panel reuses the toolbar tools instead of repeating tabs',
  (await page.locator('.tools-tab').count()) === 0 &&
    !(await page.locator('.header__assistant, .header__export').allInnerTexts()).some((text) =>
      /Topics|Duplicates/.test(text),
    ),
  (await page.locator('.header__assistant, .header__export').allInnerTexts()).join('|'),
);
check(
  'switching tools swaps the active panel without stacking',
  await (async () => {
    await toolsButton('shortlist').click();
    await page.waitForSelector('#selection-order');
    const swapped =
      (await page.locator('#duplicates-panel').count()) === 0 &&
      (await page.locator('#selection-assistant').count()) === 0 &&
      (await page.locator('#selection-order').isVisible());
    await assistantPill.click();
    await page.waitForSelector('#duplicates-panel');
    return swapped;
  })(),
);
await page.waitForTimeout(150);
const duplicateClusters = page.locator('#duplicates-panel .duplicate-cluster');
const firstClusterText = await duplicateClusters.first().innerText();
check(
  'assistant duplicate review shows clusters, confidence, deck and version provenance',
  (await duplicateClusters.count()) === 2 &&
    (await duplicateClusters.first().locator('.duplicate-candidate').count()) === 2 &&
    /% similarity/.test(firstClusterText) &&
    /High confidence/.test(firstClusterText) &&
    /Across decks/.test(firstClusterText) &&
    /Seen in 2 decks \/ 2 versions/.test(firstClusterText),
  firstClusterText,
);
check(
  'assistant duplicate review shows candidate diffs with added lines',
  (await page.locator('#duplicates-panel .duplicate-diff__line--added').count()) >= 2 &&
    (await page.locator('#duplicates-panel .duplicate-diff__title').count()) >= 2,
  `${await page.locator('#duplicates-panel .duplicate-diff__line--added').count()} added`,
);

const keepCluster = duplicateClusters.first();
await keepCluster.getByRole('button', { name: 'Keep separate' }).click();
await page.waitForTimeout(200);
check(
  'keep separate removes the cluster immediately without selecting slides',
  (await duplicateClusters.count()) === 1 &&
    (await assistantPill.locator('.tool-btn__count').innerText()) === '1' &&
    (await pressed()) === 0 &&
    (await cards()) === 11,
  `${await duplicateClusters.count()} clusters, ${await pressed()} selected, ${await cards()} cards`,
);

const remainingCluster = duplicateClusters.first();
const mergeTarget = remainingCluster.locator('.duplicate-candidate').first();
const mergeTargetTitle = (await mergeTarget.locator('.duplicate-candidate__title').innerText()).trim();
await mergeTarget.getByRole('button', { name: /Merge into this/ }).click();
await page.waitForTimeout(250);
const mergedCard = cardWithTitle(mergeTargetTitle);
check(
  'merge removes the duplicate slide and updates panel, Assistant and selection',
  (await cards()) === 10 &&
    (await duplicateClusters.count()) === 0 &&
    (await assistantPill.locator('.tool-btn__count').count()) === 0 &&
    (await page.locator('.duplicates-panel__empty').isVisible()) &&
    (await page.locator('.header__history-count').innerText()) === '1' &&
    (await pressed()) === 0,
  `${await cards()} cards, ${await duplicateClusters.count()} clusters, ${await pressed()} selected`,
);
check(
  'merge keeps the target identity with combined versions and provenance',
  (await mergedCard.count()) === 1 &&
    (await mergedCard.locator('.card__version').innerText()) === 'v2' &&
    /2 versions · 2 decks/.test(await mergedCard.locator('.card__provenance').innerText()),
  `${await mergedCard.count()} cards :: ${await mergedCard.locator('.card__version').innerText()} :: ${await mergedCard.locator('.card__provenance').innerText()}`,
);
check(
  'merge notice offers Undo',
  /Merged 1 slide into/.test(await page.locator('.toast__text').innerText()) &&
    (await page.locator('.toast__action').count()) === 1,
  await page.locator('.toast__text').innerText(),
);
await page.locator('.toast__action').click();
await page.waitForTimeout(200);
check(
  'merge Undo restores the slide and review cluster',
  (await cards()) === 11 && (await duplicateClusters.count()) === 1,
  `${await cards()} cards, ${await duplicateClusters.count()} clusters`,
);
await page.locator('.toast__close').click();

// ---------- manual classification override editor ----------
await fresh();
const overrideCard = cardWithTitle('Agenda');
await overrideCard.getByRole('button', { name: 'Edit details for Agenda' }).click();
const detailsPopover = overrideCard.locator('.details-editor__popover');
await detailsPopover.waitFor();
const roleSummary = detailsPopover.locator('[data-classification="role"]');
check(
  'details editor shows auto source and confidence',
  (await roleSummary.getAttribute('data-source')) === 'auto' &&
    /Auto \d+%/.test((await roleSummary.innerText()) ?? ''),
  await roleSummary.innerText(),
);
await detailsPopover
  .getByRole('combobox', { name: 'Content type for Agenda' })
  .selectOption('chart');
await page.waitForTimeout(120);
check(
  'content-type override updates the card and is marked manual',
  (await overrideCard.getAttribute('data-content-type')) === 'chart' &&
    (await overrideCard.getAttribute('data-content-type-source')) === 'manual' &&
    /Chart/.test((await overrideCard.locator('.card__classification').innerText()) ?? ''),
  `${await overrideCard.getAttribute('data-content-type')} / ${await overrideCard.getAttribute('data-content-type-source')}`,
);
await page.keyboard.press('Escape');
await page.waitForTimeout(80);
const activeAfterDetailsEscape = await page.evaluate(
  () => document.activeElement?.getAttribute('aria-label') ?? '',
);
check(
  'details editor closes on Escape and restores focus',
  (await page.locator('.details-editor__popover').count()) === 0 &&
    activeAfterDetailsEscape === 'Edit details for Agenda',
  activeAfterDetailsEscape,
);
await chooseFilterMenu('type', 'chart');
check(
  'type filter follows the manual content-type override',
  (await cards()) === 1 && (await cardWithTitle('Agenda').count()) === 1,
  String(await cards()),
);
await chooseFilterMenu('type', 'chart');
await overrideCard.getByRole('button', { name: 'Edit details for Agenda' }).click();
await overrideCard
  .locator('.details-editor__popover')
  .getByRole('combobox', { name: 'Role for Agenda' })
  .selectOption('legal');
await page.waitForTimeout(120);
check(
  'role override updates the card and is marked manual',
  (await overrideCard.getAttribute('data-role')) === 'legal' &&
    (await overrideCard.getAttribute('data-role-source')) === 'manual',
  `${await overrideCard.getAttribute('data-role')} / ${await overrideCard.getAttribute('data-role-source')}`,
);
await page.keyboard.press('Escape');
await page.getByRole('button', { name: 'Hide boilerplate', exact: true }).click();
await page.waitForTimeout(120);
check(
  'role override drives hide-boilerplate',
  (await cardWithTitle('Agenda').count()) === 0,
  String(await cards()),
);
await page.getByRole('button', { name: 'Hide boilerplate', exact: true }).click();
await page.waitForTimeout(120);
await overrideCard.getByRole('button', { name: 'Edit details for Agenda' }).click();
const resetPopover = overrideCard.locator('.details-editor__popover');
await resetPopover.getByRole('combobox', { name: 'Role for Agenda' }).selectOption('auto');
await resetPopover
  .getByRole('combobox', { name: 'Content type for Agenda' })
  .selectOption('auto');
await page.waitForTimeout(120);
check(
  'Auto clears overrides back to the latest auto classification',
  (await overrideCard.getAttribute('data-role')) === 'agenda' &&
    (await overrideCard.getAttribute('data-role-source')) === 'auto' &&
    (await overrideCard.getAttribute('data-content-type')) === 'text' &&
    (await overrideCard.getAttribute('data-content-type-source')) === 'auto',
  `${await overrideCard.getAttribute('data-role')}/${await overrideCard.getAttribute('data-role-source')} ${await overrideCard.getAttribute('data-content-type')}/${await overrideCard.getAttribute('data-content-type-source')}`,
);
await page.keyboard.press('Escape');

// ---------- settings: configurable auto-classifier boilerplate roles ----------
await fresh();
const settingsTrigger = page.getByRole('button', { name: 'Settings', exact: true });
await settingsTrigger.click();
await page.waitForSelector('#settings-title');
const classifierCard = page.locator('.settings-card').filter({
  has: page.locator('#settings-classifier-title'),
});
const roleBoxes = classifierCard.locator('.settings-role input[type="checkbox"]');
check(
  'Settings opens a classifier configurator with five default boilerplate roles',
  (await page.locator('#settings-title').innerText()) === 'Settings' &&
    (await roleBoxes.count()) === 7 &&
    (await classifierCard.locator('.settings-role input:checked').count()) === 5,
  `${await roleBoxes.count()} roles, ${await classifierCard.locator('.settings-role input:checked').count()} checked`,
);
const settingsRoleColumns = await classifierCard
  .locator('.settings-roles__list')
  .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
check(
  'Settings condenses boilerplate roles into a compact two-column grid',
  settingsRoleColumns === 2 &&
    (await classifierCard.locator('.settings-role__text span:not(.sr-only)').count()) === 0,
  String(settingsRoleColumns),
);
const titleRoleBox = classifierCard.locator('.settings-role input').first();
check(
  'Project Plan is classified as a boilerplate title by default',
  (await cardWithTitle('Project Plan').getAttribute('data-boilerplate')) === 'true',
);
await titleRoleBox.uncheck();
await page.waitForTimeout(120);
check(
  'changing boilerplate roles updates the derived card flag immediately',
  (await cardWithTitle('Project Plan').getAttribute('data-boilerplate')) === 'false' &&
    /4 of 7 roles marked/.test(await classifierCard.locator('.settings-card__summary').innerText()),
  await classifierCard.locator('.settings-card__summary').innerText(),
);
await classifierCard.locator('.settings-card__foot').getByRole('button', { name: 'Reset defaults' }).click();
await page.waitForTimeout(120);
check(
  'Reset defaults restores the built-in boilerplate roles',
  (await classifierCard.locator('.settings-role input:checked').count()) === 5 &&
    (await cardWithTitle('Project Plan').getAttribute('data-boilerplate')) === 'true',
);
await settingsTrigger.click();
await page.waitForSelector('.drawer', { state: 'detached' });

// ---------- settings: section auto-tagging toggle and ignored names ----------
await fresh();
const openSettings = async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForSelector('#settings-title');
};
const closeSettings = async () => {
  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
};
const autoTagCard = () =>
  page.locator('.settings-card').filter({
    has: page.locator('#settings-autotag-title'),
  });
await openSettings();
check(
  'Settings defaults section auto-tagging on with the placeholder ignore list',
  (await autoTagCard().getByRole('checkbox').isChecked()) &&
    (await autoTagCard()
      .getByRole('textbox', { name: 'Ignored section names' })
      .inputValue()) === 'Untitled, Untitled Section, Default Section' &&
    /Section auto-tagging on/.test(
      await autoTagCard().locator('.settings-card__summary').innerText(),
    ) &&
    /3 ignored/.test(await autoTagCard().locator('.settings-card__summary').innerText()),
  await autoTagCard().locator('.settings-card__summary').innerText(),
);
await autoTagCard().getByRole('checkbox').uncheck();
await autoTagCard()
  .getByRole('textbox', { name: 'Ignored section names' })
  .fill('Untitled\nUntitled Section\nDefault Section\nBoard Pack');
await page.waitForTimeout(120);
check(
  'section auto-tag settings update summary and accept newline-separated ignore names',
  (await autoTagCard().getByRole('checkbox').isChecked()) === false &&
    /Suggestions only/.test(await autoTagCard().locator('.settings-card__summary').innerText()) &&
    /4 ignored/.test(await autoTagCard().locator('.settings-card__summary').innerText()),
  await autoTagCard().locator('.settings-card__summary').innerText(),
);
await closeSettings();
const governancePath = await writeSectionedDeck(
  'governance-deck',
  [
    { title: 'Board notes', body: ['One'] },
    { title: 'Launch notes', body: ['Two'] },
  ],
  [
    { name: 'Board Pack', slideIndexes: [0] },
    { name: 'Launch Plan', slideIndexes: [1] },
  ],
);
await importFiles(governancePath);
const offGroups = await page.locator('.group__title').allTextContents();
const offReview = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Needs review$/ }),
});
check(
  'with section auto-tagging off, meaningful sections stay suggestions-only and ignored names are dropped',
  (await cards()) === 11 &&
    !offGroups.includes('Launch Plan') &&
    !offGroups.includes('Board Pack') &&
    (await offReview.locator('.card__name').allInnerTexts()).join('|') ===
      'Board notes|Launch notes' &&
    (await page.locator('.card .card__suggestions').count()) === 0,
  `${await cards()} cards :: ${offGroups.join('|')}`,
);
await openTool('assistant');
await page.waitForSelector('#selection-assistant');
const offSuggestionSection = page.locator(
  '#selection-assistant .assistant-section--suggestions',
);
const offLaunchRow = offSuggestionSection.locator('.assistant-suggestion-slide').filter({
  has: page.locator('.assistant-suggestion-slide__title', {
    hasText: /^Launch notes$/,
  }),
});
check(
  'meaningful section stays a suggestion in Assistant while ignored section is dropped',
  (await offSuggestionSection
    .locator('.assistant-suggestion[data-tag-id="launch-plan"]')
    .count()) === 1 &&
    (await offSuggestionSection
      .locator('.assistant-suggestion[data-tag-id="board-pack"]')
      .count()) === 0 &&
    (await offLaunchRow
      .locator('.assistant-suggestion', { hasText: 'Launch Plan' })
      .count()) === 1,
  await offSuggestionSection.innerText(),
);
await toolsButton('assistant').click();
await page.waitForSelector('#selection-assistant', { state: 'detached' });
await openTagsTopics('tags');
check(
  'disabled section auto-tagging creates no section tags',
  (await page.locator('.tag-manager__row[data-tag-id="launch-plan"]').count()) === 0 &&
    (await page.locator('.tag-manager__row[data-tag-id="board-pack"]').count()) === 0,
);
await closeToolsPanel();

await fresh();
await openSettings();
await autoTagCard()
  .getByRole('textbox', { name: 'Ignored section names' })
  .fill('Untitled, Untitled Section, Default Section, Board Pack');
await page.waitForTimeout(120);
await closeSettings();
await importFiles(governancePath);
const onGroups = await page.locator('.group__title').allTextContents();
check(
  'custom ignored section names are dropped while other sections still auto-tag',
  (await cards()) === 11 &&
    onGroups.includes('Launch Plan') &&
    !onGroups.includes('Board Pack') &&
    (await cardWithTitle('Launch notes')
      .locator('.card__tag', { hasText: 'Launch Plan' })
      .getAttribute('data-tag-source')) === 'auto' &&
    (await page.locator('.card .card__suggestions').count()) === 0,
  `${await cards()} cards :: ${onGroups.join('|')}`,
);
await openTool('assistant');
await page.waitForSelector('#selection-assistant');
check(
  'custom ignored section names are not offered as Assistant suggestions',
  (await page
    .locator(
      '#selection-assistant .assistant-section--suggestions .assistant-suggestion[data-tag-id="board-pack"]',
    )
    .count()) === 0,
  await page.locator('#selection-assistant .assistant-section--suggestions').innerText(),
);
await toolsButton('assistant').click();
await page.waitForSelector('#selection-assistant', { state: 'detached' });
await openTagsTopics('tags');
check(
  'custom ignored section names do not enter the tag vocabulary',
  (await page.locator('.tag-manager__row[data-tag-id="launch-plan"]').count()) === 1 &&
    (await page.locator('.tag-manager__row[data-tag-id="board-pack"]').count()) === 0,
  String(await page.locator('.tag-manager__row').count()),
);
await closeToolsPanel();

// ---------- delete, trash, restore and changelog ----------
await fresh();
await cardWithTitle('Risks').getByRole('button', { name: 'Delete Risks' }).click();
await page.waitForTimeout(250);
check(
  'deleting a slide moves it to trash with a toast and header count',
  (await cards()) === 8 &&
    /Moved slide “Risks” to Trash/.test(await page.locator('.toast__text').innerText()) &&
    (await page.locator('.header__history-count').innerText()) === '1',
  await page.locator('.toast__text').innerText(),
);
await page.locator('.toast__close').click();
await page.locator('.header__history').click();
await page.waitForSelector('#history-title');
check(
  'history drawer shows the deleted slide in trash',
  (await page.locator('#history-title').innerText()) === 'History' &&
    (await page.locator('.history-item[data-trash-kind="slide"]').count()) === 1 &&
    /Risks/.test(await page.locator('.history-item').innerText()) &&
    /Slide #7/.test(await page.locator('.history-item').innerText()),
  await page.locator('.history-item').innerText(),
);
await page.locator('.history-item .history-item__restore').click();
await page.waitForTimeout(250);
check(
  'restoring from trash brings the slide back and clears trash',
  (await cards()) === 9 &&
    (await cardWithTitle('Risks').count()) === 1 &&
    (await page.locator('.history-empty').isVisible()) &&
    /Restored slide/.test(await page.locator('.toast__text').innerText()),
  await page.locator('.toast__text').innerText(),
);
await page.getByRole('tab', { name: /Changelog/ }).click();
check(
  'changelog records delete and restore actions',
  /Deleted slide “Risks”/.test(await page.locator('.history-activity').innerText()) &&
    /Restored slide “Risks”/.test(await page.locator('.history-activity').innerText()),
  await page.locator('.history-activity').innerText(),
);
check(
  'revert undoes the latest changelog action and enables forward',
  (await page.locator('.history-revert').isDisabled()) === false &&
    (await page.locator('.history-forward').isDisabled()) === true,
);
await page.locator('.history-revert').click();
await page.waitForTimeout(250);
check(
  'reverting the restore moves the slide back to trash',
  (await cards()) === 8 &&
    /Reverted: Restored slide “Risks”/.test(await page.locator('.toast__text').innerText()) &&
    (await page.locator('.history-activity__item[data-history-state="undone"]').count()) === 1 &&
    (await page.locator('.history-forward').isDisabled()) === false,
  await page.locator('.toast__text').innerText(),
);
await page.locator('.toast__close').click();
await page.locator('.history-forward').click();
await page.waitForTimeout(250);
check(
  'forward reapplies the reverted restore',
  (await cards()) === 9 &&
    /Forwarded: Restored slide “Risks”/.test(await page.locator('.toast__text').innerText()) &&
    (await page.locator('.history-activity__item[data-history-state="undone"]').count()) === 0 &&
    (await page.locator('.history-forward').isDisabled()) === true,
  await page.locator('.toast__text').innerText(),
);
await page.locator('.toast__close').click();
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });

await fresh({ versionAll: true });
const deleteVersionCard = cardWithTitle('Current state');
await deleteVersionCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
await page.locator('.slide-lightbox__version-chip').first().click();
await page.waitForTimeout(80);
await page.locator('.slide-lightbox__delete').click();
await page.waitForTimeout(250);
check(
  'deleting a single version moves it to trash and leaves the current version',
  /Moved v1 of “Current state” to Trash/.test(await page.locator('.toast__text').innerText()) &&
    (await page.locator('.slide-lightbox__version-chip').count()) === 0 &&
    /· v2 ·/.test(await page.locator('.slide-lightbox__meta').innerText()) &&
    (await deleteVersionCard.locator('.card__version').innerText()) === 'v2' &&
    (await page.locator('.header__history-count').innerText()) === '1',
  await page.locator('.toast__text').innerText(),
);
await page.locator('.toast__close').click();
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });
await page.locator('.header__history').click();
await page.waitForSelector('#history-title');
check(
  'trash shows the deleted version with source context',
  (await page.locator('.history-item[data-trash-kind="version"]').count()) === 1 &&
    /v1 of slide #5/.test(await page.locator('.history-item').innerText()) &&
    /Current state/.test(await page.locator('.history-item').innerText()),
  await page.locator('.history-item').innerText(),
);
await page.locator('.history-item .history-item__restore').click();
await page.waitForTimeout(250);
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });
await deleteVersionCard.locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
check(
  'restoring a version returns it to the slide history',
  (await page.locator('.slide-lightbox__version-chip').allInnerTexts()).join('|') ===
    'v1|v2',
  (await page.locator('.slide-lightbox__version-chip').allInnerTexts()).join('|'),
);
await page.keyboard.press('Escape');
await page.waitForSelector('.slide-lightbox', { state: 'detached' });

await fresh();
await cardWithTitle('Risks').locator('.card__frame').click();
await page.waitForSelector('.slide-lightbox');
await page.locator('.slide-lightbox__delete').click();
await page.waitForTimeout(250);
check(
  'deleting the only version trashes the whole slide',
  (await cards()) === 8 &&
    /Moved slide “Risks” to Trash/.test(await page.locator('.toast__text').innerText()),
  await page.locator('.toast__text').innerText(),
);
await page.locator('.toast__close').click();
await page.locator('.header__history').click();
await page.waitForSelector('#history-title');
await page.locator('.history-section__empty').click();
check(
  'empty trash asks for confirmation inline',
  (await page.locator('.history-confirm').isVisible()) &&
    /Permanently delete 1 item/.test(await page.locator('.history-confirm').innerText()),
);
await page.locator('.history-confirm__danger').click();
await page.waitForTimeout(200);
check(
  'empty trash removes payloads and records the changelog event',
  (await page.locator('.history-empty').isVisible()) &&
    (await page.locator('.header__history-count').count()) === 0,
);
await page.getByRole('tab', { name: /Changelog/ }).click();
check(
  'changelog records emptying the trash',
  /Emptied trash \(1 item permanently deleted\)/.test(
    await page.locator('.history-activity').innerText(),
  ),
  await page.locator('.history-activity').innerText(),
);
check(
  'empty trash locks revert permanently and shows the boundary',
  (await page.locator('.history-revert').isDisabled()) &&
    (await page.locator('.history-forward').isDisabled()) &&
    (await page.locator('.history-boundary').isVisible()) &&
    (await page.locator(
      '.history-activity__item[data-activity-kind="empty-trash"] .history-activity__badge--permanent',
    ).count()) === 1,
  await page.locator('.history-section').innerText(),
);
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });

// ---------- manage tags: aggregated suggestions and Needs review auto-tag ----------
await fresh({ review: true });
await openTagsTopics('tags');
await page.getByRole('tab', { name: /Suggestions/ }).click();
check(
  'tags manager suggestion inbox aggregates stored suggestions',
  (await page.locator('.tag-manager__suggestion').count()) === 2 &&
    (await page.locator('.tag-manager__suggestion[data-tag-id="appendix"]').count()) === 1 &&
    (await page.locator('.tag-manager__suggestion[data-tag-id="metrics"]').count()) === 1 &&
    /1 slide/.test(
      await page.locator('.tag-manager__suggestion[data-tag-id="appendix"]').innerText(),
    ),
  String(await page.locator('.tag-manager__suggestion').count()),
);
const appendixSuggestion = page.locator(
  '.tag-manager__suggestion[data-tag-id="appendix"]',
);
const appendixTooltip = (await appendixSuggestion.getAttribute('title')) ?? '';
check(
  'suggestion row shows signal/score tooltip and a Create action for a new label',
  /Suggested from divider/.test(appendixTooltip) &&
    /40%/.test(appendixTooltip) &&
    (await appendixSuggestion
      .getByRole('button', { name: 'Accept suggestion Appendix' })
      .innerText()) === 'Create',
  appendixTooltip,
);
await appendixSuggestion
  .getByRole('button', { name: 'Accept suggestion Appendix' })
  .click();
await page.waitForTimeout(150);
await page.getByRole('tab', { name: /^Tags/ }).click();
check(
  'accepting a proposed group suggestion creates the tag and applies it to the group',
  (await page.locator('.tag-manager__suggestion[data-tag-id="appendix"]').count()) === 0 &&
    (await page.getByRole('textbox', { name: 'Rename tag Appendix' }).count()) === 1 &&
    (await page
      .locator('.tag-manager__row[data-tag-id="appendix"] .tag-manager__count')
      .innerText()) === '1 slide',
);
await page.getByRole('tab', { name: /Suggestions/ }).click();
await page
  .locator('.tag-manager__suggestion[data-tag-id="metrics"]')
  .getByRole('button', { name: 'Dismiss suggestion Metrics' })
  .click();
await page.waitForTimeout(150);
check(
  'dismissing a group suggestion clears it and shows the subtle empty state',
  (await page.locator('.tag-manager__suggestion').count()) === 0 &&
    (await page.locator('.tag-manager__suggestions-empty').isVisible()),
);
await closeToolsPanel();
const acceptedAppendixCard = cardWithTitle('Review queue');
const acceptedAppendixChip = acceptedAppendixCard.locator('.card__tag', {
  hasText: 'Appendix',
});
check(
  'accepted group suggestion moves the slide under the new tag with auto provenance',
  (await acceptedAppendixChip.count()) === 1 &&
    (await acceptedAppendixChip.getAttribute('data-tag-source')) === 'auto' &&
    /Auto-tagged from divider/.test((await acceptedAppendixChip.getAttribute('title')) ?? ''),
  (await acceptedAppendixChip.getAttribute('title')) ?? '',
);

await fresh({ untagged: true });
const untaggedReview = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Needs review$/ }),
});
check(
  'untagged fixture starts in Needs review',
  (await cards()) === 12 && (await untaggedReview.locator('.card').count()) === 3,
  `${await cards()} cards, ${await untaggedReview.locator('.card').count()} review`,
);
await openTagsTopics('tags');
await page.getByRole('tab', { name: /Suggestions/ }).click();
const suggestTagsButton = page.getByRole('button', {
  name: 'Suggest tags for slides needing review',
});
check(
  'suggest tags action is offered when slides need review',
  (await suggestTagsButton.isEnabled()) &&
    /3 in Needs review/.test(await page.locator('.tag-manager__auto-count').innerText()),
  await page.locator('.tag-manager__auto-count').innerText(),
);
await suggestTagsButton.click();
await page.waitForTimeout(250);
const suggestToast = await page.locator('.toast__text').innerText();
check(
  'suggest tags action suggests a repeated phrase without creating a tag',
  /suggested tags for 3 slides/.test(suggestToast) &&
    (await page.getByRole('textbox', { name: 'Rename tag Field Readiness' }).count()) === 0 &&
    (await page.locator('.tag-manager__suggestion[data-tag-id="field-readiness"]').count()) === 1 &&
    /3 slides/.test(
      await page.locator('.tag-manager__suggestion[data-tag-id="field-readiness"]').innerText(),
    ),
  suggestToast,
);
check(
  'tag suggestion action notice offers Undo',
  (await page.locator('.toast__action').count()) === 1,
);
await page.locator('.toast__action').click();
await page.waitForTimeout(250);
check(
  'Undo clears the generated suggestion',
  (await page.locator('.tag-manager__suggestion[data-tag-id="field-readiness"]').count()) === 0,
);
await closeToolsPanel();
const restoredReview = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Needs review$/ }),
});
check(
  'suggest-only pass leaves slides in Needs review',
  (await restoredReview.locator('.card').count()) === 3 &&
    (await page.locator('.group__title', { hasText: /^Field Readiness$/ }).count()) === 0,
  `${await restoredReview.locator('.card').count()} in Needs review`,
);

// ---------- Needs review inbox and Assistant suggestion review ----------
await fresh({ review: true });
check(
  'Needs review is the leading group',
  (await page.locator('.group__title').first().textContent()) === 'Needs review',
  await page.locator('.group__title').first().textContent(),
);
const reviewGroup = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Needs review$/ }),
});
const reviewCard = cardWithTitle('Review queue');
check(
  'Needs review card stays clean with applied-tag slot and tag popover only',
  (await reviewGroup.locator('.card').count()) === 1 &&
    (await reviewGroup.locator('.card__tag').count()) === 0 &&
    (await page.locator('.card .card__suggestions').count()) === 0 &&
    (await page.locator('.card .suggestion').count()) === 0 &&
    (await page
      .locator('.card button[aria-label="Accept suggestion Metrics"]')
      .count()) === 0 &&
    (await reviewGroup.locator('.group__head .tag-picker__trigger-count').innerText()) ===
      '2',
);
check(
  'Needs review card accessibility label names the review state',
  /needs review/.test(await reviewCard.locator('.sr-only').innerText()),
  await reviewCard.locator('.sr-only').innerText(),
);
const reviewTagOptions = await filterMenuOptionTexts('tag');
check(
  'tag filter offers Needs review',
  reviewTagOptions.includes('Needs review (1)'),
  reviewTagOptions.join('|'),
);
await openFilterMenu('tag');
await page
  .locator('.menu-select[data-filter="tag"] .menu-select__option', {
    hasText: /^Needs review \(1\)$/,
  })
  .click();
await page.waitForTimeout(120);
check(
  'Needs review filter narrows the pool to review slides',
  (await cards()) === 1 && (await cardWithTitle('Review queue').count()) === 1,
  String(await cards()),
);
await chooseFilterMenu('tag', '__needs_review__');
await reviewGroup.getByRole('button', { name: 'Select all' }).click();
check('Needs review select-all selects its slides', (await pressed()) === 1);
await reviewGroup.getByRole('button', { name: 'Clear' }).click();
check('Needs review clear deselects its slides', (await pressed()) === 0);

await reviewCard.getByRole('button', { name: 'Edit tags for Review queue' }).click();
const reviewPopover = reviewCard.locator('.tag-picker__popover');
await reviewPopover.waitFor();
check(
  'tag popover keeps accept and dismiss suggestion actions with applied tags',
  (await reviewPopover.getByRole('button', { name: 'Accept suggestion Metrics' }).count()) === 1 &&
    (await reviewPopover.getByRole('button', { name: 'Dismiss suggestion Metrics' }).count()) === 1 &&
    (await reviewPopover.getByRole('button', { name: 'Accept suggestion Appendix' }).count()) === 1 &&
    (await reviewPopover.getByRole('button', { name: 'Dismiss suggestion Appendix' }).count()) === 1,
);
await page.keyboard.press('Escape');
await page.waitForSelector('.tag-picker__popover', { state: 'detached' });

await openTool('assistant');
await page.waitForSelector('#selection-assistant');
const suggestionSection = page.locator(
  '#selection-assistant .assistant-section--suggestions',
);
const suggestionSlide = suggestionSection.locator('.assistant-suggestion-slide').filter({
  has: page.locator('.assistant-suggestion-slide__title', { hasText: /^Review queue$/ }),
});
check(
  'Assistant review suggestions show pending chips with visible signal reasons without selection',
  (await suggestionSection.count()) === 1 &&
    (await suggestionSection.locator('.assistant-suggestion-slide').count()) === 1 &&
    (await suggestionSlide.locator('.assistant-suggestion-slide__title').innerText()) ===
      'Review queue' &&
    (await suggestionSlide.locator('.assistant-suggestion-slide__badge').innerText())
      .toLowerCase() === 'needs review' &&
    (await suggestionSlide.locator('.assistant-suggestion').count()) === 2 &&
    (await suggestionSlide
      .locator('.assistant-suggestion__reason')
      .allTextContents()).every((text) => /^Suggested from /.test(text)) &&
    (await suggestionSlide
      .locator('.assistant-suggestion', { hasText: 'Metrics' })
      .locator('.assistant-suggestion__reason')
      .innerText()) === 'Suggested from vocabulary' &&
    /Create tag & apply/.test(
      await suggestionSlide
        .locator('.assistant-suggestion', { hasText: 'Appendix' })
        .locator('.assistant-suggestion__accept')
        .innerText(),
    ) &&
    (await suggestionSlide
      .locator('.assistant-suggestion', { hasText: 'Metrics' })
      .getByRole('button', { name: 'Dismiss suggestion Metrics' })
      .count()) === 1,
  await suggestionSection.innerText(),
);
await suggestionSlide
  .locator('.assistant-suggestion', { hasText: 'Metrics' })
  .getByRole('button', { name: 'Dismiss suggestion Metrics' })
  .click();
await page.waitForTimeout(150);
check(
  'dismissing an Assistant suggestion removes its chip immediately and keeps the slide in Needs review',
  (await suggestionSlide
    .locator('.assistant-suggestion', { hasText: 'Metrics' })
    .count()) === 0 &&
    (await suggestionSlide
      .locator('.assistant-suggestion', { hasText: 'Appendix' })
      .count()) === 1 &&
    (await reviewGroup.locator('.card').count()) === 1 &&
    (await page.locator('.card .card__suggestions').count()) === 0,
);
await toolsButton('assistant').click();
await page.waitForSelector('#selection-assistant', { state: 'detached' });
await openTool('assistant');
await page.waitForSelector('#selection-assistant');
check(
  'dismissed suggestion stays dismissed after closing and reopening Assistant',
  (await suggestionSlide
    .locator('.assistant-suggestion', { hasText: 'Metrics' })
    .count()) === 0 &&
    (await suggestionSlide
      .locator('.assistant-suggestion', { hasText: 'Appendix' })
      .count()) === 1,
);
await suggestionSlide
  .getByRole('button', { name: 'Accept suggestion Appendix' })
  .click();
await page.waitForTimeout(180);
const appendixGroup = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Appendix$/ }),
});
const appendixChip = reviewCard.locator('.card__tag', { hasText: 'Appendix' });
check(
  'accepting an Assistant proposed-label suggestion creates the tag, applies it and clears the review row',
  (await appendixGroup.count()) === 1 &&
    (await appendixChip.count()) === 1 &&
    (await appendixChip.getAttribute('data-tag-source')) === 'auto' &&
    (await reviewGroup.count()) === 0 &&
    (await suggestionSection.locator('.assistant-suggestion-slide').count()) === 0 &&
    (await suggestionSection.locator('.assistant-section__empty').isVisible()) &&
    (await suggestionSection
      .locator('.assistant-section__count')
      .innerText()) === '0',
);
const appendixTitle = await appendixChip.getAttribute('title');
check(
  'auto tag chip exposes its signal reason',
  /Auto-tagged from divider/.test(appendixTitle ?? ''),
  appendixTitle ?? '',
);
await reviewCard.getByRole('button', { name: 'Remove tag Appendix' }).click();
await page.waitForTimeout(150);
check(
  'removing an auto tag returns the slide to Needs review without re-suggesting or a fake chip',
  (await page.locator('.group__title').first().textContent()) === 'Needs review' &&
    (await reviewCard.locator('.tag-picker__trigger-count').count()) === 0 &&
    (await reviewCard.locator('.card__tag').count()) === 0 &&
    (await page.locator('.card .card__suggestions').count()) === 0 &&
    (await suggestionSection.locator('.assistant-suggestion-slide').count()) === 0 &&
    (await suggestionSection.locator('.assistant-section__empty').isVisible()),
);
await toolsButton('assistant').click();
await page.waitForSelector('#selection-assistant', { state: 'detached' });

// ---------- selection assistant, warnings and coverage ----------
await fresh();
await openTool('assistant');
await page.waitForSelector('#selection-assistant');
check(
  'assistant shows compact guidance when opened with no selection',
  /Select one or more slides/.test(await page.locator('#selection-assistant').innerText()) &&
    (await page.locator('#selection-assistant .assistant-warning').count()) === 0,
  await page.locator('#selection-assistant').innerText(),
);
await toolsButton('assistant').click();
check(
  'clicking the active toolbar tool closes the tools panel',
  (await page.locator('#tools-panel').count()) === 0,
);

await fresh({ duplicates: true });
await cardWithTitle('Context').locator('.card__meta').click();
await openTool('assistant');
const assistantPanel = page.locator('#selection-assistant');
const assistantCandidates = assistantPanel.locator('.assistant-candidate');
const firstCandidateText = await assistantCandidates.first().innerText();
check(
  'selection assistant appears on selection with more-like-this candidates and reasons',
  (await assistantPanel.count()) === 1 &&
    (await assistantCandidates.count()) > 0 &&
    /% match/.test(firstCandidateText) &&
    /Shares tag Planning/.test(firstCandidateText),
  firstCandidateText,
);
const candidateTitle = (
  await assistantCandidates.first().locator('.assistant-candidate__title').innerText()
).trim();
await assistantCandidates.first().locator('.assistant-candidate__add').click();
await page.waitForTimeout(180);
check(
  'adding a more-like-this candidate grows selection without losing the existing slide',
  (await pressed()) === 2 &&
    (await cardWithTitle('Context').getAttribute('data-selected')) === 'true' &&
    (await cardWithTitle(candidateTitle).getAttribute('data-selected')) === 'true',
  `${await pressed()} selected, candidate ${candidateTitle}`,
);
const duplicateWarning = assistantPanel.locator('.assistant-warning[data-kind="duplicate"]');
check(
  'assistant flags selected duplicate variants as a non-blocking warning',
  (await duplicateWarning.count()) === 1 &&
    /Similar variants selected/.test(await duplicateWarning.innerText()) &&
    /Keep one similar variant/.test(await duplicateWarning.innerText()),
  await duplicateWarning.innerText(),
);
check(
  'assistant toolbar warns even when the panel is closed',
  await (async () => {
    await toolsButton('assistant').click();
    const closed = (await page.locator('#tools-panel').count()) === 0;
    const badge = toolsButton('assistant').locator('.tool-btn__count--warn');
    const ok = closed && (await badge.count()) === 1 && (await badge.innerText()) === '1';
    await toolsButton('assistant').click();
    await page.waitForSelector('#selection-assistant');
    return ok;
  })(),
);

await fresh();
await cardWithTitle('Project Plan').locator('.card__meta').click();
await cardWithTitle('Agenda').locator('.card__meta').click();
await openTool('assistant');
const boilerplateWarning = page.locator(
  '#selection-assistant .assistant-warning[data-kind="boilerplate"]',
);
check(
  'assistant flags boilerplate role slides with a resolve action',
  (await boilerplateWarning.count()) === 1 &&
    /Boilerplate slides selected/.test(await boilerplateWarning.innerText()) &&
    (await boilerplateWarning.getByRole('button', { name: 'Deselect boilerplate' }).count()) === 1,
  await boilerplateWarning.innerText(),
);

await fresh({ mixedSizes: true });
await cardWithTitle('Current state').locator('.card__meta').click();
await cardWithTitle('Risks').locator('.card__meta').click();
await openTool('assistant');
const mixedWarning = page.locator(
  '#selection-assistant .assistant-warning[data-kind="mixed-page-sizes"]',
);
const selectionAssistantText = await page.locator('#selection-assistant').innerText();
check(
  'assistant flags mixed page sizes derived from preview geometry',
  (await mixedWarning.count()) === 1 && /mix page sizes/.test(await mixedWarning.innerText()),
  await mixedWarning.innerText(),
);
const deliveryHint = page
  .locator('#selection-assistant .assistant-hint')
  .filter({ hasText: 'no Delivery slide' });
check(
  'assistant shows actionable missing-tag coverage hint with sample slide',
  (await deliveryHint.count()) === 1 &&
    /Selection has Metrics and Risk; no Delivery slide — 1 available\./.test(
      selectionAssistantText,
    ) &&
    (await deliveryHint.getByRole('button', { name: /Add sample Next steps to selection/ }).count()) === 1,
  selectionAssistantText,
);
await openExport();
check(
  'export drawer surfaces warnings and hints without blocking export and closes the tools panel',
  (await page.locator('.export__row[data-composition="selection"]').count()) === 1 &&
    (await page.locator('.export-warning[data-kind="mixed-page-sizes"]').count()) === 1 &&
    (await page.locator('.export-hint').count()) > 0 &&
    (await page.locator('#tools-panel').count()) === 0 &&
    !(await page.locator('.btn--primary.btn--block').isDisabled()),
  `${await page.locator('.export-warning').count()} warnings, ${await page.locator('.export-hint').count()} hints`,
);
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });
await openTool('assistant');
await page
  .locator('#selection-assistant .assistant-hint')
  .filter({ hasText: 'no Delivery slide' })
  .getByRole('button', { name: /Add sample Next steps to selection/ })
  .click();
await page.waitForTimeout(180);
check(
  'coverage hint sample action adds the slide without clearing selection',
  (await pressed()) === 3 &&
    (await cardWithTitle('Next steps').getAttribute('data-selected')) === 'true',
  `${await pressed()} selected`,
);

// ---------- unified selection order and export ----------
await fresh();
const selectionBaseOrder = await page.evaluate(() =>
  [...document.querySelectorAll('.card')].map((c) => c.dataset.slideNumber),
);
const gridTopBefore = await page.locator('.card').first().evaluate(
  (element) => element.getBoundingClientRect().top + window.scrollY,
);
await cardWithTitle('Risks').locator('.card__meta').click();
await cardWithTitle('Current state').locator('.card__meta').click();
await cardWithTitle('Next steps').locator('.card__meta').click();
const gridTopAfter = await page.locator('.card').first().evaluate(
  (element) => element.getBoundingClientRect().top + window.scrollY,
);
check(
  'selecting slides builds one ordered composition without pushing the grid',
  (await pressed()) === 3 &&
    (await page.locator('.card__shortlist-add').count()) === 0 &&
    (await page.locator('#shortlist-bar').count()) === 0 &&
    gridTopAfter === gridTopBefore &&
    JSON.stringify(
      await page.evaluate(() =>
        [...document.querySelectorAll('.card')].map((c) => c.dataset.slideNumber),
      ),
    ) === JSON.stringify(selectionBaseOrder),
  `top ${gridTopBefore} -> ${gridTopAfter}`,
);
const orderTool = toolsButton('shortlist');
check(
  'order tool badge reports the selection count',
  (await page.locator('.header__export-count').innerText()) === '3',
  await orderTool.innerText(),
);
await orderTool.click();
await page.waitForSelector('#selection-order');
check(
  'order tool opens the selection order panel',
  (await page.locator('.shortlist-item').count()) === 3 &&
    (await page.locator('.shortlist-item__title').allInnerTexts()).join('|') ===
      'Risks|Current state|Next steps' &&
    (await page.locator('.shortlist-item__order').allInnerTexts()).join('|') === '1|2|3',
  (await page.locator('.shortlist-item__title').allInnerTexts()).join('|'),
);
await page.locator('#selection-order').getByRole('button', { name: 'Move Current state up' }).click();
await page.waitForTimeout(120);
check(
  'keyboard reorder changes selection order without changing pool numbers',
  (await page.locator('.shortlist-item__title').allInnerTexts()).join('|') ===
    'Current state|Risks|Next steps' &&
    (await page.locator('.shortlist-item__order').allInnerTexts()).join('|') === '1|2|3' &&
    (await pressed()) === 3 &&
    JSON.stringify(
      await page.evaluate(() =>
        [...document.querySelectorAll('.card')].map((c) => c.dataset.slideNumber),
      ),
    ) === JSON.stringify(selectionBaseOrder),
);
await page.locator('#selection-order').getByRole('button', { name: 'Move Current state down' }).click();
await page.waitForTimeout(120);
check(
  'keyboard move down reorders the selection',
  (await page.locator('.shortlist-item__title').allInnerTexts()).join('|') ===
    'Risks|Current state|Next steps',
  (await page.locator('.shortlist-item__title').allInnerTexts()).join('|'),
);
const shortlistItemWithTitle = (title) =>
  page.locator('.shortlist-item').filter({
    has: page.locator('.shortlist-item__title', { hasText: new RegExp(`^${title}$`) }),
  });
await shortlistItemWithTitle('Risks').dragTo(shortlistItemWithTitle('Current state'));
await page.waitForTimeout(150);
check(
  'drag reorder moves the selected slide onto the drop target',
  (await page.locator('.shortlist-item__title').allInnerTexts()).join('|') ===
    'Current state|Risks|Next steps',
  (await page.locator('.shortlist-item__title').allInnerTexts()).join('|'),
);
await page.locator('#selection-order').getByRole('button', { name: 'Export slides' }).click();
await page.waitForSelector('.drawer');
if ((await page.locator('#tools-panel').count()) > 0) {
  await page.waitForSelector('#tools-panel', { state: 'detached' });
}
check(
  'export drawer uses the same ordered selection and closes the tools panel',
  (await page.locator('.export__row[data-composition="selection"]').count()) === 1 &&
    (await page.locator('#tools-panel').count()) === 0 &&
    /3 slides selected/.test(
      await page.locator('.export__row[data-composition="selection"]').innerText(),
    ) &&
    /Composition order/.test(
      await page.locator('.export__row[data-composition="selection"]').innerText(),
    ),
  await page.locator('.export__row[data-composition="selection"]').innerText(),
);
const selectionDlP = page.waitForEvent('download');
await page.locator('.btn--primary.btn--block').click();
const selectionDl = await selectionDlP;
const selectionOut = path.join(OUT, 'selection-order.pptx');
await selectionDl.saveAs(selectionOut);
const selectionZip = await JSZip.loadAsync(fs.readFileSync(selectionOut));
const selectionSlide1 = await selectionZip.file('ppt/slides/slide1.xml').async('string');
const selectionSlide2 = await selectionZip.file('ppt/slides/slide2.xml').async('string');
const selectionSlide3 = await selectionZip.file('ppt/slides/slide3.xml').async('string');
const metricsSource = await JSZip.loadAsync(
  fs.readFileSync(path.join(TMP, 'metrics-v1.pptx')),
);
const riskSource = await JSZip.loadAsync(fs.readFileSync(path.join(TMP, 'risk-v1.pptx')));
const deliverySource = await JSZip.loadAsync(
  fs.readFileSync(path.join(TMP, 'delivery-v1.pptx')),
);
check(
  'selection export writes slides in the reordered selection order',
  selectionSlide1 === (await metricsSource.file('ppt/slides/slide1.xml').async('string')) &&
    selectionSlide2 === (await riskSource.file('ppt/slides/slide1.xml').async('string')) &&
    selectionSlide3 === (await deliverySource.file('ppt/slides/slide1.xml').async('string')),
);
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });
await orderTool.click();
await page.waitForSelector('#selection-order');
await page.locator('#selection-order').getByRole('button', { name: 'Clear selection' }).click();
await page.waitForTimeout(120);
check(
  'clearing the selection leaves the library and pool order unchanged',
  (await page.locator('#selection-order').count()) === 0 &&
    (await page.locator('.header__export-count').innerText()) === '0' &&
    (await pressed()) === 0 &&
    (await cards()) === 9 &&
    JSON.stringify(
      await page.evaluate(() =>
        [...document.querySelectorAll('.card')].map((c) => c.dataset.slideNumber),
      ),
    ) === JSON.stringify(selectionBaseOrder),
  `${await pressed()} selected, ${await cards()} cards`,
);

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
await page.locator('.menu-select[data-filter="tag"] .menu-select__trigger').click();
await page.waitForSelector('.menu-select__menu');
const overflowFilters = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('no horizontal overflow with filter menu open at 420px', overflowFilters <= 1, String(overflowFilters));
await page.keyboard.press('Escape');
await openTool('assistant');
const overflowTools = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check(
  'tools panel is accessible without horizontal overflow at 420px',
  (await page.locator('#tools-panel').isVisible()) &&
    (await page.locator('#selection-assistant').isVisible()) &&
    (await page.locator('.tools-tab').count()) === 3 &&
    (await page.locator('.tools-tab[data-tool-tab="topics"]').count()) === 1 &&
    overflowTools <= 1,
  String(overflowTools),
);
await page.locator('.tools-tab[data-tool-tab="topics"]').click();
await page.waitForSelector('#topics-panel');
await openTaxonomyTab('topics');
const overflowTopics = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
check(
  'narrow Tags & Topics panel shows topics without horizontal overflow',
  (await page.locator('#topics-panel').isVisible()) &&
    (await page.locator('#topics-panel .topic-chip').count()) >= 4 &&
    overflowTopics <= 1,
  String(overflowTopics),
);
await openTaxonomyTab('tags');
const overflowTags = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
check(
  'narrow Tags tab fits without horizontal overflow',
  (await page.locator('#topics-panel .tag-manager__row').count()) === 4 &&
    overflowTags <= 1,
  String(overflowTags),
);
await page.locator('.tools-panel__close').click();
check('tools panel close button closes the panel', (await page.locator('#tools-panel').count()) === 0);

// ---------- workspace bundle ----------
await fresh();
await openTagsTopics('tags');
const planningAliasInput = page.getByRole('textbox', { name: 'Aliases for Planning' });
await planningAliasInput.fill('roadmap');
await planningAliasInput.press('Enter');
await page.waitForTimeout(150);
await closeToolsPanel();
const sessionAria = await page
  .getByRole('button', { name: /^Workspace/ })
  .getAttribute('aria-label');
check(
  'session-only status is shown on the Workspace button',
  /Session only/.test(sessionAria ?? ''),
  sessionAria ?? '',
);
await page.getByRole('button', { name: /^Workspace/ }).click();
await page.waitForSelector('#workspace-title');
const workspacePanel = page.locator('.workspace-panel');
const workspacePanelText = await workspacePanel.innerText();
const bundleSection = page.locator('section[aria-labelledby="workspace-bundle-title"]');
check(
  'workspace panel presents sync folder and workspace bundle without auto-backup',
  (await page.locator('#sync-folder-title').count()) === 1 &&
    /Sync folder/.test(workspacePanelText) &&
    /Workspace bundle/.test(workspacePanelText) &&
    (await bundleSection.getByRole('button', { name: /Download workspace/ }).count()) === 1 &&
    (await bundleSection.getByRole('button', { name: 'Import workspace…', exact: true }).count()) === 1 &&
    !/Auto-backup/i.test(workspacePanelText) &&
    (await page.getByRole('button', { name: /Choose backup file|Change file|Turn off/i }).count()) === 0,
  workspacePanelText,
);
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
  /^Workspace/.test(restoredFocus),
  restoredFocus,
);
await openTagsTopics('tags');
const importedAlias = await page
  .getByRole('textbox', { name: 'Aliases for Planning' })
  .inputValue();
check('workspace import preserves tag aliases', importedAlias === 'roadmap', importedAlias);
await closeToolsPanel();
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
await page.getByRole('button', { name: /^Workspace/ }).click();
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

// ---------- large library: windowed card offloading ----------
await fresh({ large: true });
const LARGE_TOTAL = 240;
const LARGE_PLANNING = 235;
const initialLargeCards = await cards();
check(
  'large library mounts only a bounded window of cards',
  initialLargeCards > 0 &&
    initialLargeCards < 100 &&
    initialLargeCards < LARGE_TOTAL,
  `${initialLargeCards} of ${LARGE_TOTAL}`,
);
check(
  'virtual status announces the mounted range with aria-live',
  (await page.locator('.library-paging__status').getAttribute('aria-live')) === 'polite' &&
    /Showing 1–\d+ of 240 slides/.test(
      await page.locator('.library-paging__status').innerText(),
    ),
  await page.locator('.library-paging__status').innerText(),
);
const largePlanning = page.locator('.group').filter({
  has: page.locator('.group__title', { hasText: /^Planning$/ }),
});
check(
  'group header count includes cards beyond the mounted window',
  (await largePlanning.locator('.group__count').innerText()).trim() === '235',
  await largePlanning.locator('.group__count').innerText(),
);
await largePlanning.getByRole('button', { name: 'Select all' }).click();
check(
  'group select-all covers offscreen cards while DOM stays bounded',
  (await page
    .locator('.scope-switch__btn[data-scope="selected"] .scope-switch__count')
    .innerText()) === '235' && (await cards()) < 100,
  `${await page.locator('.scope-switch__btn[data-scope="selected"] .scope-switch__count').innerText()} / ${await cards()}`,
);
await largePlanning.getByRole('button', { name: 'Clear' }).click();

const firstLargeCard = page.locator('.card').first();
await firstLargeCard.locator('.card__meta').click();
const firstLargeId = await firstLargeCard.getAttribute('data-slide-id');
await page.locator('#library-sentinel').scrollIntoViewIfNeeded();
await page.waitForFunction(
  () =>
    document
      .querySelector('.library-paging__status')
      ?.textContent?.includes('–240 of 240') ?? false,
  undefined,
  { timeout: 5000 },
);
check(
  'scrolling to the sentinel mounts the tail and offloads distant cards',
  (await cards()) < 100 &&
    (await page.locator(`.card[data-slide-id="${firstLargeId}"]`).count()) >= 1 &&
    (await page.locator('.card').last().isVisible()),
  `${await cards()} mounted at bottom`,
);
check(
  'focused card stays mounted while scrolled far away',
  (await page
    .locator(`.card[data-slide-id="${firstLargeId}"] .card__select`)
    .getAttribute('aria-pressed')) === 'true',
  String(
    await page
      .locator(`.card[data-slide-id="${firstLargeId}"] .card__select`)
      .getAttribute('aria-pressed'),
  ),
);
await page.evaluate(() => {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
});
await page.waitForFunction(
  (id) => document.querySelector(`.card[data-slide-id="${id}"]`) === null,
  firstLargeId,
  { timeout: 5000 },
);
check(
  'blurred offscreen card is unmounted from the DOM',
  (await page.locator(`.card[data-slide-id="${firstLargeId}"]`).count()) === 0,
  `${await cards()} mounted`,
);
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForFunction(
  (id) => document.querySelector(`.card[data-slide-id="${id}"]`) !== null,
  firstLargeId,
  { timeout: 5000 },
);
check(
  'scrolling back remounts the first cards with selection preserved',
  (await page
    .locator(`.card[data-slide-id="${firstLargeId}"]`)
    .getAttribute('data-selected')) === 'true',
  String(
    await page
      .locator(`.card[data-slide-id="${firstLargeId}"]`)
      .getAttribute('data-selected'),
  ),
);
await page.locator('.segmented button[aria-label="List layout"]').click();
await page.waitForTimeout(150);
check(
  'list layout stays virtualized and bounded',
  (await cards()) > 0 && (await cards()) < 100,
  String(await cards()),
);
await page.locator('.segmented button[aria-label="Grid layout"]').click();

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
await importFiles(twoPath);
await page.waitForSelector('.toast__text', { timeout: 15_000 });
await page.waitForTimeout(800);
await page.getByRole('button', { name: 'Settings', exact: true }).click();
await page.waitForSelector('#settings-title');
const persistedAutoCard = page.locator('.settings-card').filter({
  has: page.locator('#settings-autotag-title'),
});
await persistedAutoCard.getByRole('checkbox').uncheck();
await persistedAutoCard
  .getByRole('textbox', { name: 'Ignored section names' })
  .fill('Untitled, Untitled Section, Default Section, Board Pack');
await page.waitForTimeout(800);
await page.keyboard.press('Escape');
await page.waitForSelector('.drawer', { state: 'detached' });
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
check(
  'persisted slides keep source context without deck filenames',
  /Slide 1 of 2/.test(
    (await cardWithTitle('New Topic').locator('.card__context').innerText()) ?? '',
  ) &&
    !/two-slides\.pptx/.test(
      (await cardWithTitle('New Topic').locator('.card__context').innerText()) ?? '',
    ),
  (await cardWithTitle('New Topic').locator('.card__context').innerText()) ?? '',
);
await openSettings();
const persistedSectionCard = page.locator('.settings-card').filter({
  has: page.locator('#settings-autotag-title'),
});
check(
  'section auto-tag settings survive a reload',
  (await persistedSectionCard.getByRole('checkbox').isChecked()) === false &&
    /Board Pack/.test(
      await persistedSectionCard
        .getByRole('textbox', { name: 'Ignored section names' })
        .inputValue(),
    ),
  await persistedSectionCard
    .getByRole('textbox', { name: 'Ignored section names' })
    .inputValue(),
);
await closeSettings();
const persistCard = cardWithTitle('New Topic');
await persistCard.getByRole('button', { name: 'Edit details for New Topic' }).click();
await persistCard
  .locator('.details-editor__popover')
  .getByRole('combobox', { name: 'Role for New Topic' })
  .selectOption('legal');
await page.waitForTimeout(800);
await page.keyboard.press('Escape');
await page.reload({ waitUntil: 'load' });
await page.waitForSelector('.card');
check(
  'manual classification overrides survive a reload',
  (await cardWithTitle('New Topic').getAttribute('data-role')) === 'legal' &&
    (await cardWithTitle('New Topic').getAttribute('data-role-source')) === 'manual',
  `${await cardWithTitle('New Topic').getAttribute('data-role')} / ${await cardWithTitle('New Topic').getAttribute('data-role-source')}`,
);

// Tag vocabulary, aliases and slide tags persist through the same store.
await openTagsTopics('tags');
check(
  'a new library starts with an empty tag vocabulary',
  (await page.locator('.tag-manager__row').count()) === 0 &&
    (await page.locator('.tag-manager__empty').isVisible()),
  String(await page.locator('.tag-manager__row').count()),
);
await page.getByRole('textbox', { name: 'New tag name' }).fill('Board Pack');
await page.getByRole('button', { name: 'Create tag' }).click();
await page.waitForTimeout(150);
const persistedAliasInput = page.getByRole('textbox', { name: 'Aliases for Board Pack' });
await persistedAliasInput.fill('deck, pack');
await persistedAliasInput.press('Enter');
await page.waitForTimeout(150);
await closeToolsPanel();
const newTopicCard = cardWithTitle('New Topic');
await newTopicCard.getByRole('button', { name: 'Edit tags for New Topic' }).click();
await newTopicCard
  .locator('.tag-picker__popover')
  .getByRole('button', { name: 'Add Board Pack' })
  .click();
await page.waitForTimeout(800);
await page.reload({ waitUntil: 'load' });
await page.waitForSelector('.card');
check(
  'tag vocabulary and slide tags survive a reload',
  (await page.locator('.card__tag', { hasText: 'Board Pack' }).count()) === 1,
);
await openTagsTopics('tags');
const persistedAliasValue = await page
  .getByRole('textbox', { name: 'Aliases for Board Pack' })
  .inputValue();
check(
  'tag aliases survive a reload',
  /deck/.test(persistedAliasValue) && /pack/.test(persistedAliasValue),
  persistedAliasValue,
);
await closeToolsPanel();
await page.locator('.header__history').click();
await page.waitForSelector('#history-title');
await page.getByRole('tab', { name: /Changelog/ }).click();
const persistedChangelog = await page.locator('.history-activity').innerText();
check(
  'action changelog entries survive a reload',
  /Import: two-slides\.pptx/.test(persistedChangelog) &&
    /Slide details: New Topic/.test(persistedChangelog) &&
    /Auto-tag settings updated/.test(persistedChangelog) &&
    /Tag created: Board Pack/.test(persistedChangelog) &&
    /Tag aliases updated: Board Pack/.test(persistedChangelog) &&
    /Tag added: Board Pack/.test(persistedChangelog),
  persistedChangelog,
);
await page.locator('.dialog__close').click();
await page.waitForSelector('.drawer', { state: 'detached' });

// Persisted snapshots are never accumulated; preview media is downscaled.
const storedLibrarySummary = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false }), 3000);
      const open = indexedDB.open('tessera');
      open.onsuccess = () => {
        const request = open.result
          .transaction('state', 'readonly')
          .objectStore('state')
          .get('collection');
        request.onsuccess = () => {
          clearTimeout(timer);
          const libraries = request.result?.collection?.libraries ?? [];
          resolve({
            ok: true,
            snapshotCounts: libraries.map((library) => library.snapshots?.length ?? -1),
            activityCounts: libraries.map((library) => library.activity?.length ?? 0),
          });
        };
        request.onerror = () => {
          clearTimeout(timer);
          resolve({ ok: false });
        };
      };
      open.onerror = open.onblocked = () => {
        clearTimeout(timer);
        resolve({ ok: false });
      };
    }),
);
check(
  'persisted libraries keep legacy snapshots empty while activity history survives',
  storedLibrarySummary.ok &&
    storedLibrarySummary.snapshotCounts.length > 0 &&
    storedLibrarySummary.snapshotCounts.every((count) => count === 0) &&
    storedLibrarySummary.activityCounts.some((count) => count > 0),
  JSON.stringify(storedLibrarySummary),
);

const imageDeck = await writeImageDeck('photo-preview');
await importFiles(imageDeck.file);
await page.waitForTimeout(1200);
const previewSummary = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), 4000);
      const open = indexedDB.open('tessera');
      open.onsuccess = () => {
        const tx = open.result.transaction(['state', 'decks'], 'readonly');
        const collectionRequest = tx.objectStore('state').get('collection');
        const decksRequest = tx.objectStore('decks').getAll();
        tx.oncomplete = () => {
          const libraries = collectionRequest.result?.collection?.libraries ?? [];
          const shape = libraries
            .flatMap((library) => library.slides ?? [])
            .flatMap((slide) => slide.versions ?? [])
            .flatMap((version) => version.preview?.shapes ?? [])
            .find((candidate) => candidate.kind === 'image');
          if (!shape?.src) {
            clearTimeout(timer);
            resolve({ ok: false, reason: 'no image shape' });
            return;
          }
          const image = new Image();
          image.onload = () => {
            clearTimeout(timer);
            resolve({
              ok: true,
              srcPrefix: shape.src.slice(0, shape.src.indexOf(';')),
              srcLength: shape.src.length,
              width: image.naturalWidth,
              height: image.naturalHeight,
              decks: (decksRequest.result ?? []).map((deck) => deck.bytes?.byteLength ?? 0),
              snapshotCounts: libraries.map((library) => library.snapshots?.length ?? -1),
            });
          };
          image.onerror = () => {
            clearTimeout(timer);
            resolve({ ok: false, reason: 'image decode failed' });
          };
          image.src = shape.src;
        };
      };
      open.onerror = open.onblocked = () => {
        clearTimeout(timer);
        resolve({ ok: false, reason: 'indexeddb' });
      };
    }),
);
check(
  'preview images are downscaled and bounded while original deck bytes stay intact',
  previewSummary.ok &&
    /^data:image\/(webp|jpeg)$/.test(previewSummary.srcPrefix) &&
    Math.max(previewSummary.width, previewSummary.height) <= 640 &&
    previewSummary.srcLength < imageDeck.imageBytes * 2 &&
    previewSummary.srcLength < 250_000 &&
    previewSummary.decks.some((size) => size > imageDeck.imageBytes) &&
    previewSummary.snapshotCounts.every((count) => count === 0),
  JSON.stringify(previewSummary),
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

// ---------- sync folder UI and two-profile convergence ----------
{
  // Unsupported browser fallback (no File System Access API).
  const unsupportedContext = await browser.newContext({ viewport: { width: 1600, height: 980 } });
  const unsupportedPage = await unsupportedContext.newPage();
  const unsupportedErrors = [];
  unsupportedPage.on('pageerror', (e) => unsupportedErrors.push(e.message));
  await unsupportedPage.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: undefined,
      configurable: true,
    });
  });
  await unsupportedPage.goto(URL, { waitUntil: 'load' });
  await unsupportedPage.waitForSelector('.header');
  await unsupportedPage.getByRole('button', { name: /^Workspace/ }).click();
  await unsupportedPage.waitForSelector('#sync-folder-title');
  const syncSection = unsupportedPage.locator('section[aria-labelledby="sync-folder-title"]');
  check(
    'sync folder shows a clear unsupported-browser fallback',
    /desktop Chromium browser/.test(await syncSection.innerText()) &&
      (await syncSection.getByRole('button', { name: /Choose sync folder/ }).count()) === 0 &&
      (await syncSection.getByRole('button', { name: 'Sync now' }).count()) === 0 &&
      (await unsupportedPage.getByRole('button', { name: /Download workspace/ }).count()) === 1,
    await syncSection.innerText(),
  );
  check('unsupported sync page has no errors', unsupportedErrors.length === 0, unsupportedErrors.join(';'));
  await unsupportedContext.close();

  // Picker failure shows the error state with recovery.
  const errorContext = await browser.newContext({ viewport: { width: 1600, height: 980 } });
  const errorPage = await errorContext.newPage();
  await errorPage.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      throw new Error('folder unavailable');
    };
  });
  await errorPage.goto(URL, { waitUntil: 'load' });
  await errorPage.waitForSelector('.header');
  await errorPage.getByRole('button', { name: /^Workspace/ }).click();
  await errorPage.waitForSelector('#sync-folder-title');
  await errorPage.locator('section[aria-labelledby="sync-folder-title"]').getByRole('button', { name: /Choose sync folder/ }).click();
  await errorPage.waitForFunction(() =>
    /Sync error/.test(
      document.querySelector('section[aria-labelledby="sync-folder-title"]')?.textContent ?? '',
    ),
  );
  check(
    'sync folder shows an error state with reconnect, sync now and disconnect controls',
    (await errorPage.locator('section[aria-labelledby="sync-folder-title"]').getByRole('button', { name: 'Disconnect' }).count()) === 1 &&
      (await errorPage.locator('section[aria-labelledby="sync-folder-title"]').getByRole('button', { name: 'Reconnect' }).count()) === 1 &&
      (await errorPage.locator('section[aria-labelledby="sync-folder-title"]').getByRole('button', { name: 'Sync now' }).count()) === 1 &&
      /Sync error/.test(await errorPage.locator('section[aria-labelledby="sync-folder-title"]').innerText()),
    await errorPage.locator('section[aria-labelledby="sync-folder-title"]').innerText(),
  );
  await errorContext.close();

  // Two isolated profiles sharing a fake sync folder via the verify harness.
  const sharedRoot = syncRoot('sync-folder');
  const contextA = await browser.newContext({ viewport: { width: 1600, height: 980 } });
  const contextB = await browser.newContext({ viewport: { width: 1600, height: 980 } });
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  const syncErrors = [];
  for (const [label, p] of [['A', pageA], ['B', pageB]]) {
    p.on('pageerror', (e) => syncErrors.push(label + ':' + e.message));
    p.on('console', (m) => m.type() === 'error' && syncErrors.push(label + ':' + m.text()));
  }
  await installFakeSyncFolder(pageA, sharedRoot, 'Shared Sync');
  await installFakeSyncFolder(pageB, sharedRoot, 'Shared Sync');
  await pageA.goto(BASE, { waitUntil: 'load' });
  await pageB.goto(BASE, { waitUntil: 'load' });
  await pageA.waitForSelector('.header');
  await pageB.waitForSelector('.header');

  const connectSync = async (p) => {
    await p.getByRole('button', { name: /^Workspace/ }).click();
    await p.waitForSelector('#sync-folder-title');
    const section = p.locator('section[aria-labelledby="sync-folder-title"]');
    await section.getByRole('button', { name: /Choose sync folder/ }).click();
    await p.waitForFunction(() => {
      const el = document.querySelector('section[aria-labelledby="sync-folder-title"]');
      return /Connected/.test(el?.textContent ?? '');
    }, undefined, { timeout: 15_000 });
    await p.keyboard.press('Escape');
    await p.waitForSelector('.drawer', { state: 'detached' });
  };
  const disconnectSync = async (p) => {
    await p.getByRole('button', { name: /^Workspace/ }).click();
    await p.waitForSelector('#sync-folder-title');
    const section = p.locator('section[aria-labelledby="sync-folder-title"]');
    await section.getByRole('button', { name: 'Disconnect' }).click();
    await p.waitForFunction(() => {
      const el = document.querySelector('section[aria-labelledby="sync-folder-title"]');
      return /Choose sync folder/.test(el?.textContent ?? '');
    });
    await p.keyboard.press('Escape');
    await p.waitForSelector('.drawer', { state: 'detached' });
  };

  // Establish the shared empty library first so both profiles join the same
  // library id, then disconnect to simulate offline work.
  await connectSync(pageA);
  await connectSync(pageB);
  await pageA.getByRole('button', { name: /^Workspace/ }).click();
  await pageA.waitForSelector('#sync-folder-title');
  const connectedSyncText = await pageA.locator('section[aria-labelledby="sync-folder-title"]').innerText();
  check(
    'sync folder shows connected state with last sync info',
    /Connected/.test(connectedSyncText) && /Last synced at/.test(connectedSyncText),
    connectedSyncText,
  );
  const syncSectionA = pageA.locator('section[aria-labelledby="sync-folder-title"]');
  const syncNowA = syncSectionA.getByRole('button', { name: 'Sync now' });
  check(
    'sync folder offers a compact Sync now action when connected',
    (await syncNowA.count()) === 1 && (await syncNowA.isEnabled()),
  );
  const syncedTextBefore = await syncSectionA.locator('.workspace-panel__text').innerText();
  await pageA.waitForTimeout(1100);
  await syncNowA.click();
  await pageA.waitForFunction(
    (before) => {
      const section = document.querySelector('section[aria-labelledby="sync-folder-title"]');
      const text = section?.textContent ?? '';
      const status = section?.querySelector('[role="status"]')?.textContent ?? '';
      return /Connected/.test(status) && /Last synced at/.test(text) && text !== before;
    },
    syncedTextBefore,
    { timeout: 10_000 },
  );
  const syncedTextAfter = await syncSectionA.locator('.workspace-panel__text').innerText();
  check(
    'clicking Sync now runs the sync queue and updates the last synced time',
    syncedTextAfter !== syncedTextBefore &&
      /Connected/.test(await syncSectionA.locator('[role="status"]').innerText()) &&
      (await syncNowA.isEnabled()),
    `${syncedTextBefore} -> ${syncedTextAfter}`,
  );
  await pageA.keyboard.press('Escape');
  await pageA.waitForSelector('.drawer', { state: 'detached' });
  await disconnectSync(pageA);
  await disconnectSync(pageB);
  const filesAfterBase = listFilesRecursive(sharedRoot);
  check(
    'sync folder uses the strict tessera-sync layout with manifest and ops',
    filesAfterBase.some((entry) => /tessera-sync\/workspaces\/[^/]+\/manifest\.json$/.test(entry)) &&
      filesAfterBase.some((entry) => /\/ops\/[^/]+\.json$/.test(entry)),
    filesAfterBase.join(','),
  );

  // Offline edits on both sides while disconnected.
  await importFiles(twoPath, { target: pageA });
  await waitForCards(pageA, ['New Topic', 'Second Topic']);
  await importFiles(syncBPath, { target: pageB });
  await waitForCards(pageB, ['Alpha', 'Beta']);
  const tagCard = async (p, title, tagName) => {
    const card = p.locator('.card').filter({
      has: p.locator('.card__name', { hasText: new RegExp('^' + title + '$') }),
    });
    await card.getByRole('button', { name: 'Edit tags for ' + title }).click();
    const popover = card.locator('.tag-picker__popover');
    await popover.waitFor();
    await popover.getByRole('textbox', { name: 'New tag name' }).fill(tagName);
    await popover.getByRole('button', { name: 'Create and add' }).click();
    await p.keyboard.press('Escape');
    await p.waitForTimeout(120);
  };
  await tagCard(pageA, 'New Topic', 'SyncAlpha');
  await tagCard(pageB, 'Alpha', 'SyncBeta');

  // Reconnect: pending offline edits are emitted as new layers, remote layers
  // fold into both live UIs without reload.
  await connectSync(pageA);
  await connectSync(pageB);
  await waitForCards(pageA, ['New Topic', 'Second Topic', 'Alpha', 'Beta']);
  await waitForCards(pageB, ['New Topic', 'Second Topic', 'Alpha', 'Beta']);
  await pageA.waitForFunction(() => {
    const names = [...document.querySelectorAll('.card__tag')].map((el) => el.textContent?.trim());
    return names.includes('SyncAlpha') && names.includes('SyncBeta');
  }, undefined, { timeout: 15_000 });
  await pageB.waitForFunction(() => {
    const names = [...document.querySelectorAll('.card__tag')].map((el) => el.textContent?.trim());
    return names.includes('SyncAlpha') && names.includes('SyncBeta');
  }, undefined, { timeout: 15_000 });
  check(
    'two isolated profiles converge to the same library after offline edits',
    (await pageA.locator('.card').count()) === 4 &&
      (await pageB.locator('.card').count()) === 4 &&
      (await pageA.locator('.card__tag', { hasText: 'SyncAlpha' }).count()) === 1 &&
      (await pageA.locator('.card__tag', { hasText: 'SyncBeta' }).count()) === 1 &&
      (await pageB.locator('.card__tag', { hasText: 'SyncAlpha' }).count()) === 1 &&
      (await pageB.locator('.card__tag', { hasText: 'SyncBeta' }).count()) === 1,
  );

  // A live edit on B propagates to A through polling/focus without reload.
  await tagCard(pageB, 'Beta', 'SyncLive');
  await pageA.waitForFunction(() => {
    const names = [...document.querySelectorAll('.card__tag')].map((el) => el.textContent?.trim());
    return names.includes('SyncLive');
  }, undefined, { timeout: 15_000 });
  check(
    'live edits propagate to the other open profile without reload',
    (await pageA.locator('.card__tag', { hasText: 'SyncLive' }).count()) === 1,
  );

  // Actions from another window arrive as their real Changelog entries.
  await pageA.locator('.header__history').click();
  await pageA.waitForSelector('#history-title');
  await pageA.getByRole('tab', { name: /Changelog/ }).click();
  const upstreamEntry = pageA
    .locator('.history-activity__item[data-activity-kind="tag"]')
    .filter({ hasText: /Tag created: SyncLive/ });
  const upstreamTooltip = await upstreamEntry
    .locator('.history-activity__badge--upstream')
    .getAttribute('title');
  check(
    'actions from another window appear in the shared changelog marked upstream with a friendly device label',
    (await upstreamEntry.count()) === 1 &&
      (await upstreamEntry.getAttribute('data-activity-origin')) === 'upstream' &&
      (await upstreamEntry.locator('.history-activity__badge--upstream').innerText()) ===
        'Upstream' &&
      /^Created in another window or device \([A-Z][a-z]+ [A-Z][a-z]+ \d{2}\)$/.test(
        upstreamTooltip ?? '',
      ),
    `${await upstreamEntry.count()} entries, tooltip=${upstreamTooltip}`,
  );
  await pageA.locator('.dialog__close').click();
  await pageA.waitForSelector('.drawer', { state: 'detached' });

  // Delete then Undo on B propagates both the tombstone and the restore to A.
  const titleCards = (p, title) =>
    p.locator('.card').filter({
      has: p.locator('.card__name', { hasText: new RegExp('^' + title + '$') }),
    });

  // Settings changes propagate through the shared settings ops.
  const settingsCard = (p, id) =>
    p.locator('.settings-card').filter({ has: p.locator('#' + id) });
  await pageA.getByRole('button', { name: 'Settings', exact: true }).click();
  await pageA.waitForSelector('#settings-title');
  await settingsCard(pageA, 'settings-classifier-title').locator('.settings-role input').first().uncheck();
  const autoTagCardA = settingsCard(pageA, 'settings-autotag-title');
  await autoTagCardA.getByRole('checkbox').uncheck();
  await autoTagCardA
    .getByRole('textbox', { name: 'Ignored section names' })
    .fill('Untitled, Untitled Section, Default Section, Board Pack');
  await pageA.waitForTimeout(150);
  await pageA.keyboard.press('Escape');
  await pageA.waitForSelector('.drawer', { state: 'detached' });
  await pageB.getByRole('button', { name: 'Settings', exact: true }).click();
  await pageB.waitForSelector('#settings-title');
  await pageB.waitForFunction(
    () => {
      const cards = [...document.querySelectorAll('.settings-card')];
      const classifier = cards.find((card) => card.querySelector('#settings-classifier-title'));
      const autoTag = cards.find((card) => card.querySelector('#settings-autotag-title'));
      const summary = classifier?.querySelector('.settings-card__summary')?.textContent ?? '';
      const autoSummary = autoTag?.querySelector('.settings-card__summary')?.textContent ?? '';
      const checkbox = autoTag?.querySelector('input[type="checkbox"]');
      const textarea = autoTag?.querySelector('textarea');
      return (
        /4 of 7 roles marked/.test(summary) &&
        /Suggestions only/.test(autoSummary) &&
        /4 ignored/.test(autoSummary) &&
        checkbox instanceof HTMLInputElement &&
        !checkbox.checked &&
        textarea instanceof HTMLTextAreaElement &&
        /Board Pack/.test(textarea.value)
      );
    },
    undefined,
    { timeout: 15_000 },
  );
  check(
    'classifier and auto-tag settings changes propagate to the other open profile',
    /4 of 7 roles marked/.test(
      await settingsCard(pageB, 'settings-classifier-title')
        .locator('.settings-card__summary')
        .innerText(),
    ) &&
      /Suggestions only/.test(
        await settingsCard(pageB, 'settings-autotag-title')
          .locator('.settings-card__summary')
          .innerText(),
      ) &&
      /4 ignored/.test(
        await settingsCard(pageB, 'settings-autotag-title')
          .locator('.settings-card__summary')
          .innerText(),
      ),
  );
  await pageB.keyboard.press('Escape');
  await pageB.waitForSelector('.drawer', { state: 'detached' });

  // Explicit default-version changes propagate as currentVersion ops.
  await importFiles(twoRevisedPath, { target: pageA });
  await pageA.waitForFunction(
    () => {
      const card = [...document.querySelectorAll('.card')].find(
        (el) => el.querySelector('.card__name')?.textContent?.trim() === 'New Topic',
      );
      return card?.querySelector('.card__version')?.textContent?.trim() === 'v2';
    },
    undefined,
    { timeout: 12_000 },
  );
  await pageB.waitForFunction(
    () => {
      const card = [...document.querySelectorAll('.card')].find(
        (el) => el.querySelector('.card__name')?.textContent?.trim() === 'New Topic',
      );
      return card?.querySelector('.card__version')?.textContent?.trim() === 'v2';
    },
    undefined,
    { timeout: 15_000 },
  );
  check(
    'importing a revised deck propagates the appended version to the other profile',
    (await titleCards(pageB, 'New Topic').locator('.card__version').innerText()) === 'v2' &&
      /2 versions/.test(
        await titleCards(pageB, 'New Topic').locator('.card__provenance').innerText(),
      ),
  );
  await titleCards(pageA, 'New Topic').locator('.card__frame').click();
  await pageA.waitForSelector('.slide-lightbox');
  await pageA.locator('.slide-lightbox__version-chip').first().click();
  await pageA.waitForTimeout(80);
  await pageA.locator('.slide-lightbox__restore').click();
  await pageA.waitForFunction(
    () => document.querySelector('.slide-lightbox__version-chip.is-current')?.textContent?.trim() === 'v1',
    undefined,
    { timeout: 5_000 },
  );
  await pageA.keyboard.press('Escape');
  await pageA.waitForSelector('.slide-lightbox', { state: 'detached' });
  await pageB.waitForFunction(
    () => {
      const card = [...document.querySelectorAll('.card')].find(
        (el) => el.querySelector('.card__name')?.textContent?.trim() === 'New Topic',
      );
      return card?.querySelector('.card__version')?.textContent?.trim() === 'v1';
    },
    undefined,
    { timeout: 15_000 },
  );
  check(
    'restoring an older default version propagates to the other open profile',
    (await titleCards(pageA, 'New Topic').locator('.card__version').innerText()) === 'v1' &&
      (await titleCards(pageB, 'New Topic').locator('.card__version').innerText()) === 'v1' &&
      /2 versions/.test(
        await titleCards(pageB, 'New Topic').locator('.card__provenance').innerText(),
      ),
  );

  // Version pin/note annotations travel through the shared annotate op.
  await titleCards(pageA, 'New Topic').locator('.card__frame').click();
  await pageA.waitForSelector('.slide-lightbox');
  await pageA.locator('.slide-lightbox__pin-btn').click();
  const syncedNoteInput = pageA.locator('.slide-lightbox__note-field input');
  await syncedNoteInput.fill('Synced review note');
  await syncedNoteInput.press('Enter');
  await pageA.waitForTimeout(250);
  await pageA.keyboard.press('Escape');
  await pageA.waitForSelector('.slide-lightbox', { state: 'detached' });
  await pageB.waitForFunction(
    () => {
      const card = [...document.querySelectorAll('.card')].find(
        (el) => el.querySelector('.card__name')?.textContent?.trim() === 'New Topic',
      );
      return /Synced review note/.test(
        card?.querySelector('.card__version-pin')?.getAttribute('title') ?? '',
      );
    },
    undefined,
    { timeout: 15_000 },
  );
  check(
    'version pins and notes propagate to the other open profile',
    (await titleCards(pageB, 'New Topic').locator('.card__version-pin').count()) === 1 &&
      /Synced review note/.test(
        (await titleCards(pageB, 'New Topic')
          .locator('.card__version-pin')
          .getAttribute('title')) ?? '',
      ),
  );

  await titleCards(pageB, 'Alpha')
    .getByRole('button', { name: 'Delete Alpha' })
    .click();
  await pageB.waitForSelector('.toast__action');
  await pageA.waitForFunction(
    () =>
      ![...document.querySelectorAll('.card__name')].some(
        (el) => el.textContent?.trim() === 'Alpha',
      ),
    undefined,
    { timeout: 15_000 },
  );
  check(
    'synced delete propagates to the other open profile',
    (await titleCards(pageA, 'Alpha').count()) === 0,
  );
  await pageA.locator('.header__history').click();
  await pageA.waitForSelector('#history-title');
  check(
    'synced delete adds the Trash entry on the other open profile',
    (await pageA.locator('.history-item[data-trash-kind="slide"]').count()) === 1 &&
      /Alpha/.test(await pageA.locator('.history-item').innerText()),
    await pageA.locator('.history-item').innerText(),
  );
  await pageA.locator('.dialog__close').click();
  await pageA.waitForSelector('.drawer', { state: 'detached' });
  await pageB.locator('.toast__action').click();
  await pageA.waitForFunction(
    () =>
      [...document.querySelectorAll('.card__name')].some(
        (el) => el.textContent?.trim() === 'Alpha',
      ),
    undefined,
    { timeout: 15_000 },
  );
  await pageA.locator('.header__history').click();
  await pageA.waitForSelector('#history-title');
  check(
    'synced delete Undo propagates to the other open profile without reload',
    (await pageA.locator('.card').count()) === 4 &&
      (await titleCards(pageA, 'Alpha').count()) === 1 &&
      (await pageA.locator('.history-item').count()) === 0,
    `cards ${await pageA.locator('.card').count()}, trash ${await pageA.locator('.history-item').count()}`,
  );
  await pageA.locator('.dialog__close').click();
  await pageA.waitForSelector('.drawer', { state: 'detached' });

  const syncFiles = listFilesRecursive(sharedRoot);
  const layoutOk = syncFiles.every(
    (entry) =>
      /tessera-sync\/workspaces\/[^/]+\/(manifest\.json|ops\/[^/]+\.json|blobs\/[0-9a-f]{64}\.pptx)$/.test(entry),
  );
  const blobFiles = syncFiles.filter((entry) => /\/blobs\//.test(entry));
  check(
    'sync folder contains only immutable layers, blobs and manifest (no conflict/temp files)',
    layoutOk &&
      blobFiles.length >= 2 &&
      !syncFiles.some((entry) => /\.tmp$|conflict|\(1\)/i.test(entry)),
    syncFiles.join(','),
  );
  const deckCountA = await pageA.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open('tessera');
        open.onsuccess = () => {
          const request = open.result.transaction('decks', 'readonly').objectStore('decks').count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(-1);
        };
        open.onerror = open.onblocked = () => resolve(-1);
      }),
  );
  check(
    'synced deck bytes are restored locally for preview/export',
    deckCountA >= 2,
    String(deckCountA),
  );
  check('sync pages have no errors', syncErrors.length === 0, syncErrors.join(';'));
  await contextA.close();
  await contextB.close();
}

check(
  'browser suite made no external network requests',
  externalRequests.length === 0,
  externalRequests.join(', '),
);
check('no page errors', errors.length === 0, errors.join(' ; '));

await browser.close();
console.log(notes.join('\n'));
if (failures.length) {
  console.log('\n--- FAILURES ---');
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
