import { describe, expect, it } from 'vitest';
import { sampleRepository } from '../fixtures/repository.ts';
import {
  deleteSlidesFromLibrary,
  deleteVersionFromLibrary,
  emptyTrashInLibrary,
  forwardLibraryHistory,
  historyStatusOf,
  restoreTrashEntryInLibrary,
  revertLibraryHistory,
  trashMergedSlides,
} from '../../lib/trash.ts';
import { latestOf } from '../../lib/versions.ts';
import { normalizeLibraryCollection } from '../../lib/schema.ts';
import type { LibraryCollection } from '../../lib/libraries.ts';

const NOW = new Date('2026-06-01T10:00:00.000Z');

describe('slide deletion and trash restoration', () => {
  it('moves a slide to trash, renumbers the pool, and restores original order and id', () => {
    const repo = sampleRepository();
    const removed = repo.slides[1]!;
    const outcome = deleteSlidesFromLibrary(repo, [removed.id], NOW);
    expect(outcome.entries).toHaveLength(1);
    expect(outcome.repository.slides.map((slide) => slide.id)).toEqual([
      'slide-1',
      'slide-3',
      'slide-4',
      'slide-5',
    ]);
    expect(outcome.repository.slides.map((slide) => slide.number)).toEqual([1, 2, 3, 4]);
    expect(outcome.repository.trash?.[0]).toMatchObject({
      kind: 'slide',
      originalIndex: 1,
      originalNumber: 2,
      title: 'Intro',
    });
    expect(outcome.repository.activity?.at(-1)).toMatchObject({
      kind: 'delete-slide',
      message: 'Deleted slide “Intro” (#2)',
    });

    const entryId = outcome.entries[0]!.id;
    const restored = restoreTrashEntryInLibrary(outcome.repository, entryId, NOW);
    expect(restored.repository.slides.map((slide) => slide.id)).toEqual([
      'slide-1',
      'slide-2',
      'slide-3',
      'slide-4',
      'slide-5',
    ]);
    expect(restored.repository.slides.map((slide) => slide.number)).toEqual([1, 2, 3, 4, 5]);
    expect(restored.repository.trash).toBeUndefined();
    expect(restored.repository.activity?.at(-1)?.kind).toBe('restore-slide');
  });

  it('prunes duplicate exclusions for deleted slides and restores them when possible', () => {
    const repo = sampleRepository();
    repo.duplicateExclusions = [
      { a: 'slide-1', b: 'slide-2' },
      { a: 'slide-3', b: 'slide-4' },
    ];
    const outcome = deleteSlidesFromLibrary(repo, ['slide-1'], NOW);
    expect(outcome.repository.duplicateExclusions).toEqual([{ a: 'slide-3', b: 'slide-4' }]);
    const restored = restoreTrashEntryInLibrary(
      outcome.repository,
      outcome.entries[0]!.id,
      NOW,
    );
    expect(restored.repository.duplicateExclusions).toEqual([
      { a: 'slide-1', b: 'slide-2' },
      { a: 'slide-3', b: 'slide-4' },
    ]);
  });

  it('supports restoring an orphaned slide version as a new single-version slide', () => {
    const repo = sampleRepository();
    const deleted = deleteVersionFromLibrary(repo, 'slide-3', 2, NOW);
    expect(deleted.deleted).toBe('version');
    const slideDeleted = deleteSlidesFromLibrary(deleted.repository, ['slide-3'], NOW);
    const versionEntryId = deleted.entry!.id;
    const restored = restoreTrashEntryInLibrary(slideDeleted.repository, versionEntryId, NOW);
    expect(restored.restored).toMatchObject({
      kind: 'version',
      asNewSlide: true,
      versionNumber: 1,
    });
    const newSlide = restored.repository.slides.find(
      (slide) => slide.id === restored.restored?.slideId,
    );
    expect(newSlide?.versions).toHaveLength(1);
    expect(newSlide?.versions[0]?.body).toEqual(['Old', 'New']);
    expect(newSlide?.tagIds).toEqual(['metrics']);
  });
});

