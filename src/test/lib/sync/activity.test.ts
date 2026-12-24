import { describe, expect, it } from 'vitest';
import { buildRepository } from '../../../data/repository.ts';
import type { ActivityEntry, Slide, SlideRepository } from '../../../lib/types.ts';
import {
  activityValueOf,
  sameActivityValue,
} from '../../../lib/sync/activity.ts';
import {
  forwardLibraryHistory,
  historyStatusOf,
  mergeSyncedActivity,
  recordLibraryAction,
  revertLibraryHistory,
} from '../../../lib/trash.ts';

function slide(id: string, title: string): Slide {
  return {
    id,
    number: 1,
    tagIds: [],
    visual: 'text',
    versions: [
      {
        version: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        title,
        body: ['body'],
      },
    ],
  };
}

function repoWith(slides: Slide[], name = 'Main library'): SlideRepository {
  return {
    ...buildRepository(new Date('2026-01-01T00:00:00.000Z'), name),
    slides,
  };
}

function entry(id: string, message: string): ActivityEntry {
  return {
    id,
    at: '2026-01-02T00:00:00.000Z',
    kind: 'tag',
    message,
  };
}

describe('synced changelog activity', () => {
  it('strips local history snapshots from synced activity metadata', () => {
    const withHistory: ActivityEntry = {
      ...entry('a1', 'Tag added: Risk'),
      originDeviceId: 'device-a',
      history: { slides: [slide('s1', 'One')] },
    };
    const stripped = activityValueOf(withHistory);
    expect(stripped).toEqual({
      ...entry('a1', 'Tag added: Risk'),
      originDeviceId: 'device-a',
    });
    expect('history' in stripped).toBe(false);
    expect(sameActivityValue(withHistory, stripped)).toBe(true);
  });

  it('records local actions with revertible history and syncs remote entries with local snapshots', () => {
    const before = repoWith([slide('s1', 'One')]);
    const next = repoWith([slide('s1', 'One'), slide('s2', 'Two')]);
    const recorded = recordLibraryAction(
      before,
      next,
      'Import: deck.pptx',
      'import',
      new Date('2026-01-03T00:00:00.000Z'),
    );
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity?.[0]?.kind).toBe('import');
    expect(historyStatusOf(recorded).canRevert).toBe(true);

    const reverted = revertLibraryHistory(recorded, new Date('2026-01-03T00:01:00.000Z'));
    expect(reverted.repository.slides.map((item) => item.id)).toEqual(['s1']);
    const forwarded = forwardLibraryHistory(
      reverted.repository,
      new Date('2026-01-03T00:02:00.000Z'),
    );
    expect(forwarded.repository.slides.map((item) => item.id)).toEqual(['s1', 's2']);

    // Remote metadata arrives; local history snapshot is attached and revertable.
    const remoteMetadata: ActivityEntry[] = [
      activityValueOf(recorded.activity![0]!),
      { ...entry('remote-1', 'Tag added: Risk'), at: '2026-01-04T00:00:00.000Z' },
    ];
    const merged = mergeSyncedActivity(
      before,
      next,
      remoteMetadata,
      new Set(['a1', 'remote-1']),
    );
    expect(merged.activity?.map((item) => item.message)).toEqual([
      'Import: deck.pptx',
      'Tag added: Risk',
    ]);
    expect(merged.activity?.[0]?.history).toBeDefined();
    expect(merged.activity?.[1]?.history).toBeDefined();
    expect(historyStatusOf(merged).canRevert).toBe(true);
  });

  it('keeps pending local entries and drops entries removed upstream', () => {
    const base = repoWith([slide('s1', 'One')]);
    const action = recordLibraryAction(
      base,
      repoWith([slide('s1', 'One'), slide('s2', 'Two')]),
      'Local tag action',
      'tag',
      new Date('2026-01-03T00:00:00.000Z'),
    );
    const syncedAction = action.activity![0]!;
    const pendingEntry: ActivityEntry = {
      ...entry('local-pending', 'Pending local action'),
      history: { slides: action.slides },
    };
    const withPending: SlideRepository = {
      ...action,
      activity: [syncedAction, pendingEntry],
    };
    // Remote has only its own new entry; syncedAction was removed upstream.
    const merged = mergeSyncedActivity(
      withPending,
      action,
      [entry('remote-1', 'Remote action')],
      new Set([syncedAction.id, 'remote-1']),
    );
    expect(merged.activity?.map((item) => item.id)).toEqual([
      'remote-1',
      'local-pending',
    ]);
  });
});
