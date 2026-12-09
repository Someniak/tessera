import { describe, expect, it } from 'vitest';
import { buildRepository } from '../data/demoRepository.ts';
import {
  diffAgainstPrevious,
  diffLines,
  isCurrentVersion,
  latestOf,
  nextVersionNumber,
  restoreVersion,
} from './versions.ts';

const NOW = new Date('2026-05-01T10:00:00Z');

describe('nextVersionNumber', () => {
  it('continues after the highest version, not the array length', () => {
    const repo = buildRepository();
    const slide = repo.slides[0]!;
    expect(nextVersionNumber(slide)).toBe(13);
  });
});

describe('isCurrentVersion', () => {
  it('only the newest version is current', () => {
    const slide = buildRepository().slides[2]!;
    expect(isCurrentVersion(slide, 12)).toBe(true);
    expect(isCurrentVersion(slide, 11)).toBe(false);
  });
});

describe('restoreVersion', () => {
  const repo = buildRepository();
  const context = repo.slides.find((s) => s.id === 'slide-3')!;

  it('appends the old content as a new version instead of deleting history', () => {
    const { repository, restored } = restoreVersion(repo, 'slide-3', 10, NOW);

    expect(restored?.version).toBe(13);
    expect(restored?.body).toEqual(['Where the project started']);

    const after = repository.slides.find((s) => s.id === 'slide-3')!;
    expect(after.versions).toHaveLength(context.versions.length + 1);
    // The versions that were skipped over are still there.
    expect(after.versions.map((v) => v.version)).toEqual([10, 11, 12, 13]);
  });

  it('makes the restored version current', () => {
    const { repository } = restoreVersion(repo, 'slide-3', 10, NOW);
    const after = repository.slides.find((s) => s.id === 'slide-3')!;
    expect(latestOf(after)?.body).toEqual(['Where the project started']);
    expect(isCurrentVersion(after, 13)).toBe(true);
  });

  it('is a no-op when the version is already current', () => {
    const { repository, restored } = restoreVersion(repo, 'slide-3', 12, NOW);
    expect(restored).toBeNull();
    expect(repository).toBe(repo);
  });

  it('is a no-op for an unknown slide or version', () => {
    expect(restoreVersion(repo, 'nope', 1, NOW).restored).toBeNull();
    expect(restoreVersion(repo, 'slide-3', 999, NOW).restored).toBeNull();
  });

  it('leaves other slides untouched', () => {
    const { repository } = restoreVersion(repo, 'slide-3', 10, NOW);
    const other = repository.slides.find((s) => s.id === 'slide-1')!;
    expect(JSON.stringify(other)).toBe(JSON.stringify(repo.slides[0]));
  });

  it('bumps the pool version and timestamp', () => {
    const { repository } = restoreVersion(repo, 'slide-3', 10, NOW);
    expect(repository.version).toBe(repo.version + 1);
    expect(repository.updatedAt).toBe(NOW.toISOString());
  });

  it('does not mutate the input repository', () => {
    const snapshot = JSON.stringify(repo);
    restoreVersion(repo, 'slide-3', 10, NOW);
    expect(JSON.stringify(repo)).toBe(snapshot);
  });

  it('lets a restore be undone by restoring the version it superseded', () => {
    const first = restoreVersion(repo, 'slide-3', 10, NOW);
    const undid = restoreVersion(first.repository, 'slide-3', 12, NOW);
    const after = undid.repository.slides.find((s) => s.id === 'slide-3')!;
    expect(latestOf(after)?.body).toEqual(context.versions.at(-1)?.body);
    expect(after.versions.at(-1)?.version).toBe(14);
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
  const slide = buildRepository().slides[2]!;

  it('diffs the first version against an empty body', () => {
    const diff = diffAgainstPrevious(slide, 10);
    expect(diff.every((line) => line.kind === 'added')).toBe(true);
  });

  it('diffs a later version against the one before it', () => {
    const diff = diffAgainstPrevious(slide, 11);
    expect(diff).toContainEqual({
      kind: 'added',
      text: 'Regulatory deadline in Q3',
    });
    expect(diff).toContainEqual({ kind: 'unchanged', text: 'Where the project started' });
  });

  it('returns nothing for an unknown version', () => {
    expect(diffAgainstPrevious(slide, 999)).toEqual([]);
  });
});
