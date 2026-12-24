import type {
  ActivityEntry,
  ActivityKind,
  DuplicatePair,
  HistoryState,
  Slide,
  SlideRepository,
  SlideVersion,
  TrashEntry,
  TrashSlideEntry,
  TrashSlideMeta,
  TrashVersionEntry,
} from './types.ts';
import { createSlideId } from './import.ts';
import { currentIdNamespace, currentSyncDeviceLabel } from './ids.ts';
import { normalizeDuplicateExclusions } from './duplicates.ts';
import { compareActivityOrder } from './sync/activity.ts';
import { resolveCurrentVersion } from './selection.ts';
import { nextVersionNumber } from './versions.ts';
import { normalizeSourceContext, sourceContextOf } from './source.ts';

const MAX_ACTIVITY_ENTRIES = 500;
let idCounter = 0;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function nextId(prefix: string, now: Date, used: Set<string>): string {
  let candidate = '';
  const namespace = currentIdNamespace();
  do {
    idCounter += 1;
    const stamp = now.getTime().toString(36);
    candidate = namespace
      ? `${prefix}-${stamp}-${namespace}-${idCounter}`
      : `${prefix}-${stamp}-${idCounter}`;
  } while (used.has(candidate));
  used.add(candidate);
  return candidate;
}

function activityOrigin(): { originDeviceId?: string; originDeviceLabel?: string } {
  const namespace = currentIdNamespace();
  if (!namespace) return {};
  const label = currentSyncDeviceLabel();
  return {
    originDeviceId: namespace,
    ...(label ? { originDeviceLabel: label } : {}),
  };
}

export function trashOf(repository: SlideRepository): TrashEntry[] {
  return repository.trash ?? [];
}

export function activityOf(repository: SlideRepository): ActivityEntry[] {
  return repository.activity ?? [];
}

function contentSnapshot(repository: SlideRepository): HistoryState {
  // Slides and trash entries are immutable values across library updates, so
  // shallow array copies give structural sharing without cloning previews.
  const snapshot: HistoryState = { slides: [...repository.slides] };
  if (repository.duplicateExclusions && repository.duplicateExclusions.length > 0) {
    snapshot.duplicateExclusions = repository.duplicateExclusions.map((pair) => ({ ...pair }));
  }
  if (repository.trash && repository.trash.length > 0) {
    snapshot.trash = [...repository.trash];
  }
  return snapshot;
}

function permanentFloor(entries: readonly ActivityEntry[]): number {
  let floor = 0;
  entries.forEach((entry, index) => {
    if (entry.permanent) floor = index + 1;
  });
  return floor;
}

function normalizedCursor(
  repository: SlideRepository,
  entries: readonly ActivityEntry[],
): number {
  const floor = permanentFloor(entries);
  const raw = repository.historyCursor;
  const cursor =
    typeof raw === 'number' && Number.isFinite(raw)
      ? Math.floor(raw)
      : entries.length;
  return Math.max(floor, Math.min(entries.length, Math.max(0, cursor)));
}

function replaceHistoryMeta(
  repository: SlideRepository,
  historyBase: HistoryState | undefined,
  historyCursor: number | undefined,
): SlideRepository {
  const {
    historyBase: _oldBase,
    historyCursor: _oldCursor,
    ...rest
  } = repository;
  return {
    ...rest,
    ...(historyBase !== undefined ? { historyBase } : {}),
    ...(historyCursor !== undefined ? { historyCursor } : {}),
  };
}

interface PreparedHistory {
  repository: SlideRepository;
  entriesBefore: number;
  base: HistoryState | undefined;
}

/**
 * Rewinds any forward branch and captures the pre-action state so a new
 * changelog step can be recorded and later reverted.
 */
function prepareHistoryForAction(repository: SlideRepository): PreparedHistory {
  const entries = activityOf(repository);
  const cursor = normalizedCursor(repository, entries);
  let kept = cursor < entries.length ? entries.slice(0, cursor) : [...entries];
  let base = repository.historyBase;
  if (kept.length === 0) {
    base = contentSnapshot(repository);
  } else if (
    cursor === entries.length &&
    kept[kept.length - 1]?.history === undefined
  ) {
    // Legacy entries recorded before history snapshots existed: seed the latest
    // applied entry with the current state so the next step is revertible.
    const state = contentSnapshot(repository);
    kept = kept.map((entry, index) =>
      index === kept.length - 1 ? { ...entry, history: state } : entry,
    );
  }
  if (permanentFloor(kept) > 0) base = undefined;
  const {
    activity: _activity,
    historyBase: _base,
    historyCursor: _cursor,
    ...rest
  } = repository;
  const prepared: SlideRepository = {
    ...rest,
    ...(kept.length > 0 ? { activity: kept } : {}),
    ...(base !== undefined ? { historyBase: base } : {}),
  };
  return { repository: prepared, entriesBefore: kept.length, base };
}

