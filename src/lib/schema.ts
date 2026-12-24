import type { StoredDeck } from './decks.ts';
import type { LibraryCollection } from './libraries.ts';
import type {
  ActivityEntry,
  ActivityKind,
  HistoryState,
  LibrarySnapshot,
  Slide,
  SlideRepository,
  SlideVersion,
  Tag,
  TrashEntry,
  TrashSlideMeta,
} from './types.ts';
import {
  normalizeSlideTagFields,
  normalizeTag,
} from './tags.ts';
import {
  normalizeClassificationOverrides,
  normalizeClassifierSettings,
  normalizeVersionClassification,
} from './classify.ts';
import { normalizeAutoTagSettings } from './autotag.ts';
import { normalizeSourceContext } from './source.ts';
import { normalizeDuplicateExclusions } from './duplicates.ts';

/** Shape checks shared by IndexedDB hydration and workspace bundle imports. */
export function isLibraryCollection(value: unknown): value is LibraryCollection {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<LibraryCollection>;
  return (
    typeof candidate.activeId === 'string' &&
    Array.isArray(candidate.libraries) &&
    candidate.libraries.length > 0 &&
    candidate.libraries.every(isLibrary)
  );
}

export function isStoredDeck(value: unknown): value is StoredDeck {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<StoredDeck>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    candidate.bytes instanceof ArrayBuffer &&
    typeof candidate.importedAt === 'string'
  );
}

function isLibrary(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    Array.isArray(candidate.tags) &&
    candidate.tags.every(isTag) &&
    Array.isArray(candidate.slides) &&
    candidate.slides.every(isSlide) &&
    Array.isArray(candidate.snapshots)
  );
}

function isTag(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === 'string' && typeof candidate.title === 'string';
}

function isSlide(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.number === 'number' &&
    Array.isArray(candidate.tagIds) &&
    Array.isArray(candidate.versions) &&
    candidate.versions.length > 0
  );
}

function normalizeVersionMetadata(version: SlideVersion): SlideVersion {
  const { classification: rawClassification, sourceContext: rawContext, ...rest } = version;
  const classification = normalizeVersionClassification(rawClassification);
  const sourceContext = normalizeSourceContext(rawContext);
  return {
    ...rest,
    ...(classification ? { classification } : {}),
    ...(sourceContext ? { sourceContext } : {}),
  };
}

const ACTIVITY_KINDS: readonly ActivityKind[] = [
  'delete-slide',
  'delete-version',
  'restore-slide',
  'restore-version',
  'empty-trash',
  'merge-slide',
  'sync',
  'import',
  'tag',
  'version',
  'classification',
  'split',
  'settings',
  'change',
];

function isActivityKind(value: unknown): value is ActivityKind {
  return typeof value === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(value);
}

function normalizeTrashSlideMeta(raw: unknown): TrashSlideMeta {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const tagIds = Array.isArray(record.tagIds)
    ? record.tagIds.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const tagLinks = Array.isArray(record.tagLinks) ? record.tagLinks : undefined;
  const tagSuggestions = Array.isArray(record.tagSuggestions)
    ? record.tagSuggestions
    : undefined;
  const dismissedTagIds = Array.isArray(record.dismissedTagIds)
    ? record.dismissedTagIds.filter((entry): entry is string => typeof entry === 'string')
    : undefined;
  const classificationOverrides = normalizeClassificationOverrides(
    record.classificationOverrides,
  );
  const splitFromRaw =
    typeof record.splitFrom === 'object' && record.splitFrom !== null
      ? (record.splitFrom as Record<string, unknown>)
      : undefined;
  const splitFrom =
    splitFromRaw &&
    typeof splitFromRaw.sourceSlideId === 'string' &&
    typeof splitFromRaw.sourceVersionNumber === 'number' &&
    typeof splitFromRaw.splitAt === 'string'
      ? {
          sourceSlideId: splitFromRaw.sourceSlideId,
          sourceVersionNumber: splitFromRaw.sourceVersionNumber,
          splitAt: splitFromRaw.splitAt,
        }
      : undefined;
  const visual =
    typeof record.visual === 'string' ? (record.visual as TrashSlideMeta['visual']) : 'text';
  const imageLabel =
    typeof record.imageLabel === 'string' && record.imageLabel !== ''
      ? record.imageLabel
      : undefined;
  return {
    tagIds,
    ...(tagLinks !== undefined ? { tagLinks: tagLinks as TrashSlideMeta['tagLinks'] } : {}),
    ...(tagSuggestions !== undefined
      ? { tagSuggestions: tagSuggestions as TrashSlideMeta['tagSuggestions'] }
      : {}),
    ...(dismissedTagIds !== undefined ? { dismissedTagIds } : {}),
    visual,
    ...(classificationOverrides ? { classificationOverrides } : {}),
    ...(splitFrom ? { splitFrom } : {}),
    ...(imageLabel !== undefined ? { imageLabel } : {}),
  };
}