describe('version deletion and trash restoration', () => {
  it('deletes the current version and moves the default to the previous active version', () => {
    const repo = sampleRepository();
    const outcome = deleteVersionFromLibrary(repo, 'slide-3', 3, NOW);
    expect(outcome.deleted).toBe('version');
    const slide = outcome.repository.slides.find((entry) => entry.id === 'slide-3')!;
    expect(slide.versions.map((version) => version.version)).toEqual([1, 2]);
    expect(latestOf(slide)?.version).toBe(2);
    expect(outcome.repository.trash?.[0]).toMatchObject({
      kind: 'version',
      sourceSlideId: 'slide-3',
      versionNumber: 3,
      wasCurrent: true,
    });
    expect(outcome.repository.activity?.at(-1)).toMatchObject({
      kind: 'delete-version',
      message: 'Deleted v3 of “Metrics”',
    });

    const restored = restoreTrashEntryInLibrary(
      outcome.repository,
      outcome.entry!.id,
      NOW,
    );
    const after = restored.repository.slides.find((entry) => entry.id === 'slide-3')!;
    expect(after.versions.map((version) => version.version)).toEqual([1, 2, 3]);
    expect(latestOf(after)?.version).toBe(3);
    expect(restored.repository.trash).toBeUndefined();
  });

  it('restores a deleted non-current version without changing the current version', () => {
    const repo = sampleRepository();
    const outcome = deleteVersionFromLibrary(repo, 'slide-3', 2, NOW);
    const slide = outcome.repository.slides.find((entry) => entry.id === 'slide-3')!;
    expect(latestOf(slide)?.version).toBe(3);
    const restored = restoreTrashEntryInLibrary(
      outcome.repository,
      outcome.entry!.id,
      NOW,
    );
    const after = restored.repository.slides.find((entry) => entry.id === 'slide-3')!;
    expect(after.versions.map((version) => version.version)).toEqual([1, 2, 3]);
    expect(latestOf(after)?.version).toBe(3);
  });

  it('assigns a new version number when the original number was reused meanwhile', () => {
    const hidden = sampleRepository();
    const first = deleteVersionFromLibrary(hidden, 'slide-3', 3, NOW);
    const slide = first.repository.slides.find((entry) => entry.id === 'slide-3')!;
    const reused: typeof first.repository = {
      ...first.repository,
      slides: first.repository.slides.map((entry) =>
        entry.id !== 'slide-3'
          ? entry
          : {
              ...entry,
              versions: [
                ...slide.versions,
                {
                  version: 3,
                  updatedAt: NOW.toISOString(),
                  title: 'Metrics',
                  body: ['Replacement'],
                },
              ],
            },
      ),
    };
    const restored = restoreTrashEntryInLibrary(reused, first.entry!.id, NOW);
    const after = restored.repository.slides.find((entry) => entry.id === 'slide-3')!;
    expect(after.versions.map((version) => version.version)).toEqual([1, 2, 3, 4]);
    expect(after.versions.find((version) => version.version === 4)?.body).toEqual([
      'Old',
      'New',
      'Newest',
    ]);
  });

  it('deleting a slide’s only version moves the whole slide to trash', () => {
    const repo = sampleRepository();
    const outcome = deleteVersionFromLibrary(repo, 'slide-2', 1, NOW);
    expect(outcome.deleted).toBe('slide');
    expect(outcome.entry?.kind).toBe('slide');
    expect(outcome.repository.slides.some((slide) => slide.id === 'slide-2')).toBe(false);
    expect(outcome.repository.activity?.at(-1)?.kind).toBe('delete-slide');
  });
});

