import { describe, expect, it } from 'vitest';
import { sampleRepository } from '../fixtures/repository.ts';
import { hashSlides, shortHash } from '../../lib/hash.ts';
import { currentHash, recordSnapshot, restoreSnapshot, snapshot } from '../../lib/history.ts';

const NOW = new Date('2026-05-01T10:00:00Z');

describe('hashSlides', () => {
  it('is independent of slide order', () => {
    const slides = sampleRepository().slides;
    const shuffled = [...slides].reverse();
    expect(hashSlides(shuffled)).toBe(hashSlides(slides));
  });

  it('changes when slide content changes', () => {
    const slides = sampleRepository().slides;
    const changed = slides.map((slide) =>
      slide.id === 'slide-1'
        ? {
            ...slide,
            versions: [...slide.versions, { version: 99, updatedAt: NOW.toISOString(), title: 'x', body: ['x'] }],
          }
        : slide,
    );
    expect(hashSlides(changed)).not.toBe(hashSlides(slides));
  });

  it('produces a stable 16-char hex fingerprint', () => {
    const hash = hashSlides(sampleRepository().slides);
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(shortHash(hash)).toHaveLength(8);
    expect(shortHash(hash)).toBe(hash.slice(0, 8));
  });
});

describe('snapshot', () => {
  it('captures the current hash and structurally shares immutable slides', () => {
    const repo = sampleRepository();
    const entry = snapshot(repo, 'first', NOW);
    expect(entry.hash).toBe(hashSlides(repo.slides));
    expect(entry.slides).toEqual(repo.slides);
    expect(entry.slides).not.toBe(repo.slides);
    expect(entry.slides[0]).toBe(repo.slides[0]);
    expect(entry.createdAt).toBe(NOW.toISOString());
    expect(entry.message).toBe('first');
  });

  it('does not alias later immutable edits back into the snapshot', () => {
    const repo = sampleRepository();
    const entry = snapshot(repo, 'first', NOW);
    const next = {
      ...repo,
      slides: repo.slides.map((slide, index) =>
        index === 0
          ? {
              ...slide,
              versions: [
                ...slide.versions,
                {
                  version: 9,
                  updatedAt: NOW.toISOString(),
                  title: 'later',
                  body: ['later'],
                },
              ],
            }
          : slide,
      ),
    };
    expect(next.slides[0]?.versions.at(-1)?.title).toBe('later');
    expect(entry.slides[0]?.versions.at(-1)?.title).not.toBe('later');
  });
});

describe('recordSnapshot', () => {
  it('appends a snapshot and advances the timestamp', () => {
    const repo = sampleRepository();
    const next = recordSnapshot(repo, 'imported', NOW);
    expect(next.snapshots).toHaveLength(repo.snapshots.length + 1);
    expect(next.snapshots.at(-1)?.message).toBe('imported');
    expect(next.updatedAt).toBe(NOW.toISOString());
    expect(next.snapshots.at(-1)?.hash).toBe(currentHash(repo));
  });

  it('leaves the input library untouched', () => {
    const repo = sampleRepository();
    const before = JSON.stringify(repo);
    recordSnapshot(repo, 'imported', NOW);
    expect(JSON.stringify(repo)).toBe(before);
  });
});

describe('restoreSnapshot', () => {
  const repo = recordSnapshot(sampleRepository(), 'first', NOW);
  const target = repo.snapshots.at(-1)!;

  it('rewinds the pool to the snapshot and records the restore', () => {
    const emptied = { ...repo, slides: [] };
    const { repository, restored } = restoreSnapshot(emptied, target.id, NOW);
    expect(restored?.id).toBe(target.id);
    expect(repository.slides).toEqual(target.slides);
    expect(repository.slides).not.toBe(target.slides);
    expect(repository.slides[0]).toBe(target.slides[0]);
    expect(repository.snapshots).toHaveLength(emptied.snapshots.length + 1);
  });

  it('is a no-op for an unknown snapshot', () => {
    const { repository, restored } = restoreSnapshot(repo, 'nope', NOW);
    expect(restored).toBeNull();
    expect(repository).toBe(repo);
  });
});
