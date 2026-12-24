import type { Hlc } from './hlc.ts';
import { isValidHlc } from './hlc.ts';
import type { SyncState } from './state.ts';
import {
  loadSyncStateCache,
  saveSyncStateCache,
} from '../persistence.ts';

export interface SyncLocalMeta {
  workspaceId: string;
  lastSeq: number;
  lastHlc: Hlc | null;
  seenOps: string[];
  seenSnapshots: string[];
}

export interface SyncLocalStore {
  loadMeta(workspaceId: string): Promise<SyncLocalMeta | null>;
  saveMeta(meta: SyncLocalMeta): Promise<void>;
  loadState(workspaceId: string): Promise<SyncState | null>;
  saveState(workspaceId: string, state: SyncState): Promise<void>;
}

const DEVICE_ID_KEY = 'tessera:sync:deviceId:v1';
const DEVICE_LABEL_KEY = 'tessera:sync:deviceLabel:v1';
const META_PREFIX = 'tessera:sync:meta:v1:';

let fallbackDeviceId: string | null = null;
let fallbackDeviceLabel: string | null = null;

const DEVICE_ADJECTIVES = [
  'Amber',
  'Blue',
  'Bold',
  'Bright',
  'Calm',
  'Cedar',
  'Clear',
  'Coral',
  'Dusk',
  'Ember',
  'Golden',
  'Hazel',
  'Indigo',
  'Ivory',
  'Jade',
  'Lucky',
  'Maple',
  'Misty',
  'Noble',
  'Opal',
  'Pearl',
  'Pine',
  'Quiet',
  'Rapid',
  'Red',
  'Silver',
  'Slate',
  'Solar',
  'Swift',
  'Teal',
  'Violet',
  'Warm',
];

const DEVICE_NOUNS = [
  'Badger',
  'Comet',
  'Dolphin',
  'Eagle',
  'Falcon',
  'Fox',
  'Heron',
  'Kestrel',
  'Lark',
  'Lynx',
  'Marten',
  'Otter',
  'Owl',
  'Panda',
  'Puffin',
  'Robin',
  'Sparrow',
  'Stag',
  'Swan',
  'Tiger',
  'Whale',
  'Wolf',
  'Wren',
  'Yak',
];

function randomHex(byteCount: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(byteCount);
    crypto.getRandomValues(bytes);
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  let out = '';
  while (out.length < byteCount * 2) {
    out += Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, '0');
  }
  return out.slice(0, byteCount * 2);
}

/**
 * Stable per-profile device id. It lives in localStorage only and is never
 * written to the shared sync folder. Falls back to a session-only id when
 * localStorage is unavailable.
 */
export function getOrCreateDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing && /^[A-Za-z0-9._-]+$/.test(existing)) return existing;
    const created = `d${randomHex(8)}`;
    window.localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    if (!fallbackDeviceId) fallbackDeviceId = `d${randomHex(8)}`;
    return fallbackDeviceId;
  }
}

function randomIndex(length: number): number {
  return parseInt(randomHex(4), 16) % length;
}

function makeDeviceLabel(): string {
  const adjective = DEVICE_ADJECTIVES[randomIndex(DEVICE_ADJECTIVES.length)]!;
  const noun = DEVICE_NOUNS[randomIndex(DEVICE_NOUNS.length)]!;
  const number = 10 + randomIndex(90);
  return `${adjective} ${noun} ${number}`;
}

/**
 * Stable, friendly per-profile device label shown to collaborators in the
 * shared Changelog. It is generated and stored in localStorage only, like the
 * device id, and is never used as identity or written as sync metadata on its
 * own; activity entries carry a copy so other profiles can read it.
 */
export function getOrCreateDeviceLabel(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_LABEL_KEY)?.trim();
    if (existing && /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(existing)) return existing;
    const created = makeDeviceLabel();
    window.localStorage.setItem(DEVICE_LABEL_KEY, created);
    return created;
  } catch {
    if (!fallbackDeviceLabel) fallbackDeviceLabel = makeDeviceLabel();
    return fallbackDeviceLabel;
  }
}

export function createMemorySyncStore(): SyncLocalStore & {
  state: Map<string, SyncState>;
  meta: Map<string, SyncLocalMeta>;
} {
  const meta = new Map<string, SyncLocalMeta>();
  const state = new Map<string, SyncState>();
  return {
    meta,
    state,
    async loadMeta(workspaceId) {
      const value = meta.get(workspaceId);
      return value
        ? {
            ...value,
            seenOps: [...value.seenOps],
            seenSnapshots: [...value.seenSnapshots],
            lastHlc: value.lastHlc ? { ...value.lastHlc } : null,
          }
        : null;
    },
    async saveMeta(value) {
      meta.set(value.workspaceId, {
        ...value,
        seenOps: [...value.seenOps],
        seenSnapshots: [...value.seenSnapshots],
        lastHlc: value.lastHlc ? { ...value.lastHlc } : null,
      });
    },
    async loadState(workspaceId) {
      const value = state.get(workspaceId);
      return value ? (JSON.parse(JSON.stringify(value)) as SyncState) : null;
    },
    async saveState(workspaceId, value) {
      state.set(workspaceId, JSON.parse(JSON.stringify(value)) as SyncState);
    },
  };
}

function parseMeta(value: unknown, workspaceId: string): SyncLocalMeta | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<SyncLocalMeta>;
  if (candidate.workspaceId !== workspaceId) return null;
  const lastSeq =
    typeof candidate.lastSeq === 'number' &&
    Number.isSafeInteger(candidate.lastSeq) &&
    candidate.lastSeq >= 0
      ? candidate.lastSeq
      : 0;
  const lastHlc = isValidHlc(candidate.lastHlc) ? candidate.lastHlc : null;
  const seenOps = Array.isArray(candidate.seenOps)
    ? candidate.seenOps.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const seenSnapshots = Array.isArray(candidate.seenSnapshots)
    ? candidate.seenSnapshots.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return { workspaceId, lastSeq, lastHlc, seenOps, seenSnapshots };
}

export function createBrowserSyncStore(): SyncLocalStore {
  const fallbackMeta = new Map<string, SyncLocalMeta>();
  const fallbackState = new Map<string, SyncState>();
  return {
    async loadMeta(workspaceId) {
      try {
        const raw = window.localStorage.getItem(META_PREFIX + workspaceId);
        if (raw) {
          const parsed = parseMeta(JSON.parse(raw) as unknown, workspaceId);
          if (parsed) return parsed;
        }
      } catch {
        // fall through to in-memory fallback
      }
      const local = fallbackMeta.get(workspaceId);
      return local ? { ...local, seenOps: [...local.seenOps], seenSnapshots: [...local.seenSnapshots] } : null;
    },
    async saveMeta(value) {
      fallbackMeta.set(value.workspaceId, value);
      try {
        window.localStorage.setItem(
          META_PREFIX + value.workspaceId,
          JSON.stringify(value),
        );
      } catch {
        // Local storage may be unavailable or full; session memory still works.
      }
    },
    async loadState(workspaceId) {
      const cached = await loadSyncStateCache(workspaceId);
      if (cached) return cached.state;
      const local = fallbackState.get(workspaceId);
      return local ? (JSON.parse(JSON.stringify(local)) as SyncState) : null;
    },
    async saveState(workspaceId, state) {
      fallbackState.set(workspaceId, state);
      try {
        await saveSyncStateCache(workspaceId, state);
      } catch {
        // IndexedDB unavailable: keep the in-memory cache for this session.
      }
    },
  };
}
