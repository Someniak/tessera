import type { Slide, SlideRepository, SlideVersion } from './types.ts';
import { createSlideId } from './import.ts';
import { resolveCurrentVersion } from './selection.ts';
import { normalizeVersionNote } from './versionMeta.ts';

/** Next free version number for a slide. */
export function nextVersionNumber(slide: Slide): number {
  return Math.max(0, ...slide.versions.map((v) => v.version)) + 1;
}

/** The slide's current/default version, if it has one. */
export function latestOf(slide: Slide): SlideVersion | undefined {
  return resolveCurrentVersion(slide);
}

export function isCurrentVersion(slide: Slide, versionNumber: number): boolean {
  return resolveCurrentVersion(slide)?.version === versionNumber;
}

export interface RestoreOutcome {
  repository: SlideRepository;
  /** The version that was appended, or null when nothing changed. */
  restored: SlideVersion | null;
}

/**
 * Makes an existing version the slide's current/default version.
 *
 * History stays append-only and untouched: no version is added, renumbered or
 * removed, so newer versions remain available and the selection is undoable.
 */
export function restoreVersion(
  repository: SlideRepository,
  slideId: string,
  versionNumber: number,
  now: Date = new Date(),
): RestoreOutcome {
  const slide = repository.slides.find((entry) => entry.id === slideId);
  if (!slide) return { repository, restored: null };
  const source = slide.versions.find((version) => version.version === versionNumber);
  if (!source) return { repository, restored: null };
  if (source.movedOffTo) return { repository, restored: null };
  if (isCurrentVersion(slide, versionNumber)) return { repository, restored: null };

  return {
    repository: {
      ...repository,
      updatedAt: now.toISOString(),
      slides: repository.slides.map((entry) =>
        entry.id === slideId
          ? { ...entry, currentVersionNumber: versionNumber }
          : entry,
      ),
    },
    restored: source,
  };
}

export interface VersionAnnotationUpdate {
  pinned?: boolean | null | undefined;
  note?: string | null | undefined;
}

/** Sets or clears pin/note metadata on one version without changing content. */
export function setVersionAnnotation(
  repository: SlideRepository,
  slideId: string,
  versionNumber: number,
  update: VersionAnnotationUpdate,
  now: Date = new Date(),
): SlideRepository {
  const slide = repository.slides.find((entry) => entry.id === slideId);
  const version = slide?.versions.find((entry) => entry.version === versionNumber);
  if (!slide || !version) return repository;
  const next: SlideVersion = { ...version };
  if ('pinned' in update) {
    if (update.pinned === true) next.pinned = true;
    else delete next.pinned;
  }
  if ('note' in update) {
    const note = normalizeVersionNote(update.note);
    if (note) next.note = note;
    else delete next.note;
  }
  if (
    (version.pinned === true) === (next.pinned === true) &&
    (normalizeVersionNote(version.note) ?? '') === (normalizeVersionNote(next.note) ?? '')
  ) {
    return repository;
  }
  return {
    ...repository,
    updatedAt: now.toISOString(),
    slides: repository.slides.map((entry) =>
      entry.id !== slideId
        ? entry
        : {
            ...entry,
            versions: entry.versions.map((candidate) =>
              candidate.version === versionNumber ? next : candidate,
            ),
          },
    ),
  };
}

export interface SplitVersionOutcome {
  repository: SlideRepository;
  /** The newly created single-version slide, or null when nothing changed. */
  newSlide: Slide | null;
}

/**
 * Splits a slide version out into a new independent slide with one version.
 * The original slide and all of its history remain, but the source version is
 * marked as moved-off to the new slide. The new slide copies tags, tag
 * provenance and classification overrides so it stays filed in context.
 */
export function splitVersionToNewSlide(
  repository: SlideRepository,
  slideId: string,
  versionNumber: number,
  now: Date = new Date(),
): SplitVersionOutcome {
  const slide = repository.slides.find((entry) => entry.id === slideId);
  if (!slide) return { repository, newSlide: null };
  const source = slide.versions.find((version) => version.version === versionNumber);
  if (!source) return { repository, newSlide: null };

  const at = now.toISOString();
  const copiedVersion: SlideVersion = {
    ...source,
    version: 1,
    updatedAt: at,
    title: source.title,
    body: [...source.body],
    ...(source.preview ? { preview: source.preview } : {}),
    ...(source.source ? { source: { ...source.source } } : {}),
    ...(source.classification ? { classification: source.classification } : {}),
    ...(source.sourceContext ? { sourceContext: { ...source.sourceContext } } : {}),
    ...(source.movedOffTo ? { movedOffTo: source.movedOffTo } : {}),
  };
  const nextNumber =
    repository.slides.reduce((maximum, entry) => Math.max(maximum, entry.number), 0) + 1;
  const newSlide: Slide = {
    id: createSlideId(),
    number: nextNumber,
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
    ...(slide.classificationOverrides !== undefined
      ? { classificationOverrides: { ...slide.classificationOverrides } }
      : {}),
    splitFrom: { sourceSlideId: slideId, sourceVersionNumber: versionNumber, splitAt: at },
    visual: slide.visual,
    ...(slide.imageLabel !== undefined ? { imageLabel: slide.imageLabel } : {}),
    versions: [copiedVersion],
  };
  const wasCurrent = resolveCurrentVersion(slide)?.version === versionNumber;
  const updatedSourceVersions = slide.versions.map((version) =>
    version.version === versionNumber
      ? { ...version, movedOffTo: { slideId: newSlide.id, movedAt: at } }
      : version,
  );
  if (copiedVersion.movedOffTo) delete copiedVersion.movedOffTo;
  const remainingActive = slide.versions.filter(
    (version) => version.version !== versionNumber && !version.movedOffTo,
  );
  const replacementCurrent = wasCurrent
    ? ([...remainingActive].reverse().find((version) => version.version < versionNumber) ??
      remainingActive[0])
    : undefined;
  const updatedSourceSlide: Slide = {
    ...slide,
    versions: updatedSourceVersions,
    ...(replacementCurrent !== undefined
      ? { currentVersionNumber: replacementCurrent.version }
      : {}),
  };

  return {
    repository: {
      ...repository,
      slides: [
        ...repository.slides.map((entry) =>
          entry.id === slideId ? updatedSourceSlide : entry,
        ),
        newSlide,
      ],
      updatedAt: at,
    },
    newSlide,
  };
}

