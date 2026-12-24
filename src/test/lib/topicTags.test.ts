import { describe, expect, it } from 'vitest';
import type { Slide, SlideRepository, Tag } from '../../lib/types.ts';
import { buildRepository } from '../../data/repository.ts';
import {
  AUTO_APPLY_THRESHOLD,
  SUGGESTION_THRESHOLD,
} from '../../lib/autotag.ts';
import { fileImportedBatch, fileImportedSlides } from '../../lib/import.ts';
import {
  TAG_SIGNALS,
  isTagSignal,
  signalPriority,
  tagLinksOf,
  tagSignalLabel,
  tagSuggestionsOf,
} from '../../lib/tags.ts';
import {
  TOPIC_AUTO_MIN_COVERAGE,
  TOPIC_AUTO_MIN_SCORE,
  TOPIC_AUTO_MIN_SLIDE_COUNT,
  TOPIC_MAX_AUTO_PROMOTED_TAGS,
  TOPIC_MAX_SUGGESTIONS_PER_SLIDE,
  TOPIC_SUGGESTION_MAX_SCORE,
  applyTopicTagsToSlides,
  autoTagUntaggedSlides,
  planTopicTagCandidates,
  topicApplyScore,
  topicSuggestionScore,
} from '../../lib/topicTags.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const NOW_DATE = new Date(NOW);

const TEST_TAGS: readonly Tag[] = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  { id: 'delivery', title: 'Delivery' },
];

function slide(
  id: string,
  number: number,
  title: string,
  body: string[] = [],
  overrides: Partial<Slide> = {},
): Slide {
  return {
    id,
    number,
    tagIds: [],
    visual: 'text',
    versions: [{ version: 1, updatedAt: NOW, title, body }],
    ...overrides,
  };
}

function repoWith(
  slides: Slide[],
  tags: readonly Tag[] = TEST_TAGS,
): SlideRepository {
  return {
    ...buildRepository(NOW_DATE),
    tags: tags.map((tag) => ({ ...tag })),
    slides,
  };
}

describe('topic tag signal metadata', () => {
  it('registers topic after vocabulary and before similarity', () => {
    expect(TAG_SIGNALS).toEqual([
      'section',
      'divider',
      'vocabulary',
      'topic',
      'similarity',
    ]);
    expect(isTagSignal('topic')).toBe(true);
    expect(signalPriority('section')).toBe(0);
    expect(signalPriority('divider')).toBe(1);
    expect(signalPriority('vocabulary')).toBe(2);
    expect(signalPriority('topic')).toBe(3);
    expect(signalPriority('similarity')).toBe(4);
    expect(tagSignalLabel('topic')).toBe('Auto-tagged from repeated wording');
  });

  it('documents conservative thresholds and score bounds', () => {
    expect(TOPIC_AUTO_MIN_SLIDE_COUNT).toBeGreaterThanOrEqual(3);
    expect(TOPIC_AUTO_MIN_COVERAGE).toBeGreaterThanOrEqual(0.25);
    expect(TOPIC_AUTO_MIN_SCORE).toBeGreaterThan(0);
    expect(TOPIC_MAX_AUTO_PROMOTED_TAGS).toBeGreaterThanOrEqual(4);
    expect(TOPIC_MAX_AUTO_PROMOTED_TAGS).toBeLessThanOrEqual(6);
    expect(TOPIC_SUGGESTION_MAX_SCORE).toBeLessThan(AUTO_APPLY_THRESHOLD);
    expect(TOPIC_MAX_SUGGESTIONS_PER_SLIDE).toBe(3);

    const low = { slideCount: 1 };
    const high = { slideCount: 10 };
    expect(topicApplyScore(low, 10)).toBeGreaterThanOrEqual(AUTO_APPLY_THRESHOLD);
    expect(topicApplyScore(high, 10)).toBeLessThanOrEqual(0.95);
    expect(topicApplyScore(high, 10)).toBeGreaterThan(topicApplyScore(low, 10));
    expect(topicSuggestionScore(low, 10)).toBeGreaterThanOrEqual(SUGGESTION_THRESHOLD);
    expect(topicSuggestionScore(high, 10)).toBeLessThan(AUTO_APPLY_THRESHOLD);
    expect(topicSuggestionScore(high, 10)).toBeLessThanOrEqual(TOPIC_SUGGESTION_MAX_SCORE);
  });
});

