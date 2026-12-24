import type { LibrarySnapshot, SlideRepository } from './types.ts';
import { hashSlides } from './hash.ts';
import { normalizeDuplicateExclusions } from './duplicates.ts';

let counter = 0;

function nextSnapshotId(now: Date): string {
  counter += 1;
  return `snapshot-${now.getTime().toString(36)}-${counter}`;
}

/**
 * Captures the current slides as a snapshot without mutating the library.
 * Slide objects are immutable across library updates, so the snapshot shares
 * them structurally instead of cloning preview images and base64 media.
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
    slides: [...repository.slides],
    ...(exclusions.length > 0 ? { duplicateExclusions: exclusions } : {}),
  };
}

/**
 * Legacy snapshot helpers (`snapshot`, `recordSnapshot`, `restoreSnapshot`) are
 * kept for API/test compatibility only. The app no longer appends
 * `library.snapshots`: changelog `activity[].history` plus
 * `historyBase`/`historyCursor` handle revert/forward and are persisted and
 * synced. Nothing reads in-memory library snapshots.
 */

/** The current content hash, whether or not it has been snapshotted yet. */
export function currentHash(repository: SlideRepository): string {
  const exclusions = normalizeDuplicateExclusions(
    repository.duplicateExclusions,
    new Set(repository.slides.map((slide) => slide.id)),
  );
  return hashSlides(repository.slides, exclusions);
}

/**
 * Legacy helper: records the current state as a new snapshot entry. App
 * mutations and imports no longer call this; see the note above.
 */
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

  const restored = [...target.slides];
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
