import type { Slide } from './types.ts';
import type { SlideSearchResult } from './search.ts';
import { slideMatchesTopics, type Topic } from './topics.ts';

/**
 * Pure topic-filter helpers shared by the Topics panel and library view.
 *
 * Active topic ids are kept as a list; matching semantics are AND across all
 * active topics, order-preserving for the filtered slides/results, and
 * deterministic regardless of the order chips were clicked.
 */

export type TopicFilterTopic = Pick<Topic, 'terms'>;

/** Add or remove one active topic id, preserving selection order. */
export function toggleActiveTopic(
  activeTopicIds: readonly string[],
  topicId: string,
): string[] {
  return activeTopicIds.includes(topicId)
    ? activeTopicIds.filter((id) => id !== topicId)
    : [...activeTopicIds, topicId];
}

export function clearActiveTopics(): string[] {
  return [];
}

/**
 * Resolve active ids to topic objects in the ranked topic order, ignoring
 * unknown ids and duplicates so rendering is deterministic.
 */
export function resolveActiveTopics<T extends Pick<Topic, 'id' | 'terms'>>(
  topics: readonly T[],
  activeTopicIds: readonly string[],
): T[] {
  if (activeTopicIds.length === 0) return [];
  const active = new Set(activeTopicIds);
  const seen = new Set<string>();
  const resolved: T[] = [];
  for (const topic of topics) {
    if (!active.has(topic.id) || seen.has(topic.id)) continue;
    seen.add(topic.id);
    resolved.push(topic);
  }
  return resolved;
}

/** True when the slide matches every active topic (or none are active). */
export function matchesActiveTopics(
  slide: Pick<Slide, 'versions'>,
  activeTopics: readonly TopicFilterTopic[],
): boolean {
  return activeTopics.length === 0 || slideMatchesTopics(slide, activeTopics);
}

/** Filter slides by active topics, preserving repository order. */
export function filterSlidesByTopics<T extends Pick<Slide, 'versions'>>(
  slides: readonly T[],
  activeTopics: readonly TopicFilterTopic[],
): T[] {
  if (activeTopics.length === 0) return [...slides];
  return slides.filter((slide) => matchesActiveTopics(slide, activeTopics));
}

/**
 * Filter search/ranked results by active topics without disturbing order.
 * Compose after `filterSearchResults` so search, tag, type, scope, deck,
 * section and hide-boilerplate filters all intersect with topics.
 */
export function filterSearchResultsByTopics(
  results: readonly SlideSearchResult[],
  activeTopics: readonly TopicFilterTopic[],
): SlideSearchResult[] {
  if (activeTopics.length === 0) return [...results];
  return results.filter(({ slide }) => matchesActiveTopics(slide, activeTopics));
}

/**
 * Stable paging/layout key for the active topic filter, independent of click
 * order and duplicate ids.
 */
export function topicFilterSignature(activeTopicIds: readonly string[]): string {
  return [...new Set(activeTopicIds)].toSorted().join('\u001f');
}