function finishActionHistory(
  result: SlideRepository,
  prepared: PreparedHistory,
  permanent = false,
): SlideRepository {
  const allEntries = activityOf(result);
  const newEntries = allEntries.slice(prepared.entriesBefore);
  if (newEntries.length === 0) return result;
  const snapshot = contentSnapshot(result);
  const groupId = newEntries[0]!.id;
  const lastNewIndex = allEntries.length - 1;
  let entries = allEntries.map((entry, index) => {
    if (index < prepared.entriesBefore) return entry;
    return {
      ...entry,
      groupId,
      ...(index === lastNewIndex ? { history: snapshot } : {}),
      ...(permanent && index === lastNewIndex ? { permanent: true } : {}),
    };
  });
  let base = prepared.base;
  let cursor = entries.length;
  if (permanent) {
    const floor = lastNewIndex + 1;
    entries = entries.map((entry, index) => {
      if (index >= floor - 1 || entry.history === undefined) return entry;
      const { history: _history, ...withoutHistory } = entry;
      return withoutHistory;
    });
    base = undefined;
  }
  if (entries.length > MAX_ACTIVITY_ENTRIES) {
    const drop = entries.length - MAX_ACTIVITY_ENTRIES;
    const droppedLast = entries[drop - 1];
    if (droppedLast?.history !== undefined) base = droppedLast.history;
    entries = entries.slice(drop);
    cursor -= drop;
    if (permanentFloor(entries) > 0) base = undefined;
  }
  const replaced = replaceActivity(result, entries);
  return replaceHistoryMeta(
    replaced,
    base,
    cursor < entries.length ? cursor : undefined,
  );
}

function applyHistoryState(
  repository: SlideRepository,
  state: HistoryState | undefined,
  cursor: number,
  now: Date,
): SlideRepository | null {
  if (!state) return null;
  const {
    slides: _slides,
    duplicateExclusions: _exclusions,
    trash: _trash,
    updatedAt: _updatedAt,
    historyCursor: _cursor,
    ...rest
  } = repository;
  const entries = activityOf(repository);
  return {
    ...rest,
    slides: [...state.slides],
    ...(state.duplicateExclusions !== undefined
      ? { duplicateExclusions: state.duplicateExclusions.map((pair) => ({ ...pair })) }
      : {}),
    ...(state.trash !== undefined ? { trash: [...state.trash] } : {}),
    updatedAt: now.toISOString(),
    ...(cursor < entries.length ? { historyCursor: cursor } : {}),
  };
}

export interface HistoryStatus {
  cursor: number;
  floor: number;
  total: number;
  canRevert: boolean;
  canForward: boolean;
  revertMessage?: string | undefined;
  forwardMessage?: string | undefined;
}

function revertTarget(
  repository: SlideRepository,
  entries: readonly ActivityEntry[],
  cursor: number,
  floor: number,
): { cursor: number; state: HistoryState; message: string } | null {
  if (cursor <= floor || cursor <= 0) return null;
  const lastIndex = cursor - 1;
  const last = entries[lastIndex];
  if (!last) return null;
  const groupId = last.groupId;
  let start = lastIndex;
  if (groupId !== undefined) {
    while (start > floor && entries[start - 1]?.groupId === groupId) start -= 1;
  }
  if (start < floor) start = floor;
  const state =
    start === 0 ? repository.historyBase : entries[start - 1]?.history;
  if (!state) return null;
  return { cursor: start, state, message: last.message };
}

function forwardTarget(
  entries: readonly ActivityEntry[],
  cursor: number,
): { cursor: number; state: HistoryState; message: string } | null {
  if (cursor >= entries.length) return null;
  const first = entries[cursor];
  if (!first) return null;
  const groupId = first.groupId;
  let end = cursor + 1;
  if (groupId !== undefined) {
    while (end < entries.length && entries[end]?.groupId === groupId) end += 1;
  }
  const last = entries[end - 1];
  if (!last?.history) return null;
  return { cursor: end, state: last.history, message: last.message };
}

export function historyStatusOf(repository: SlideRepository): HistoryStatus {
  const entries = activityOf(repository);
  const floor = permanentFloor(entries);
  const cursor = normalizedCursor(repository, entries);
  const revert = revertTarget(repository, entries, cursor, floor);
  const forward = forwardTarget(entries, cursor);
  return {
    cursor,
    floor,
    total: entries.length,
    canRevert: revert !== null,
    canForward: forward !== null,
    ...(revert ? { revertMessage: revert.message } : {}),
    ...(forward ? { forwardMessage: forward.message } : {}),
  };
}