describe('topic-to-tag policy', () => {
  it('suggests multi-word phrases without creating tags or noisy single words', () => {
    const repo = repoWith([
      slide('s1', 1, 'Renewal Playbooks', ['alpha']),
      slide('s2', 2, 'Renewal Playbooks', ['beta']),
      slide('s3', 3, 'Overview', ['renewal playbooks checklist']),
      slide('s4', 4, 'Budget', ['checklist item']),
      slide('s5', 5, 'Office', ['checklist notes']),
      slide('s6', 6, 'Hiring', ['recruiting pipeline']),
    ]);

    const result = applyTopicTagsToSlides(repo, undefined, NOW_DATE);
    expect(result.changed).toBe(true);
    expect(result.createdTags).toEqual([]);
    expect(result.repository.tags).toEqual(repo.tags);

    for (const id of ['s1', 's2', 's3']) {
      const target = result.repository.slides.find((entry) => entry.id === id)!;
      expect(target.tagIds).toEqual([]);
      expect(tagSuggestionsOf(target)).toContainEqual(
        expect.objectContaining({
          tagId: 'renewal-playbooks',
          signal: 'topic',
          label: 'Renewal Playbooks',
        }),
      );
    }

    for (const entry of result.repository.slides) {
      expect(entry.tagIds).toEqual([]);
      expect(tagSuggestionsOf(entry).some((suggestion) => suggestion.tagId === 'checklist')).toBe(
        false,
      );
      for (const suggestion of tagSuggestionsOf(entry)) {
        expect(suggestion.score).toBeLessThan(AUTO_APPLY_THRESHOLD);
      }
    }

    const second = applyTopicTagsToSlides(result.repository, undefined, NOW_DATE);
    expect(second.changed).toBe(false);
    expect(second.repository).toBe(result.repository);
  });

  it('maps topic phrases to existing tags as suggestions without applying them', () => {
    const tags: Tag[] = [
      ...TEST_TAGS,
      { id: 'runbook-check', title: 'Operations', aliases: ['Runbook Check'] },
    ];
    const repo = repoWith(
      [
        slide('s1', 1, 'Runbook Check Alpha', ['notes']),
        slide('s2', 2, 'Weekly Review', ['Follow Runbook Check steps']),
        slide('s3', 3, 'Runbook Check Beta', ['follow-up']),
        slide('s4', 4, 'Office Move', ['facilities checklist']),
      ],
      tags,
    );
    const tagCount = repo.tags.length;
    const result = applyTopicTagsToSlides(repo, undefined, NOW_DATE);
    expect(result.createdTags).toEqual([]);
    expect(result.repository.tags).toHaveLength(tagCount);
    for (const id of ['s1', 's2', 's3']) {
      const target = result.repository.slides.find((entry) => entry.id === id)!;
      expect(target.tagIds).toEqual([]);
      expect(tagSuggestionsOf(target)).toContainEqual(
        expect.objectContaining({ tagId: 'runbook-check', signal: 'topic' }),
      );
    }

    const singleRepo = repoWith(
      [
        slide('s1', 1, 'Risk', []),
        slide('s2', 2, 'Risk Review', ['line']),
        slide('s3', 3, 'Risk Notes', []),
        slide('s4', 4, 'Office Move', ['facilities checklist']),
        slide('s5', 5, 'Hiring Plan', ['recruiting pipeline']),
      ],
      [{ id: 'risk', title: 'Risk' }],
    );
    const single = applyTopicTagsToSlides(singleRepo, undefined, NOW_DATE);
    expect(single.createdTags).toEqual([]);
    for (const id of ['s1', 's2', 's3']) {
      const target = single.repository.slides.find((entry) => entry.id === id)!;
      expect(target.tagIds).toEqual([]);
      expect(tagSuggestionsOf(target).some((entry) => entry.signal === 'topic')).toBe(false);
    }
  });

  it('caps topic suggestions per slide and stays idempotent without creating tags', () => {
    const phrases = [
      'Arc Program',
      'Birch Program',
      'Cedar Program',
      'Delta Program',
      'Ember Program',
      'Fjord Program',
      'Grove Program',
      'Harbor Program',
    ];
    const slides = phrases.map((_, index) =>
      slide(`s${index + 1}`, index + 1, '', [
        phrases[index]!,
        phrases[(index + 1) % phrases.length]!,
        phrases[(index + 2) % phrases.length]!,
      ]),
    );
    const repo = repoWith(slides);
    const plan = planTopicTagCandidates(repo);
    expect(plan.createdTags).toEqual([]);
    expect(plan.tags).toEqual(repo.tags);

    const first = applyTopicTagsToSlides(repo, undefined, NOW_DATE);
    expect(first.createdTags).toEqual([]);
    expect(first.repository.tags).toEqual(repo.tags);
    for (const entry of first.repository.slides) {
      expect(entry.tagIds).toEqual([]);
      expect(tagSuggestionsOf(entry).length).toBeLessThanOrEqual(
        TOPIC_MAX_SUGGESTIONS_PER_SLIDE,
      );
      expect(tagSuggestionsOf(entry).every((suggestion) => suggestion.signal === 'topic')).toBe(
        true,
      );
    }

    const second = applyTopicTagsToSlides(first.repository, undefined, NOW_DATE);
    expect(second.changed).toBe(false);
    expect(second.repository).toBe(first.repository);
    expect(second.createdTags).toEqual([]);
  });

  it('never removes manual tags and respects dismissals', () => {
    const tags: Tag[] = [{ id: 'renewal-playbooks', title: 'Renewal Playbooks' }];
    const repo = repoWith(
      [
        slide('s1', 1, 'Renewal Playbooks One', [], {
          tagIds: ['renewal-playbooks'],
          tagLinks: [{ tagId: 'renewal-playbooks', source: 'manual' }],
        }),
        slide('s2', 2, 'Renewal Playbooks Two', ['notes'], {
          dismissedTagIds: ['renewal-playbooks'],
        }),
        slide('s3', 3, 'Renewal Playbooks Three', ['details']),
        slide('s4', 4, 'Office Move', ['facilities checklist']),
      ],
      tags,
    );
    const result = applyTopicTagsToSlides(repo, undefined, NOW_DATE);
    expect(result.createdTags).toEqual([]);
    const manual = result.repository.slides.find((entry) => entry.id === 's1')!;
    expect(tagLinksOf(manual)).toEqual([
      { tagId: 'renewal-playbooks', source: 'manual' },
    ]);
    const dismissed = result.repository.slides.find((entry) => entry.id === 's2')!;
    expect(dismissed.tagIds).not.toContain('renewal-playbooks');
    expect(dismissed.dismissedTagIds).toContain('renewal-playbooks');
    expect(tagSuggestionsOf(dismissed).some((entry) => entry.tagId === 'renewal-playbooks')).toBe(
      false,
    );
    const suggested = result.repository.slides.find((entry) => entry.id === 's3')!;
    expect(suggested.tagIds).toEqual([]);
    expect(tagSuggestionsOf(suggested)).toContainEqual(
      expect.objectContaining({ tagId: 'renewal-playbooks', signal: 'topic' }),
    );

    const rerun = applyTopicTagsToSlides(result.repository, undefined, NOW_DATE);
    expect(rerun.changed).toBe(false);
    expect(rerun.repository).toBe(result.repository);
  });
});

