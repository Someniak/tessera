import type { LibraryCollection } from '../libraries.ts';
import type {
  ActivitySyncValue,
  DuplicatePair,
  Slide,
  SlideRepository,
  SlideVersion,
  Tag,
  TagLink,
  TagSuggestion,
  TrashEntry,
} from '../types.ts';
import {
  normalizeClassificationOverrides,
  normalizeClassifierSettings,
  normalizeVersionClassification,
} from '../classify.ts';
import { normalizeAutoTagSettings } from '../autotag.ts';
import { normalizeDuplicateExclusions } from '../duplicates.ts';
import { normalizeSourceContext } from '../source.ts';
import { normalizeTag, signalPriority } from '../tags.ts';
import { normalizeSpeakerNotes, normalizeVersionNote } from '../versionMeta.ts';
import { canonicalJson, cloneJson } from './canonical.ts';
import { compareHlc, hlcWallIso, type Hlc } from './hlc.ts';
import { sha256Text } from './sha256.ts';
import {
  isAddAfterTagDelete,
  isLibraryLive,
  isSlideLive,
  isTagLive,
  liveEntries,
  type LibraryCrdtState,
  type SlideCrdtState,
  type SuggestionValue,
  type SyncState,
  type TagCrdtState,
  type TagLinkValue,
  type VersionValue,
} from './state.ts';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tagDeletedFilter(tag: TagCrdtState | undefined, hlc: Hlc): boolean {
  if (!tag) return true;
  if (!isTagLive(tag)) return false;
  return isAddAfterTagDelete(tag, hlc);
}

function compareTagOrder(a: TagCrdtState, b: TagCrdtState): number {
  if (a.createdHlc && b.createdHlc) {
    const order = compareHlc(a.createdHlc, b.createdHlc);
    if (order !== 0) return order;
  } else if (a.createdHlc && !b.createdHlc) {
    return -1;
  } else if (!a.createdHlc && b.createdHlc) {
    return 1;
  }
  return compareText(a.id, b.id);
}

function projectTags(library: LibraryCrdtState): {
  tags: Tag[];
  tagStates: Record<string, TagCrdtState>;
} {
  const live = Object.values(library.tags)
    .filter((tag) => isTagLive(tag) && tag.title !== null)
    .sort(compareTagOrder);
  const tags = live.map((tag) => {
    const title = tag.title?.value ?? '';
    const aliases = (tag.aliases?.value ?? []).filter(
      (alias) => typeof alias === 'string',
    );
    return normalizeTag({
      id: tag.id,
      title,
      ...(aliases.length > 0 ? { aliases } : {}),
    });
  });
  return { tags, tagStates: library.tags };
}

function versionFromValue(
  value: VersionValue,
  versionNumber: number,
): SlideVersion {
  const classification = normalizeVersionClassification(value.classification);
  const sourceContext = normalizeSourceContext(value.sourceContext);
  const result: SlideVersion = {
    version: versionNumber,
    updatedAt: value.updatedAt,
    title: value.title,
    body: [...value.body],
  };
  if (value.preview !== undefined) result.preview = cloneJson(value.preview);
  if (value.source !== undefined) {
    result.source = cloneJson(value.source);
  }
  if (classification) result.classification = classification;
  if (sourceContext) result.sourceContext = sourceContext;
  if (value.contentHash !== undefined) result.contentHash = value.contentHash;
  if (value.sourceBlobHash !== undefined) result.sourceBlobHash = value.sourceBlobHash;
  const notes = normalizeSpeakerNotes(value.notes);
  if (notes) result.notes = notes;
  if (value.pinned === true) result.pinned = true;
  const note = normalizeVersionNote(value.note);
  if (note) result.note = note;
  return result;
}

function preferSuggestion(
  a: SuggestionValue & { addId: string },
  b: SuggestionValue & { addId: string },
): SuggestionValue & { addId: string } {
  if (a.score !== b.score) return a.score > b.score ? a : b;
  const priorityOrder = signalPriority(a.signal) - signalPriority(b.signal);
  if (priorityOrder !== 0) return priorityOrder < 0 ? a : b;
  const aLabel = a.label ?? '';
  const bLabel = b.label ?? '';
  if (aLabel !== bLabel) {
    if (aLabel === '') return b;
    if (bLabel === '') return a;
    return bLabel < aLabel ? b : a;
  }
  return a.addId <= b.addId ? a : b;
}