describe('empty trash, merge trash and normalization', () => {
  it('empties trash payloads but keeps the changelog entry', () => {
    const repo = sampleRepository();
    const outcome = deleteSlidesFromLibrary(repo, ['slide-2'], NOW);
    const emptied = emptyTrashInLibrary(outcome.repository, NOW);
    expect(emptied.trash).toBeUndefined();
    expect(emptied.activity?.at(-1)).toMatchObject({
      kind: 'empty-trash',
      message: 'Emptied trash (1 item permanently deleted)',
    });
    expect(emptyTrashInLibrary(emptied, NOW)).toBe(emptied);
  });

  it('records merged-away slides in trash and changelog', () => {
    const repo = sampleRepository();
    const merged = {
      ...repo,
      slides: repo.slides.filter((slide) => slide.id !== 'slide-2'),
    };
    const withTrash = trashMergedSlides(
      merged,
      [{ slide: repo.slides[1]!, originalIndex: 1 }],
      'Plan',
      NOW,
    );
    expect(withTrash.trash?.[0]).toMatchObject({
      kind: 'slide',
      title: 'Intro',
      reason: 'merged into “Plan”',
    });
    expect(withTrash.activity?.[0]).toMatchObject({
      kind: 'merge-slide',
      message: 'Merged slide “Intro” into “Plan”',
    });
  });

  it('normalizes persisted trash and activity safely', () => {
    const repo = sampleRepository();
    const outcome = deleteVersionFromLibrary(repo, 'slide-3', 2, NOW);
    const collection = {
      libraries: [
        {
          ...outcome.repository,
          trash: [
            ...(outcome.repository.trash ?? []),
            { kind: 'version', id: '', deletedAt: '' },
          ],
          activity: [
            ...(outcome.repository.activity ?? []),
            { id: 'bad', at: NOW.toISOString(), kind: 'nope', message: 'Bad' },
          ],
        },
      ],
      activeId: outcome.repository.id,
    };
    const normalized = normalizeLibraryCollection(
      collection as unknown as LibraryCollection,
    ).libraries[0]!;
    expect(normalized.trash).toHaveLength(1);
    expect(normalized.trash?.[0]?.kind).toBe('version');
    expect(normalized.activity).toHaveLength(1);
    expect(normalized.activity?.[0]?.kind).toBe('delete-version');
  });
});

describe('changelog origin labels', () => {
  it('normalizes friendly origin labels on persisted activity', () => {
    const repo = sampleRepository();
    const normalized = normalizeLibraryCollection({
      libraries: [
        {
          ...repo,
          activity: [
            {
              id: 'labeled',
              at: NOW.toISOString(),
              kind: 'tag',
              message: 'Tag added: Risk',
              originDeviceId: 'd1234567890abcdef',
              originDeviceLabel: '  Blue Fox 42  ',
            },
            {
              id: 'blank-label',
              at: NOW.toISOString(),
              kind: 'tag',
              message: 'Tag added: Risk',
              originDeviceId: 'd1234567890abcdef',
              originDeviceLabel: '   ',
            },
          ],
        },
      ],
      activeId: repo.id,
    } as unknown as LibraryCollection).libraries[0]!;
    expect(normalized.activity?.[0]?.originDeviceLabel).toBe('Blue Fox 42');
    expect(normalized.activity?.[1]?.originDeviceLabel).toBeUndefined();
  });
});

