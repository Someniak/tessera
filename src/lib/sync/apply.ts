import type {
  ActivitySyncValue,
  MovedOffVersionInfo,
  SlideContentType,
  SlideRole,
  SlideSplitOrigin,
  SlideVisual,
  TrashEntry,
} from '../types.ts';
import { normalizeClassifierSettings } from '../classify.ts';
import { normalizeAutoTagSettings } from '../autotag.ts';
import { clampScore, isTagSignal } from '../tags.ts';
import { normalizeSpeakerNotes, normalizeVersionNote } from '../versionMeta.ts';
import { canonicalJson, cloneJson } from './canonical.ts';
import { compareHlc } from './hlc.ts';
import { sha256Text } from './sha256.ts';
import type { Hlc } from './hlc.ts';
import type {
  OpPayloadMap,
  SlideImportInput,
  SyncOp,
  VersionInput,
} from './ops.ts';
import {
  canonicalPairValue,
  emptyLibraryState,
  emptySlideState,
  emptyTagState,
  liveEntries,
  lwwSet,
  orSetAdd,
  orSetRemove,
  type LibraryCrdtState,
  type SlideCrdtState,
  type SplitMarkersValue,
  type SuggestionValue,
  type SyncState,
  type TagCrdtState,
  type TagLinkValue,
  type VersionValue,
} from './state.ts';

function ensureLibrary(state: SyncState, libraryId: string): LibraryCrdtState {
  const existing = state.libraries[libraryId];
  if (existing) return existing;
  const created = emptyLibraryState(libraryId);
  state.libraries[libraryId] = created;
  return created;
}

function ensureTag(library: LibraryCrdtState, tagId: string): TagCrdtState {
  const existing = library.tags[tagId];
  if (existing) return existing;
  const created = emptyTagState(tagId);
  library.tags[tagId] = created;
  return created;
}

function ensureSlide(library: LibraryCrdtState, slideId: string): SlideCrdtState {
  const existing = library.slides[slideId];
  if (existing) return existing;
  const created = emptySlideState(slideId);
  library.slides[slideId] = created;
  return created;
}

function touchLibrary(library: LibraryCrdtState, hlc: Hlc): void {
  if (!library.maxHlc || compareHlc(hlc, library.maxHlc) > 0) {
    library.maxHlc = hlc;
  }
}

function maxNullableHlc(a: Hlc | null, b: Hlc): Hlc {
  if (!a) return b;
  return compareHlc(b, a) > 0 ? b : a;
}

function minNullableHlc(a: Hlc | null, b: Hlc): Hlc {
  if (!a) return b;
  return compareHlc(b, a) < 0 ? b : a;
}

function compareCreationKey(
  a: { hlc: Hlc; opId: string; order: number },
  b: { hlc: Hlc; opId: string; order: number },
): number {
  const hlcOrder = compareHlc(a.hlc, b.hlc);
  if (hlcOrder !== 0) return hlcOrder;
  if (a.opId !== b.opId) return a.opId < b.opId ? -1 : 1;
  return a.order - b.order;
}

function setSlideCreation(
  slide: SlideCrdtState,
  hlc: Hlc,
  opId: string,
  order: number,
): void {
  const next = { hlc, opId, order };
  if (slide.createdHlc) {
    const existing = {
      hlc: slide.createdHlc,
      opId: slide.createOpId,
      order: slide.createOrder,
    };
    if (compareCreationKey(next, existing) >= 0) return;
  }
  slide.createdHlc = hlc;
  slide.createOpId = opId;
  slide.createOrder = order;
}

function normaliseLink(value: {
  tagId: string;
  source: 'manual' | 'auto';
  signal?: unknown;
  score?: unknown;
}): TagLinkValue | undefined {
  const tagId = value.tagId.trim();
  if (tagId === '') return undefined;
  if (value.source === 'manual') return { tagId, source: 'manual' };
  const signal = isTagSignal(value.signal) ? value.signal : undefined;
  const score = clampScore(value.score);
  return {
    tagId,
    source: 'auto',
    ...(signal !== undefined ? { signal } : {}),
    ...(score !== undefined ? { score } : {}),
  };
}

