import { describe, expect, it } from 'vitest';
import { sampleRepository } from '../fixtures/repository.ts';
import { fileImportedSlides, type ImportRequest } from '../../lib/import.ts';

const slides = [
  { title: 'New Topic', body: ['First point'] },
  { title: 'Second Topic', body: ['Another point', 'And another'] },
];

function request(overrides: Partial<ImportRequest> = {}): ImportRequest {
  return {
    slides,
    position: 'end',
    versioning: 'replace',
    tags: 'unsorted',
    fileName: 'extra.pptx',
    ...overrides,
  };
}

describe('fileImportedSlides', () => {
  it('files new slides at the end by default', () => {
    const repo = sampleRepository();
    const before = repo.slides.length;
    const next = fileImportedSlides(repo, request());
    expect(next.slides).toHaveLength(before + 2);
    expect(next.slides.at(-2)?.versions[0]?.title).toBe('New Topic');
  });

  it('files at the start when asked', () => {
    const next = fileImportedSlides(sampleRepository(), request({ position: 'start' }));
    expect(next.slides[0]?.versions[0]?.title).toBe('New Topic');
  });

  it('files after a specific slide', () => {
    const repo = sampleRepository();
    const anchor = repo.slides[1]!;
    const next = fileImportedSlides(repo, request({ position: `after:${anchor.id}` }));
    const index = next.slides.findIndex((s) => s.id === anchor.id);
    expect(next.slides[index + 1]?.versions[0]?.title).toBe('New Topic');
  });

  it('keeps pool numbering contiguous after insertion', () => {
    const next = fileImportedSlides(sampleRepository(), request({ position: 'start' }));
    expect(next.slides.map((s) => s.number)).toEqual(next.slides.map((_, i) => i + 1));
  });

  it('files slides under the requested tag', () => {
    const next = fileImportedSlides(
      sampleRepository(),
      request({ tags: { tagId: 'metrics' } }),
    );
    const created = next.slides.find((s) => s.versions[0]?.title === 'New Topic');
    expect(created?.tagIds).toEqual(['metrics']);
  });

  it('files slides untagged when no tag is chosen', () => {
    const next = fileImportedSlides(sampleRepository(), request({ tags: 'unsorted' }));
    const created = next.slides.find((s) => s.versions[0]?.title === 'New Topic');
    expect(created?.tagIds).toEqual([]);
  });

  it('drops an unknown tag instead of inventing one', () => {
    const next = fileImportedSlides(
      sampleRepository(),
      request({ tags: { tagId: 'does-not-exist' } }),
    );
    const created = next.slides.find((s) => s.versions[0]?.title === 'New Topic');
    expect(created?.tagIds).toEqual([]);
  });

  it('adds a version instead of a slide when the title already exists', () => {
    const repo = sampleRepository();
    const before = repo.slides.length;
    const next = fileImportedSlides(
      repo,
      request({ versioning: 'newVersions', slides: [{ title: 'Plan', body: ['Updated'] }] }),
    );

    expect(next.slides).toHaveLength(before);
    const plan = next.slides.find((s) => s.versions.at(-1)?.title === 'Plan');
    expect(plan?.versions.at(-1)?.body).toEqual(['Updated']);
    expect(plan?.versions.length).toBe(3);
    expect(plan?.versions.at(-1)?.version).toBe(3);
  });

  it('keeps existing tags when versioning into a new tag', () => {
    const repo = sampleRepository();
    const multi = repo.slides.find((s) => s.versions.at(-1)?.title === 'Plan')!;
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Plan', body: ['Revised'] }],
      position: 'end',
      versioning: 'newVersions',
      tags: { tagId: 'risk' },
      fileName: 'revision.pptx',
    });
    const after = next.slides.find((s) => s.id === multi.id)!;
    expect(after.tagIds).toContain('planning');
    expect(after.tagIds).toContain('delivery');
    expect(after.tagIds).toContain('risk');
  });

  it('files unmatched titles as new slides under newVersions', () => {
    const repo = sampleRepository();
    const next = fileImportedSlides(
      repo,
      request({ versioning: 'newVersions', slides: [{ title: 'Brand new', body: [] }] }),
    );
    expect(next.slides).toHaveLength(repo.slides.length + 1);
  });

  it('never mutates the input pool', () => {
    const repo = sampleRepository();
    const snapshot = JSON.stringify(repo);
    fileImportedSlides(repo, request({ position: 'start' }));
    expect(JSON.stringify(repo)).toBe(snapshot);
  });

  it('advances the library timestamp', () => {
    const repo = sampleRepository();
    const next = fileImportedSlides(repo, request());
    expect(next.updatedAt).not.toBe(repo.updatedAt);
    expect(next.id).toBe(repo.id);
  });

  it('gives filed slides unique ids', () => {
    const once = fileImportedSlides(sampleRepository(), request());
    const twice = fileImportedSlides(once, request());
    const ids = twice.slides.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
