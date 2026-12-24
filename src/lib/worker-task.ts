/**
 * Shared request/response plumbing for one-shot inline Web Workers.
 *
 * A worker module serves requests through `serveWorker`; the main thread calls
 * `withWorkerFallback` so Workers that are unavailable (tests, older browsers,
 * CSP) or fail always fall back to the same logic on the main thread.
 */

export type WorkerResponse<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

export interface WorkerEndpoint<Request, Response> {
  onmessage: ((event: MessageEvent<Response>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: Request): void;
  terminate(): void;
}

export type WorkerFactory<Request, Response> = new () => WorkerEndpoint<Request, Response>;

export class WorkerUnavailableError extends Error {
  constructor(message = 'Web Worker is unavailable.') {
    super(message);
    this.name = 'WorkerUnavailableError';
  }
}

export interface WorkerScope<Request, Response> {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: WorkerResponse<Response>): void;
}

/** Serves worker requests serially, wrapping results and errors in one envelope. */
export function serveWorker<Request, Response>(
  scope: WorkerScope<Request, Response>,
  handler: (request: Request) => Response | Promise<Response>,
): void {
  let pending: Promise<void> = Promise.resolve();
  scope.onmessage = (event) => {
    pending = pending.then(async () => {
      let response: WorkerResponse<Response>;
      try {
        response = { ok: true, value: await handler(event.data) };
      } catch (error) {
        response = {
          ok: false,
          message: error instanceof Error ? error.message : 'Worker task failed.',
        };
      }
      scope.postMessage(response);
    });
  };
}

/**
 * Sends one request to a fresh worker and resolves with its value. The worker
 * is terminated as soon as it answers or fails.
 */
export function runWorkerTask<Request, Response>(
  WorkerClass: WorkerFactory<Request, WorkerResponse<Response>>,
  request: Request,
): Promise<Response> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new WorkerUnavailableError());
  }
  return new Promise((resolve, reject) => {
    let worker: WorkerEndpoint<Request, WorkerResponse<Response>>;
    try {
      worker = new WorkerClass();
    } catch (error) {
      reject(error instanceof Error ? error : new WorkerUnavailableError());
      return;
    }

    let settled = false;
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      worker.terminate();
      action();
    };

    worker.onmessage = (event) => {
      settle(() => {
        const response = event.data;
        if (response && response.ok) {
          resolve(response.value);
          return;
        }
        reject(
          new Error(
            response && !response.ok ? response.message : 'Worker task failed.',
          ),
        );
      });
    };
    worker.onerror = (event) => {
      settle(() => {
        event.preventDefault();
        reject(new Error(event.message || 'Worker failed.'));
      });
    };

    try {
      worker.postMessage(request);
    } catch (error) {
      settle(() => {
        reject(error instanceof Error ? error : new Error('Worker request failed.'));
      });
    }
  });
}

/** Runs `request` off the main thread, falling back to `fallback` on failure. */
export async function withWorkerFallback<Request, Response>(
  WorkerClass: WorkerFactory<Request, WorkerResponse<Response>>,
  request: Request,
  fallback: () => Response | Promise<Response>,
): Promise<Response> {
  try {
    return await runWorkerTask(WorkerClass, request);
  } catch {
    return await fallback();
  }
}