function normaliseSuggestion(value: {
  tagId: string;
  signal: unknown;
  score: unknown;
  label?: unknown;
}): SuggestionValue | undefined {
  const tagId = value.tagId.trim();
  if (tagId === '' || !isTagSignal(value.signal)) return undefined;
  const score = clampScore(value.score);
  if (score === undefined) return undefined;
  const label = typeof value.label === 'string' ? value.label.trim() : '';
  return {
    tagId,
    signal: value.signal,
    score,
    ...(label !== '' ? { label } : {}),
  };
}

function cloneVersion(version: VersionInput): VersionValue {
  const cloned = cloneJson(version) as VersionValue;
  const notes = normalizeSpeakerNotes(cloned.notes);
  const note = normalizeVersionNote(cloned.note);
  const result: VersionValue = { ...cloned };
  if (notes) result.notes = notes;
  else delete result.notes;
  if (cloned.pinned === true) result.pinned = true;
  else delete result.pinned;
  if (note) result.note = note;
  else delete result.note;
  return result;
}

function stateVersionContentKey(version: VersionValue): string {
  const { pinned: _pinned, note: _note, ...content } = version;
  const notes = normalizeSpeakerNotes(content.notes);
  const normalized: VersionValue = { ...content };
  if (notes) normalized.notes = notes;
  else delete normalized.notes;
  return canonicalJson(normalized);
}

/**
 * Content-addressed dot id for import payloads. Re-importing the same slide
 * content under a different op id produces the same dot and is idempotent.
 */
function contentDot(prefix: string, value: unknown): string {
  return `dot:${sha256Text(`${prefix}\u0000${canonicalJson(value)}`)}`;
}

function normaliseSplitMarkers(payload: Record<string, unknown>): SplitMarkersValue {
  const rawSplit = payload.splitFrom;
  let splitFrom: SlideSplitOrigin | null = null;
  if (typeof rawSplit === 'object' && rawSplit !== null) {
    const value = rawSplit as Record<string, unknown>;
    if (
      typeof value.sourceSlideId === 'string' &&
      typeof value.sourceVersionNumber === 'number' &&
      typeof value.splitAt === 'string'
    ) {
      splitFrom = {
        sourceSlideId: value.sourceSlideId,
        sourceVersionNumber: value.sourceVersionNumber,
        splitAt: value.splitAt,
      };
    }
  }
  const movedOffTo: Record<string, MovedOffVersionInfo> = {};
  if (typeof payload.movedOffTo === 'object' && payload.movedOffTo !== null) {
    for (const [key, rawValue] of Object.entries(
      payload.movedOffTo as Record<string, unknown>,
    )) {
      if (typeof rawValue !== 'object' || rawValue === null) continue;
      const value = rawValue as Record<string, unknown>;
      if (typeof value.slideId === 'string' && typeof value.movedAt === 'string') {
        movedOffTo[key] = { slideId: value.slideId, movedAt: value.movedAt };
      }
    }
  }
  return { splitFrom, movedOffTo };
}

function normaliseActivitySyncValue(raw: unknown): ActivitySyncValue | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== 'string' ||
    typeof value.at !== 'string' ||
    typeof value.kind !== 'string' ||
    typeof value.message !== 'string' ||
    value.id.trim() === '' ||
    value.at.trim() === '' ||
    value.kind.trim() === '' ||
    value.message.trim() === ''
  ) {
    return undefined;
  }
  return {
    id: value.id,
    at: value.at,
    kind: value.kind as ActivitySyncValue['kind'],
    message: value.message,
    ...(typeof value.originDeviceId === 'string' && value.originDeviceId.trim() !== ''
      ? { originDeviceId: value.originDeviceId }
      : {}),
    ...(typeof value.originDeviceLabel === 'string' && value.originDeviceLabel.trim() !== ''
      ? { originDeviceLabel: value.originDeviceLabel.trim() }
      : {}),
    ...(typeof value.slideId === 'string' ? { slideId: value.slideId } : {}),
    ...(typeof value.versionNumber === 'number' && Number.isFinite(value.versionNumber)
      ? { versionNumber: value.versionNumber }
      : {}),
    ...(typeof value.trashEntryId === 'string'
      ? { trashEntryId: value.trashEntryId }
      : {}),
    ...(typeof value.groupId === 'string' && value.groupId !== ''
      ? { groupId: value.groupId }
      : {}),
    ...(value.permanent === true ? { permanent: true } : {}),
  };
}