/**
 * Records one local user action in the changelog with a revertible history
 * snapshot. `previous` keeps the pre-action base/cursor; `next` is the mutated
 * repository.
 */
export function recordLibraryAction(
  previous: SlideRepository,
  next: SlideRepository,
  message: string,
  kind: ActivityKind = 'change',
  now: Date = new Date(),
): SlideRepository {
  const prepared = prepareHistoryForAction(previous);
  const {
    activity: _oldActivity,
    historyBase: _oldBase,
    historyCursor: _oldCursor,
    ...rest
  } = next;
  const working: SlideRepository = {
    ...rest,
    ...(prepared.repository.activity !== undefined
      ? { activity: prepared.repository.activity }
      : {}),
    ...(prepared.repository.historyBase !== undefined
      ? { historyBase: prepared.repository.historyBase }
      : {}),
    ...(prepared.repository.historyCursor !== undefined
      ? { historyCursor: prepared.repository.historyCursor }
      : {}),
  };
  const usedActivity = idsOf(working).activity;
  const entry: ActivityEntry = {
    id: nextId('activity', now, usedActivity),
    at: now.toISOString(),
    ...activityOrigin(),
    kind,
    message,
  };
  const result = replaceActivity(working, [...activityOf(working), entry]);
  return finishActionHistory(result, prepared);
}

/**
 * Merges shared CRDT activity metadata into the local changelog while keeping
 * local history snapshots and pending local-only entries. New remote entries
 * receive local history snapshots so revert/forward keep working.
 */
export function mergeSyncedActivity(
  previous: SlideRepository,
  merged: SlideRepository,
  remoteActivity: readonly ActivityEntry[],
  syncedIds: ReadonlySet<string>,
): SlideRepository {
  const previousEntries = activityOf(previous);
  const previousById = new Map(previousEntries.map((entry) => [entry.id, entry]));
  const remoteEntries = [...remoteActivity]
    .sort(compareActivityOrder)
    .map((entry) => ({ ...entry }));
  const remoteIds = new Set(remoteEntries.map((entry) => entry.id));
  const localPending = previousEntries.filter(
    (entry) => !remoteIds.has(entry.id) && !syncedIds.has(entry.id),
  );
  const entries: ActivityEntry[] = remoteEntries.map(
    (entry) => previousById.get(entry.id) ?? entry,
  );
  entries.push(...localPending);

  const newRemoteIndexes = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => !previousById.has(entry.id) && remoteIds.has(entry.id))
    .map(({ index }) => index);

  let historyBase = previous.historyBase;
  let historyCursor = merged.historyCursor;
  if (newRemoteIndexes.length > 0) {
    const beforeSnapshot = contentSnapshot(previous);
    const afterSnapshot = contentSnapshot(merged);
    const firstIndex = newRemoteIndexes[0]!;
    if (firstIndex === 0) {
      if (historyBase === undefined) historyBase = beforeSnapshot;
    } else {
      const prior = entries[firstIndex - 1]!;
      if (prior.history === undefined) {
        entries[firstIndex - 1] = { ...prior, history: beforeSnapshot };
      }
    }
    newRemoteIndexes.forEach((index, order) => {
      const last = order === newRemoteIndexes.length - 1;
      entries[index] = {
        ...entries[index]!,
        history: last ? afterSnapshot : beforeSnapshot,
      };
    });
    historyCursor = undefined;
  } else {
    const idsChanged =
      entries.length !== previousEntries.length ||
      entries.some((entry, index) => entry.id !== previousEntries[index]?.id);
    if (idsChanged) {
      if (historyCursor !== undefined) {
        const keptBeforeCursor = previousEntries
          .slice(0, historyCursor)
          .filter((entry) => remoteIds.has(entry.id) || !syncedIds.has(entry.id)).length;
        historyCursor = keptBeforeCursor < entries.length ? keptBeforeCursor : undefined;
      }
      if (entries.length === 0) historyBase = undefined;
    }
  }

  const {
    activity: _oldActivity,
    historyBase: _oldBase,
    historyCursor: _oldCursor,
    ...rest
  } = merged;
  return {
    ...rest,
    ...(entries.length > 0 ? { activity: entries } : {}),
    ...(historyBase !== undefined ? { historyBase } : {}),
    ...(historyCursor !== undefined && historyCursor < entries.length
      ? { historyCursor }
      : {}),
  };
}

