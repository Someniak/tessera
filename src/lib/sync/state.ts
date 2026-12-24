import type {
  ActivitySyncValue,
  DuplicatePair,
  MovedOffVersionInfo,
  SlideContentType,
  SlidePreview,
  SlideRole,
  SlideSource,
  SlideSourceContext,
  SlideSplitOrigin,
  SlideVisual,
  TagSignal,
  TrashEntry,
  VersionClassification,
} from '../types.ts';
import type { ClassifierSettings } from '../classify.ts';
import type { AutoTagSettings } from '../autotag.ts';
import { canonicalJson } from './canonical.ts';
import { SYNC_FORMAT_VERSION, SYNC_STATE_FORMAT } from './constants.ts';
import { compareHlc, compareStamped } from './hlc.ts';
import type { Hlc } from './hlc.ts';
import { sha256Text } from './sha256.ts';

/** A last-writer-wins register ordered by (HLC, op id, canonical value). */
export interface LwwValue<T> {
  hlc: Hlc;
  opId: string;
  value: T;
}

/** One observed-remove add dot; the add id is the map key. */
export interface OrAdd<T> {
  hlc: Hlc;
  value: T;
}

/**
 * Observed-remove / add-wins set. `adds` holds every addition dot; `removed`
 * holds the ids of addition dots observed by remove operations. A dot is live
 * iff it is present in `adds` and absent from `removed`. Concurrent unobserved
 * adds therefore survive a remove (add-wins).
 */
export interface OrSetState<T> {
  adds: Record<string, OrAdd<T>>;
  removed: Record<string, true>;
}

export interface VersionValue {
  updatedAt: string;
  title: string;
  body: string[];
  preview?: SlidePreview | undefined;
  source?: SlideSource | undefined;
  classification?: VersionClassification | undefined;
  sourceContext?: SlideSourceContext | undefined;
  contentHash?: string | undefined;
  sourceBlobHash?: string | undefined;
  notes?: string[] | undefined;
  pinned?: boolean | undefined;
  note?: string | undefined;
}

export interface TagLinkValue {
  tagId: string;
  source: 'manual' | 'auto';
  signal?: TagSignal | undefined;
  score?: number | undefined;
}

export interface SuggestionValue {
  tagId: string;
  signal: TagSignal;
  score: number;
  label?: string | undefined;
}

export interface DismissalValue {
  tagId: string;
}

export interface ExclusionValue {
  a: string;
  b: string;
}

export interface SplitMarkersValue {
  splitFrom: SlideSplitOrigin | null;
  /** Moved-off markers keyed by canonical version content key. */
  movedOffTo: Record<string, MovedOffVersionInfo>;
}

export interface SyncSettingsState {
  classifier?: LwwValue<ClassifierSettings> | null;
  autoTag?: LwwValue<AutoTagSettings> | null;
}

export interface TagCrdtState {
  id: string;
  exists: LwwValue<boolean> | null;
  deletedAt: Hlc | null;
  createdHlc: Hlc | null;
  title: LwwValue<string> | null;
  aliases: LwwValue<string[]> | null;
}

export interface SlideCrdtState {
  id: string;
  /** Liveness LWW register; slide.restore can explicitly set it back to true. */
  exists: LwwValue<boolean> | null;
  /** Historical delete marker retained for format compatibility; liveness uses exists. */
  deleted: boolean;
  deletedAt: Hlc | null;
  createdHlc: Hlc | null;
  createOrder: number;
  createOpId: string;
  visual: LwwValue<SlideVisual> | null;
  imageLabel: LwwValue<string | null> | null;
  overrideRole: LwwValue<SlideRole | null> | null;
  overrideContentType: LwwValue<SlideContentType | null> | null;
  versions: OrSetState<VersionValue>;
  tagLinks: OrSetState<TagLinkValue>;
  suggestions: OrSetState<SuggestionValue>;
  dismissals: OrSetState<DismissalValue>;
  /** Explicit default version key; null/absent follows latest live version. */
  currentVersionKey?: LwwValue<string | null> | null;
  /** Synced split/return markers. */
  splitMarkers?: LwwValue<SplitMarkersValue> | null;
}

