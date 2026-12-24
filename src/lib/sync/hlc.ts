import { canonicalJson } from './canonical.ts';

/**
 * Hybrid Logical Clock (HLC) with wall-clock time, logical counter and device
 * id tie-break. HLCs are totally ordered: wall, then counter, then device id.
 * Ticking never goes backwards, even when the physical clock jumps backwards;
 * observing a remote HLC advances past both local and remote state so a clock
 * that jumps forwards cannot make later local events look older.
 */
export interface Hlc {
  wall: number;
  counter: number;
  deviceId: string;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.wall !== b.wall) return a.wall < b.wall ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  return compareText(a.deviceId, b.deviceId);
}

export function hlcEquals(a: Hlc, b: Hlc): boolean {
  return a.wall === b.wall && a.counter === b.counter && a.deviceId === b.deviceId;
}

export function maxHlc(a: Hlc, b: Hlc): Hlc {
  return compareHlc(a, b) >= 0 ? a : b;
}

export function isValidHlc(value: unknown): value is Hlc {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.wall === 'number' &&
    Number.isSafeInteger(candidate.wall) &&
    candidate.wall >= 0 &&
    typeof candidate.counter === 'number' &&
    Number.isSafeInteger(candidate.counter) &&
    candidate.counter >= 0 &&
    typeof candidate.deviceId === 'string' &&
    candidate.deviceId.length > 0
  );
}

function normaliseNow(nowMs: number): number {
  if (!Number.isFinite(nowMs) || nowMs <= 0) return 0;
  return Math.floor(nowMs);
}

/**
 * Produce the next HLC for a local event. If the physical clock moved forward
 * the counter resets; if it stayed equal or jumped backwards the logical
 * counter increments, keeping the clock strictly monotonic.
 */
export function tickHlc(
  previous: Hlc | undefined,
  nowMs: number,
  deviceId: string,
): Hlc {
  const now = normaliseNow(nowMs);
  if (!previous) return { wall: now, counter: 0, deviceId };
  if (now > previous.wall) return { wall: now, counter: 0, deviceId };
  return { wall: previous.wall, counter: previous.counter + 1, deviceId };
}

/**
 * Merge a received HLC into the local clock and stamp a local event. This is
 * the classic HLC receive transition; the result is always greater than the
 * local previous HLC and greater than the observed remote HLC (for this
 * device), and it never honours a backwards local clock.
 */
export function receiveHlc(
  local: Hlc | undefined,
  remote: Hlc,
  nowMs: number,
  deviceId: string,
): Hlc {
  const now = normaliseNow(nowMs);
  if (!local) {
    if (now > remote.wall) return { wall: now, counter: 0, deviceId };
    return { wall: remote.wall, counter: remote.counter + 1, deviceId };
  }
  const wall = Math.max(now, local.wall, remote.wall);
  if (wall === local.wall && wall === remote.wall) {
    return { wall, counter: Math.max(local.counter, remote.counter) + 1, deviceId };
  }
  if (wall === local.wall) {
    return { wall, counter: local.counter + 1, deviceId };
  }
  if (wall === remote.wall) {
    return { wall, counter: remote.counter + 1, deviceId };
  }
  return { wall, counter: 0, deviceId };
}

/** Lexicographically sortable HLC string (wall, counter, device id). */
export function formatHlc(hlc: Hlc): string {
  return `${String(hlc.wall).padStart(15, '0')}-${hlc.counter
    .toString(16)
    .padStart(8, '0')}-${hlc.deviceId}`;
}

/** Wall-clock portion as a deterministic ISO timestamp. */
export function hlcWallIso(hlc: Hlc): string {
  return new Date(hlc.wall).toISOString();
}

/** The HLC part used in layer filenames (wall + counter, device is separate). */
export function hlcFilePart(hlc: Hlc): string {
  return `${String(hlc.wall).padStart(15, '0')}-${hlc.counter
    .toString(16)
    .padStart(8, '0')}`;
}

export interface HlcClockOptions {
  deviceId: string;
  now?: () => number;
  initial?: Hlc;
}

/** Stateful monotonic HLC generator with an injectable clock for tests. */
export class HlcClock {
  readonly deviceId: string;
  private readonly now: () => number;
  private last: Hlc | undefined;

  constructor(options: HlcClockOptions) {
    if (options.deviceId.trim() === '') {
      throw new Error('HLC device id must not be empty');
    }
    this.deviceId = options.deviceId;
    this.now = options.now ?? (() => Date.now());
    this.last = options.initial ? { ...options.initial } : undefined;
  }

  peek(): Hlc | undefined {
    return this.last ? { ...this.last } : undefined;
  }

  tick(): Hlc {
    this.last = tickHlc(this.last, this.now(), this.deviceId);
    return { ...this.last };
  }

  observe(remote: Hlc): Hlc {
    this.last = receiveHlc(this.last, remote, this.now(), this.deviceId);
    return { ...this.last };
  }
}

export function createHlcClock(options: HlcClockOptions): HlcClock {
  return new HlcClock(options);
}

/** Compare two LWW-stamped values: HLC first, then op id, then canonical value. */
export function compareStamped(
  a: { hlc: Hlc; opId: string; value?: unknown },
  b: { hlc: Hlc; opId: string; value?: unknown },
): number {
  const hlcOrder = compareHlc(a.hlc, b.hlc);
  if (hlcOrder !== 0) return hlcOrder;
  const opOrder = compareText(a.opId, b.opId);
  if (opOrder !== 0) return opOrder;
  const aText = canonicalJson(a.value);
  const bText = canonicalJson(b.value);
  return compareText(aText, bText);
}