export interface HistoryNavigationOutcome {
  repository: SlideRepository;
  changed: boolean;
  message?: string | undefined;
}

/** Steps the library back one changelog action. */
export function revertLibraryHistory(
  repository: SlideRepository,
  now: Date = new Date(),
): HistoryNavigationOutcome {
  const entries = activityOf(repository);
  const floor = permanentFloor(entries);
  const cursor = normalizedCursor(repository, entries);
  const target = revertTarget(repository, entries, cursor, floor);
  if (!target) return { repository, changed: false };
  const applied = applyHistoryState(repository, target.state, target.cursor, now);
  if (!applied) return { repository, changed: false };
  return { repository: applied, changed: true, message: target.message };
}

/** Steps the library forward one reverted changelog action. */
export function forwardLibraryHistory(
  repository: SlideRepository,
  now: Date = new Date(),
): HistoryNavigationOutcome {
  const entries = activityOf(repository);
  const cursor = normalizedCursor(repository, entries);
  const target = forwardTarget(entries, cursor);
  if (!target) return { repository, changed: false };
  const applied = applyHistoryState(repository, target.state, target.cursor, now);
  if (!applied) return { repository, changed: false };
  return { repository: applied, changed: true, message: target.message };
}

function idsOf(repository: SlideRepository): {
  trash: Set<string>;
  activity: Set<string>;
} {
  return {
    trash: new Set(trashOf(repository).map((entry) => entry.id)),
    activity: new Set(activityOf(repository).map((entry) => entry.id)),
  };
}

function knownSlideIds(repository: SlideRepository): Set<string> {
  const ids = new Set(repository.slides.map((slide) => slide.id));
  for (const entry of trashOf(repository)) {
    if (entry.kind === 'slide') ids.add(entry.slide.id);
    else ids.add(entry.sourceSlideId);
  }
  return ids;
}

function freshSlideId(repository: SlideRepository): string {
  const known = knownSlideIds(repository);
  let id = createSlideId();
  while (known.has(id)) id = createSlideId();
  return id;
}

function appendActivity(
  repository: SlideRepository,
  entry: ActivityEntry,
): ActivityEntry[] {
  return [...activityOf(repository), entry].slice(-MAX_ACTIVITY_ENTRIES);
}

function replaceTrash(
  repository: SlideRepository,
  trash: TrashEntry[],
): SlideRepository {
  const { trash: _oldTrash, ...rest } = repository;
  return { ...rest, ...(trash.length > 0 ? { trash } : {}) };
}

function replaceActivity(
  repository: SlideRepository,
  activity: ActivityEntry[],
): SlideRepository {
  const { activity: _oldActivity, ...rest } = repository;
  return { ...rest, ...(activity.length > 0 ? { activity } : {}) };
}

function deckNameOfSlide(slide: Slide): string | undefined {
  return sourceContextOf(slide)?.deckName;
}

function deckNameOfVersion(version: SlideVersion): string | undefined {
  return normalizeSourceContext(version.sourceContext)?.deckName;
}

function slideMetaOf(slide: Slide): TrashSlideMeta {
  return {
    tagIds: [...slide.tagIds],
    ...(slide.tagLinks !== undefined
      ? { tagLinks: slide.tagLinks.map((link) => ({ ...link })) }
      : {}),
    ...(slide.tagSuggestions !== undefined
      ? { tagSuggestions: slide.tagSuggestions.map((suggestion) => ({ ...suggestion })) }
      : {}),
    ...(slide.dismissedTagIds !== undefined
      ? { dismissedTagIds: [...slide.dismissedTagIds] }
      : {}),
    visual: slide.visual,
    ...(slide.classificationOverrides !== undefined
      ? { classificationOverrides: { ...slide.classificationOverrides } }
      : {}),
    ...(slide.splitFrom !== undefined ? { splitFrom: { ...slide.splitFrom } } : {}),
    ...(slide.imageLabel !== undefined ? { imageLabel: slide.imageLabel } : {}),
  };
}

function exclusionsForSlide(
  repository: SlideRepository,
  slideId: string,
): DuplicatePair[] {
  const pairs = (repository.duplicateExclusions ?? []).filter(
    (pair) => pair.a === slideId || pair.b === slideId,
  );
  return normalizeDuplicateExclusions(pairs);
}

