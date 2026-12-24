import { describe, expect, it } from 'vitest';
import { buildRepository } from '../../../data/repository.ts';
import type { Slide, SlideRepository } from '../../../lib/types.ts';
import { summarizeUpstreamChange } from '../../../lib/sync/activity.ts';
import {
  forwardLibraryHistory,
  historyStatusOf,
  recordSyncedChange,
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

describe('upstream sync changelog', () => {
  it('summarizes added, removed, updated slides/tags and ignores local-only fields', () => {
    const before = repoWith([slide('s1', 'One')]);
    before.tags = [{ id: 't1', title: 'Old tag' }];
    const after: SlideRepository = {
      ...before,
      name: 'Shared library',
      tags: [{ id: 't1', title: 'Renamed tag' }, { id: 't2', title: 'New tag' }],
      slides: [
        {
          ...slide('s1', 'One'),
          versions: [
            {
              ...slide('s1', 'One').versions[0]!,
              title: 'One edited',
            },
          ],
        },
        slide('s2', 'Two'),
      ],
    };
    const message = summarizeUpstreamChange(before, after);
    expect(message).toContain('Synced from another window or device');
    expect(message).toContain('library renamed to “Shared library”');
    expect(message).toContain('1 tag added');
    expect(message).toContain('1 tag updated');
    expect(message).toContain('1 slide added');
    expect(message).toContain('1 slide updated');

    const localOnly: SlideRepository = {
      ...before,
      slides: [
        {
          ...before.slides[0]!,
          currentVersionNumber: 1,
          splitFrom: {
            sourceSlideId: 'other',
            sourceVersionNumber: 1,
            splitAt: '2026-01-02T00:00:00.000Z',
          },
          versions: [
            {
              ...before.slides[0]!.versions[0]!,
              movedOffTo: { slideId: 'other', movedAt: '2026-01-02T00:00:00.000Z' },
            },
          ],
        },
      ],
    };
    expect(summarizeUpstreamChange(before, localOnly)).toBeNull();
    expect(summarizeUpstreamChange(undefined, before)).toContain('library');
  });

  it('records a revertible changelog entry for synced content changes', () => {
    const before = repoWith([slide('s1', 'One')]);
    const after = repoWith([slide('s1', 'One'), slide('s2', 'Two')]);
    const recorded = recordSyncedChange(
      before,
      after,
      'Synced from another window or device: 1 slide added',
      new Date('2026-01-03T00:00:00.000Z'),
    );
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity?.[0]?.kind).toBe('sync');
    expect(recorded.activity?.[0]?.message).toContain('Synced from another window');
    expect(historyStatusOf(recorded).canRevert).toBe(true);
    expect(historyStatusOf(recorded).canForward).toBe(false);

    const reverted = revertLibraryHistory(recorded, new Date('2026-01-03T00:01:00.000Z'));
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.slides.map((entry) => entry.id)).toEqual(['s1']);
    expect(historyStatusOf(reverted.repository).canForward).toBe(true);

    const forwarded = forwardLibraryHistory(
      reverted.repository,
      new Date('2026-01-03T00:02:00.000Z'),
    );
    expect(forwarded.changed).toBe(true);
    expect(forwarded.repository.slides.map((entry) => entry.id)).toEqual(['s1', 's2']);
  });

  it('keeps initial remote library adoption as an informational sync entry', () => {
    const adopted = repoWith([slide('s1', 'One')], 'Shared');
    const recorded = recordSyncedChange(
      undefined,
      adopted,
      'Synced from another window or device (1 slide)',
      new Date('2026-01-03T00:00:00.000Z'),
    );
    expect(recorded.activity).toHaveLength(1);
    expect(recorded.activity?.[0]?.kind).toBe('sync');
    expect(historyStatusOf(recorded).canRevert).toBe(false);
  });
});