export interface LibraryCrdtState {
  id: string;
  exists: LwwValue<boolean> | null;
  /** Permanent delete tombstone for library and concurrent edits. */
  deleted: boolean;
  deletedAt: Hlc | null;
  createdHlc: Hlc | null;
  maxHlc: Hlc | null;
  name: LwwValue<string> | null;
  tags: Record<string, TagCrdtState>;
  slides: Record<string, SlideCrdtState>;
  exclusions: OrSetState<ExclusionValue>;
  /** Shared changelog metadata keyed by activity id; null value = removed. */
  activity?: Record<string, LwwValue<ActivitySyncValue | null>> | undefined;
  /** Shared trash/version-delete payloads keyed by trash entry id; null = removed. */
  trash?: Record<string, LwwValue<TrashEntry | null>> | undefined;
  /** Changelog undo/redo cursor; null/absent means at the tip. */
  historyCursor?: LwwValue<number | null> | null;
}

export interface SyncState {
  format: typeof SYNC_STATE_FORMAT;
  version: typeof SYNC_FORMAT_VERSION;
  libraries: Record<string, LibraryCrdtState>;
  /** App-level LWW settings, optional for compatibility with older state caches. */
  settings?: SyncSettingsState | undefined;
}

export function emptyOrSet<T>(): OrSetState<T> {
  return { adds: {}, removed: {} };
}

export function emptyTagState(id: string): TagCrdtState {
  return {
    id,
    exists: null,
    deletedAt: null,
    createdHlc: null,
    title: null,
    aliases: null,
  };
}

export function emptySlideState(id: string): SlideCrdtState {
  return {
    id,
    exists: null,
    deleted: false,
    deletedAt: null,
    createdHlc: null,
    createOrder: Number.MAX_SAFE_INTEGER,
    createOpId: '',
    visual: null,
    imageLabel: null,
    overrideRole: null,
    overrideContentType: null,
    versions: emptyOrSet<VersionValue>(),
    tagLinks: emptyOrSet<TagLinkValue>(),
    suggestions: emptyOrSet<SuggestionValue>(),
    dismissals: emptyOrSet<DismissalValue>(),
  };
}

export function emptyLibraryState(id: string): LibraryCrdtState {
  return {
    id,
    exists: null,
    deleted: false,
    deletedAt: null,
    createdHlc: null,
    maxHlc: null,
    name: null,
    tags: {},
    slides: {},
    exclusions: emptyOrSet<ExclusionValue>(),
  };
}

export function emptySyncState(): SyncState {
  return {
    format: SYNC_STATE_FORMAT,
    version: SYNC_FORMAT_VERSION,
    libraries: {},
  };
}

export function lwwSet<T>(
  current: LwwValue<T> | null | undefined,
  hlc: Hlc,
  opId: string,
  value: T,
): LwwValue<T> {
  const next: LwwValue<T> = { hlc, opId, value };
  if (current && compareStamped(next, current) <= 0) return current;
  return next;
}

export function orSetAdd<T>(
  set: OrSetState<T>,
  addId: string,
  hlc: Hlc,
  value: T,
): void {
  const existing = set.adds[addId];
  if (!existing) {
    set.adds[addId] = { hlc, value };
    return;
  }
  const existingStamp = { hlc: existing.hlc, opId: addId, value: existing.value };
  const nextStamp = { hlc, opId: addId, value };
  if (compareStamped(nextStamp, existingStamp) > 0) {
    set.adds[addId] = { hlc, value };
  }
}

export function orSetRemove<T>(set: OrSetState<T>, addId: string): void {
  if (addId.trim() !== '') set.removed[addId] = true;
}