function makeSlideTrashEntry(
  slide: Slide,
  originalIndex: number,
  repository: SlideRepository,
  now: Date,
  usedTrashIds: Set<string>,
): TrashSlideEntry {
  const title = resolveCurrentVersion(slide)?.title ?? 'Untitled slide';
  const deckName = deckNameOfSlide(slide);
  const exclusions = exclusionsForSlide(repository, slide.id);
  return {
    kind: 'slide',
    id: nextId('trash', now, usedTrashIds),
    deletedAt: now.toISOString(),
    slide: clone(slide),
    originalIndex,
    originalNumber: slide.number,
    title,
    ...(deckName !== undefined ? { deckName } : {}),
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };
}

/** Builds a single-slide view for a trash entry, used for thumbnails/previews. */
export function slideForTrashEntry(entry: TrashEntry): Slide {
  if (entry.kind === 'slide') return entry.slide;
  const meta = entry.slideMeta;
  return {
    id: entry.sourceSlideId,
    number: entry.sourceSlideNumber,
    tagIds: [...meta.tagIds],
    ...(meta.tagLinks !== undefined
      ? { tagLinks: meta.tagLinks.map((link) => ({ ...link })) }
      : {}),
    ...(meta.tagSuggestions !== undefined
      ? { tagSuggestions: meta.tagSuggestions.map((suggestion) => ({ ...suggestion })) }
      : {}),
    ...(meta.dismissedTagIds !== undefined
      ? { dismissedTagIds: [...meta.dismissedTagIds] }
      : {}),
    visual: meta.visual,
    ...(meta.classificationOverrides !== undefined
      ? { classificationOverrides: { ...meta.classificationOverrides } }
      : {}),
    ...(meta.splitFrom !== undefined ? { splitFrom: { ...meta.splitFrom } } : {}),
    ...(meta.imageLabel !== undefined ? { imageLabel: meta.imageLabel } : {}),
    versions: [{ ...entry.version, body: [...entry.version.body] }],
    ...(entry.wasCurrent ? { currentVersionNumber: entry.version.version } : {}),
  };
}

export interface DeleteSlidesOutcome {
  repository: SlideRepository;
  entries: TrashSlideEntry[];
}

/** Moves one or more slides out of the pool and into Trash. */
export function deleteSlidesFromLibrary(
  repository: SlideRepository,
  slideIds: readonly string[],
  now: Date = new Date(),
): DeleteSlidesOutcome {
  const ids = new Set(slideIds.map((id) => id.trim()).filter((id) => id !== ''));
  if (ids.size === 0) return { repository, entries: [] };
  if (!repository.slides.some((slide) => ids.has(slide.id))) {
    return { repository, entries: [] };
  }
  const prepared = prepareHistoryForAction(repository);
  const working = prepared.repository;
  const usedTrashIds = idsOf(working).trash;
  const usedActivity = idsOf(working).activity;
  const entries: TrashSlideEntry[] = [];
  const activities: ActivityEntry[] = [];
  const remaining: Slide[] = [];

  working.slides.forEach((slide, index) => {
    if (!ids.has(slide.id)) {
      remaining.push(slide);
      return;
    }
    const entry = makeSlideTrashEntry(slide, index, working, now, usedTrashIds);
    entries.push(entry);
    activities.push({
      id: nextId('activity', now, usedActivity),
      at: now.toISOString(),
      ...activityOrigin(),
      kind: 'delete-slide',
      message: `Deleted slide “${entry.title}” (#${slide.number})`,
      slideId: slide.id,
      trashEntryId: entry.id,
    });
  });

  if (entries.length === 0) return { repository, entries: [] };

  const renumbered = remaining.map((slide, index) => ({ ...slide, number: index + 1 }));
  const validIds = new Set(renumbered.map((slide) => slide.id));
  const exclusions = normalizeDuplicateExclusions(working.duplicateExclusions, validIds);
  const { duplicateExclusions: _oldExclusions, ...withoutOldExclusions } = working;
  const result: SlideRepository = replaceTrash(
    replaceActivity(
      {
        ...withoutOldExclusions,
        slides: renumbered,
        ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
        updatedAt: now.toISOString(),
      },
      [...activityOf(working), ...activities],
    ),
    [...trashOf(working), ...entries],
  );
  return {
    repository: finishActionHistory(result, prepared),
    entries,
  };
}

export interface DeleteVersionOutcome {
  repository: SlideRepository;
  deleted: 'slide' | 'version' | null;
  entry?: TrashEntry | undefined;
  title?: string | undefined;
  slideId: string;
  versionNumber: number;
}

/**
 * Deletes a single version into Trash. Deleting a slide's only remaining
 * version trashes the whole slide instead of leaving an empty slide behind.
 */
