import { describe, expect, it } from 'vitest';
import type { Slide, SlideVersion } from '../../lib/types.ts';
import {
  clearActiveTopics,
  filterSearchResultsByTopics,
  filterSlidesByTopics,
  matchesActiveTopics,
  resolveActiveTopics,
  toggleActiveTopic,
  topicFilterSignature,
} from '../../lib/topicFilter.ts';
import { extractTopics } from '../../lib/topics.ts';
import { filterSearchResults, searchSlides } from '../../lib/search.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function makeSlide(
  id: string,
  number: number,
  title: string,
  body: string[],
  tagIds: string[] = [],
): Slide {
  const versions: SlideVersion[] = [
    { version: 1, updatedAt: NOW, title, body: [...body] },
  ];
  return { id, number, tagIds, visual: 'text', versions };
}

function fixtureSlides(): Slide[] {
  return [
    makeSlide('s1', 1, 'Context', ['Rollout Milestones', 'Launch Readiness'], ['planning']),
    makeSlide('s2', 2, 'Roadmap', ['Rollout Milestones'], ['planning']),
    makeSlide('s3', 3, 'Current state', ['Retention Metrics', 'Launch Readiness'], ['metrics']),
    makeSlide('s4', 4, 'Key findings', ['Retention Metrics'], ['metrics']),
    makeSlide('s5', 5, 'Risks', ['Delivery Risks'], ['risk']),
    makeSlide('s6', 6, 'Opportunities', ['Delivery Risks'], ['risk']),
    makeSlide('s7', 7, 'Hiring Plan', ['Recruiting pipeline notes'], ['delivery']),
  ];
}

function topicByPhrase(slides: readonly Slide[], phrase: string) {
  const topic = extractTopics(slides).find((candidate) => candidate.phrase === phrase);
  if (!topic) throw new Error(`missing topic: ${phrase}`);
  return topic;
}

describe('active topic state', () => {
  it('toggles topic ids and clears them deterministically', () => {
    expect(toggleActiveTopic([], 'alpha')).toEqual(['alpha']);
    expect(toggleActiveTopic(['alpha'], 'beta')).toEqual(['alpha', 'beta']);
    expect(toggleActiveTopic(['alpha', 'beta'], 'alpha')).toEqual(['beta']);
    expect(toggleActiveTopic(['alpha'], 'alpha')).toEqual([]);
    expect(clearActiveTopics()).toEqual([]);
  });

  it('resolves active ids in ranked topic order, ignoring unknown/duplicate ids', () => {
    const slides = fixtureSlides();
    const topics = extractTopics(slides);
    const rollout = topicByPhrase(slides, 'Rollout Milestones');
    const launch = topicByPhrase(slides, 'Launch Readiness');
    const resolved = resolveActiveTopics(topics, [launch.id, 'unknown', rollout.id, launch.id]);
    expect(resolved.map((topic) => topic.id)).toEqual(
      topics
        .map((topic) => topic.id)
        .filter((id) => id === launch.id || id === rollout.id),
    );
    expect(resolveActiveTopics(topics, [])).toEqual([]);
  });

  it('builds an order-independent filter signature', () => {
    expect(topicFilterSignature(['b', 'a', 'a'])).toBe(topicFilterSignature(['a', 'b']));
    expect(topicFilterSignature([])).toBe('');
  });
});

describe('topic filtering', () => {
  it('filters to slides whose current version matches the topic', () => {
    const slides = fixtureSlides();
    const rollout = topicByPhrase(slides, 'Rollout Milestones');
    expect(filterSlidesByTopics(slides, [rollout]).map((slide) => slide.id)).toEqual([
      's1',
      's2',
    ]);
    expect(filterSlidesByTopics(slides, []).map((slide) => slide.id)).toEqual(
      slides.map((slide) => slide.id),
    );
  });

  it('intersects multiple active topics with AND semantics regardless of order', () => {
    const slides = fixtureSlides();
    const rollout = topicByPhrase(slides, 'Rollout Milestones');
    const launch = topicByPhrase(slides, 'Launch Readiness');
    const metrics = topicByPhrase(slides, 'Retention Metrics');
    expect(
      filterSlidesByTopics(slides, [rollout, launch]).map((slide) => slide.id),
    ).toEqual(['s1']);
    expect(
      filterSlidesByTopics(slides, [launch, rollout]).map((slide) => slide.id),
    ).toEqual(['s1']);
    expect(filterSlidesByTopics(slides, [rollout, metrics])).toEqual([]);
    expect(matchesActiveTopics(slides[1]!, [rollout, launch])).toBe(false);
    expect(matchesActiveTopics(slides[1]!, [])).toBe(true);
  });

  it('ignores non-current versions when matching', () => {
    const slide: Slide = {
      id: 'history',
      number: 1,
      tagIds: [],
      visual: 'text',
      currentVersionNumber: 2,
      versions: [
        { version: 1, updatedAt: NOW, title: 'Old Rollout Milestones', body: [] },
        { version: 2, updatedAt: NOW, title: 'Fresh plan', body: ['New priorities'] },
      ],
    };
    const active = [{ terms: ['rollout', 'mileston'] }];
    expect(filterSlidesByTopics([slide], active)).toEqual([]);
  });

  it('composes with search, tag, section, deck and hide-boilerplate filters', () => {
    const repository = {
      id: 'lib',
      name: 'Lib',
      updatedAt: NOW,
      tags: [],
      slides: fixtureSlides().map((slide, index) => ({
        ...slide,
        versions: slide.versions.map((version) => ({
          ...version,
          sourceContext: {
            deckName: slide.id === 's1' || slide.id === 's2' ? 'planning.pptx' : 'other.pptx',
            section: slide.id === 's1' || slide.id === 's3' ? 'Strategy' : 'Results',
            index,
            total: 7,
          },
        })),
      })),
      snapshots: [],
    };
    const launch = topicByPhrase(repository.slides, 'Launch Readiness');
    const rollout = topicByPhrase(repository.slides, 'Rollout Milestones');

    // Search ranks "Launch Readiness" containing slides, then topic AND narrows.
    const ranked = searchSlides(repository, 'launch readiness');
    const launched = filterSearchResultsByTopics(ranked, [launch]);
    expect(launched.map((result) => result.slide.id)).toEqual(['s1', 's3']);

    // Existing tag/type/deck/section filtering still intersects with topics.
    const filtered = filterSearchResults(ranked, {
      tagId: 'metrics',
      deckName: 'other.pptx',
      section: 'Strategy',
    });
    expect(filtered.map((result) => result.slide.id)).toEqual(['s3']);
    expect(
      filterSearchResultsByTopics(filtered, [launch, rollout]).map(
        (result) => result.slide.id,
      ),
    ).toEqual([]);
    expect(
      filterSearchResultsByTopics(ranked, [launch]).map((result) => result.slide.id),
    ).toEqual(['s1', 's3']);

    // Boilerplate filtering composes before or after topic filtering.
    const withBoilerplateRole = repository.slides.map((slide) =>
      slide.id === 's1'
        ? {
            ...slide,
            classificationOverrides: { role: 'title' as const },
          }
        : slide,
    );
    const afterSearch = searchSlides(
      { ...repository, slides: withBoilerplateRole },
      'launch readiness',
    );
    const noBoilerplate = filterSearchResults(afterSearch, { hideBoilerplate: true });
    expect(
      filterSearchResultsByTopics(noBoilerplate, [launch]).map((result) => result.slide.id),
    ).toEqual(['s3']);
  });
});