describe('topic tags during import', () => {
  it('preserves vocabulary suggestions when the topic pass adds suggestions', () => {
    const repo = buildRepository(NOW_DATE);
    repo.tags.push({ id: 'ops', title: 'Operations', aliases: ['runbook'] });
    const next = fileImportedSlides(repo, {
      fileName: 'renewal.pptx',
      slides: [
        { title: 'Quarterly Deck Overview', body: ['Opening context'] },
        { title: 'Renewal Playbooks Alpha', body: ['Check the runbook'] },
        { title: 'Renewal Playbooks Beta', body: ['Check the checklist'] },
      ],
    });
    const targets = next.slides.slice(-2);
    for (const target of targets) {
      expect(target.tagIds).toEqual([]);
      const suggestions = tagSuggestionsOf(target);
      expect(suggestions).toContainEqual(
        expect.objectContaining({
          tagId: 'renewal-playbooks',
          signal: 'topic',
          label: 'Renewal Playbooks',
        }),
      );
    }
    expect(tagSuggestionsOf(targets[0]!)).toContainEqual(
      expect.objectContaining({
        tagId: 'ops',
        signal: 'vocabulary',
        score: 0.45,
      }),
    );
  });

  it('scopes topic tagging to the union of touched slides in a multi-deck batch', () => {
    const existing = slide('existing', 1, 'Renewal Playbooks Existing', [
      'Unique alpha',
    ]);
    const repo = repoWith([
      existing,
      slide('unrelated', 2, 'Office Move', ['Unique facilities note']),
    ]);
    const result = fileImportedBatch(repo, [
      {
        fileName: 'one.pptx',
        slides: [
          { title: 'One Cover', body: ['Opening context'] },
          { title: 'Renewal Playbooks One', body: ['Unique beta'] },
        ],
      },
      {
        fileName: 'two.pptx',
        slides: [
          { title: 'Two Cover', body: ['Opening context'] },
          { title: 'Renewal Playbooks Two', body: ['Unique gamma'] },
        ],
      },
    ]);

    expect(result.summary.slidesAdded).toBe(4);
    expect(result.touchedSlideIds).toHaveLength(4);
    expect(result.touchedSlideIds).not.toContain('existing');
    expect(result.repository.tags.find((tag) => tag.id === 'renewal-playbooks')).toBeUndefined();

    const untouched = result.repository.slides.find((entry) => entry.id === 'existing')!;
    expect(untouched.tagIds).toEqual([]);
    expect(tagLinksOf(untouched)).toEqual([]);
    expect(tagSuggestionsOf(untouched)).toEqual([]);
    const touched = result.repository.slides.filter((entry) =>
      result.touchedSlideIds.includes(entry.id),
    );
    expect(touched).toHaveLength(4);
    const renewalTouched = touched.filter((entry) =>
      entry.versions.at(-1)?.title.startsWith('Renewal Playbooks'),
    );
    expect(renewalTouched).toHaveLength(2);
    for (const entry of renewalTouched) {
      expect(entry.tagIds).toEqual([]);
      expect(tagSuggestionsOf(entry)).toContainEqual(
        expect.objectContaining({
          tagId: 'renewal-playbooks',
          signal: 'topic',
          label: 'Renewal Playbooks',
        }),
      );
    }
  });

  it('keeps versioned manual tags and dismissals while adding topic suggestions', () => {
    const repo = repoWith([
      slide('s1', 1, 'Renewal Playbooks One', ['alpha'], {
        tagIds: ['planning'],
        tagLinks: [{ tagId: 'planning', source: 'manual' }],
      }),
      slide('s2', 2, 'Renewal Playbooks Two', ['beta'], {
        dismissedTagIds: ['renewal-playbooks'],
      }),
      slide('s3', 3, 'Renewal Playbooks Three', ['gamma']),
      slide('s4', 4, 'Office Move', ['delta facilities']),
    ]);
    const result = fileImportedSlides(repo, {
      fileName: 'renewal-v2.pptx',
      slides: [
        { title: 'Quarterly Deck Overview', body: ['Opening context'] },
        { title: 'Renewal Playbooks One', body: ['alpha revised'] },
      ],
    });
    expect(result.slides).toHaveLength(repo.slides.length + 1);
    const versioned = result.slides.find((entry) => entry.id === 's1')!;
    expect(versioned.versions.length).toBe(2);
    expect(tagLinksOf(versioned)).toContainEqual({ tagId: 'planning', source: 'manual' });
    expect(versioned.tagIds).not.toContain('renewal-playbooks');
    expect(tagSuggestionsOf(versioned)).toContainEqual(
      expect.objectContaining({ tagId: 'renewal-playbooks', signal: 'topic' }),
    );
    const dismissed = result.slides.find((entry) => entry.id === 's2')!;
    expect(dismissed.tagIds).not.toContain('renewal-playbooks');
    expect(dismissed.dismissedTagIds).toContain('renewal-playbooks');
  });
});

