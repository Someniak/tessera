// Shared browser-test fixtures. The app starts empty, so each run builds the
// library it needs: either by importing generated .pptx decks through the real
// zero-question import flow, or by restoring a workspace bundle that carries
// the tagged fixture libraries (import itself no longer asks for a tag).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import jpeg from 'jpeg-js';
import { buildPptxParts } from '../src/lib/pptx/write.ts';
import { buildWorkspaceZip } from '../src/lib/workspace-format.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TMP = path.join(ROOT, 'tmp');

/**
 * Topic buckets used by the browser checks. The workspace seed tags the slides
 * with these buckets so the grouped library shape the UI is designed around is
 * preserved: Planning 4, Metrics 2, Risk 2, Delivery 1.
 */
export const LIBRARY_GROUPS = [
  { tag: 'planning', titles: ['Project Plan', 'Agenda', 'Context', 'Roadmap'] },
  { tag: 'metrics', titles: ['Current state', 'Key findings'] },
  { tag: 'risk', titles: ['Risks', 'Opportunities'] },
  { tag: 'delivery', titles: ['Next steps'] },
];

const TAG_TITLES = {
  planning: 'Planning',
  metrics: 'Metrics',
  risk: 'Risk',
  delivery: 'Delivery',
};

export const ALL_TITLES = LIBRARY_GROUPS.flatMap((group) => group.titles);

/**
 * Shared salient phrases on content slides so the seeded browser fixture feeds
 * deterministic topic tag suggestions and the topic explorer (each phrase
 * appears on two content slides, below the auto-promotion threshold).
 * "Launch Readiness" overlaps Context and Current state so combining it with
 * "Rollout Milestones" narrows the result to one slide via AND semantics.
 */
const TOPIC_LINES_BY_TITLE = {
  Context: ['Rollout Milestones', 'Launch Readiness'],
  Roadmap: ['Rollout Milestones'],
  'Current state': ['Retention Metrics', 'Launch Readiness'],
  'Key findings': ['Retention Metrics'],
  Risks: ['Delivery Risks'],
  Opportunities: ['Delivery Risks'],
};

export function bodyLinesFor(title, revised = false) {
  const lines = [`${title} overview`];
  const topicLines = TOPIC_LINES_BY_TITLE[title];
  if (topicLines) lines.push(...topicLines);
  if (revised) lines.push(`${title} follow-up`);
  return lines;
}

function slidesFor(titles, revised) {
  return titles.map((title) => ({
    title,
    body: bodyLinesFor(title, revised),
  }));
}

async function deckBuffer(titles, revised) {
  const zip = new JSZip();
  for (const [part, xml] of Object.entries(buildPptxParts(slidesFor(titles, revised)))) {
    zip.file(part, xml);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Writes a valid .pptx for the given titles using the app's own writer. */
export async function writeDeck(name, titles, revised = false) {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, `${name}.pptx`);
  fs.writeFileSync(file, await deckBuffer(titles, revised));
  return file;
}

/**
 * Writes a one-slide deck with a large embedded JPEG. Used to check preview
 * media downscaling and bounded persisted preview payloads in the browser.
 */
export async function writeImageDeck(name, { width = 1600, height = 900 } = {}) {
  fs.mkdirSync(TMP, { recursive: true });
  const pixels = Buffer.alloc(width * height * 4);
  let seed = 0x12345678;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const offset = (y * width + x) * 4;
      pixels[offset] = (Math.floor((x * 255) / width) + (seed & 15)) & 255;
      pixels[offset + 1] = (Math.floor((y * 255) / height) + ((seed >>> 8) & 15)) & 255;
      pixels[offset + 2] = (Math.floor(((x + y) * 255) / (width + height)) + ((seed >>> 16) & 15)) & 255;
      pixels[offset + 3] = 255;
    }
  }
  const encoded = jpeg.encode({ data: pixels, width, height }, 90).data;
  const parts = buildPptxParts([{ title: 'Photo slide', body: ['Embedded photo'] }]);
  parts['ppt/slides/_rels/slide1.xml.rels'] = (parts['ppt/slides/_rels/slide1.xml.rels'] ?? '').replace(
    '</Relationships>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpg"/></Relationships>',
  );
  parts['ppt/slides/slide1.xml'] = (parts['ppt/slides/slide1.xml'] ?? '').replace(
    '</p:spTree>',
    `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="838200" y="914400"/><a:ext cx="10000000" cy="5625000"/></a:xfrm></p:spPr>
    </p:pic></p:spTree>`,
  );
  const zip = new JSZip();
  for (const [part, xml] of Object.entries(parts)) zip.file(part, xml);
  zip.file('ppt/media/image1.jpg', encoded);
  const file = path.join(TMP, `${name}.pptx`);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return { file, imageBytes: encoded.length };
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Writes a .pptx with PowerPoint sections (`p14:sectionLst`) attached to the
 * generated slides. `sections` is `[{ name, slideIndexes: [0, 1] }]` using
 * zero-based slide indexes in presentation order.
 */
