import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPptxParts } from '../../lib/pptx/write.ts';
import {
  NON_PRESENTATION_MESSAGE,
  formatImportFailure,
  formatImportSummary,
  isPresentationFileName,
  parsePresentationFiles,
  type PresentationFile,
} from '../../lib/ingest.ts';

function file(name: string, bytes: ArrayBuffer): PresentationFile {
  return {
    name,
    async arrayBuffer() {
      return bytes;
    },
  };
}

async function deck(slides: { title: string; body: string[] }[]): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [part, xml] of Object.entries(buildPptxParts(slides))) {
    zip.file(part, xml);
  }
  return zip.generateAsync({ type: 'arraybuffer' });
}

async function emptyDeck(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('readme.txt', 'nothing');
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('isPresentationFileName', () => {
  it('accepts .pptx and .pptm regardless of case', () => {
    expect(isPresentationFileName('deck.pptx')).toBe(true);
    expect(isPresentationFileName('Deck.PPTM')).toBe(true);
    expect(isPresentationFileName('deck.txt')).toBe(false);
    expect(isPresentationFileName('deck.pptx.zip')).toBe(false);
    expect(isPresentationFileName('~$deck.pptx')).toBe(false);
  });
});

describe('parsePresentationFiles', () => {
  it('parses valid files in input order', async () => {
    const first = await deck([{ title: 'First', body: ['one'] }]);
    const second = await deck([
      { title: 'Second', body: ['two'] },
      { title: 'Third', body: ['three'] },
    ]);
    const result = await parsePresentationFiles([
      file('first.pptx', first),
      file('second.pptm', second),
    ]);

    expect(result.failures).toEqual([]);
    expect(result.requests.map((r) => r.fileName)).toEqual(['first.pptx', 'second.pptm']);
    expect(result.requests[0]?.slides.map((s) => s.title)).toEqual(['First']);
    expect(result.requests[1]?.slides.map((s) => s.title)).toEqual(['Second', 'Third']);
    expect(result.requests[0]?.bytes).toBe(first);
  });

  it('reports invalid, empty and unsupported files without dropping valid ones', async () => {
    const valid = await deck([{ title: 'Good', body: ['body'] }]);
    const empty = await emptyDeck();
    const result = await parsePresentationFiles([
      file('notes.txt', new ArrayBuffer(0)),
      file('broken.pptx', new ArrayBuffer(4)),
      file('empty.pptx', empty),
      file('good.pptx', valid),
    ]);

    expect(result.requests.map((r) => r.fileName)).toEqual(['good.pptx']);
    expect(result.failures).toHaveLength(3);
    expect(result.failures[0]).toEqual({
      fileName: 'notes.txt',
      message: NON_PRESENTATION_MESSAGE,
    });
    expect(result.failures[0]?.message).toMatch(/\.pptx/);
    expect(result.failures[1]?.fileName).toBe('broken.pptx');
    expect(result.failures[2]?.message).toMatch(/No slides found/);
  });

  it('falls back to main-thread parsing when workers fail', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('Worker blocked');
        }
      },
    );
    const first = await deck([{ title: 'First', body: ['one'] }]);
    const second = await deck([{ title: 'Second', body: ['two'] }]);
    const result = await parsePresentationFiles([
      file('first.pptx', first),
      file('broken.pptx', new ArrayBuffer(4)),
      file('second.pptm', second),
    ]);

    expect(result.requests.map((r) => r.fileName)).toEqual(['first.pptx', 'second.pptm']);
    expect(result.requests[0]?.slides.map((s) => s.title)).toEqual(['First']);
    expect(result.requests[1]?.slides.map((s) => s.title)).toEqual(['Second']);
    expect(result.requests[0]?.bytes).toBe(first);
    expect(result.requests[1]?.bytes).toBe(second);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.fileName).toBe('broken.pptx');
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('import summaries', () => {
  it('reports added slides, appended versions, files and skipped files', () => {
    const summary = formatImportSummary(
      { filesImported: 2, slidesAdded: 5, versionsAppended: 3 },
      [{ fileName: 'junk.txt', message: NON_PRESENTATION_MESSAGE }],
    );
    expect(summary).toContain('Imported 2 files');
    expect(summary).toContain('5 slides added');
    expect(summary).toContain('3 versions appended');
    expect(summary).toContain('Skipped 1 file');
    expect(summary).toContain('junk.txt');
    expect(summary).toMatch(/\.pptx/);
  });

  it('uses singular wording and notes save failures', () => {
    const summary = formatImportSummary(
      { filesImported: 1, slidesAdded: 1, versionsAppended: 0 },
      [],
      { saveFailed: true },
    );
    expect(summary).toContain('Imported 1 file');
    expect(summary).toContain('1 slide added');
    expect(summary).toContain('0 versions appended');
    expect(summary).toMatch(/could not be saved/);
  });

  it('formats all-failed batches as an error mentioning .pptx', () => {
    const message = formatImportFailure([
      { fileName: 'junk.txt', message: NON_PRESENTATION_MESSAGE },
    ]);
    expect(message).toContain('junk.txt');
    expect(message).toMatch(/\.pptx/);

    const many = formatImportFailure([
      { fileName: 'a.txt', message: NON_PRESENTATION_MESSAGE },
      { fileName: 'b.pptx', message: 'No slides found in that file.' },
    ]);
    expect(many).toContain('Could not import any files');
    expect(many).toContain('a.txt');
    expect(many).toContain('b.pptx');
  });
});
