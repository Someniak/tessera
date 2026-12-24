import type { ImportRequest } from './import.ts';
import type { ImportBatchSummary } from './import.ts';
import { readPptx } from './pptx/read.ts';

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

/** Reads every selected file independently so one bad file never stops the batch. */
export async function parsePresentationFiles(
  files: readonly PresentationFile[],
): Promise<IngestResult> {
  const requests: ImportRequest[] = [];
  const failures: IngestFailure[] = [];

  for (const file of files) {
    const fileName = file.name.trim() === '' ? 'Unnamed file' : file.name;
    if (!isPresentationFileName(file.name)) {
      failures.push({ fileName, message: NON_PRESENTATION_MESSAGE });
      continue;
    }
    try {
      const bytes = await file.arrayBuffer();
      const slides = await readPptx(bytes);
      requests.push({ fileName, slides, bytes });
    } catch (cause) {
      failures.push({
        fileName,
        message: cause instanceof Error ? cause.message : 'Could not read that file.',
      });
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
