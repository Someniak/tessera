import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import JSZip from 'jszip';
import jpeg from 'jpeg-js';
import { buildPptxParts } from '../src/lib/pptx/write.ts';

const SLIDE_COUNT = 10;
const IMAGE_WIDTH = 1600;
const IMAGE_HEIGHT = 900;

function createPhotoBytes(width, height) {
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
  return jpeg.encode({ data: pixels, width, height }, 92).data;
}

async function generateLargeImageDeck(filePath) {
  const image = createPhotoBytes(IMAGE_WIDTH, IMAGE_HEIGHT);
  const slides = Array.from({ length: SLIDE_COUNT }, (_, index) => ({
    title: `Photo slide ${index + 1}`,
    body: [`Embedded photo ${index + 1}`],
  }));
  const parts = buildPptxParts(slides);
  parts['[Content_Types].xml'] = (parts['[Content_Types].xml'] ?? '').replace(
    '</Types>',
    '<Default Extension="jpg" ContentType="image/jpeg"/></Types>',
  );
  for (let index = 0; index < SLIDE_COUNT; index += 1) {
    const relsPath = `ppt/slides/_rels/slide${index + 1}.xml.rels`;
    parts[relsPath] = (parts[relsPath] ?? '').replace(
      '</Relationships>',
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpg"/></Relationships>',
    );
    const slidePath = `ppt/slides/slide${index + 1}.xml`;
    parts[slidePath] = (parts[slidePath] ?? '').replace(
      '</p:spTree>',
      `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="838200" y="914400"/><a:ext cx="10000000" cy="5625000"/></a:xfrm></p:spPr>
      </p:pic></p:spTree>`,
    );
  }
  const zip = new JSZip();
  for (const [part, data] of Object.entries(parts)) zip.file(part, data);
  zip.file('ppt/media/image1.jpg', image);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return { deckBytes: buffer.length, imageBytes: image.length };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function waitForServer(url, timeoutMs = 30_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const response = await fetch(url);
        if (response.ok) return resolve();
      } catch {
        // keep retrying
      }
      if (Date.now() - started > timeoutMs) return reject(new Error(`Server did not start: ${url}`));
      setTimeout(attempt, 200);
    };
    void attempt();
  });
}

const cwd = process.cwd();
const port = 5199 + (process.pid % 500);
const baseUrl = `http://127.0.0.1:${port}/`;
const deckPath = path.join(os.tmpdir(), 'tessera-benchmark-large-image-deck.pptx');
const generated = await generateLargeImageDeck(deckPath);

const server = spawn(
  'npm',
  ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  { cwd, detached: true, stdio: 'ignore' },
);
server.unref();

let browser;
try {
  await waitForServer(baseUrl);
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.waitForSelector('.header');
  const deckBase64 = fs.readFileSync(deckPath).toString('base64');
  const metrics = await page.evaluate(
    async ({ base64 }) => {
      const { readPptx } = await import('/src/lib/pptx/read.ts');
      const { applyImportBatch } = await import('/src/lib/import.ts');
      const { buildRepository } = await import('/src/data/repository.ts');
      const raw = atob(base64);
      const original = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) original[index] = raw.charCodeAt(index);

      const runs = [];
      for (let run = 0; run < 3; run += 1) {
        const bytes = new Uint8Array(original);
        const parseStart = performance.now();
        const slides = await readPptx(bytes.buffer);
        const parseMs = performance.now() - parseStart;
        const previewBytes = new TextEncoder().encode(JSON.stringify(slides)).length;
        const library = buildRepository(new Date('2026-01-01T00:00:00.000Z'));
        const collection = { libraries: [library], activeId: library.id };
        const importStart = performance.now();
        const applied = applyImportBatch(collection, [
          {
            fileName: 'benchmark-large-image-deck.pptx',
            slides,
            bytes: bytes.buffer,
          },
        ]);
        const importMs = performance.now() - importStart;
        const collectionBytes = new TextEncoder().encode(
          JSON.stringify(applied.collection),
        ).length;
        runs.push({
          parseMs,
          importMs,
          totalMs: parseMs + importMs,
          previewBytes,
          collectionBytes,
          snapshots: applied.collection.libraries[0]?.snapshots.length ?? 0,
          slideCount: slides.length,
        });
      }
      return runs;
    },
    { base64: deckBase64 },
  );
  const result = {
    deckBytes: generated.deckBytes,
    imageBytes: generated.imageBytes,
    slideCount: metrics[0]?.slideCount ?? 0,
    parseMs: median(metrics.map((run) => run.parseMs)),
    importMs: median(metrics.map((run) => run.importMs)),
    totalMs: median(metrics.map((run) => run.totalMs)),
    previewBytes: metrics[0]?.previewBytes ?? 0,
    collectionBytes: metrics[0]?.collectionBytes ?? 0,
    snapshots: metrics[0]?.snapshots ?? 0,
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (browser) await browser.close();
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // process already gone
  }
}
