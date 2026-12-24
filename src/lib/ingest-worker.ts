import type { ImportedSlide } from './types.ts';
import { readPptx } from './pptx/read.ts';
import { serveWorker, type WorkerScope } from './worker-task.ts';

export interface IngestWorkerFile {
  /** Position in the caller's input list, so results can be ordered back. */
  index: number;
  bytes: ArrayBuffer;
}

export interface IngestWorkerRequest {
  files: IngestWorkerFile[];
}

export type IngestWorkerItem =
  | { index: number; ok: true; slides: ImportedSlide[] }
  | { index: number; ok: false; message: string };

export type IngestWorkerResult = IngestWorkerItem[];

const scope = self as unknown as WorkerScope<IngestWorkerRequest, IngestWorkerResult>;

serveWorker(scope, async ({ files }) => {
  const results: IngestWorkerItem[] = [];
  for (const file of files) {
    try {
      const slides = await readPptx(file.bytes);
      results.push({ index: file.index, ok: true, slides });
    } catch (cause) {
      results.push({
        index: file.index,
        ok: false,
        message: cause instanceof Error ? cause.message : 'Could not read that file.',
      });
    }
  }
  return results;
});