export interface LiveOrEntry<T> {
  addId: string;
  hlc: Hlc;
  value: T;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function liveEntries<T>(set: OrSetState<T>): LiveOrEntry<T>[] {
  const entries: LiveOrEntry<T>[] = [];
  for (const [addId, add] of Object.entries(set.adds)) {
    if (set.removed[addId]) continue;
    entries.push({ addId, hlc: add.hlc, value: add.value });
  }
  return entries.sort(
    (a, b) =>
      compareHlc(a.hlc, b.hlc) ||
      compareText(a.addId, b.addId) ||
      compareText(canonicalJson(a.value), canonicalJson(b.value)),
  );
}

export function isLibraryLive(library: LibraryCrdtState): boolean {
  return !library.deleted && library.exists?.value === true;
}

export function isTagLive(tag: TagCrdtState): boolean {
  return tag.exists?.value === true;
}

export function isSlideLive(slide: SlideCrdtState): boolean {
  return slide.exists?.value === true;
}

/** True when an add dot predates a tag delete and must not resurface. */
export function isAddAfterTagDelete(
  tag: TagCrdtState | undefined,
  addHlc: Hlc,
): boolean {
  if (!tag || !tag.deletedAt) return true;
  return compareHlc(addHlc, tag.deletedAt) > 0;
}

/* --------------------------------------------------------------------------
 * Observed-dot selectors (used by clients to build remove/dismiss ops)
 * ------------------------------------------------------------------------ */

export function observedTagLinkAddIds(
  state: SyncState,
  libraryId: string,
  slideId: string,
  tagId: string,
  source?: 'manual' | 'auto',
): string[] {
  const slide = state.libraries[libraryId]?.slides[slideId];
  if (!slide) return [];
  return liveEntries(slide.tagLinks)
    .filter(
      (entry) =>
        entry.value.tagId === tagId &&
        (source === undefined || entry.value.source === source),
    )
    .map((entry) => entry.addId);
}

export function observedAllTagLinkAddIds(
  state: SyncState,
  libraryId: string,
  slideId: string,
): string[] {
  const slide = state.libraries[libraryId]?.slides[slideId];
  if (!slide) return [];
  return liveEntries(slide.tagLinks).map((entry) => entry.addId);
}

export function observedSuggestionAddIds(
  state: SyncState,
  libraryId: string,
  slideId: string,
  tagId?: string,
): string[] {
  const slide = state.libraries[libraryId]?.slides[slideId];
  if (!slide) return [];
  return liveEntries(slide.suggestions)
    .filter((entry) => tagId === undefined || entry.value.tagId === tagId)
    .map((entry) => entry.addId);
}

export function observedDismissalAddIds(
  state: SyncState,
  libraryId: string,
  slideId: string,
  tagId?: string,
): string[] {
  const slide = state.libraries[libraryId]?.slides[slideId];
  if (!slide) return [];
  return liveEntries(slide.dismissals)
    .filter((entry) => tagId === undefined || entry.value.tagId === tagId)
    .map((entry) => entry.addId);
}

export function observedExclusionAddIds(
  state: SyncState,
  libraryId: string,
  a: string,
  b: string,
): string[] {
  const library = state.libraries[libraryId];
  if (!library) return [];
  const pair = canonicalPairValue(a, b);
  if (!pair) return [];
  return liveEntries(library.exclusions)
    .filter((entry) => entry.value.a === pair.a && entry.value.b === pair.b)
    .map((entry) => entry.addId);
}

export function canonicalPairValue(
  a: string,
  b: string,
): ExclusionValue | undefined {
  const left = a.trim();
  const right = b.trim();
  if (left === '' || right === '' || left === right) return undefined;
  return left < right ? { a: left, b: right } : { a: right, b: left };
}

/* --------------------------------------------------------------------------
 * CRDT state join (used for multiple snapshot base layers)
 * ------------------------------------------------------------------------ */

function joinLwwNullable<T>(
  a: LwwValue<T> | null,
  b: LwwValue<T> | null,
): LwwValue<T> | null {
  if (!a) return b;
  if (!b) return a;
  return compareStamped(a, b) >= 0 ? a : b;
}

function joinMaxNullable(a: Hlc | null, b: Hlc | null): Hlc | null {
  if (!a) return b;
  if (!b) return a;
  return compareHlc(a, b) >= 0 ? a : b;
}

function joinMinNullable(a: Hlc | null, b: Hlc | null): Hlc | null {
  if (!a) return b;
  if (!b) return a;
  return compareHlc(a, b) <= 0 ? a : b;
}

function joinOrSet<T>(a: OrSetState<T>, b: OrSetState<T>): OrSetState<T> {
  const adds: Record<string, OrAdd<T>> = {};
  for (const [id, add] of Object.entries(a.adds)) adds[id] = add;
  for (const [id, add] of Object.entries(b.adds)) {
    const existing = adds[id];
    if (!existing) {
      adds[id] = add;
      continue;
    }
    const left = { hlc: existing.hlc, opId: id, value: existing.value };
    const right = { hlc: add.hlc, opId: id, value: add.value };
    if (compareStamped(right, left) > 0) adds[id] = add;
  }
  const removed: Record<string, true> = { ...a.removed, ...b.removed };
  return { adds, removed };
}

function joinTag(a: TagCrdtState, b: TagCrdtState): TagCrdtState {
  return {
    id: a.id,
    exists: joinLwwNullable(a.exists, b.exists),
    deletedAt: joinMaxNullable(a.deletedAt, b.deletedAt),
    createdHlc: joinMinNullable(a.createdHlc, b.createdHlc),
    title: joinLwwNullable(a.title, b.title),
    aliases: joinLwwNullable(a.aliases, b.aliases),
  };
}

function creationKeyOf(slide: SlideCrdtState): {
  hlc: Hlc | null;
  opId: string;
  order: number;
} {
  return {
    hlc: slide.createdHlc,
    opId: slide.createOpId,
    order: slide.createOrder,
  };
}

function compareCreation(
  a: SlideCrdtState,
  b: SlideCrdtState,
): number {
  const left = creationKeyOf(a);
  const right = creationKeyOf(b);
  if (left.hlc && right.hlc) {
    const hlcOrder = compareHlc(left.hlc, right.hlc);
    if (hlcOrder !== 0) return hlcOrder;
  } else if (left.hlc && !right.hlc) {
    return -1;
  } else if (!left.hlc && right.hlc) {
    return 1;
  }
  return (
    compareText(left.opId, right.opId) ||
    left.order - right.order ||
    compareText(a.id, b.id)
  );
}

function joinSlide(a: SlideCrdtState, b: SlideCrdtState): SlideCrdtState {
  const earlier = compareCreation(a, b) <= 0 ? a : b;
  const currentVersionKey = joinLwwNullable(
    a.currentVersionKey ?? null,
    b.currentVersionKey ?? null,
  );
  const splitMarkers = joinLwwNullable(
    a.splitMarkers ?? null,
    b.splitMarkers ?? null,
  );
  return {
    id: a.id,
    exists: joinLwwNullable(a.exists, b.exists),
    deleted: a.deleted || b.deleted,
    deletedAt: joinMaxNullable(a.deletedAt, b.deletedAt),
    createdHlc: earlier.createdHlc,
    createOrder: earlier.createOrder,
    createOpId: earlier.createOpId,
    visual: joinLwwNullable(a.visual, b.visual),
    imageLabel: joinLwwNullable(a.imageLabel, b.imageLabel),
    overrideRole: joinLwwNullable(a.overrideRole, b.overrideRole),
    overrideContentType: joinLwwNullable(
      a.overrideContentType,
      b.overrideContentType,
    ),
    versions: joinOrSet(a.versions, b.versions),
    tagLinks: joinOrSet(a.tagLinks, b.tagLinks),
    suggestions: joinOrSet(a.suggestions, b.suggestions),
    dismissals: joinOrSet(a.dismissals, b.dismissals),
    ...(currentVersionKey ? { currentVersionKey } : {}),
    ...(splitMarkers ? { splitMarkers } : {}),
  };
}

function joinLibrary(
  a: LibraryCrdtState,
  b: LibraryCrdtState,
): LibraryCrdtState {
  const tags: Record<string, TagCrdtState> = {};
  for (const [id, tag] of Object.entries(a.tags)) tags[id] = tag;
  for (const [id, tag] of Object.entries(b.tags)) {
    const existing = tags[id];
    tags[id] = existing ? joinTag(existing, tag) : tag;
  }
  const slides: Record<string, SlideCrdtState> = {};
  for (const [id, slide] of Object.entries(a.slides)) slides[id] = slide;
  for (const [id, slide] of Object.entries(b.slides)) {
    const existing = slides[id];
    slides[id] = existing ? joinSlide(existing, slide) : slide;
  }
  const activity: Record<string, LwwValue<ActivitySyncValue | null>> = {};
  for (const [id, register] of Object.entries(a.activity ?? {})) activity[id] = register;
  for (const [id, register] of Object.entries(b.activity ?? {})) {
    activity[id] = joinLwwNullable(activity[id] ?? null, register) ?? register;
  }
  const trash: Record<string, LwwValue<TrashEntry | null>> = {};
  for (const [id, register] of Object.entries(a.trash ?? {})) trash[id] = register;
  for (const [id, register] of Object.entries(b.trash ?? {})) {
    trash[id] = joinLwwNullable(trash[id] ?? null, register) ?? register;
  }
  const historyCursor = joinLwwNullable(
    a.historyCursor ?? null,
    b.historyCursor ?? null,
  );
  return {
    id: a.id,
    exists: joinLwwNullable(a.exists, b.exists),
    deleted: a.deleted || b.deleted,
    deletedAt: joinMaxNullable(a.deletedAt, b.deletedAt),
    createdHlc: joinMinNullable(a.createdHlc, b.createdHlc),
    maxHlc: joinMaxNullable(a.maxHlc, b.maxHlc),
    name: joinLwwNullable(a.name, b.name),
    tags,
    slides,
    exclusions: joinOrSet(a.exclusions, b.exclusions),
    ...(Object.keys(activity).length > 0 ? { activity } : {}),
    ...(Object.keys(trash).length > 0 ? { trash } : {}),
    ...(historyCursor ? { historyCursor } : {}),
  };
}

function joinSettings(
  a: SyncSettingsState | undefined,
  b: SyncSettingsState | undefined,
): SyncSettingsState | undefined {
  if (!a && !b) return undefined;
  const classifier = joinLwwNullable(
    a?.classifier ?? null,
    b?.classifier ?? null,
  );
  const autoTag = joinLwwNullable(
    a?.autoTag ?? null,
    b?.autoTag ?? null,
  );
  if (!classifier && !autoTag) return undefined;
  return {
    ...(classifier ? { classifier } : {}),
    ...(autoTag ? { autoTag } : {}),
  };
}

export function joinSyncState(a: SyncState, b: SyncState): SyncState {
  const libraries: Record<string, LibraryCrdtState> = {};
  for (const [id, library] of Object.entries(a.libraries)) {
    libraries[id] = library;
  }
  for (const [id, library] of Object.entries(b.libraries)) {
    const existing = libraries[id];
    libraries[id] = existing ? joinLibrary(existing, library) : library;
  }
  const settings = joinSettings(a.settings, b.settings);
  return {
    format: SYNC_STATE_FORMAT,
    version: SYNC_FORMAT_VERSION,
    libraries,
    ...(settings ? { settings } : {}),
  };
}

/** Stable SHA-256 hash of the canonical CRDT state. */
export function hashSyncState(state: SyncState): string {
  return sha256Text(canonicalJson(state));
}

/** Canonical duplicate pair for projection/hashing. */
export function normalizeProjectedPair(
  value: ExclusionValue,
): DuplicatePair | undefined {
  const pair = canonicalPairValue(value.a, value.b);
  return pair ? { a: pair.a, b: pair.b } : undefined;
}
