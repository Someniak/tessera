import type { ImportRequest } from './import.ts';
import type { ImportBatchSummary } from './import.ts';
import type { ImportedSlide } from './types.ts';
import { readPptx } from './pptx/read.ts';
import IngestWorker from './ingest-worker.ts?worker&inline';
import { withWorkerFallback } from './worker-task.ts';
import type {
  IngestWorkerItem,
  IngestWorkerRequest,
  IngestWorkerResult,
} from './ingest-worker.ts';

export interface PresentationFile {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface IngestFailure {
  fileName: string;
  message: string;
}

export interface IngestResult {
  /** Successfully parsed files, in input order. */
  requests: ImportRequest[];
  /** Files that could not be imported, in input order. */
  failures: IngestFailure[];
}

export const NON_PRESENTATION_MESSAGE =
  'Choose a .pptx file. Other formats are not supported yet.';

export function isPresentationFileName(name: string): boolean {
  const base = name.trim().split(/[\\/]/).pop() ?? '';
  if (base.startsWith('~$')) return false;
  return /\.(pptx|pptm)$/i.test(base);
}

interface ParseCandidate {
  index: number;
  fileName: string;
  bytes: ArrayBuffer;
}

async function parseCandidateOnMain(candidate: ParseCandidate): Promise<IngestWorkerItem> {
  try {
    const slides = await readPptx(candidate.bytes);
    return { index: candidate.index, ok: true, slides };
  } catch (cause) {
    return {
      index: candidate.index,
      ok: false,
      message: cause instanceof Error ? cause.message : 'Could not read that file.',
    };
  }
}

async function parseCandidates(
  candidates: readonly ParseCandidate[],
): Promise<IngestWorkerResult> {
  return withWorkerFallback<IngestWorkerRequest, IngestWorkerResult>(
    IngestWorker,
    {
      files: candidates.map((candidate) => ({
        index: candidate.index,
        bytes: candidate.bytes,
      })),
    },
    async () => {
      const results: IngestWorkerResult = [];
      for (const candidate of candidates) {
        results.push(await parseCandidateOnMain(candidate));
      }
      return results;
    },
  );
}

/** Reads every selected file independently so one bad file never stops the batch. */
export async function parsePresentationFiles(
  files: readonly PresentationFile[],
): Promise<IngestResult> {
  type Outcome =
    | { kind: 'request'; fileName: string; slides: ImportedSlide[]; bytes: ArrayBuffer }
    | { kind: 'failure'; fileName: string; message: string };

  const outcomes: (Outcome | undefined)[] = new Array(files.length);
  const candidates: ParseCandidate[] = [];

  for (const [index, file] of files.entries()) {
    const fileName = file.name.trim() === '' ? 'Unnamed file' : file.name;
    if (!isPresentationFileName(file.name)) {
      outcomes[index] = {
        kind: 'failure',
        fileName,
        message: NON_PRESENTATION_MESSAGE,
      };
      continue;
    }
    try {
      const bytes = await file.arrayBuffer();
      candidates.push({ index, fileName, bytes });
    } catch (cause) {
      outcomes[index] = {
        kind: 'failure',
        fileName,
        message: cause instanceof Error ? cause.message : 'Could not read that file.',
      };
    }
  }

  if (candidates.length > 0) {
    // postMessage copies the bytes, so the main-thread ArrayBuffers stay intact
    // for deck persistence and lossless export.
    const results = await parseCandidates(candidates);
    const byIndex = new Map(results.map((item) => [item.index, item]));
    for (const candidate of candidates) {
      const item = byIndex.get(candidate.index);
      if (!item) {
        outcomes[candidate.index] = {
          kind: 'failure',
          fileName: candidate.fileName,
          message: 'Could not read that file.',
        };
      } else if (item.ok) {
        outcomes[candidate.index] = {
          kind: 'request',
          fileName: candidate.fileName,
          slides: item.slides,
          bytes: candidate.bytes,
        };
      } else {
        outcomes[candidate.index] = {
          kind: 'failure',
          fileName: candidate.fileName,
          message: item.message,
        };
      }
    }
  }

  const requests: ImportRequest[] = [];
  const failures: IngestFailure[] = [];
  for (const outcome of outcomes) {
    if (!outcome) continue;
    if (outcome.kind === 'request') {
      requests.push({
        fileName: outcome.fileName,
        slides: outcome.slides,
        bytes: outcome.bytes,
      });
    } else {
      failures.push({ fileName: outcome.fileName, message: outcome.message });
    }
  }
  return { requests, failures };
}

function plural(count: number, singular: string, pluralForm: string = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function describeFailures(failures: readonly IngestFailure[]): string {
  return failures
    .map((failure) => `${failure.fileName} (${failure.message})`)
    .join('; ');
}

/** Human-readable summary of one import batch, including skipped files. */
export function formatImportSummary(
  summary: ImportBatchSummary,
  failures: readonly IngestFailure[],
  options: { saveFailed?: boolean } = {},
): string {
  const parts = [
    `Imported ${plural(summary.filesImported, 'file')}: ` +
      `${plural(summary.slidesAdded, 'slide')} added, ` +
      `${plural(summary.versionsAppended, 'version')} appended.`,
  ];
  if (failures.length > 0) {
    parts.push(`Skipped ${plural(failures.length, 'file')}: ${describeFailures(failures)}.`);
  }
  if (options.saveFailed) {
    parts.push(
      `The imported ${summary.filesImported === 1 ? 'file' : 'files'} could not be saved for reloads.`,
    );
  }
  return parts.join(' ');
}

/** Error message when no file in a batch could be imported. */
export function formatImportFailure(failures: readonly IngestFailure[]): string {
  if (failures.length === 0) return 'No presentation files were selected.';
  if (failures.length === 1) {
    const failure = failures[0]!;
    return `Could not import ${failure.fileName}: ${failure.message}`;
  }
  return `Could not import any files. Skipped ${plural(failures.length, 'file')}: ${describeFailures(failures)}.`;
}