/** Writes a .pptx whose slides optionally carry speaker notes lines. */
export async function writeDeckWithNotes(name, slides) {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, `${name}.pptx`);
  const zip = new JSZip();
  const parts = buildPptxParts(
    slides.map((slide) => ({ title: slide.title, body: slide.body ?? [] })),
  );
  slides.forEach((slide, index) => {
    if (!slide.notes || slide.notes.length === 0) return;
    const number = index + 1;
    const slideRels = `ppt/slides/_rels/slide${number}.xml.rels`;
    parts[slideRels] = (parts[slideRels] ?? '').replace(
      '</Relationships>',
      `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${number}.xml"/></Relationships>`,
    );
    const paragraphs = slide.notes
      .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
      .join('');
    parts[`ppt/notesSlides/notesSlide${number}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;
    parts['[Content_Types].xml'] = (parts['[Content_Types].xml'] ?? '').replace(
      '</Types>',
      `<Override PartName="/ppt/notesSlides/notesSlide${number}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>`,
    );
  });
  for (const [part, xml] of Object.entries(parts)) zip.file(part, xml);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

export async function writeSectionedDeck(name, slides, sections) {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, `${name}.pptx`);
  const zip = new JSZip();
  const parts = buildPptxParts(slides);
  const sectionXml = sections
    .map(
      (section, index) =>
        `<p14:section name="${escapeXml(section.name)}" id="{00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}}"><p14:sldIdLst>${section.slideIndexes
          .map((slideIndex) => `<p14:sldId id="${256 + slideIndex}"/>`)
          .join('')}</p14:sldIdLst></p14:section>`,
    )
    .join('');
  parts['ppt/presentation.xml'] = parts['ppt/presentation.xml'].replace(
    '</p:presentation>',
    `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">
      <p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">${sectionXml}</p14:sectionLst>
    </p:ext></p:extLst></p:presentation>`,
  );
  for (const [part, xml] of Object.entries(parts)) zip.file(part, xml);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return file;
}

/**
 * Builds a folder tree for the "Import folder" path: entries with `titles`
 * become real .pptx files, plain `content` entries become ignored junk.
 */
