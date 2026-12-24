import { describe, expect, it } from 'vitest';
import { sampleRepository } from '../fixtures/repository.ts';
import {
  diffAgainstPrevious,
  diffLines,
  isCurrentVersion,
  latestOf,
  nextVersionNumber,
  restoreVersion,
  returnSplitVersion,
  setVersionAnnotation,
  splitReturnInfo,
  splitVersionToNewSlide,
} from '../../lib/versions.ts';

const NOW = new Date('2026-05-01T10:00:00Z');

describe('nextVersionNumber', () => {
  it('continues after the highest version, not the array length', () => {
    const repo = sampleRepository();
    const slide = repo.slides[0]!;
    expect(nextVersionNumber(slide)).toBe(3);
  });
});

describe('isCurrentVersion', () => {
  it('only the newest version is current', () => {
    const slide = sampleRepository().slides[2]!;
    expect(isCurrentVersion(slide, 3)).toBe(true);
    expect(isCurrentVersion(slide, 2)).toBe(false);
  });
});

describe('restoreVersion', () => {
  const repo = sampleRepository();
  const context = repo.slides.find((s) => s.id === 'slide-3')!;

  it('selects an older version as current without deleting or adding history', () => {
    const { repository, restored } = restoreVersion(repo, 'slide-3', 1, NOW);

    expect(restored?.version).toBe(1);
    expect(restored?.body).toEqual(['Old']);

    const after = repository.slides.find((s) => s.id === 'slide-3')!;
    expect(after.versions).toHaveLength(context.versions.length);
    expect(after.versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(after.currentVersionNumber).toBe(1);
  });

  it('makes the restored version current and keeps future versions intact', () => {
    const { repository } = restoreVersion(repo, 'slide-3', 1, NOW);
    const after = repository.slides.find((s) => s.id === 'slide-3')!;
    expect(latestOf(after)?.body).toEqual(['Old']);
    expect(isCurrentVersion(after, 1)).toBe(true);
    expect(isCurrentVersion(after, 3)).toBe(false);
    expect(after.versions.some((v) => v.version === 3)).toBe(true);
  });

  it('is a no-op when the version is already current', () => {
    const { repository, restored } = restoreVersion(repo, 'slide-3', 3, NOW);
    expect(restored).toBeNull();
    expect(repository).toBe(repo);
  });

  it('is a no-op for an unknown slide or version', () => {
    expect(restoreVersion(repo, 'nope', 1, NOW).restored).toBeNull();
    expect(restoreVersion(repo, 'slide-3', 999, NOW).restored).toBeNull();
  });

  it('leaves other slides untouched', () => {
    const { repository } = restoreVersion(repo, 'slide-3', 1, NOW);
    const other = repository.slides.find((s) => s.id === 'slide-1')!;
    expect(JSON.stringify(other)).toBe(JSON.stringify(repo.slides[0]));
  });

  it('advances the library timestamp', () => {
    const { repository } = restoreVersion(repo, 'slide-3', 1, NOW);
    expect(repository.updatedAt).toBe(NOW.toISOString());
    expect(repository.id).toBe(repo.id);
  });

  it('does not mutate the input repository', () => {
    const snapshot = JSON.stringify(repo);
    restoreVersion(repo, 'slide-3', 1, NOW);
    expect(JSON.stringify(repo)).toBe(snapshot);
  });

  it('lets a restore be undone by restoring the version it superseded', () => {
    const first = restoreVersion(repo, 'slide-3', 1, NOW);
    const undid = restoreVersion(first.repository, 'slide-3', 3, NOW);
    const after = undid.repository.slides.find((s) => s.id === 'slide-3')!;
    expect(latestOf(after)?.body).toEqual(context.versions.at(-1)?.body);
    expect(after.versions).toHaveLength(context.versions.length);
    expect(isCurrentVersion(after, 3)).toBe(true);
  });

  it('preserves preview, source, classification and source context of the chosen version', () => {
    const base = sampleRepository();
    const enriched = {
      ...base,
      slides: base.slides.map((slide) =>
        slide.id !== 'slide-3'
          ? slide
          : {
              ...slide,
              versions: slide.versions.map((version) =>
                version.version !== 1
                  ? version
                  : {
                      ...version,
                      preview: { width: 1000, height: 500, background: '#fff', shapes: [] },
                      source: { deckId: 'deck-1', index: 2 },
                      sourceContext: { deckName: 'deck.pptx', index: 2, total: 3 },
                      classification: {
                        role: { value: 'content' as const, confidence: 0.8, signals: [] },
                        contentType: { value: 'text' as const, confidence: 0.8, signals: [] },
                      },
                    },
              ),
            },
      ),
    };
    const { repository } = restoreVersion(enriched, 'slide-3', 1, NOW);
    const after = repository.slides.find((slide) => slide.id === 'slide-3')!;
    const restored = latestOf(after)!;
    expect(restored.version).toBe(1);
    expect(restored.preview).toEqual(enriched.slides.find((s) => s.id === 'slide-3')!.versions[0]!.preview);
    expect(restored.source).toEqual({ deckId: 'deck-1', index: 2 });
    expect(restored.sourceContext).toEqual({ deckName: 'deck.pptx', index: 2, total: 3 });
    expect(restored.classification?.role.value).toBe('content');
    expect(after.versions).toHaveLength(3);
  });
});

describe('setVersionAnnotation', () => {
  it('pins and annotates a version without changing content or version count', () => {
    const repo = sampleRepository();
    const pinned = setVersionAnnotation(
      repo,
      'slide-3',
      2,
      { pinned: true, note: '  Client   feedback  ' },
      NOW,
    );
    const slide = pinned.slides.find((entry) => entry.id === 'slide-3')!;
    expect(slide.versions).toHaveLength(3);
    expect(slide.versions[1]).toMatchObject({
      version: 2,
      pinned: true,
      note: 'Client feedback',
    });
    expect(slide.versions[0]?.pinned).toBeUndefined();
    expect(slide.versions[2]?.note).toBeUndefined();
    expect(pinned.updatedAt).toBe(NOW.toISOString());
    expect(JSON.stringify(repo)).not.toContain('Client feedback');

    const cleared = setVersionAnnotation(
      pinned,
      'slide-3',
      2,
      { pinned: false, note: null },
      NOW,
    );
    const clearedSlide = cleared.slides.find((entry) => entry.id === 'slide-3')!;
    expect(clearedSlide.versions[1]?.pinned).toBeUndefined();
    expect(clearedSlide.versions[1]?.note).toBeUndefined();
    expect(clearedSlide.versions[1]?.body).toEqual(slide.versions[1]?.body);
  });

  it('is a no-op for unchanged or unknown annotations', () => {
    const repo = sampleRepository();
    expect(setVersionAnnotation(repo, 'slide-3', 2, { pinned: false })).toBe(repo);
    expect(setVersionAnnotation(repo, 'missing', 2, { pinned: true })).toBe(repo);
    expect(setVersionAnnotation(repo, 'slide-3', 99, { note: 'x' })).toBe(repo);
  });
});

describe('splitVersionToNewSlide', () => {
  it('creates an independent single-version slide and flags the source version moved off', () => {
    const repo = sampleRepository();
    const original = repo.slides.find((slide) => slide.id === 'slide-3')!;
    const { repository, newSlide } = splitVersionToNewSlide(repo, 'slide-3', 1, NOW);
    expect(newSlide).not.toBeNull();
    expect(newSlide?.versions).toHaveLength(1);
    expect(newSlide?.versions[0]?.version).toBe(1);
    expect(newSlide?.versions[0]?.body).toEqual(['Old']);
    expect(newSlide?.tagIds).toEqual(original.tagIds);
    expect(newSlide?.number).toBe(6);
    expect(newSlide?.splitFrom).toEqual({
      sourceSlideId: 'slide-3',
      sourceVersionNumber: 1,
      splitAt: NOW.toISOString(),
    });
    const afterOriginal = repository.slides.find((slide) => slide.id === 'slide-3')!;
    expect(afterOriginal.versions[0]?.movedOffTo).toEqual({
      slideId: newSlide!.id,
      movedAt: NOW.toISOString(),
    });
    expect(afterOriginal.versions.slice(1)).toEqual(original.versions.slice(1));
    expect(repository.slides).toHaveLength(repo.slides.length + 1);
  });

  it('moves the default off a split current version to the nearest active version', () => {
    const repo = sampleRepository();
    const { repository, newSlide } = splitVersionToNewSlide(repo, 'slide-3', 3, NOW);
    const after = repository.slides.find((slide) => slide.id === 'slide-3')!;
    expect(after.currentVersionNumber).toBe(2);
    expect(latestOf(after)?.version).toBe(2);
    expect(newSlide?.versions[0]?.version).toBe(1);
    expect(restoreVersion(repository, 'slide-3', 3, NOW).restored).toBeNull();
  });

  it('can return a split slide while it is unchanged, and removes the split copy', () => {
    const repo = sampleRepository();
    const split = splitVersionToNewSlide(repo, 'slide-3', 1, NOW);
    const info = splitReturnInfo(split.repository, 'slide-3', 1);
    expect(info?.canReturn).toBe(true);
    expect(info?.targetSlideNumber).toBe(6);

    const returned = returnSplitVersion(split.repository, 'slide-3', 1, NOW);
    expect(returned.removedSlideId).toBe(split.newSlide?.id);
    expect(returned.repository.slides).toHaveLength(repo.slides.length);
    const afterOriginal = returned.repository.slides.find((slide) => slide.id === 'slide-3')!;
    expect(afterOriginal.versions[0]?.movedOffTo).toBeUndefined();
  });

  it('blocks returning once the split slide has been matched with another version', () => {
    const repo = sampleRepository();
    const split = splitVersionToNewSlide(repo, 'slide-3', 1, NOW);
    const splitSlideId = split.newSlide!.id;
    const enriched = {
      ...split.repository,
      slides: split.repository.slides.map((slide) =>
        slide.id === splitSlideId
          ? {
              ...slide,
              versions: [
                ...slide.versions,
                { ...slide.versions[0]!, version: 2, body: ['Matched update'] },
              ],
            }
          : slide,
      ),
    };
    const info = splitReturnInfo(enriched, 'slide-3', 1);
    expect(info?.canReturn).toBe(false);
    expect(info?.reason).toMatch(/matched/i);
    const returned = returnSplitVersion(enriched, 'slide-3', 1, NOW);
    expect(returned.removedSlideId).toBeNull();
    expect(returned.repository).toBe(enriched);
  });
});

describe('diffLines', () => {
  it('reports no changes for identical bodies', () => {
    expect(diffLines(['a', 'b'], ['a', 'b'])).toEqual([
      { kind: 'unchanged', text: 'a' },
      { kind: 'unchanged', text: 'b' },
    ]);
  });

  it('detects an appended line', () => {
    expect(diffLines(['a'], ['a', 'b'])).toEqual([
      { kind: 'unchanged', text: 'a' },
      { kind: 'added', text: 'b' },
    ]);
  });

  it('detects a removed line', () => {
    expect(diffLines(['a', 'b'], ['a'])).toEqual([
      { kind: 'unchanged', text: 'a' },
      { kind: 'removed', text: 'b' },
    ]);
  });

  it('detects a replaced line', () => {
    const diff = diffLines(['old'], ['new']);
    expect(diff).toContainEqual({ kind: 'removed', text: 'old' });
    expect(diff).toContainEqual({ kind: 'added', text: 'new' });
  });

  it('keeps unchanged lines in order around an insertion', () => {
    const diff = diffLines(['a', 'c'], ['a', 'b', 'c']);
    expect(diff.map((d) => `${d.kind}:${d.text}`)).toEqual([
      'unchanged:a',
      'added:b',
      'unchanged:c',
    ]);
  });

  it('handles an empty previous body', () => {
    expect(diffLines([], ['x'])).toEqual([{ kind: 'added', text: 'x' }]);
  });

  it('handles both sides empty', () => {
    expect(diffLines([], [])).toEqual([]);
  });
});

describe('diffAgainstPrevious', () => {
  const slide = sampleRepository().slides[2]!;

  it('diffs the first version against an empty body', () => {
    const diff = diffAgainstPrevious(slide, 1);
    expect(diff.every((line) => line.kind === 'added')).toBe(true);
  });

  it('diffs a later version against the one before it', () => {
    const diff = diffAgainstPrevious(slide, 2);
    expect(diff).toContainEqual({ kind: 'added', text: 'New' });
    expect(diff).toContainEqual({ kind: 'unchanged', text: 'Old' });
  });

  it('returns nothing for an unknown version', () => {
    expect(diffAgainstPrevious(slide, 999)).toEqual([]);
  });
});