describe('changelog revert and forward', () => {
  it('reverts and forwards a slide deletion while keeping the changelog', () => {
    const repo = sampleRepository();
    const deleted = deleteSlidesFromLibrary(repo, ['slide-2'], NOW);
    expect(historyStatusOf(deleted.repository)).toMatchObject({
      cursor: 1,
      floor: 0,
      total: 1,
      canRevert: true,
      canForward: false,
    });

    const reverted = revertLibraryHistory(deleted.repository, NOW);
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.slides.map((slide) => slide.id)).toEqual(
      repo.slides.map((slide) => slide.id),
    );
    expect(reverted.repository.slides.map((slide) => slide.number)).toEqual([1, 2, 3, 4, 5]);
    expect(reverted.repository.trash).toBeUndefined();
    expect(reverted.repository.activity).toHaveLength(1);
    expect(historyStatusOf(reverted.repository)).toMatchObject({
      cursor: 0,
      canRevert: false,
      canForward: true,
    });

    const forwarded = forwardLibraryHistory(reverted.repository, NOW);
    expect(forwarded.changed).toBe(true);
    expect(forwarded.repository.slides).toHaveLength(4);
    expect(forwarded.repository.trash).toHaveLength(1);
    expect(forwarded.repository.activity?.at(-1)?.kind).toBe('delete-slide');
    expect(historyStatusOf(forwarded.repository).canForward).toBe(false);
  });

  it('reverts and forwards restores and version deletions', () => {
    const repo = sampleRepository();
    const deleted = deleteVersionFromLibrary(repo, 'slide-3', 3, NOW);
    const restored = restoreTrashEntryInLibrary(
      deleted.repository,
      deleted.entry!.id,
      NOW,
    );
    const revertedRestore = revertLibraryHistory(restored.repository, NOW);
    expect(revertedRestore.changed).toBe(true);
    const slideAfter = revertedRestore.repository.slides.find(
      (slide) => slide.id === 'slide-3',
    )!;
    expect(slideAfter.versions.map((version) => version.version)).toEqual([1, 2]);
    expect(revertedRestore.repository.trash).toHaveLength(1);

    const revertedDelete = revertLibraryHistory(revertedRestore.repository, NOW);
    expect(revertedDelete.repository.slides.find((slide) => slide.id === 'slide-3')?.versions)
      .toHaveLength(3);
    expect(revertedDelete.repository.trash).toBeUndefined();

    const forwardDelete = forwardLibraryHistory(revertedDelete.repository, NOW);
    expect(
      forwardDelete.repository.slides.find((slide) => slide.id === 'slide-3')?.versions,
    ).toHaveLength(2);
    const forwardRestore = forwardLibraryHistory(forwardDelete.repository, NOW);
    expect(
      forwardRestore.repository.slides.find((slide) => slide.id === 'slide-3')?.versions,
    ).toHaveLength(3);
    expect(forwardRestore.repository.trash).toBeUndefined();
  });

  it('starts a new changelog branch when a reverted state is changed', () => {
    const repo = sampleRepository();
    const first = deleteSlidesFromLibrary(repo, ['slide-2'], NOW);
    const second = deleteSlidesFromLibrary(first.repository, ['slide-3'], NOW);
    const reverted = revertLibraryHistory(second.repository, NOW);
    expect(reverted.repository.slides.map((slide) => slide.id)).toEqual(
      first.repository.slides.map((slide) => slide.id),
    );

    const third = deleteSlidesFromLibrary(reverted.repository, ['slide-4'], NOW);
    expect(third.repository.activity).toHaveLength(2);
    expect(third.repository.activity?.map((entry) => entry.kind)).toEqual([
      'delete-slide',
      'delete-slide',
    ]);
    expect(third.repository.slides.some((slide) => slide.id === 'slide-3')).toBe(true);
    expect(third.repository.slides.some((slide) => slide.id === 'slide-4')).toBe(false);
    expect(historyStatusOf(third.repository)).toMatchObject({
      cursor: 2,
      total: 2,
      canForward: false,
    });
  });

  it('locks revert past Empty trash permanently but still allows newer steps to move', () => {
    const repo = sampleRepository();
    const deleted = deleteSlidesFromLibrary(repo, ['slide-2'], NOW);
    const emptied = emptyTrashInLibrary(deleted.repository, NOW);
    expect(emptied.trash).toBeUndefined();
    expect(historyStatusOf(emptied)).toMatchObject({
      cursor: 2,
      floor: 2,
      total: 2,
      canRevert: false,
      canForward: false,
    });
    expect(emptied.activity?.[0]?.history).toBeUndefined();
    expect(emptied.historyBase).toBeUndefined();
    expect(revertLibraryHistory(emptied, NOW).changed).toBe(false);

    const nextDelete = deleteSlidesFromLibrary(emptied, ['slide-3'], NOW);
    const status = historyStatusOf(nextDelete.repository);
    expect(status).toMatchObject({ cursor: 3, floor: 2, canRevert: true });

    const reverted = revertLibraryHistory(nextDelete.repository, NOW);
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.slides.some((slide) => slide.id === 'slide-3')).toBe(true);
    expect(reverted.repository.slides.some((slide) => slide.id === 'slide-2')).toBe(false);
    expect(reverted.repository.trash).toBeUndefined();
    expect(historyStatusOf(reverted.repository)).toMatchObject({
      cursor: 2,
      floor: 2,
      canRevert: false,
      canForward: true,
    });
    expect(revertLibraryHistory(reverted.repository, NOW).changed).toBe(false);

    const forwarded = forwardLibraryHistory(reverted.repository, NOW);
    expect(forwarded.changed).toBe(true);
    expect(forwarded.repository.slides.some((slide) => slide.id === 'slide-3')).toBe(false);
    expect(forwarded.repository.trash).toHaveLength(1);
  });

  it('steps a grouped merge action as one revert/forward step', () => {
    const repo = sampleRepository();
    const removedSlides = [repo.slides[1]!, repo.slides[2]!];
    const removedIds = new Set(removedSlides.map((slide) => slide.id));
    const merged: typeof repo = {
      ...repo,
      slides: repo.slides
        .filter((slide) => !removedIds.has(slide.id))
        .map((slide, index) => ({ ...slide, number: index + 1 })),
    };
    const withTrash = trashMergedSlides(
      merged,
      removedSlides.map((slide, offset) => ({ slide, originalIndex: offset + 1 })),
      'Plan',
      NOW,
      repo,
    );
    expect(withTrash.activity).toHaveLength(2);
    expect(withTrash.activity?.[0]?.groupId).toBe(withTrash.activity?.[1]?.groupId);
    expect(withTrash.activity?.[0]?.history).toBeUndefined();
    expect(withTrash.activity?.[1]?.history).toBeDefined();

    const reverted = revertLibraryHistory(withTrash, NOW);
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.slides.map((slide) => slide.id)).toEqual(
      repo.slides.map((slide) => slide.id),
    );
    expect(reverted.repository.trash).toBeUndefined();
    expect(historyStatusOf(reverted.repository)).toMatchObject({
      cursor: 0,
      canRevert: false,
      canForward: true,
    });

    const forwarded = forwardLibraryHistory(reverted.repository, NOW);
    expect(forwarded.repository.slides.map((slide) => slide.id)).toEqual(
      withTrash.slides.map((slide) => slide.id),
    );
    expect(forwarded.repository.trash).toHaveLength(2);
  });

  it('normalizes history snapshots and cursor safely', () => {
    const repo = sampleRepository();
    const deleted = deleteSlidesFromLibrary(repo, ['slide-2'], NOW);
    const reverted = revertLibraryHistory(deleted.repository, NOW);
    const collection = {
      libraries: [reverted.repository],
      activeId: reverted.repository.id,
    };
    const normalized = normalizeLibraryCollection(
      collection as unknown as LibraryCollection,
    ).libraries[0]!;
    expect(normalized.historyBase?.slides).toHaveLength(5);
    expect(normalized.activity?.[0]?.history?.slides).toHaveLength(4);
    expect(normalized.historyCursor).toBe(0);
    expect(historyStatusOf(normalized).canForward).toBe(true);
    const forwarded = forwardLibraryHistory(normalized, NOW);
    expect(forwarded.repository.slides).toHaveLength(4);
  });
});
