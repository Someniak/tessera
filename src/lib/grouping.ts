import type { Slide, SlideRepository } from './types.ts';
import { primaryTagOf } from './tags.ts';

export interface SlideGroup {
  /** Tag id, or `needs-review` for slides that need review. */
  id: string;
  title: string;
  slides: Slide[];
}

export const NEEDS_REVIEW = 'needs-review';
export const NEEDS_REVIEW_TITLE = 'Needs review';

/**
 * A slide belongs in the review inbox when it carries no applied tag, which
 * includes slides that only have low-confidence pending suggestions.
 */
export function needsReview(slide: Slide): boolean {
  return slide.tagIds.length === 0;
}

/**
 * The tag a slide is listed under: its first manual tag, otherwise its
 * highest-confidence automatic tag, or none when untagged.
 */
export function primaryTag(slide: Slide): string | undefined {
  return primaryTagOf(slide);
}

/**
 * Groups the pool into topic buckets for browsing.
 *
 * Each slide appears exactly once, under its first (primary) tag, so the pool
 * reads as a set of distinct slides rather than duplicated rows. A slide's
 * other tags stay visible on the card and remain searchable through the tag
 * filter. Slides with no applied tag (including suggestion-only slides) land
 * in a leading "Needs review" group (also available from the tag filter).
 */
export function groupByTag(repository: SlideRepository, slides: readonly Slide[]): SlideGroup[] {
  const groups: SlideGroup[] = [];

  const reviewSlides = slides.filter(needsReview);
  if (reviewSlides.length > 0) {
    groups.push({ id: NEEDS_REVIEW, title: NEEDS_REVIEW_TITLE, slides: reviewSlides });
  }

  for (const tag of repository.tags) {
    const tagged = slides.filter((slide) => primaryTag(slide) === tag.id);
    if (tagged.length > 0) {
      groups.push({ id: tag.id, title: tag.title, slides: tagged });
    }
  }

  return groups;
}

/** All tags carried by a slide, in repository order. */
export function tagsOf(repository: SlideRepository, slide: Slide): string[] {
  return repository.tags
    .filter((tag) => slide.tagIds.includes(tag.id))
    .map((tag) => tag.title);
}
