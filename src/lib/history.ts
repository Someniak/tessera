import type { LibrarySnapshot, SlideRepository } from './types.ts';
import { hashSlides } from './hash.ts';
import { normalizeDuplicateExclusions } from './duplicates.ts';

let counter = 0;

function nextSnapshotId(now: Date): string {
  counter += 1;
  return `snapshot-${now.getTime().toString(36)}-${counter}`;
}

function cloneSlides(repository: SlideRepository) {
  return JSON.parse(JSON.stringify(repository.slides)) as SlideRepository['slides'];
}

/**
 * Captures the current slides as a snapshot without mutating the library.
 * The slides are deep-copied so later edits cannot rewrite history.
 */
export function snapshot(
  repository: SlideRepository,
  message: string,
  now: Date = new Date(),
): LibrarySnapshot {
  const exclusions = normalizeDuplicateExclusions(
    repository.duplicateExclusions,
    new Set(repository.slides.map((slide) => slide.id)),
  );
  return {
    id: nextSnapshotId(now),
    hash: hashSlides(repository.slides, exclusions),
    createdAt: now.toISOString(),
    message,
    slides: cloneSlides(repository),
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };
}

/** The current content hash, whether or not it has been snapshotted yet. */
export function currentHash(repository: SlideRepository): string {
  const exclusions = normalizeDuplicateExclusions(
    repository.duplicateExclusions,
    new Set(repository.slides.map((slide) => slide.id)),
  );
  return hashSlides(repository.slides, exclusions);
}

/** Records the current state as a new history entry. */
export function recordSnapshot(
  repository: SlideRepository,
  message: string,
  now: Date = new Date(),
): SlideRepository {
  return {
    ...repository,
    updatedAt: now.toISOString(),
    snapshots: [...repository.snapshots, snapshot(repository, message, now)],
  };
}

export interface SnapshotRestore {
  repository: SlideRepository;
  /** The snapshot that was restored, or null when the id was unknown. */
  restored: LibrarySnapshot | null;
}

/**
 * Restores a whole library to an earlier snapshot and appends that restore as
 * a new snapshot, so the rewind is itself undoable. Slide-level version
 * history is untouched; this only moves the pool backwards.
 */
export function restoreSnapshot(
  repository: SlideRepository,
  snapshotId: string,
  now: Date = new Date(),
): SnapshotRestore {
  const target = repository.snapshots.find((entry) => entry.id === snapshotId);
  if (!target) return { repository, restored: null };

  const restored = JSON.parse(JSON.stringify(target.slides)) as SlideRepository['slides'];
  const validIds = new Set(restored.map((slide) => slide.id));
  const exclusions = normalizeDuplicateExclusions(target.duplicateExclusions, validIds);
  const { duplicateExclusions: _previous, ...rest } = repository;
  const next: SlideRepository = {
    ...rest,
    slides: restored,
    updatedAt: now.toISOString(),
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };

  return {
    repository: {
      ...next,
      snapshots: [...next.snapshots, snapshot(next, `Restored ${target.hash.slice(0, 8)}`, now)],
    },
    restored: target,
  };
}
