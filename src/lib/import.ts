import type { ImportedSlide, Slide, SlideRepository, SlideVersion } from './types.ts';
import { numericSuffix } from './ids.ts';

export type ImportPosition = 'end' | 'start' | `after:${string}`;
export type ImportVersioning = 'newVersions' | 'replace';
export type ImportTags = 'unsorted' | { tagId: string };

export interface ImportRequest {
  slides: ImportedSlide[];
  position: ImportPosition;
  versioning: ImportVersioning;
  /** Tag the imported slides are filed under. */
  tags: ImportTags;
  fileName: string;
  /** Original package bytes, kept for lossless export. */
  bytes?: ArrayBuffer | undefined;
  /** Deck store id, assigned by the caller before filing. */
  deckId?: string | undefined;
}

let counter = 0;

export function createSlideId(): string {
  counter += 1;
  return `imported-${counter}`;
}

/** Keeps new slide ids ahead of ids restored from local storage. */
export function adoptSlideIds(slides: readonly Pick<Slide, 'id'>[]): void {
  for (const slide of slides) counter = Math.max(counter, numericSuffix(slide.id, 'imported-'));
}

/** Re-numbers the pool so `number` stays a stable, gap-free identity. */
function renumber(slides: Slide[]): Slide[] {
  return slides.map((slide, index) => ({ ...slide, number: index + 1 }));
}

function currentTitle(slide: Slide): string {
  return slide.versions[slide.versions.length - 1]?.title ?? '';
}

function nextVersionNumber(slide: Slide): number {
  return Math.max(0, ...slide.versions.map((v) => v.version)) + 1;
}

function insertionIndex(repo: SlideRepository, position: ImportPosition): number {
  if (position === 'end') return repo.slides.length;
  if (position === 'start') return 0;
  const id = position.slice('after:'.length);
  const index = repo.slides.findIndex((slide) => slide.id === id);
  return index === -1 ? repo.slides.length : index + 1;
}

function tagIdsFor(repo: SlideRepository, tags: ImportTags): string[] {
  if (tags === 'unsorted') return [];
  return repo.tags.some((t) => t.id === tags.tagId) ? [tags.tagId] : [];
}

/**
 * Files a set of imported slides into the pool.
 *
 * `newVersions` matches an imported slide to an existing pool slide by title
 * and appends a version to it, so re-importing an updated deck refines the
 * shared slide instead of duplicating it. Unmatched slides, and every slide
 * under `replace`, are added as new pool entries.
 */
export function fileImportedSlides(repo: SlideRepository, request: ImportRequest): SlideRepository {
  const at = new Date().toISOString();

  const slides: Slide[] = [...repo.slides];
  const created: Slide[] = [];
  const index = insertionIndex(repo, request.position);
  const tagIds = tagIdsFor(repo, request.tags);

  for (const [index, imported] of request.slides.entries()) {
    const source = request.deckId ? { deckId: request.deckId, index } : undefined;
    const matchIndex =
      request.versioning === 'newVersions'
        ? slides.findIndex(
            (slide) => currentTitle(slide).toLowerCase() === imported.title.toLowerCase(),
          )
        : -1;

    if (matchIndex !== -1) {
      const match = slides[matchIndex];
      if (!match) continue;
      const version: SlideVersion = {
        version: nextVersionNumber(match),
        updatedAt: at,
        title: imported.title,
        body: [...imported.body],
        ...(imported.preview ? { preview: imported.preview } : {}),
        ...(source ? { source } : {}),
      };
      // Keep the slide's existing tags and add the requested one, so filing a
      // revision into a topic does not silently re-file it away from others.
      const merged = [...new Set([...match.tagIds, ...tagIds])];
      slides[matchIndex] = { ...match, tagIds: merged, versions: [...match.versions, version] };
      continue;
    }

    created.push({
      id: createSlideId(),
      number: 0,
      tagIds: [...tagIds],
      visual: 'text',
      versions: [
        {
          version: 1,
          updatedAt: at,
          title: imported.title,
          body: [...imported.body],
          ...(imported.preview ? { preview: imported.preview } : {}),
          ...(source ? { source } : {}),
        },
      ],
    });
  }

  if (created.length > 0) {
    slides.splice(index, 0, ...created);
  }

  return {
    ...repo,
    updatedAt: at,
    slides: renumber(slides),
  };
}