describe('auto-tag untagged slides action', () => {
  it('applies existing vocabulary and suggests topic labels without creating tags', () => {
    const repo = repoWith([
      slide('u1', 1, 'Quarterly Metrics Review', ['KPIs summary']),
      slide('u2', 2, 'Rollout Milestones', ['First phase note']),
      slide('u3', 3, 'Rollout Milestones', ['Second phase note']),
      slide('u4', 4, 'Rollout Milestones', ['Third phase note']),
      slide('u5', 5, 'Account Watch', ['Customer Churn watch'], {
        tagSuggestions: [{ tagId: 'risk', signal: 'vocabulary', score: 0.4 }],
      }),
      slide('u6', 6, 'Renewal Memo', ['Customer Churn follow-up']),
      slide('u7', 7, 'Already tagged', ['Alpha'], {
        tagIds: ['planning'],
        tagLinks: [{ tagId: 'planning', source: 'manual' }],
      }),
    ]);

    const result = autoTagUntaggedSlides(repo, NOW_DATE);
    expect(result.untaggedCount).toBe(6);
    expect(result.changed).toBe(true);
    expect(result.createdTags).toEqual([]);
    expect(result.repository.tags).toEqual(repo.tags);

    const byId = (id: string) => result.repository.slides.find((entry) => entry.id === id)!;
    expect(byId('u1').tagIds).toContain('metrics');
    expect(tagLinksOf(byId('u1'))).toContainEqual(
      expect.objectContaining({ tagId: 'metrics', signal: 'vocabulary' }),
    );
    for (const id of ['u2', 'u3', 'u4']) {
      expect(byId(id).tagIds).toEqual([]);
      expect(tagSuggestionsOf(byId(id))).toContainEqual(
        expect.objectContaining({
          tagId: 'rollout-milestones',
          signal: 'topic',
          label: 'Rollout Milestones',
        }),
      );
    }
    for (const id of ['u5', 'u6']) {
      expect(byId(id).tagIds).toEqual([]);
      expect(tagSuggestionsOf(byId(id))).toContainEqual(
        expect.objectContaining({
          tagId: 'customer-churn',
          signal: 'topic',
          label: 'Customer Churn',
        }),
      );
    }
    expect(tagSuggestionsOf(byId('u5'))).toContainEqual(
      expect.objectContaining({ tagId: 'risk', signal: 'vocabulary' }),
    );
    expect(byId('u7').tagLinks).toEqual([{ tagId: 'planning', source: 'manual' }]);
    expect(result.taggedSlides).toBe(1);
    expect(result.suggestedSlides).toBeGreaterThanOrEqual(5);

    const again = autoTagUntaggedSlides(result.repository, NOW_DATE);
    expect(again.changed).toBe(false);
    expect(again.repository).toBe(result.repository);
    expect(again.untaggedCount).toBe(5);
  });

  it('is a no-op when every slide already has an applied tag', () => {
    const repo = repoWith([
      slide('s1', 1, 'Tagged', ['Alpha'], {
        tagIds: ['planning'],
        tagLinks: [{ tagId: 'planning', source: 'manual' }],
      }),
    ]);
    const result = autoTagUntaggedSlides(repo, NOW_DATE);
    expect(result.changed).toBe(false);
    expect(result.repository).toBe(repo);
    expect(result.untaggedCount).toBe(0);
    expect(result.taggedSlides).toBe(0);
  });
});
