import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runWorkerTask,
  serveWorker,
  withWorkerFallback,
  type WorkerEndpoint,
  type WorkerResponse,
  type WorkerScope,
} from '../../lib/worker-task.ts';

interface TestRequest {
  value: number;
}

interface TestResponse {
  doubled: number;
}

let behavior: (worker: TestWorker, request: TestRequest) => void = () => {};

class TestWorker implements WorkerEndpoint<TestRequest, WorkerResponse<TestResponse>> {
  static instances: TestWorker[] = [];
  onmessage: ((event: MessageEvent<WorkerResponse<TestResponse>>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: TestRequest[] = [];
  terminated = false;

  constructor() {
    TestWorker.instances.push(this);
  }

  postMessage(message: TestRequest): void {
    this.posted.push(message);
    queueMicrotask(() => behavior(this, message));
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(response: WorkerResponse<TestResponse>): void {
    this.onmessage?.({ data: response } as MessageEvent<WorkerResponse<TestResponse>>);
  }

  fail(message: string): void {
    this.onerror?.({
      message,
      preventDefault() {},
    } as ErrorEvent);
  }
}

class BrokenWorker implements WorkerEndpoint<TestRequest, WorkerResponse<TestResponse>> {
  onmessage: ((event: MessageEvent<WorkerResponse<TestResponse>>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  constructor() {
    throw new Error('Worker blocked');
  }

  postMessage(): void {}

  terminate(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  TestWorker.instances = [];
  behavior = () => {};
});

describe('runWorkerTask', () => {
  it('posts the request, resolves the response value and terminates the worker', async () => {
    vi.stubGlobal('Worker', class {});
    behavior = (worker, request) => worker.reply({ ok: true, value: { doubled: request.value * 2 } });

    const result = await runWorkerTask(TestWorker, { value: 21 });

    expect(result).toEqual({ doubled: 42 });
    expect(TestWorker.instances).toHaveLength(1);
    expect(TestWorker.instances[0]?.posted).toEqual([{ value: 21 }]);
    expect(TestWorker.instances[0]?.terminated).toBe(true);
  });

  it('rejects with the worker error response', async () => {
    vi.stubGlobal('Worker', class {});
    behavior = (worker) => worker.reply({ ok: false, message: 'parse failed' });

    await expect(runWorkerTask(TestWorker, { value: 1 })).rejects.toThrow('parse failed');
    expect(TestWorker.instances[0]?.terminated).toBe(true);
  });

  it('rejects with the worker error event', async () => {
    vi.stubGlobal('Worker', class {});
    behavior = (worker) => worker.fail('worker crashed');

    await expect(runWorkerTask(TestWorker, { value: 1 })).rejects.toThrow('worker crashed');
    expect(TestWorker.instances[0]?.terminated).toBe(true);
  });
});

describe('serveWorker', () => {
  it('wraps successful responses and handler failures', async () => {
    const posted: WorkerResponse<number>[] = [];
    const scope: WorkerScope<TestRequest, number> = {
      onmessage: null,
      postMessage(message) {
        posted.push(message);
      },
    };
    serveWorker(scope, (request) => {
      if (request.value < 0) throw new Error('negative');
      return request.value * 2;
    });

    scope.onmessage?.({ data: { value: 2 } } as MessageEvent<TestRequest>);
    scope.onmessage?.({ data: { value: -1 } } as MessageEvent<TestRequest>);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(posted).toEqual([
      { ok: true, value: 4 },
      { ok: false, message: 'negative' },
    ]);
  });
});

describe('withWorkerFallback', () => {
  it('uses the worker result when the worker succeeds', async () => {
    vi.stubGlobal('Worker', class {});
    behavior = (worker, request) => worker.reply({ ok: true, value: { doubled: request.value * 2 } });
    const fallback = vi.fn(() => ({ doubled: -1 }));

    await expect(withWorkerFallback(TestWorker, { value: 3 }, fallback)).resolves.toEqual({
      doubled: 6,
    });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('runs the fallback when Workers are unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    const fallback = vi.fn(() => ({ doubled: 8 }));

    await expect(withWorkerFallback(TestWorker, { value: 4 }, fallback)).resolves.toEqual({
      doubled: 8,
    });
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(TestWorker.instances).toHaveLength(0);
  });

  it('runs the fallback when the worker cannot be created', async () => {
    vi.stubGlobal('Worker', class {});
    const fallback = vi.fn(() => ({ doubled: 10 }));

    await expect(withWorkerFallback(BrokenWorker, { value: 5 }, fallback)).resolves.toEqual({
      doubled: 10,
    });
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('runs the fallback when the worker reports an error or crashes', async () => {
    vi.stubGlobal('Worker', class {});
    behavior = (worker) => worker.reply({ ok: false, message: 'failed' });

    await expect(
      withWorkerFallback(TestWorker, { value: 1 }, () => ({ doubled: 2 })),
    ).resolves.toEqual({ doubled: 2 });

    behavior = (worker) => worker.fail('crashed');
    await expect(
      withWorkerFallback(TestWorker, { value: 1 }, () => ({ doubled: 3 })),
    ).resolves.toEqual({ doubled: 3 });
  });
});