export function deleteVersionFromLibrary(
  repository: SlideRepository,
  slideId: string,
  versionNumber: number,
  now: Date = new Date(),
): DeleteVersionOutcome {
  const initialSlide = repository.slides.find((entry) => entry.id === slideId);
  if (!initialSlide) {
    return { repository, deleted: null, slideId, versionNumber };
  }
  const initialSource = initialSlide.versions.find(
    (version) => version.version === versionNumber,
  );
  if (!initialSource) {
    return { repository, deleted: null, slideId, versionNumber };
  }
  if (initialSlide.versions.length === 1) {
    const result = deleteSlidesFromLibrary(repository, [slideId], now);
    const entry = result.entries[0];
    return {
      repository: result.repository,
      deleted: entry ? 'slide' : null,
      ...(entry ? { entry, title: entry.title } : {}),
      slideId,
      versionNumber,
    };
  }

  const prepared = prepareHistoryForAction(repository);
  const working = prepared.repository;
  const slide = working.slides.find((entry) => entry.id === slideId)!;
  const source = slide.versions.find((version) => version.version === versionNumber)!;
  const originalCurrent = resolveCurrentVersion(slide);
  const wasCurrent = originalCurrent?.version === versionNumber;
  const remainingVersions = slide.versions.filter(
    (version) => version.version !== versionNumber,
  );
  const activeRemaining = remainingVersions.filter((version) => !version.movedOffTo);
  const replacement = wasCurrent
    ? ([...activeRemaining]
        .filter((version) => version.version < versionNumber)
        .sort((a, b) => b.version - a.version)[0] ??
      [...activeRemaining].sort((a, b) => b.version - a.version)[0] ??
      [...remainingVersions].sort((a, b) => b.version - a.version)[0])
    : undefined;
  const desiredCurrent = wasCurrent ? replacement?.version : originalCurrent?.version;

  const { currentVersionNumber: _oldCurrent, ...slideRest } = slide;
  const updatedSlide: Slide = {
    ...slideRest,
    versions: remainingVersions,
    ...(desiredCurrent !== undefined ? { currentVersionNumber: desiredCurrent } : {}),
  };

  const usedTrashIds = idsOf(working).trash;
  const usedActivity = idsOf(working).activity;
  const title = originalCurrent?.title ?? source.title;
  const deckName = deckNameOfVersion(source);
  const entry: TrashVersionEntry = {
    kind: 'version',
    id: nextId('trash', now, usedTrashIds),
    deletedAt: now.toISOString(),
    sourceSlideId: slide.id,
    sourceSlideNumber: slide.number,
    sourceSlideTitle: title,
    versionNumber: source.version,
    wasCurrent,
    version: clone(source),
    slideMeta: slideMetaOf(slide),
    ...(deckName !== undefined ? { deckName } : {}),
  };
  const activity: ActivityEntry = {
    id: nextId('activity', now, usedActivity),
    at: now.toISOString(),
    ...activityOrigin(),
    kind: 'delete-version',
    message: `Deleted v${source.version} of “${title}”`,
    slideId: slide.id,
    versionNumber: source.version,
    trashEntryId: entry.id,
  };
  const result: SlideRepository = replaceTrash(
    replaceActivity(
      {
        ...working,
        slides: working.slides.map((slideEntry) =>
          slideEntry.id === slideId ? updatedSlide : slideEntry,
        ),
        updatedAt: now.toISOString(),
      },
      appendActivity(working, activity),
    ),
    [...trashOf(working), entry],
  );
  return {
    repository: finishActionHistory(result, prepared),
    deleted: 'version',
    entry,
    title,
    slideId,
    versionNumber,
  };
}

export interface RestoreTrashOutcome {
  repository: SlideRepository;
  restored:
    | {
        kind: 'slide' | 'version';
        title: string;
        slideId: string;
        versionNumber?: number | undefined;
        asNewSlide?: boolean | undefined;
      }
    | null;
  reason?: string | undefined;
}