function applySettingsOp(
  state: SyncState,
  op: SyncOp,
  payload: Record<string, unknown>,
): boolean {
  const settings = payload.settings;
  if (typeof settings !== 'object' || settings === null) return false;
  state.settings ??= {};
  if (op.kind === 'settings.classifier.set') {
    state.settings.classifier = lwwSet(
      state.settings.classifier ?? null,
      op.hlc,
      op.id,
      normalizeClassifierSettings(settings),
    );
    return true;
  }
  if (op.kind === 'settings.autoTag.set') {
    state.settings.autoTag = lwwSet(
      state.settings.autoTag ?? null,
      op.hlc,
      op.id,
      normalizeAutoTagSettings(settings),
    );
    return true;
  }
  return false;
}

function applyLibraryOp(
  state: SyncState,
  op: SyncOp,
  payload: Record<string, unknown>,
): boolean {
  const libraryId = typeof payload.libraryId === 'string' ? payload.libraryId : '';
  if (libraryId === '') return false;
  const library = ensureLibrary(state, libraryId);
  touchLibrary(library, op.hlc);

  switch (op.kind) {
    case 'library.create': {
      const name = typeof payload.name === 'string' ? payload.name : '';
      library.exists = lwwSet(library.exists, op.hlc, op.id, true);
      library.name = lwwSet(library.name, op.hlc, op.id, name);
      library.createdHlc = minNullableHlc(library.createdHlc, op.hlc);
      return true;
    }
    case 'library.rename': {
      const name = typeof payload.name === 'string' ? payload.name : '';
      library.name = lwwSet(library.name, op.hlc, op.id, name);
      return true;
    }
    case 'library.delete': {
      library.deleted = true;
      library.deletedAt = maxNullableHlc(library.deletedAt, op.hlc);
      library.exists = lwwSet(library.exists, op.hlc, op.id, false);
      return true;
    }
    case 'library.historyCursor.set': {
      const cursor =
        typeof payload.cursor === 'number' && Number.isSafeInteger(payload.cursor) && payload.cursor >= 0
          ? payload.cursor
          : null;
      library.historyCursor = lwwSet(
        library.historyCursor ?? null,
        op.hlc,
        op.id,
        cursor,
      );
      return true;
    }
    case 'activity.append': {
      const entry = normaliseActivitySyncValue(payload.entry);
      if (!entry) return false;
      library.activity ??= {};
      library.activity[entry.id] = lwwSet(
        library.activity[entry.id] ?? null,
        op.hlc,
        op.id,
        entry,
      );
      return true;
    }
    case 'activity.remove': {
      const entryId = typeof payload.entryId === 'string' ? payload.entryId : '';
      if (entryId === '') return false;
      library.activity ??= {};
      library.activity[entryId] = lwwSet(
        library.activity[entryId] ?? null,
        op.hlc,
        op.id,
        null,
      );
      return true;
    }
    case 'trash.upsert': {
      const rawEntry = payload.entry;
      if (typeof rawEntry !== 'object' || rawEntry === null) return false;
      const entry = cloneJson(rawEntry as TrashEntry);
      if (typeof entry.id !== 'string' || entry.id === '') return false;
      library.trash ??= {};
      library.trash[entry.id] = lwwSet(
        library.trash[entry.id] ?? null,
        op.hlc,
        op.id,
        entry,
      );
      return true;
    }
    case 'trash.remove': {
      const entryId = typeof payload.entryId === 'string' ? payload.entryId : '';
      if (entryId === '') return false;
      library.trash ??= {};
      library.trash[entryId] = lwwSet(
        library.trash[entryId] ?? null,
        op.hlc,
        op.id,
        null,
      );
      return true;
    }
    case 'tag.create': {
      const tagId = typeof payload.tagId === 'string' ? payload.tagId : '';
      if (tagId === '') return false;
      const tag = ensureTag(library, tagId);
      const title = typeof payload.title === 'string' ? payload.title : '';
      const aliases = Array.isArray(payload.aliases)
        ? payload.aliases.filter((entry): entry is string => typeof entry === 'string')
        : [];
      tag.exists = lwwSet(tag.exists, op.hlc, op.id, true);
      tag.title = lwwSet(tag.title, op.hlc, op.id, title);
      tag.aliases = lwwSet(tag.aliases, op.hlc, op.id, [...aliases]);
      tag.createdHlc = minNullableHlc(tag.createdHlc, op.hlc);
      return true;
    }
    case 'tag.rename': {
      const tagId = typeof payload.tagId === 'string' ? payload.tagId : '';
      if (tagId === '') return false;
      const tag = ensureTag(library, tagId);
      const title = typeof payload.title === 'string' ? payload.title : '';
      tag.title = lwwSet(tag.title, op.hlc, op.id, title);
      return true;
    }
    case 'tag.aliases.set': {
      const tagId = typeof payload.tagId === 'string' ? payload.tagId : '';
      if (tagId === '') return false;
      const tag = ensureTag(library, tagId);
      const aliases = Array.isArray(payload.aliases)
        ? payload.aliases.filter((entry): entry is string => typeof entry === 'string')
        : [];
      tag.aliases = lwwSet(tag.aliases, op.hlc, op.id, [...aliases]);
      return true;
    }
    case 'tag.delete': {
      const tagId = typeof payload.tagId === 'string' ? payload.tagId : '';
      if (tagId === '') return false;
      const tag = ensureTag(library, tagId);
      tag.exists = lwwSet(tag.exists, op.hlc, op.id, false);
      tag.deletedAt = maxNullableHlc(tag.deletedAt, op.hlc);
      return true;
    }
    case 'slides.import': {
      const slides = Array.isArray(payload.slides)
        ? (payload.slides as SlideImportInput[])
        : [];
      slides.forEach((input, index) => {
        if (
          typeof input !== 'object' ||
          input === null ||
          typeof input.id !== 'string' ||
          input.id.trim() === ''
        ) {
          return;
        }
        const slide = ensureSlide(library, input.id);
        setSlideCreation(slide, op.hlc, op.id, index);
        slide.exists = lwwSet(slide.exists, op.hlc, op.id, true);
        if (typeof input.visual === 'string') {
          slide.visual = lwwSet(
            slide.visual,
            op.hlc,
            op.id,
            input.visual,
          );
        }
        slide.imageLabel = lwwSet(
          slide.imageLabel,
          op.hlc,
          op.id,
          typeof input.imageLabel === 'string' ? input.imageLabel : null,
        );
        const overrides = input.classificationOverrides;
        if (overrides?.role !== undefined) {
          slide.overrideRole = lwwSet(
            slide.overrideRole,
            op.hlc,
            op.id,
            overrides.role,
          );
        }
        if (overrides?.contentType !== undefined) {
          slide.overrideContentType = lwwSet(
            slide.overrideContentType,
            op.hlc,
            op.id,
            overrides.contentType,
          );
        }
        if (input.version) {
          const version = cloneVersion(input.version);
          orSetAdd(
            slide.versions,
            contentDot(`${libraryId}\u0000${input.id}\u0000version`, version),
            op.hlc,
            version,
          );
        }
        const links: TagLinkValue[] = [];
        if (Array.isArray(input.tagIds)) {
          const byTagId = new Map<string, TagLinkValue>();
          if (Array.isArray(input.tagLinks)) {
            for (const rawLink of input.tagLinks) {
              const link = normaliseLink(rawLink);
              if (link && !byTagId.has(link.tagId)) byTagId.set(link.tagId, link);
            }
          }
          for (const rawTagId of input.tagIds) {
            const tagId = rawTagId.trim();
            if (tagId === '') continue;
            const link =
              byTagId.get(tagId) ??
              normaliseLink({ tagId, source: 'manual' });
            if (link) links.push(link);
          }
        } else if (Array.isArray(input.tagLinks)) {
          for (const rawLink of input.tagLinks) {
            const link = normaliseLink(rawLink);
            if (link) links.push(link);
          }
        }
        links.forEach((link) => {
          orSetAdd(
            slide.tagLinks,
            contentDot(`${libraryId}\u0000${input.id}\u0000link`, link),
            op.hlc,
            link,
          );
        });
        if (Array.isArray(input.tagSuggestions)) {
          input.tagSuggestions.forEach((rawSuggestion) => {
            const suggestion = normaliseSuggestion(rawSuggestion);
            if (!suggestion) return;
            orSetAdd(
              slide.suggestions,
              contentDot(
                `${libraryId}\u0000${input.id}\u0000suggestion`,
                suggestion,
              ),
              op.hlc,
              suggestion,
            );
          });
        }
        if (Array.isArray(input.dismissedTagIds)) {
          for (const tagId of input.dismissedTagIds) {
            const id = tagId.trim();
            if (id === '') continue;
            orSetAdd(
              slide.dismissals,
              contentDot(`${libraryId}\u0000${input.id}\u0000dismiss`, id),
              op.hlc,
              { tagId: id },
            );
          }
        }
      });
      return true;
    }
    case 'duplicate.exclude.add': {
      const pair = canonicalPairValue(
        typeof payload.a === 'string' ? payload.a : '',
        typeof payload.b === 'string' ? payload.b : '',
      );
      if (pair) {
        orSetAdd(library.exclusions, op.id, op.hlc, pair);
      }
      return true;
    }
    case 'duplicate.exclude.remove': {
      const ids = Array.isArray(payload.observedAddIds)
        ? payload.observedAddIds
        : [];
      for (const addId of ids) {
        if (typeof addId === 'string') orSetRemove(library.exclusions, addId);
      }
      return true;
    }
    default:
      return false;
  }
}

