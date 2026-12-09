import { describe, expect, it } from 'vitest';
import { buildRepository } from '../data/demoRepository.ts';
import { fileImportedSlides, type ImportRequest } from './import.ts';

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
    const repo = buildRepository();
    const before = repo.slides.length;
    const next = fileImportedSlides(repo, request());
    expect(next.slides).toHaveLength(before + 2);
    expect(next.slides.at(-2)?.versions[0]?.title).toBe('New Topic');
  });

  it('files at the start when asked', () => {
    const next = fileImportedSlides(buildRepository(), request({ position: 'start' }));
    expect(next.slides[0]?.versions[0]?.title).toBe('New Topic');
  });

  it('files after a specific slide', () => {
    const repo = buildRepository();
    const anchor = repo.slides[1]!;
    const next = fileImportedSlides(repo, request({ position: `after:${anchor.id}` }));
    const index = next.slides.findIndex((s) => s.id === anchor.id);
    expect(next.slides[index + 1]?.versions[0]?.title).toBe('New Topic');
  });

  it('keeps pool numbering contiguous after insertion', () => {
    const next = fileImportedSlides(buildRepository(), request({ position: 'start' }));
    expect(next.slides.map((s) => s.number)).toEqual(next.slides.map((_, i) => i + 1));
  });

  it('files slides under the requested tag', () => {
    const next = fileImportedSlides(
      buildRepository(),
      request({ tags: { tagId: 'metrics' } }),
    );
    const created = next.slides.find((s) => s.versions[0]?.title === 'New Topic');
    expect(created?.tagIds).toEqual(['metrics']);
  });

  it('files slides untagged when no tag is chosen', () => {
    const next = fileImportedSlides(buildRepository(), request({ tags: 'unsorted' }));
    const created = next.slides.find((s) => s.versions[0]?.title === 'New Topic');
    expect(created?.tagIds).toEqual([]);
  });

  it('drops an unknown tag instead of inventing one', () => {
    const next = fileImportedSlides(
      buildRepository(),
      request({ tags: { tagId: 'does-not-exist' } }),
    );
    const created = next.slides.find((s) => s.versions[0]?.title === 'New Topic');
    expect(created?.tagIds).toEqual([]);
  });

  it('adds a version instead of a slide when the title already exists', () => {
    const repo = buildRepository();
    const before = repo.slides.length;
    const next = fileImportedSlides(
      repo,
      request({ versioning: 'newVersions', slides: [{ title: 'Roadmap', body: ['Updated'] }] }),
    );

    expect(next.slides).toHaveLength(before);
    const roadmap = next.slides.find((s) => s.versions.at(-1)?.title === 'Roadmap');
    expect(roadmap?.versions.at(-1)?.body).toEqual(['Updated']);
    expect(roadmap?.versions.length).toBe(3);
    expect(roadmap?.versions.at(-1)?.version).toBe(13);
  });

  it('keeps existing tags when versioning into a new tag', () => {
    const repo = buildRepository();
    const roadmap = repo.slides.find((s) => s.versions.at(-1)?.title === 'Roadmap')!;
    const next = fileImportedSlides(repo, {
      slides: [{ title: 'Roadmap', body: ['Revised'] }],
      position: 'end',
      versioning: 'newVersions',
      tags: { tagId: 'risk' },
      fileName: 'revision.pptx',
    });
    const after = next.slides.find((s) => s.id === roadmap.id)!;
    expect(after.tagIds).toContain('planning');
    expect(after.tagIds).toContain('delivery');
    expect(after.tagIds).toContain('risk');
  });

  it('files unmatched titles as new slides under newVersions', () => {
    const repo = buildRepository();
    const next = fileImportedSlides(
      repo,
      request({ versioning: 'newVersions', slides: [{ title: 'Brand new', body: [] }] }),
    );
    expect(next.slides).toHaveLength(repo.slides.length + 1);
  });

  it('never mutates the input pool', () => {
    const repo = buildRepository();
    const snapshot = JSON.stringify(repo);
    fileImportedSlides(repo, request({ position: 'start' }));
    expect(JSON.stringify(repo)).toBe(snapshot);
  });

  it('bumps the pool version and timestamp', () => {
    const repo = buildRepository();
    const next = fileImportedSlides(repo, request());
    expect(next.version).toBe(repo.version + 1);
    expect(next.updatedAt).not.toBe(repo.updatedAt);
  });

  it('gives filed slides unique ids', () => {
    const once = fileImportedSlides(buildRepository(), request());
    const twice = fileImportedSlides(once, request());
    const ids = twice.slides.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