function normalizeTrashEntry(value: unknown): TrashEntry | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const deletedAt = typeof raw.deletedAt === 'string' ? raw.deletedAt : '';
  if (id === '' || deletedAt === '') return undefined;
  const reason = typeof raw.reason === 'string' && raw.reason.trim() !== '' ? raw.reason : undefined;

  if (raw.kind === 'slide') {
    const rawSlide = raw.slide;
    if (typeof rawSlide !== 'object' || rawSlide === null) return undefined;
    const slideRecord = rawSlide as Record<string, unknown>;
    if (
      typeof slideRecord.id !== 'string' ||
      typeof slideRecord.number !== 'number' ||
      !Array.isArray(slideRecord.tagIds) ||
      !Array.isArray(slideRecord.versions) ||
      slideRecord.versions.length === 0
    ) {
      return undefined;
    }
    const slide = normalizeSlideForStorage(rawSlide as Slide);
    if (slide.versions.length === 0) return undefined;
    const originalIndex =
      typeof raw.originalIndex === 'number' && Number.isInteger(raw.originalIndex) && raw.originalIndex >= 0
        ? raw.originalIndex
        : 0;
    const originalNumber =
      typeof raw.originalNumber === 'number' && Number.isFinite(raw.originalNumber)
        ? raw.originalNumber
        : slide.number;
    const title =
      typeof raw.title === 'string' && raw.title.trim() !== ''
        ? raw.title
        : slide.versions[slide.versions.length - 1]!.title;
    const deckName =
      typeof raw.deckName === 'string' && raw.deckName.trim() !== '' ? raw.deckName : undefined;
    const duplicateExclusions = normalizeDuplicateExclusions(raw.duplicateExclusions);
    return {
      kind: 'slide',
      id,
      deletedAt,
      slide,
      originalIndex,
      originalNumber,
      title,
      ...(deckName !== undefined ? { deckName } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(duplicateExclusions.length > 0 ? { duplicateExclusions } : {}),
    };
  }

  if (raw.kind === 'version') {
    const sourceSlideId =
      typeof raw.sourceSlideId === 'string' ? raw.sourceSlideId.trim() : '';
    if (sourceSlideId === '') return undefined;
    const rawVersion = raw.version;
    if (typeof rawVersion !== 'object' || rawVersion === null) return undefined;
    const versionRecord = rawVersion as Record<string, unknown>;
    if (
      typeof versionRecord.version !== 'number' ||
      typeof versionRecord.updatedAt !== 'string' ||
      typeof versionRecord.title !== 'string' ||
      !Array.isArray(versionRecord.body)
    ) {
      return undefined;
    }
    const version = normalizeVersionMetadata(rawVersion as SlideVersion);
    if (version.version === undefined || !Number.isFinite(version.version)) return undefined;
    const versionNumber =
      typeof raw.versionNumber === 'number' && Number.isFinite(raw.versionNumber)
        ? raw.versionNumber
        : version.version;
    const sourceSlideNumber =
      typeof raw.sourceSlideNumber === 'number' && Number.isFinite(raw.sourceSlideNumber)
        ? raw.sourceSlideNumber
        : 1;
    const sourceSlideTitle =
      typeof raw.sourceSlideTitle === 'string' && raw.sourceSlideTitle.trim() !== ''
        ? raw.sourceSlideTitle
        : version.title;
    const deckName =
      typeof raw.deckName === 'string' && raw.deckName.trim() !== '' ? raw.deckName : undefined;
    return {
      kind: 'version',
      id,
      deletedAt,
      sourceSlideId,
      sourceSlideNumber,
      sourceSlideTitle,
      versionNumber,
      wasCurrent: raw.wasCurrent === true,
      version,
      slideMeta: normalizeTrashSlideMeta(raw.slideMeta),
      ...(deckName !== undefined ? { deckName } : {}),
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  return undefined;
}

function normalizeHistoryState(value: unknown): HistoryState | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.slides)) return undefined;
  const slides = raw.slides
    .filter((entry): entry is Slide => isSlide(entry))
    .map((slide) => normalizeSlideForStorage(slide));
  const validIds = new Set(slides.map((slide) => slide.id));
  const exclusions = normalizeDuplicateExclusions(raw.duplicateExclusions, validIds);
  const trash = Array.isArray(raw.trash)
    ? raw.trash
        .map(normalizeTrashEntry)
        .filter((entry): entry is TrashEntry => entry !== undefined)
    : [];
  return {
    slides,
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
    ...(trash.length > 0 ? { trash } : {}),
  };
}