export async function writeImportFolder(name, entries) {
  const folder = path.join(TMP, name);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  for (const entry of entries) {
    const target = path.join(folder, entry.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (entry.titles) {
      fs.writeFileSync(target, await deckBuffer(entry.titles, entry.revised ?? false));
    } else {
      fs.writeFileSync(target, entry.content ?? '');
    }
  }
  return folder;
}

function toArrayBuffer(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

const SECTION_BY_GROUP = {
  planning: 'Strategy',
  metrics: 'Results',
  risk: 'Risks',
  delivery: 'Delivery',
};

function seededClassification(title) {
  const role = title === 'Project Plan' ? 'title' : title === 'Agenda' ? 'agenda' : 'content';
  const roleSignal = role === 'content' ? 'body:text' : 'title:keyword';
  return {
    role: {
      value: role,
      confidence: role === 'content' ? 0.62 : 0.84,
      signals: [{ id: roleSignal, weight: role === 'content' ? 1.1 : 3.2 }],
    },
    contentType: {
      value: 'text',
      confidence: 0.6,
      signals: [{ id: 'baseline:text', weight: 1 }],
    },
  };
}

function seededSourceContext(group, deckName, index) {
  const section = SECTION_BY_GROUP[group.tag] ?? group.tag;
  return {
    deckName,
    section,
    index,
    total: group.titles.length,
    ...(index > 0
      ? { previous: { index: index - 1, title: group.titles[index - 1] } }
      : {}),
    ...(index + 1 < group.titles.length
      ? { next: { index: index + 1, title: group.titles[index + 1] } }
      : {}),
  };
}

/**
 * Builds a workspace bundle with the tagged fixture library. Workspace import
 * is the additive restore path, so it is the natural way to seed tag groups
 * now that importing a deck files slides untagged (tagging is a later step).
 */
export async function writeWorkspaceSeed({
  versionAll = false,
  review = false,
  duplicates = false,
  mixedSizes = false,
  untagged = false,
  large = false,
} = {}) {
  fs.mkdirSync(TMP, { recursive: true });
  const now = new Date().toISOString();
  const decks = [];
  const slides = [];
  let number = 0;

  for (const group of LIBRARY_GROUPS) {
    const v1Path = await writeDeck(`${group.tag}-v1`, group.titles);
    const v1Id = `seed-deck-${group.tag}-v1`;
    decks.push({
      id: v1Id,
      name: `${group.tag}-v1.pptx`,
      importedAt: now,
      bytes: toArrayBuffer(fs.readFileSync(v1Path)),
    });

    let v2Id = null;
    if (versionAll) {
      const v2Path = await writeDeck(`${group.tag}-v2`, group.titles, true);
      v2Id = `seed-deck-${group.tag}-v2`;
      decks.push({
        id: v2Id,
        name: `${group.tag}-v2.pptx`,
        importedAt: now,
        bytes: toArrayBuffer(fs.readFileSync(v2Path)),
      });
    }

    group.titles.forEach((title, index) => {
      number += 1;
      const classification = seededClassification(title);
      const preview = mixedSizes
        ? {
            width: group.tag === 'metrics' ? 9144000 : 12192000,
            height: 6858000,
            background: '#ffffff',
            shapes: [],
          }
        : undefined;
      const versions = [
        {
          version: 1,
          updatedAt: now,
          title,
          body: bodyLinesFor(title, false),
          source: { deckId: v1Id, index },
          classification,
          ...(preview ? { preview } : {}),
          sourceContext: seededSourceContext(group, `${group.tag}-v1.pptx`, index),
        },
      ];
      if (v2Id) {
        versions.push({
          version: 2,
          updatedAt: now,
          title,
          body: bodyLinesFor(title, true),
          source: { deckId: v2Id, index },
          classification,
          ...(preview ? { preview } : {}),
          sourceContext: seededSourceContext(group, `${group.tag}-v2.pptx`, index),
        });
      }
      slides.push({
        id: `seed-slide-${group.tag}-${index + 1}`,
        number,
        tagIds: [group.tag],
        visual: 'text',
        versions,
      });
    });
  }

  if (duplicates) {
    // Two cross-deck, reworded-title variants that the duplicate panel should
    // offer for merge or keep-separate review.
    number += 1;
    slides.push({
      id: 'seed-slide-duplicate-context',
      number,
      tagIds: ['planning'],
      visual: 'text',
      versions: [
        {
          version: 1,
          updatedAt: now,
          title: 'Context Overview',
          body: [...bodyLinesFor('Context'), 'New rollout note'],
          classification: seededClassification('Context'),
          sourceContext: {
            deckName: 'planning-v2.pptx',
            section: 'Strategy',
            index: 2,
            total: 4,
            previous: { index: 1, title: 'Agenda' },
            next: { index: 3, title: 'Roadmap' },
          },
        },
      ],
    });
    number += 1;
    slides.push({
      id: 'seed-slide-duplicate-findings',
      number,
      tagIds: ['metrics'],
      visual: 'text',
      versions: [
        {
          version: 1,
          updatedAt: now,
          title: 'Key Findings Update',
          body: [...bodyLinesFor('Key findings'), 'Updated retention note'],
          classification: seededClassification('Key findings'),
          sourceContext: {
            deckName: 'metrics-v2.pptx',
            section: 'Results',
            index: 1,
            total: 2,
            previous: { index: 0, title: 'Current state' },
          },
        },
      ],
    });
  }

  if (untagged) {
    // Three untagged content slides sharing a multi-word phrase. Workspace
    // restore bypasses ingest auto-tagging, so the Manage tags auto-tag action
    // can promote "Field Readiness" on demand.
    const untaggedSlides = [
      ['Field Readiness Checklist', 'Pilot checklist'],
      ['Field Readiness Review', 'Owner rota'],
      ['Field Readiness Notes', 'Launch details'],
    ];
    untaggedSlides.forEach(([title, line], index) => {
      number += 1;
      slides.push({
        id: `seed-slide-untagged-${index + 1}`,
        number,
        tagIds: [],
        visual: 'text',
        versions: [
          {
            version: 1,
            updatedAt: now,
            title,
            body: [line],
            classification: seededClassification(title),
            sourceContext: {
              deckName: 'untagged-v1.pptx',
              index,
              total: untaggedSlides.length,
            },
          },
        ],
      });
    });
  }

  if (review) {
    number += 1;
    slides.push({
      id: 'seed-slide-review-1',
      number,
      tagIds: [],
      tagSuggestions: [
        { tagId: 'metrics', signal: 'vocabulary', score: 0.45 },
        { tagId: 'appendix', signal: 'divider', score: 0.4, label: 'Appendix' },
      ],
      visual: 'text',
      versions: [
        {
          version: 1,
          updatedAt: now,
          title: 'Review queue',
          body: ['Needs a topic'],
          classification: seededClassification('Review queue'),
          sourceContext: {
            deckName: 'review-v1.pptx',
            section: 'Review',
            index: 0,
            total: 1,
          },
        },
      ],
    });
  }

  if (large) {
    // Push the Planning group (and the whole library) well past the picker's
    // page size so browser tests can exercise progressive card loading.
    for (let index = 0; index < 231; index += 1) {
      number += 1;
      const title = `Large slide ${index + 1}`;
      slides.push({
        id: `seed-slide-large-${index + 1}`,
        number,
        tagIds: ['planning'],
        visual: 'text',
        versions: [
          {
            version: 1,
            updatedAt: now,
            title,
            body: [`${title} overview`],
            classification: seededClassification(title),
            sourceContext: {
              deckName: 'large-v1.pptx',
              section: 'Strategy',
              index,
              total: 231,
            },
          },
        ],
      });
    }
  }

  const collection = {
    activeId: 'seed-library',
    libraries: [
      {
        id: 'seed-library',
        name: 'Main library',
        updatedAt: now,
        tags: LIBRARY_GROUPS.map((group) => ({
          id: group.tag,
          title: TAG_TITLES[group.tag] ?? group.tag,
        })),
        slides,
        snapshots: [],
      },
    ],
  };

  const bytes = await buildWorkspaceZip(collection, decks);
  const suffix = `${versionAll ? 'all' : ''}${review ? '-review' : ''}${duplicates ? '-duplicates' : ''}${mixedSizes ? '-mixed' : ''}${untagged ? '-untagged' : ''}${large ? '-large' : ''}`;
  const file = path.join(
    TMP,
    suffix === '' ? 'seed-workspace.zip' : `seed-workspace-${suffix}.zip`,
  );
  fs.writeFileSync(file, bytes);
  return file;
}

/** Imports one or more presentations, confirming the import review drawer. */
export async function importDeck(page, files) {
  await page.locator('#import-file').setInputFiles(files);
  await page.waitForSelector('.import-review', { timeout: 15_000 });
  const primary = page.locator('.import-review__actions .btn--primary');
  if (await primary.isDisabled()) {
    await page.locator('.import-review__actions .btn--ghost').click();
  } else {
    await primary.click();
  }
  await page.waitForSelector('.import-review', { state: 'detached' });
  await page.waitForTimeout(500);
}

/** The header tool button for a tool id (assistant, shortlist). */
export function toolButton(page, tool) {
  return page.locator(`.header [data-tool="${tool}"]`);
}

/** Opens the shared right-hand tools panel on the requested tool. */
export async function openToolPanel(page, tool) {
  const button = toolButton(page, tool);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await page.waitForSelector('#tools-panel');
}

/** Imports the standard tagged library via the Workspace restore path. */
export async function seedLibrary(page, options = {}) {
  const workspaceZip = await writeWorkspaceSeed(options);
  await page.getByRole('button', { name: /^Workspace/ }).click();
  await page.waitForSelector('#workspace-title');
  await page.locator('#workspace-file').setInputFiles(workspaceZip);
  await page.locator('.toast__text').filter({ hasText: 'Imported' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
  await page.waitForSelector('.card');
  await page.waitForSelector('.header [data-tool="assistant"]');
  const close = page.locator('.toast__close');
  if ((await close.count()) > 0) await close.first().click();
}