export interface SplitReturnInfo {
  targetSlideId: string;
  targetSlideNumber?: number | undefined;
  canReturn: boolean;
  reason?: string | undefined;
}

/** Whether a moved-off version can safely be returned to its source slide. */
export function splitReturnInfo(
  repository: SlideRepository,
  sourceSlideId: string,
  versionNumber: number,
): SplitReturnInfo | undefined {
  const sourceSlide = repository.slides.find((slide) => slide.id === sourceSlideId);
  const source = sourceSlide?.versions.find((version) => version.version === versionNumber);
  const moved = source?.movedOffTo;
  if (!moved) return undefined;
  const target = repository.slides.find((slide) => slide.id === moved.slideId);
  if (!target) {
    const inTrash = (repository.trash ?? []).some(
      (entry) => entry.kind === 'slide' && entry.slide.id === moved.slideId,
    );
    return {
      targetSlideId: moved.slideId,
      canReturn: false,
      reason: inTrash
        ? 'The split slide is in Trash. Restore it first.'
        : 'The split slide no longer exists (it may have been merged with another slide).',
    };
  }
  if (target.versions.length !== 1) {
    return {
      targetSlideId: target.id,
      targetSlideNumber: target.number,
      canReturn: false,
      reason: 'The split slide has been matched with another version or slide.',
    };
  }
  const origin = target.splitFrom;
  if (
    origin &&
    (origin.sourceSlideId !== sourceSlideId || origin.sourceVersionNumber !== versionNumber)
  ) {
    return {
      targetSlideId: target.id,
      targetSlideNumber: target.number,
      canReturn: false,
      reason: 'The split slide origin no longer matches this version.',
    };
  }
  return {
    targetSlideId: target.id,
    targetSlideNumber: target.number,
    canReturn: true,
  };
}

export interface ReturnSplitOutcome {
  repository: SlideRepository;
  removedSlideId: string | null;
  reason?: string | undefined;
}

/**
 * Returns a moved-off split slide to its source slide by removing the separate
 * single-version slide and clearing the moved-off marker. Refuses when the
 * split slide has meanwhile gained versions or been merged/matched away.
 */
export function returnSplitVersion(
  repository: SlideRepository,
  sourceSlideId: string,
  versionNumber: number,
  now: Date = new Date(),
): ReturnSplitOutcome {
  const info = splitReturnInfo(repository, sourceSlideId, versionNumber);
  if (!info) return { repository, removedSlideId: null };
  if (!info.canReturn) {
    return { repository, removedSlideId: null, reason: info.reason };
  }
  const at = now.toISOString();
  return {
    repository: {
      ...repository,
      slides: repository.slides
        .filter((slide) => slide.id !== info.targetSlideId)
        .map((slide) =>
          slide.id === sourceSlideId
            ? {
                ...slide,
                versions: slide.versions.map((version) => {
                  if (version.version !== versionNumber) return version;
                  const { movedOffTo: _moved, ...rest } = version;
                  return rest;
                }),
              }
            : slide,
        )
        .map((slide, index) => ({ ...slide, number: index + 1 })),
      updatedAt: at,
    },
    removedSlideId: info.targetSlideId,
  };
}

export type DiffKind = 'added' | 'removed' | 'unchanged';

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/**
 * Line diff between two slide bodies, via longest common subsequence, so a
 * version shows what it added and removed rather than only its full text.
 */
export function diffLines(before: readonly string[], after: readonly string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;

  // dp[i][j] = length of the LCS of before[i..] and after[j..]
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        before[i] === after[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ kind: 'unchanged', text: before[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'removed', text: before[i]! });
      i += 1;
    } else {
      out.push({ kind: 'added', text: after[j]! });
      j += 1;
    }
  }

  while (i < n) {
    out.push({ kind: 'removed', text: before[i]! });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: 'added', text: after[j]! });
    j += 1;
  }

  return out;
}

/** Diff of a version against the one before it. */
export function diffAgainstPrevious(slide: Slide, versionNumber: number): DiffLine[] {
  const index = slide.versions.findIndex((v) => v.version === versionNumber);
  if (index === -1) return [];
  const current = slide.versions[index]!;
  const previous = index === 0 ? [] : slide.versions[index - 1]!.body;
  return diffLines(previous, current.body);
}