function applySlideOp(
  state: SyncState,
  op: SyncOp,
  payload: Record<string, unknown>,
): boolean {
  const libraryId = typeof payload.libraryId === 'string' ? payload.libraryId : '';
  if (libraryId === '') return false;
  const library = ensureLibrary(state, libraryId);
  touchLibrary(library, op.hlc);

  switch (op.kind) {
    case 'slide.delete': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      slide.deleted = true;
      slide.deletedAt = maxNullableHlc(slide.deletedAt, op.hlc);
      slide.exists = lwwSet(slide.exists, op.hlc, op.id, false);
      return true;
    }
    case 'slide.restore': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      // Explicit Undo/Trash restore wins via the LWW exists register while
      // concurrent edits/version appends stay attached to the revived slide.
      slide.exists = lwwSet(slide.exists, op.hlc, op.id, true);
      return true;
    }
    case 'slide.currentVersion.set': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const versionKey =
        typeof payload.versionKey === 'string' ? payload.versionKey : null;
      slide.currentVersionKey = lwwSet(
        slide.currentVersionKey ?? null,
        op.hlc,
        op.id,
        versionKey,
      );
      return true;
    }
    case 'slide.version.annotate': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const versionKey =
        typeof payload.versionKey === 'string' ? payload.versionKey : '';
      if (versionKey === '') return false;
      const slide = ensureSlide(library, slideId);
      for (const entry of liveEntries(slide.versions)) {
        if (stateVersionContentKey(entry.value) !== versionKey) continue;
        const updated: VersionValue = { ...entry.value };
        if (Object.prototype.hasOwnProperty.call(payload, 'pinned')) {
          if (payload.pinned === true) updated.pinned = true;
          else delete updated.pinned;
        }
        if (Object.prototype.hasOwnProperty.call(payload, 'note')) {
          const note = normalizeVersionNote(payload.note);
          if (note) updated.note = note;
          else delete updated.note;
        }
        if (canonicalJson(updated) !== canonicalJson(entry.value)) {
          orSetAdd(slide.versions, entry.addId, op.hlc, updated);
        }
      }
      return true;
    }
    case 'slide.splitMarkers.set': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      slide.splitMarkers = lwwSet(
        slide.splitMarkers ?? null,
        op.hlc,
        op.id,
        normaliseSplitMarkers(payload),
      );
      return true;
    }
    case 'slide.version.append': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const version = payload.version as VersionInput | undefined;
      if (!version || typeof version !== 'object') return false;
      orSetAdd(slide.versions, op.id, op.hlc, cloneVersion(version));
      return true;
    }
    case 'slide.version.remove': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      if (Array.isArray(payload.observedAddIds)) {
        for (const addId of payload.observedAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.versions, addId);
        }
      }
      return true;
    }
    case 'slide.visual.set': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      if (typeof payload.visual === 'string') {
        slide.visual = lwwSet(
          slide.visual,
          op.hlc,
          op.id,
          payload.visual as SlideVisual,
        );
      }
      return true;
    }
    case 'slide.imageLabel.set': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const label =
        typeof payload.imageLabel === 'string' ? payload.imageLabel : null;
      slide.imageLabel = lwwSet(slide.imageLabel, op.hlc, op.id, label);
      return true;
    }
    case 'slide.classification.override': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      if (Object.prototype.hasOwnProperty.call(payload, 'role')) {
        const role = payload.role as SlideRole | null | undefined;
        slide.overrideRole = lwwSet(
          slide.overrideRole,
          op.hlc,
          op.id,
          role ?? null,
        );
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'contentType')) {
        const contentType = payload.contentType as
          | SlideContentType
          | null
          | undefined;
        slide.overrideContentType = lwwSet(
          slide.overrideContentType,
          op.hlc,
          op.id,
          contentType ?? null,
        );
      }
      return true;
    }
    case 'slide.tag.add': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const link = normaliseLink({
        tagId: typeof payload.tagId === 'string' ? payload.tagId : '',
        source: payload.source === 'auto' ? 'auto' : 'manual',
        signal: payload.signal,
        score: payload.score,
      });
      if (link) {
        orSetAdd(slide.tagLinks, op.id, op.hlc, link);
      }
      if (Array.isArray(payload.observedDismissalAddIds)) {
        for (const addId of payload.observedDismissalAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.dismissals, addId);
        }
      }
      return true;
    }
    case 'slide.tag.remove': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      if (Array.isArray(payload.observedAddIds)) {
        for (const addId of payload.observedAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.tagLinks, addId);
        }
      }
      return true;
    }
    case 'slide.tag.dismiss': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const tagId = typeof payload.tagId === 'string' ? payload.tagId.trim() : '';
      if (tagId === '') return false;
      orSetAdd(slide.dismissals, op.id, op.hlc, { tagId });
      if (Array.isArray(payload.observedLinkAddIds)) {
        for (const addId of payload.observedLinkAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.tagLinks, addId);
        }
      }
      if (Array.isArray(payload.observedSuggestionAddIds)) {
        for (const addId of payload.observedSuggestionAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.suggestions, addId);
        }
      }
      return true;
    }
    case 'slide.tag.undismiss': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      if (Array.isArray(payload.observedDismissalAddIds)) {
        for (const addId of payload.observedDismissalAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.dismissals, addId);
        }
      }
      return true;
    }
    case 'slide.tag.suggestion.add': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const suggestion = normaliseSuggestion({
        tagId: typeof payload.tagId === 'string' ? payload.tagId : '',
        signal: payload.signal,
        score: payload.score,
        label: payload.label,
      });
      if (suggestion) {
        orSetAdd(slide.suggestions, op.id, op.hlc, suggestion);
      }
      return true;
    }
    case 'slide.tag.suggestion.remove': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      if (Array.isArray(payload.observedAddIds)) {
        for (const addId of payload.observedAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.suggestions, addId);
        }
      }
      return true;
    }
    case 'slide.tag.suggestion.accept': {
      const slideId = typeof payload.slideId === 'string' ? payload.slideId : '';
      if (slideId === '') return false;
      const slide = ensureSlide(library, slideId);
      const tagId = typeof payload.tagId === 'string' ? payload.tagId.trim() : '';
      if (tagId === '') return false;
      const effectiveTagId =
        typeof payload.effectiveTagId === 'string' &&
        payload.effectiveTagId.trim() !== ''
          ? payload.effectiveTagId.trim()
          : tagId;
      const link = normaliseLink({
        tagId: effectiveTagId,
        source: 'auto',
        signal: payload.signal,
        score: payload.score,
      });
      if (link) {
        orSetAdd(slide.tagLinks, `${op.id}:link`, op.hlc, link);
      }
      if (Array.isArray(payload.observedSuggestionAddIds)) {
        for (const addId of payload.observedSuggestionAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.suggestions, addId);
        }
      }
      if (Array.isArray(payload.observedDismissalAddIds)) {
        for (const addId of payload.observedDismissalAddIds) {
          if (typeof addId === 'string') orSetRemove(slide.dismissals, addId);
        }
      }
      return true;
    }
    case 'slides.merge': {
      const targetId =
        typeof payload.targetId === 'string' ? payload.targetId : '';
      if (targetId === '') return false;
      const target = ensureSlide(library, targetId);
      const sourceIds = Array.isArray(payload.sourceIds)
        ? payload.sourceIds.filter(
            (entry): entry is string => typeof entry === 'string' && entry !== '',
          )
        : [];
      for (const sourceId of sourceIds) {
        if (sourceId === targetId) continue;
        const source = ensureSlide(library, sourceId);
        source.deleted = true;
        source.deletedAt = maxNullableHlc(source.deletedAt, op.hlc);
        source.exists = lwwSet(source.exists, op.hlc, op.id, false);
      }
      if (Array.isArray(payload.versions)) {
        payload.versions.forEach((version, index) => {
          orSetAdd(
            target.versions,
            `${op.id}:merge:version:${index}`,
            op.hlc,
            cloneVersion(version),
          );
        });
      }
      if (Array.isArray(payload.tagLinks)) {
        payload.tagLinks.forEach((rawLink, index) => {
          const link = normaliseLink(rawLink);
          if (!link) return;
          orSetAdd(
            target.tagLinks,
            `${op.id}:merge:link:${index}:${link.tagId}`,
            op.hlc,
            link,
          );
        });
      }
      if (Array.isArray(payload.tagSuggestions)) {
        payload.tagSuggestions.forEach((rawSuggestion, index) => {
          const suggestion = normaliseSuggestion(rawSuggestion);
          if (!suggestion) return;
          orSetAdd(
            target.suggestions,
            `${op.id}:merge:suggestion:${index}:${suggestion.tagId}`,
            op.hlc,
            suggestion,
          );
        });
      }
      if (Array.isArray(payload.dismissedTagIds)) {
        for (const tagId of payload.dismissedTagIds) {
          const id = tagId.trim();
          if (id === '') continue;
          orSetAdd(
            target.dismissals,
            `${op.id}:merge:dismiss:${id}`,
            op.hlc,
            { tagId: id },
          );
        }
      }
      const overrides = payload.overrides as
        | { role?: SlideRole | undefined; contentType?: SlideContentType | undefined }
        | undefined;
      if (overrides?.role !== undefined) {
        target.overrideRole = lwwSet(
          target.overrideRole,
          op.hlc,
          op.id,
          overrides.role,
        );
      }
      if (overrides?.contentType !== undefined) {
        target.overrideContentType = lwwSet(
          target.overrideContentType,
          op.hlc,
          op.id,
          overrides.contentType,
        );
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'imageLabel')) {
        const label =
          typeof payload.imageLabel === 'string' ? payload.imageLabel : null;
        target.imageLabel = lwwSet(target.imageLabel, op.hlc, op.id, label);
      }
      return true;
    }
    default:
      return false;
  }
}