/** Restores one Trash entry (slide or version) back into the library. */
export function restoreTrashEntryInLibrary(
  repository: SlideRepository,
  trashEntryId: string,
  now: Date = new Date(),
): RestoreTrashOutcome {
  const initialTrash = trashOf(repository);
  const initialEntry = initialTrash.find((candidate) => candidate.id === trashEntryId);
  if (!initialEntry) return { repository, restored: null };
  const prepared = prepareHistoryForAction(repository);
  const working = prepared.repository;
  const trash = trashOf(working);
  const entry = trash.find((candidate) => candidate.id === trashEntryId)!;
  const usedActivity = idsOf(working).activity;
  const at = now.toISOString();
  const nextTrash = trash.filter((candidate) => candidate.id !== entry.id);

  if (entry.kind === 'slide') {
    const existingIds = new Set(working.slides.map((slide) => slide.id));
    const restoredSlide = clone(entry.slide);
    if (existingIds.has(restoredSlide.id)) {
      restoredSlide.id = freshSlideId(working);
    }
    const slides = [...working.slides];
    const insertAt = Math.max(0, Math.min(entry.originalIndex, slides.length));
    slides.splice(insertAt, 0, restoredSlide);
    const renumbered = slides.map((slide, index) => ({ ...slide, number: index + 1 }));
    const validIds = new Set(renumbered.map((slide) => slide.id));
    const exclusions = normalizeDuplicateExclusions(
      [...(working.duplicateExclusions ?? []), ...(entry.duplicateExclusions ?? [])],
      validIds,
    );
    const activity: ActivityEntry = {
      id: nextId('activity', now, usedActivity),
      at,
      ...activityOrigin(),
      kind: 'restore-slide',
      message: `Restored slide “${entry.title}”`,
      slideId: restoredSlide.id,
    };
    const { duplicateExclusions: _oldExclusions, ...rest } = replaceTrash(
      replaceActivity(
        { ...working, slides: renumbered, updatedAt: at },
        appendActivity(working, activity),
      ),
      nextTrash,
    );
    const result: SlideRepository = {
      ...rest,
      ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
    };
    return {
      repository: finishActionHistory(result, prepared),
      restored: { kind: 'slide', title: entry.title, slideId: restoredSlide.id },
    };
  }

  // Version entry
  const sourceSlide = working.slides.find((slide) => slide.id === entry.sourceSlideId);
  const versionCopy = clone(entry.version);

  if (sourceSlide) {
    const numberTaken = sourceSlide.versions.some(
      (version) => version.version === entry.versionNumber,
    );
    const targetNumber = numberTaken ? nextVersionNumber(sourceSlide) : entry.versionNumber;
    const restoredVersion: SlideVersion = {
      ...versionCopy,
      version: targetNumber,
      body: [...versionCopy.body],
    };
    const originalCurrent = resolveCurrentVersion(sourceSlide);
    const versions = [...sourceSlide.versions, restoredVersion].sort(
      (a, b) => a.version - b.version,
    );
    const desiredCurrent =
      entry.wasCurrent && !restoredVersion.movedOffTo
        ? restoredVersion.version
        : originalCurrent?.version;
    const { currentVersionNumber: _oldCurrent, ...slideRest } = sourceSlide;
    const updatedSlide: Slide = {
      ...slideRest,
      versions,
      ...(desiredCurrent !== undefined ? { currentVersionNumber: desiredCurrent } : {}),
    };
    const activity: ActivityEntry = {
      id: nextId('activity', now, usedActivity),
      at,
      ...activityOrigin(),
      kind: 'restore-version',
      message:
        targetNumber === entry.versionNumber
          ? `Restored v${entry.versionNumber} of “${entry.sourceSlideTitle}”`
          : `Restored v${entry.versionNumber} as v${targetNumber} of “${entry.sourceSlideTitle}”`,
      slideId: sourceSlide.id,
      versionNumber: targetNumber,
    };
    const result = replaceTrash(
      replaceActivity(
        {
          ...working,
          slides: working.slides.map((slide) =>
            slide.id === sourceSlide.id ? updatedSlide : slide,
          ),
          updatedAt: at,
        },
        appendActivity(working, activity),
      ),
      nextTrash,
    );
    return {
      repository: finishActionHistory(result, prepared),
      restored: {
        kind: 'version',
        title: entry.sourceSlideTitle,
        slideId: sourceSlide.id,
        versionNumber: targetNumber,
      },
    };
  }

  // Source slide is gone: restore the version as a new single-version slide.
  const meta = entry.slideMeta;
  const nextNumber =
    working.slides.reduce((maximum, slide) => Math.max(maximum, slide.number), 0) + 1;
  const newSlideId = freshSlideId(working);
  const { movedOffTo: _movedOff, ...newVersion } = versionCopy;
  const newSlide: Slide = {
    id: newSlideId,
    number: nextNumber,
    tagIds: [...meta.tagIds],
    ...(meta.tagLinks !== undefined
      ? { tagLinks: meta.tagLinks.map((link) => ({ ...link })) }
      : {}),
    ...(meta.tagSuggestions !== undefined
      ? { tagSuggestions: meta.tagSuggestions.map((suggestion) => ({ ...suggestion })) }
      : {}),
    ...(meta.dismissedTagIds !== undefined
      ? { dismissedTagIds: [...meta.dismissedTagIds] }
      : {}),
    visual: meta.visual,
    ...(meta.classificationOverrides !== undefined
      ? { classificationOverrides: { ...meta.classificationOverrides } }
      : {}),
    ...(meta.splitFrom !== undefined ? { splitFrom: { ...meta.splitFrom } } : {}),
    ...(meta.imageLabel !== undefined ? { imageLabel: meta.imageLabel } : {}),
    versions: [{ ...newVersion, version: 1 }],
  };
  const activity: ActivityEntry = {
    id: nextId('activity', now, usedActivity),
    at,
    ...activityOrigin(),
    kind: 'restore-version',
    message: `Restored v${entry.versionNumber} of “${entry.sourceSlideTitle}” as a new slide`,
    slideId: newSlideId,
  };
  const result = replaceTrash(
    replaceActivity(
      {
        ...working,
        slides: [...working.slides, newSlide],
        updatedAt: at,
      },
      appendActivity(working, activity),
    ),
    nextTrash,
  );
  return {
    repository: finishActionHistory(result, prepared),
    restored: {
      kind: 'version',
      title: entry.sourceSlideTitle,
      slideId: newSlideId,
      versionNumber: 1,
      asNewSlide: true,
    },
  };
}