function normalizeActivityEntry(value: unknown): ActivityEntry | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const at = typeof raw.at === 'string' ? raw.at : '';
  const message = typeof raw.message === 'string' ? raw.message : '';
  if (id === '' || at === '' || message === '' || !isActivityKind(raw.kind)) return undefined;
  return {
    id,
    at,
    kind: raw.kind,
    message,
    ...(typeof raw.originDeviceId === 'string' && raw.originDeviceId.trim() !== ''
      ? { originDeviceId: raw.originDeviceId }
      : {}),
    ...(typeof raw.originDeviceLabel === 'string' && raw.originDeviceLabel.trim() !== ''
      ? { originDeviceLabel: raw.originDeviceLabel.trim() }
      : {}),
    ...(typeof raw.slideId === 'string' ? { slideId: raw.slideId } : {}),
    ...(typeof raw.versionNumber === 'number' ? { versionNumber: raw.versionNumber } : {}),
    ...(typeof raw.trashEntryId === 'string' ? { trashEntryId: raw.trashEntryId } : {}),
    ...(typeof raw.groupId === 'string' && raw.groupId !== ''
      ? { groupId: raw.groupId }
      : {}),
    ...(raw.permanent === true ? { permanent: true } : {}),
    ...(() => {
      const history = normalizeHistoryState(raw.history);
      return history !== undefined ? { history } : {};
    })(),
  };
}

/**
 * Normalizes all optional slide metadata (tags, classification, overrides and
 * source context) for persistence, workspace import and hashing. Malformed
 * classification data is dropped so legacy slides fall back cleanly.
 */
export function normalizeSlideForStorage(slide: Slide): Slide {
  const tagged = normalizeSlideTagFields(slide);
  const {
    classificationOverrides: rawOverrides,
    versions,
    currentVersionNumber: rawCurrentVersion,
    ...rest
  } = tagged;
  const classificationOverrides = normalizeClassificationOverrides(rawOverrides);
  const normalizedVersions = versions.map(normalizeVersionMetadata);
  const currentVersionNumber =
    typeof rawCurrentVersion === 'number' &&
    Number.isInteger(rawCurrentVersion) &&
    normalizedVersions.some((version) => version.version === rawCurrentVersion)
      ? rawCurrentVersion
      : undefined;
  return {
    ...rest,
    versions: normalizedVersions,
    ...(currentVersionNumber !== undefined ? { currentVersionNumber } : {}),
    ...(classificationOverrides ? { classificationOverrides } : {}),
  };
}

function normalizeSnapshot(snapshot: LibrarySnapshot): LibrarySnapshot {
  const slides = snapshot.slides.map((slide) => normalizeSlideForStorage(slide));
  const validIds = new Set(slides.map((slide) => slide.id));
  const exclusions = normalizeDuplicateExclusions(snapshot.duplicateExclusions, validIds);
  const { duplicateExclusions: _raw, ...rest } = snapshot;
  return {
    ...rest,
    slides,
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };
}

function normalizeLibrary(library: SlideRepository): SlideRepository {
  const tags = library.tags.map((tag: Tag) => normalizeTag(tag));
  const slides = library.slides.map((slide: Slide) => normalizeSlideForStorage(slide));
  const validIds = new Set(slides.map((slide) => slide.id));
  const exclusions = normalizeDuplicateExclusions(library.duplicateExclusions, validIds);
  const {
    duplicateExclusions: _raw,
    trash: rawTrash,
    activity: rawActivity,
    historyBase: rawHistoryBase,
    historyCursor: rawHistoryCursor,
    ...rest
  } = library;
  const trash = Array.isArray(rawTrash)
    ? rawTrash
        .map(normalizeTrashEntry)
        .filter((entry): entry is TrashEntry => entry !== undefined)
    : [];
  const activity = Array.isArray(rawActivity)
    ? rawActivity
        .map(normalizeActivityEntry)
        .filter((entry): entry is ActivityEntry => entry !== undefined)
    : [];
  const historyBase = normalizeHistoryState(rawHistoryBase);
  const numericCursor =
    typeof rawHistoryCursor === 'number' && Number.isFinite(rawHistoryCursor)
      ? Math.max(0, Math.floor(rawHistoryCursor))
      : undefined;
  const historyCursor =
    numericCursor !== undefined ? Math.min(numericCursor, activity.length) : undefined;
  return {
    ...rest,
    tags,
    slides,
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
    ...(trash.length > 0 ? { trash } : {}),
    ...(activity.length > 0 ? { activity } : {}),
    ...(historyBase !== undefined ? { historyBase } : {}),
    ...(historyCursor !== undefined && historyCursor < activity.length
      ? { historyCursor }
      : {}),
    snapshots: library.snapshots.map(normalizeSnapshot),
  };
}

/**
 * Repairs optional tag metadata on a collection loaded from IndexedDB or a
 * workspace bundle. Legacy slides without provenance stay compatible and are
 * interpreted as manual; malformed optional fields are dropped or normalized
 * rather than invalidating the whole library.
 */
export function normalizeLibraryCollection(
  collection: LibraryCollection,
): LibraryCollection {
  const {
    classifierSettings: rawSettings,
    autoTagSettings: rawAutoTagSettings,
    ...rest
  } = collection;
  const classifierSettings =
    rawSettings === undefined ? undefined : normalizeClassifierSettings(rawSettings);
  const autoTagSettings =
    rawAutoTagSettings === undefined
      ? undefined
      : normalizeAutoTagSettings(rawAutoTagSettings);
  return {
    ...rest,
    ...(classifierSettings !== undefined ? { classifierSettings } : {}),
    ...(autoTagSettings !== undefined ? { autoTagSettings } : {}),
    libraries: collection.libraries.map(normalizeLibrary),
  };
}