/** Applies a known op in place. Returns false for unknown future op kinds. */
export function applyOpInPlace(state: SyncState, op: SyncOp): boolean {
  const payload =
    typeof op.payload === 'object' && op.payload !== null
      ? (op.payload as Record<string, unknown>)
      : {};
  if (op.kind === 'settings.classifier.set' || op.kind === 'settings.autoTag.set') {
    return applySettingsOp(state, op, payload);
  }
  if (op.kind === 'library.create' || op.kind === 'library.rename' || op.kind === 'library.delete' ||
      op.kind === 'library.historyCursor.set' ||
      op.kind === 'tag.create' || op.kind === 'tag.rename' || op.kind === 'tag.aliases.set' ||
      op.kind === 'tag.delete' || op.kind === 'slides.import' ||
      op.kind === 'duplicate.exclude.add' || op.kind === 'duplicate.exclude.remove' ||
      op.kind === 'activity.append' || op.kind === 'activity.remove' ||
      op.kind === 'trash.upsert' || op.kind === 'trash.remove') {
    return applyLibraryOp(state, op, payload);
  }
  return applySlideOp(state, op, payload);
}

/** Pure single-op application against a fresh copy of the state. */
export function applyOp(state: SyncState, op: SyncOp): SyncState {
  const next = cloneJson(state);
  applyOpInPlace(next, op);
  return next;
}

/** Type helper used by the fold diagnostics to call known payload shapes. */
export type KnownPayload<K extends keyof OpPayloadMap> = OpPayloadMap[K];
