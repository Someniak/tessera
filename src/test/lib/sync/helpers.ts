import { canonicalJson } from '../../../lib/sync/canonical.ts';
import {
  SyncEmitter,
  type OpPayloadMap,
  type SyncLayer,
  type SyncOpInput,
  type SyncOpKind,
} from '../../../lib/sync/index.ts';

export const WORKSPACE_ID = 'ws-test';

export interface TestDevice {
  emitter: SyncEmitter;
  layers: SyncLayer[];
  setNow(value: number): void;
  jumpNow(delta: number): void;
  emit<K extends SyncOpKind>(kind: K, payload: OpPayloadMap[K]): SyncLayer;
  emitBatch(inputs: readonly SyncOpInput[]): SyncLayer;
  observe(hlc: SyncLayer['hlc']): void;
}

export function makeDevice(
  deviceId: string,
  options: { now?: number; workspaceId?: string; startSeq?: number } = {},
): TestDevice {
  let now = options.now ?? 1_000;
  const emitter = new SyncEmitter({
    deviceId,
    workspaceId: options.workspaceId ?? WORKSPACE_ID,
    now: () => now,
    ...(options.startSeq !== undefined ? { startSeq: options.startSeq } : {}),
  });
  const layers: SyncLayer[] = [];
  const device: TestDevice = {
    emitter,
    layers,
    setNow(value: number) {
      now = value;
    },
    jumpNow(delta: number) {
      now += delta;
    },
    emit(kind, payload) {
      const layer = emitter.nextLayer([
        { kind, payload } as SyncOpInput,
      ]);
      layers.push(layer);
      return layer;
    },
    emitBatch(inputs) {
      const layer = emitter.nextLayer(inputs);
      layers.push(layer);
      return layer;
    },
    observe(hlc) {
      emitter.observe(hlc);
    },
  };
  return device;
}

export function canonicalCollection(result: {
  collection: unknown;
}): string {
  return canonicalJson(result.collection);
}

/** Deterministic PRNG for permutation and soak tests. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

export function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}