/**
 * Projects one slide from CRDT state even when it is currently tombstoned, so
 * restore diffing can reconcile content edits made before deletion.
 */
export function projectStateSlide(
  library: LibraryCrdtState,
  slideId: string,
): Slide | undefined {
  const slide = library.slides[slideId];
  if (!slide) return undefined;
  return projectSlide(slide, library.tags);
}

function projectSlide(
  slide: SlideCrdtState,
  tagStates: Record<string, TagCrdtState>,
): Slide | undefined {
  const versionEntries = liveEntries(slide.versions);
  if (versionEntries.length === 0) return undefined;
  const versionKeys = versionEntries.map((entry) => canonicalJson(entry.value));
  const movedOffMap = slide.splitMarkers?.value?.movedOffTo ?? {};
  const versions = versionEntries.map((entry, index) => {
    const projected = versionFromValue(entry.value, index + 1);
    const movedOff = movedOffMap[versionKeys[index]!];
    return movedOff ? { ...projected, movedOffTo: { ...movedOff } } : projected;
  });
  let currentVersionNumber: number | undefined;
  const currentKey = slide.currentVersionKey?.value;
  if (typeof currentKey === 'string') {
    const index = versionKeys.indexOf(currentKey);
    if (index >= 0) currentVersionNumber = index + 1;
  }
  const splitFrom = slide.splitMarkers?.value?.splitFrom;

  const linkEntries = liveEntries(slide.tagLinks).filter(
    (entry) => tagDeletedFilter(tagStates[entry.value.tagId], entry.hlc),
  );

  const rawDismissed = new Map<string, string>();
  for (const entry of liveEntries(slide.dismissals)) {
    if (!tagDeletedFilter(tagStates[entry.value.tagId], entry.hlc)) {
      continue;
    }
    if (!rawDismissed.has(entry.value.tagId)) {
      rawDismissed.set(entry.value.tagId, entry.addId);
    }
  }

  const byTag = new Map<
    string,
    { manual: typeof linkEntries; auto: typeof linkEntries }
  >();
  for (const entry of linkEntries) {
    const tagId = entry.value.tagId;
    let bucket = byTag.get(tagId);
    if (!bucket) {
      bucket = { manual: [], auto: [] };
      byTag.set(tagId, bucket);
    }
    if (entry.value.source === 'manual') bucket.manual.push(entry);
    else bucket.auto.push(entry);
  }

  const manualLinks: { tagId: string; hlc: (typeof linkEntries)[number]['hlc']; addId: string }[] = [];
  const autoLinks: {
    tagId: string;
    link: TagLinkValue;
    score: number;
    priority: number;
  }[] = [];
  const manualApplied = new Set<string>();

  for (const [tagId, bucket] of byTag.entries()) {
    if (bucket.manual.length > 0) {
      const representative = bucket.manual[0]!;
      manualLinks.push({
        tagId,
        hlc: representative.hlc,
        addId: representative.addId,
      });
      manualApplied.add(tagId);
      continue;
    }
    if (rawDismissed.has(tagId)) continue;
    const candidates = bucket.auto
      .map((entry) => ({
        entry,
        score: entry.value.score ?? -1,
        priority: signalPriority(entry.value.signal ?? 'similarity'),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.priority - b.priority ||
          compareText(a.entry.addId, b.entry.addId),
      );
    const chosen = candidates[0];
    if (chosen) {
      autoLinks.push({
        tagId,
        link: chosen.entry.value,
        score: chosen.score,
        priority: chosen.priority,
      });
    }
  }

  manualLinks.sort(
    (a, b) =>
      compareHlc(a.hlc, b.hlc) ||
      compareText(a.addId, b.addId) ||
      compareText(a.tagId, b.tagId),
  );
  autoLinks.sort(
    (a, b) =>
      b.score - a.score ||
      a.priority - b.priority ||
      compareText(a.tagId, b.tagId),
  );

  const tagIds: string[] = [];
  const tagLinks: TagLink[] = [];
  for (const entry of manualLinks) {
    tagIds.push(entry.tagId);
    tagLinks.push({ tagId: entry.tagId, source: 'manual' });
  }
  for (const entry of autoLinks) {
    if (tagIds.includes(entry.tagId)) continue;
    tagIds.push(entry.tagId);
    tagLinks.push({
      tagId: entry.tagId,
      source: 'auto',
      ...(entry.link.signal !== undefined ? { signal: entry.link.signal } : {}),
      ...(entry.link.score !== undefined ? { score: entry.link.score } : {}),
    });
  }

  const applied = new Set(tagIds);
  const effectiveDismissed = new Set<string>();
  for (const [tagId] of rawDismissed) {
    if (!manualApplied.has(tagId)) effectiveDismissed.add(tagId);
  }

  const suggestionMap = new Map<
    string,
    SuggestionValue & { addId: string }
  >();
  for (const entry of liveEntries(slide.suggestions)) {
    const tagId = entry.value.tagId;
    if (!tagDeletedFilter(tagStates[tagId], entry.hlc)) continue;
    if (applied.has(tagId) || effectiveDismissed.has(tagId)) continue;
    const candidate = { ...entry.value, addId: entry.addId };
    const existing = suggestionMap.get(tagId);
    suggestionMap.set(
      tagId,
      existing ? preferSuggestion(existing, candidate) : candidate,
    );
  }
  const tagSuggestions: TagSuggestion[] = [...suggestionMap.values()]
    .map((suggestion) => ({
      tagId: suggestion.tagId,
      signal: suggestion.signal,
      score: suggestion.score,
      ...(suggestion.label !== undefined ? { label: suggestion.label } : {}),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        signalPriority(a.signal) - signalPriority(b.signal) ||
        compareText(a.tagId, b.tagId),
    );

  const dismissedTagIds = [...effectiveDismissed].sort(compareText);

  const role = slide.overrideRole?.value ?? undefined;
  const contentType = slide.overrideContentType?.value ?? undefined;
  const classificationOverrides = normalizeClassificationOverrides({
    ...(role !== undefined ? { role } : {}),
    ...(contentType !== undefined ? { contentType } : {}),
  });

  const imageLabel = slide.imageLabel?.value;
  const visual = slide.visual?.value ?? 'text';

  const projected: Slide = {
    id: slide.id,
    number: 0,
    tagIds,
    visual,
    versions,
    ...(currentVersionNumber !== undefined ? { currentVersionNumber } : {}),
    ...(splitFrom ? { splitFrom: { ...splitFrom } } : {}),
    ...(tagLinks.length > 0 ? { tagLinks } : {}),
    ...(tagSuggestions.length > 0 ? { tagSuggestions } : {}),
    ...(dismissedTagIds.length > 0 ? { dismissedTagIds } : {}),
    ...(classificationOverrides ? { classificationOverrides } : {}),
    ...(typeof imageLabel === 'string' ? { imageLabel } : {}),
  };
  return projected;
}

function compareSlideOrder(a: SlideCrdtState, b: SlideCrdtState): number {
  if (a.createdHlc && b.createdHlc) {
    const order = compareHlc(a.createdHlc, b.createdHlc);
    if (order !== 0) return order;
  } else if (a.createdHlc && !b.createdHlc) {
    return -1;
  } else if (!a.createdHlc && b.createdHlc) {
    return 1;
  }
  return (
    compareText(a.createOpId, b.createOpId) ||
    a.createOrder - b.createOrder ||
    compareText(a.id, b.id)
  );
}

function projectLibrary(library: LibraryCrdtState): SlideRepository {
  if (!isLibraryLive(library)) {
    throw new Error('Cannot project a deleted library');
  }
  const { tags, tagStates } = projectTags(library);
  const slideEntries = Object.values(library.slides)
    .filter((slide) => isSlideLive(slide))
    .sort(compareSlideOrder);
  const slides: Slide[] = [];
  for (const state of slideEntries) {
    const projected = projectSlide(state, tagStates);
    if (!projected) continue;
    slides.push({ ...projected, number: slides.length + 1 });
  }
  const validSlideIds = new Set(slides.map((slide) => slide.id));
  const liveExclusions = liveEntries(library.exclusions)
    .map((entry) => ({ a: entry.value.a, b: entry.value.b }))
    .filter(
      (pair) => validSlideIds.has(pair.a) && validSlideIds.has(pair.b),
    );
  const exclusions = normalizeDuplicateExclusions(liveExclusions, validSlideIds);
  const activity = Object.values(library.activity ?? {})
    .map((register) => register.value)
    .filter((value): value is ActivitySyncValue => value !== null)
    .sort((a, b) => compareText(a.at, b.at) || compareText(a.id, b.id))
    .map((entry) => ({ ...entry }));
  const trash = Object.values(library.trash ?? {})
    .map((register) => register.value)
    .filter((value): value is TrashEntry => value !== null)
    .sort((a, b) => compareText(a.deletedAt, b.deletedAt) || compareText(a.id, b.id))
    .map((entry) => cloneJson(entry));
  const cursor = library.historyCursor?.value;
  const historyCursor =
    typeof cursor === 'number' && cursor >= 0 && cursor < activity.length
      ? cursor
      : undefined;

  const updatedHlc = library.maxHlc ?? library.createdHlc;
  const repository: SlideRepository = {
    id: library.id,
    name: library.name?.value ?? '',
    updatedAt: updatedHlc ? hlcWallIso(updatedHlc) : new Date(0).toISOString(),
    tags,
    slides,
    snapshots: [],
    ...(activity.length > 0 ? { activity } : {}),
    ...(trash.length > 0 ? { trash } : {}),
    ...(historyCursor !== undefined ? { historyCursor } : {}),
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };
  return repository;
}

export interface ProjectCollectionOptions {
  /** Local active library id; preserved when it still exists. */
  activeId?: string | undefined;
}

/** Projects folded CRDT state into a deterministic, app-compatible collection. */
export function projectCollection(
  state: SyncState,
  options: ProjectCollectionOptions = {},
): LibraryCollection {
  const liveLibraries = Object.values(state.libraries)
    .filter((library) => isLibraryLive(library))
    .sort((a, b) => {
      if (a.createdHlc && b.createdHlc) {
        const order = compareHlc(a.createdHlc, b.createdHlc);
        if (order !== 0) return order;
      } else if (a.createdHlc && !b.createdHlc) {
        return -1;
      } else if (!a.createdHlc && b.createdHlc) {
        return 1;
      }
      return compareText(a.id, b.id);
    });
  const libraries = liveLibraries.map(projectLibrary);
  const requested = options.activeId;
  const preserved =
    requested !== undefined && libraries.some((library) => library.id === requested)
      ? requested
      : libraries[0]?.id ?? '';
  const classifierSettings = state.settings?.classifier?.value;
  const autoTagSettings = state.settings?.autoTag?.value;
  return {
    libraries,
    activeId: preserved,
    ...(classifierSettings
      ? { classifierSettings: normalizeClassifierSettings(classifierSettings) }
      : {}),
    ...(autoTagSettings
      ? { autoTagSettings: normalizeAutoTagSettings(autoTagSettings) }
      : {}),
  };
}

/**
 * Applies a local active library choice without touching synced state. If the
 * chosen library no longer exists, falls back to the current collection's
 * active id or the first remaining library.
 */
export function withLocalActiveId(
  collection: LibraryCollection,
  activeId: string,
): LibraryCollection {
  if (collection.libraries.some((library) => library.id === activeId)) {
    return collection.activeId === activeId
      ? collection
      : { ...collection, activeId };
  }
  if (
    collection.libraries.some((library) => library.id === collection.activeId)
  ) {
    return collection;
  }
  return { ...collection, activeId: collection.libraries[0]?.id ?? '' };
}

export function hashCollection(collection: LibraryCollection): string {
  return sha256Text(canonicalJson(collection));
}

export function sortedDuplicatePairs(
  pairs: readonly DuplicatePair[],
): DuplicatePair[] {
  return normalizeDuplicateExclusions(pairs);
}
