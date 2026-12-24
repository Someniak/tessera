import type { Slide, SlideRepository, Tag } from '../types.ts';
import { canonicalJson } from './canonical.ts';

function countLabel(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

function tagSignature(tag: Tag): string {
  return canonicalJson({
    id: tag.id,
    title: tag.title,
    aliases: tag.aliases ?? [],
  });
}

function slideSignature(slide: Slide): string {
  const {
    number: _number,
    currentVersionNumber: _current,
    splitFrom: _split,
    ...rest
  } = slide;
  const versions = slide.versions.map(({ movedOffTo: _moved, ...version }) => version);
  return canonicalJson({ ...rest, versions });
}

/**
 * Describes content changes coming from another synced window/device for the
 * local Changelog. Returns null when only local-only metadata changed.
 */
export function summarizeUpstreamChange(
  previous: SlideRepository | undefined,
  next: SlideRepository,
): string | null {
  if (!previous) {
    return `Synced from another window or device (library “${next.name}”, ${countLabel(
      next.slides.length,
      'slide',
    )})`;
  }

  const parts: string[] = [];
  if (previous.name !== next.name) {
    parts.push(`library renamed to “${next.name}”`);
  }

  const previousTags = new Map(previous.tags.map((tag) => [tag.id, tag]));
  const nextTags = new Map(next.tags.map((tag) => [tag.id, tag]));
  let tagsAdded = 0;
  let tagsRemoved = 0;
  let tagsUpdated = 0;
  for (const [tagId, tag] of nextTags) {
    const before = previousTags.get(tagId);
    if (!before) tagsAdded += 1;
    else if (tagSignature(before) !== tagSignature(tag)) tagsUpdated += 1;
  }
  for (const tagId of previousTags.keys()) {
    if (!nextTags.has(tagId)) tagsRemoved += 1;
  }
  if (tagsAdded > 0) parts.push(`${countLabel(tagsAdded, 'tag')} added`);
  if (tagsRemoved > 0) parts.push(`${countLabel(tagsRemoved, 'tag')} removed`);
  if (tagsUpdated > 0) parts.push(`${countLabel(tagsUpdated, 'tag')} updated`);

  const previousSlides = new Map(previous.slides.map((slide) => [slide.id, slide]));
  const nextSlides = new Map(next.slides.map((slide) => [slide.id, slide]));
  let slidesAdded = 0;
  let slidesRemoved = 0;
  let slidesUpdated = 0;
  for (const [slideId, slide] of nextSlides) {
    const before = previousSlides.get(slideId);
    if (!before) slidesAdded += 1;
    else if (slideSignature(before) !== slideSignature(slide)) slidesUpdated += 1;
  }
  for (const slideId of previousSlides.keys()) {
    if (!nextSlides.has(slideId)) slidesRemoved += 1;
  }
  if (slidesAdded > 0) parts.push(`${countLabel(slidesAdded, 'slide')} added`);
  if (slidesRemoved > 0) parts.push(`${countLabel(slidesRemoved, 'slide')} removed`);
  if (slidesUpdated > 0) parts.push(`${countLabel(slidesUpdated, 'slide')} updated`);

  if (
    canonicalJson(previous.duplicateExclusions ?? []) !==
    canonicalJson(next.duplicateExclusions ?? [])
  ) {
    parts.push('duplicate review decisions updated');
  }

  if (parts.length === 0) return null;
  return `Synced from another window or device: ${parts.join(', ')}`;
}