/** Permanently removes all Trash payloads while keeping an activity record. */
export function emptyTrashInLibrary(
  repository: SlideRepository,
  now: Date = new Date(),
): SlideRepository {
  const initialTrash = trashOf(repository);
  if (initialTrash.length === 0) return repository;
  const prepared = prepareHistoryForAction(repository);
  const working = prepared.repository;
  const trash = trashOf(working);
  const usedActivity = idsOf(working).activity;
  const at = now.toISOString();
  const activity: ActivityEntry = {
    id: nextId('activity', now, usedActivity),
    at,
    ...activityOrigin(),
    kind: 'empty-trash',
    message: `Emptied trash (${trash.length} item${trash.length === 1 ? '' : 's'} permanently deleted)`,
  };
  const { trash: _oldTrash, ...rest } = working;
  const result = replaceActivity(
    { ...rest, updatedAt: at },
    appendActivity(working, activity),
  );
  return finishActionHistory(result, prepared, true);
}

/**
 * Adds already-removed merge-away slides to Trash and records the merge.
 * Pass the pre-merge library as `before` when the post-merge repository has
 * already been produced, so revert can restore the pre-merge state.
 */
export function trashMergedSlides(
  repository: SlideRepository,
  removed: readonly { slide: Slide; originalIndex: number }[],
  targetTitle: string,
  now: Date = new Date(),
  before: SlideRepository = repository,
): SlideRepository {
  if (removed.length === 0) return repository;
  const prepared = prepareHistoryForAction(before);
  const preparedMeta = prepared.repository;
  const {
    activity: _oldActivity,
    historyBase: _oldBase,
    historyCursor: _oldCursor,
    ...repositoryRest
  } = repository;
  const working: SlideRepository = {
    ...repositoryRest,
    ...(preparedMeta.activity !== undefined
      ? { activity: preparedMeta.activity }
      : {}),
    ...(preparedMeta.historyBase !== undefined
      ? { historyBase: preparedMeta.historyBase }
      : {}),
  };
  const usedTrashIds = idsOf(working).trash;
  const usedActivity = idsOf(working).activity;
  const entries: TrashSlideEntry[] = [];
  const activities: ActivityEntry[] = [];
  for (const item of removed) {
    const title = resolveCurrentVersion(item.slide)?.title ?? 'Untitled slide';
    const deckName = deckNameOfSlide(item.slide);
    const entry: TrashSlideEntry = {
      kind: 'slide',
      id: nextId('trash', now, usedTrashIds),
      deletedAt: now.toISOString(),
      slide: clone(item.slide),
      originalIndex: item.originalIndex,
      originalNumber: item.slide.number,
      title,
      ...(deckName !== undefined ? { deckName } : {}),
      reason: `merged into “${targetTitle}”`,
    };
    entries.push(entry);
    activities.push({
      id: nextId('activity', now, usedActivity),
      at: now.toISOString(),
      ...activityOrigin(),
      kind: 'merge-slide',
      message: `Merged slide “${title}” into “${targetTitle}”`,
      slideId: item.slide.id,
      trashEntryId: entry.id,
    });
  }
  const result = replaceTrash(
    replaceActivity(
      { ...working, updatedAt: now.toISOString() },
      [...activityOf(working), ...activities],
    ),
    [...trashOf(working), ...entries],
  );
  return finishActionHistory(result, prepared);
}
