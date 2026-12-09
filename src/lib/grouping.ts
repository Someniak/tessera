import type { Slide, SlideRepository } from './types.ts';

export interface SlideGroup {
  /** Tag id, or `untagged` for slides that carry no tag. */
  id: string;
  title: string;
  slides: Slide[];
}

export const UNTAGGED = 'untagged';

/** The tag a slide is listed under: its first tag, or none. */
export function primaryTag(slide: Slide): string | undefined {
  return slide.tagIds[0];
}

/**
 * Groups the pool into topic buckets for browsing.
 *
 * Each slide appears exactly once, under its first (primary) tag, so the pool
 * reads as a set of distinct slides rather than duplicated rows. A slide's
 * other tags stay visible on the card and remain searchable through the tag
 * filter. Slides with no tags land in a trailing "Untagged" group.
 */
export function groupByTag(repository: SlideRepository, slides: readonly Slide[]): SlideGroup[] {
  const groups: SlideGroup[] = repository.tags
    .map((tag) => ({
      id: tag.id,
      title: tag.title,
      slides: slides.filter((slide) => primaryTag(slide) === tag.id),
    }))
    .filter((group) => group.slides.length > 0);

  const untagged = slides.filter((slide) => slide.tagIds.length === 0);
  if (untagged.length > 0) {
    groups.push({ id: UNTAGGED, title: 'Untagged', slides: untagged });
  }

  return groups;
}

/** All tags carried by a slide, in repository order. */
export function tagsOf(repository: SlideRepository, slide: Slide): string[] {
  return repository.tags
    .filter((tag) => slide.tagIds.includes(tag.id))
    .map((tag) => tag.title);
}
