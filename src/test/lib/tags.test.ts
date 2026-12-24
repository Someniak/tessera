import { describe, expect, it } from 'vitest';
import type { Slide, SlideRepository, Tag } from '../../lib/types.ts';
import {
  TAG_SIGNALS,
  acceptTagSuggestionGroupInLibrary,
  acceptTagSuggestionInLibrary,
  addManualTagToLibrary,
  applyManualTag,
  applyTagCandidates,
  applyTagSuggestion,
  collectTagSuggestions,
  createAndApplyTagToLibrary,
  createTag,
  createTagInLibrary,
  deleteTagFromLibrary,
  dismissAutoTag,
  dismissTagSuggestion,
  dismissTagSuggestionGroupInLibrary,
  dismissTagSuggestionInLibrary,
  isTagSignal,
  normalizeSlideTagFields,
  normalizeTag,
  normalizeTagAliases,
  primaryTagOf,
  purgeTagFromSlide,
  removeTagFromLibrary,
  renameTag,
  renameTagInLibrary,
  setTagAliases,
  tagLinksOf,
  tagSignalLabel,
  tagSuggestionsOf,
} from '../../lib/tags.ts';
import { primaryTag } from '../../lib/grouping.ts';
import { hashSlides } from '../../lib/hash.ts';
import { normalizeLibraryCollection } from '../../lib/schema.ts';
import { sampleRepository } from '../fixtures/repository.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function slide(overrides: Partial<Slide> = {}): Slide {
  return {
    id: 'slide-1',
    number: 1,
    tagIds: [],
    visual: 'text',
    versions: [{ version: 1, updatedAt: NOW, title: 'Title', body: ['Body'] }],
    ...overrides,
  };
}

describe('tag normalization', () => {
  it('trims, dedupes and drops malformed aliases', () => {
    expect(normalizeTagAliases(['  Runbook ', 'runbook', '', 42, 'Standard   Operating'])).toEqual([
      'Runbook',
      'Standard Operating',
    ]);
    expect(normalizeTagAliases('runbook')).toEqual([]);
  });

  it('normalizes a tag and drops aliases equal to its title or empty', () => {
    const tag: Tag = {
      id: 'ops',
      title: 'Operations',
      aliases: [' Operations ', 'SOP', 'sop', 'Runbook'],
    };
    expect(normalizeTag(tag)).toEqual({
      id: 'ops',
      title: 'Operations',
      aliases: ['SOP', 'Runbook'],
    });
    expect(normalizeTag({ id: 'risk', title: 'Risk', aliases: [] })).toEqual({
      id: 'risk',
      title: 'Risk',
    });
  });
});

describe('tag provenance', () => {
  it('recognizes the topic signal in normalisation and labels', () => {
    expect(TAG_SIGNALS).toContain('topic');
    expect(isTagSignal('topic')).toBe(true);
    expect(isTagSignal('nope')).toBe(false);
    expect(tagSignalLabel('topic')).toBe('Auto-tagged from repeated wording');
    const normalized = normalizeSlideTagFields(
      slide({
        tagIds: ['renewal-playbooks'],
        tagLinks: [
          { tagId: 'renewal-playbooks', source: 'auto', signal: 'topic', score: 0.8 },
        ],
        tagSuggestions: [
          {
            tagId: 'appendix',
            signal: 'topic',
            score: 0.42,
            label: 'Appendix Notes',
          },
        ],
      }),
    );
    expect(normalized.tagLinks).toEqual([
      { tagId: 'renewal-playbooks', source: 'auto', signal: 'topic', score: 0.8 },
    ]);
    expect(normalized.tagSuggestions).toEqual([
      { tagId: 'appendix', signal: 'topic', score: 0.42, label: 'Appendix Notes' },
    ]);
  });

  it('treats legacy slides without tagLinks as manual', () => {
    const legacy = slide({ tagIds: ['planning', 'delivery'] });
    expect(tagLinksOf(legacy)).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'delivery', source: 'manual' },
    ]);
  });

  it('keeps explicit auto provenance and fills missing ids as manual', () => {
    const s = slide({
      tagIds: ['risk', 'metrics'],
      tagLinks: [
        { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
        { tagId: 'ghost', source: 'manual' },
      ],
    });
    expect(tagLinksOf(s)).toEqual([
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
      { tagId: 'metrics', source: 'manual' },
    ]);
  });

  it('normalizes malformed links, suggestions and dismissals without mutating', () => {
    const messy = slide({
      tagIds: ['manual', '', 'manual'],
      tagLinks: [
        { tagId: 'manual', source: 'weird', signal: 'section', score: 0.8 },
        { tagId: 'manual', source: 'auto', signal: 'section', score: 0.5 },
        { tagId: '', source: 'auto' },
      ] as unknown as Slide['tagLinks'],
      tagSuggestions: [
        { tagId: 'risk', signal: 'vocabulary', score: 0.4 },
        { tagId: 'risk', signal: 'vocabulary', score: 0.5 },
        { tagId: 'bad', signal: 'nope', score: 0.4 },
        { tagId: 'dismissed', signal: 'divider', score: 0.3 },
        { tagId: 'applied', signal: 'vocabulary', score: 0.3 },
      ] as unknown as Slide['tagSuggestions'],
      dismissedTagIds: ['dismissed', ' dismissed ', '', 9] as unknown as string[],
    });
    messy.tagIds = ['manual', 'applied'];
    const normalized = normalizeSlideTagFields(messy);
    expect(normalized.tagIds).toEqual(['manual', 'applied']);
    expect(normalized.tagLinks).toEqual([
      { tagId: 'manual', source: 'manual' },
      { tagId: 'applied', source: 'manual' },
    ]);
    expect(normalized.tagSuggestions).toEqual([
      { tagId: 'risk', signal: 'vocabulary', score: 0.5 },
    ]);
    expect(normalized.dismissedTagIds).toEqual(['dismissed']);
    expect(messy.tagLinks).toHaveLength(3);
  });
});

describe('applying and dismissing candidates', () => {
  it('applies auto tags while never removing or replacing manual tags', () => {
    const legacy = slide({ tagIds: ['planning'] });
    const applied = applyTagCandidates(legacy, [
      {
        tagId: 'planning',
        signal: 'vocabulary',
        score: 0.9,
        decision: 'apply',
      },
      {
        tagId: 'risk',
        signal: 'section',
        score: 1,
        decision: 'apply',
      },
    ]);
    expect(applied.tagIds).toEqual(['planning', 'risk']);
    expect(tagLinksOf(applied)).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);
  });

  it('dedupes repeated applications and suggestions idempotently', () => {
    const candidates = [
      { tagId: 'risk', signal: 'section' as const, score: 1, decision: 'apply' as const },
      { tagId: 'metrics', signal: 'vocabulary' as const, score: 0.4, decision: 'suggest' as const },
    ];
    const once = applyTagCandidates(slide(), candidates);
    const twice = applyTagCandidates(once, candidates);
    expect(twice.tagIds).toEqual(['risk']);
    expect(tagLinksOf(twice)).toEqual([
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);
    expect(tagSuggestionsOf(twice)).toEqual([
      { tagId: 'metrics', signal: 'vocabulary', score: 0.4 },
    ]);
  });

  it('keeps stronger existing auto provenance on lower-confidence reruns', () => {
    const applied = applyTagCandidates(slide(), [
      { tagId: 'risk', signal: 'section', score: 1, decision: 'apply' },
    ]);
    const rerun = applyTagCandidates(applied, [
      { tagId: 'risk', signal: 'similarity', score: 0.7, decision: 'apply' },
    ]);
    expect(tagLinksOf(rerun)).toEqual([
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);
  });

  it('stores suggestions separately and never applies them', () => {
    const s = applyTagCandidates(slide(), [
      { tagId: 'risk', signal: 'vocabulary', score: 0.45, decision: 'suggest' },
    ]);
    expect(s.tagIds).toEqual([]);
    expect(tagSuggestionsOf(s)).toEqual([
      { tagId: 'risk', signal: 'vocabulary', score: 0.45 },
    ]);
  });

  it('dismissing an auto tag removes it and blocks re-suggestion', () => {
    const applied = applyTagCandidates(slide(), [
      { tagId: 'risk', signal: 'section', score: 1, decision: 'apply' },
      { tagId: 'metrics', signal: 'vocabulary', score: 0.4, decision: 'suggest' },
    ]);
    const dismissed = dismissAutoTag(applied, 'risk');
    expect(dismissed.tagIds).toEqual([]);
    expect(dismissed.dismissedTagIds).toEqual(['risk']);
    const rerun = applyTagCandidates(dismissed, [
      { tagId: 'risk', signal: 'section', score: 1, decision: 'apply' },
      { tagId: 'risk', signal: 'vocabulary', score: 0.4, decision: 'suggest' },
    ]);
    expect(rerun.tagIds).not.toContain('risk');
    expect(tagSuggestionsOf(rerun).some((s) => s.tagId === 'risk')).toBe(false);
  });

  it('dismissing a manual tag is a no-op (manual wins)', () => {
    const manual = slide({
      tagIds: ['planning'],
      tagLinks: [{ tagId: 'planning', source: 'manual' }],
    });
    expect(dismissAutoTag(manual, 'planning')).toEqual(normalizeSlideTagFields(manual));
  });

  it('merges topic suggestions with stored suggestions from other signals', () => {
    const stored = slide({
      tagSuggestions: [{ tagId: 'metrics', signal: 'vocabulary', score: 0.45 }],
    });
    const merged = applyTagCandidates(
      stored,
      [
        {
          tagId: 'renewal-playbooks',
          signal: 'topic',
          score: 0.42,
          decision: 'suggest',
          label: 'Renewal Playbooks',
        },
      ],
      { preserveExistingSuggestions: true },
    );
    expect(tagSuggestionsOf(merged)).toEqual([
      { tagId: 'metrics', signal: 'vocabulary', score: 0.45 },
      {
        tagId: 'renewal-playbooks',
        signal: 'topic',
        score: 0.42,
        label: 'Renewal Playbooks',
      },
    ]);
  });

  it('supports accepting and dismissing stored suggestions', () => {
    const suggested = slide({
      tagSuggestions: [
        { tagId: 'risk', signal: 'similarity', score: 0.5 },
        { tagId: 'metrics', signal: 'divider', score: 0.45, label: 'Metrics' },
      ],
    });
    const accepted = applyTagSuggestion(suggested, 'risk');
    expect(accepted.tagIds).toEqual(['risk']);
    expect(tagLinksOf(accepted)).toEqual([
      { tagId: 'risk', source: 'auto', signal: 'similarity', score: 0.5 },
    ]);
    expect(tagSuggestionsOf(accepted).map((s) => s.tagId)).toEqual(['metrics']);
    const dismissed = dismissTagSuggestion(accepted, 'metrics');
    expect(dismissed.dismissedTagIds).toEqual(['metrics']);
    expect(tagSuggestionsOf(dismissed)).toEqual([]);
  });

  it('upgrades an auto tag to manual and clears its dismissal', () => {
    const auto = slide({
      tagIds: ['risk'],
      tagLinks: [{ tagId: 'risk', source: 'auto', signal: 'section', score: 1 }],
      dismissedTagIds: ['risk'],
    });
    const manual = applyManualTag(auto, 'risk');
    expect(manual.tagIds).toEqual(['risk']);
    expect(tagLinksOf(manual)).toEqual([{ tagId: 'risk', source: 'manual' }]);
    expect(manual.dismissedTagIds).toBeUndefined();
  });
});

describe('primary tag selection', () => {
  it('prefers the first manual tag even when an auto tag comes first', () => {
    const s = slide({
      tagIds: ['risk', 'planning'],
      tagLinks: [
        { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
        { tagId: 'planning', source: 'manual' },
      ],
    });
    expect(primaryTag(s)).toBe('planning');
    expect(primaryTagOf(s)).toBe('planning');
  });

  it('uses the highest-confidence auto tag when there is no manual tag', () => {
    const s = slide({
      tagIds: ['low', 'high'],
      tagLinks: [
        { tagId: 'low', source: 'auto', signal: 'vocabulary', score: 0.6 },
        { tagId: 'high', source: 'auto', signal: 'section', score: 1 },
      ],
    });
    expect(primaryTag(s)).toBe('high');
  });

  it('returns undefined for untagged slides', () => {
    expect(primaryTag(slide())).toBeUndefined();
  });
});

describe('tag vocabulary CRUD', () => {
  it('creates normalized tags with deterministic unique ids and dedupes names', () => {
    const base: Tag[] = [
      { id: 'planning', title: 'Planning', aliases: ['roadmap'] },
    ];
    const created = createTag(base, '  Executive   Summary ');
    expect(created.created).toBe(true);
    expect(created.tag).toEqual({ id: 'executive-summary', title: 'Executive Summary' });
    expect(created.tags).toHaveLength(2);
    expect(base).toHaveLength(1);

    expect(createTag(base, 'Roadmap')).toMatchObject({
      created: false,
      tag: { id: 'planning' },
    });
    expect(createTag(base, 'Planning')).toMatchObject({
      created: false,
      tag: { id: 'planning' },
    });
    expect(createTag(base, '   ').tag).toBeUndefined();
    expect(createTag(base, '   ').created).toBe(false);

    const collision = createTag(
      [{ id: 'executive-summary', title: 'Other' }],
      'Executive Summary',
    );
    expect(collision.tag?.id).toBe('executive-summary-2');
  });

  it('renames while keeping the id stable and rejects empty/duplicate names', () => {
    const tags: Tag[] = [
      { id: 'planning', title: 'Planning', aliases: ['Plan', 'roadmap'] },
      { id: 'risk', title: 'Risk' },
    ];
    const renamed = renameTag(tags, 'planning', 'Roadmap');
    expect(renamed[0]).toEqual({
      id: 'planning',
      title: 'Roadmap',
      aliases: ['Plan'],
    });
    expect(renameTag(tags, 'planning', 'Risk')).toEqual(tags);
    expect(renameTag(tags, 'planning', '   ')).toEqual(tags);
    expect(renameTag(tags, 'unknown', 'Name')).toEqual(tags);

    const library = sampleRepository();
    const next = createTagInLibrary(library, 'Executive Summary');
    expect(next.created).toBe(true);
    const renamedLibrary = renameTagInLibrary(next.repository, next.tag!.id, 'Board Pack');
    expect(renamedLibrary.tags.find((tag) => tag.id === 'executive-summary')?.title).toBe(
      'Board Pack',
    );
  });

  it('normalizes aliases and prevents collisions with other tag names', () => {
    const tags: Tag[] = [
      { id: 'ops', title: 'Operations' },
      { id: 'risk', title: 'Risk' },
    ];
    const updated = setTagAliases(tags, 'ops', ' Runbook, runbook, , SOP, Risk, Operations ');
    expect(updated[0]).toEqual({
      id: 'ops',
      title: 'Operations',
      aliases: ['Runbook', 'SOP'],
    });
    expect(setTagAliases(tags, 'ops', 'Runbook')).not.toBe(tags);
    expect(setTagAliases(tags, 'unknown', 'Runbook')).toEqual(tags);
  });

  it('deletes a tag and purges links, suggestions, dismissals and snapshot copies', () => {
    const repo = sampleRepository();
    const withRisk: Slide = {
      ...repo.slides[0]!,
      tagIds: ['risk', 'planning'],
      tagLinks: [
        { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
        { tagId: 'planning', source: 'manual' },
      ],
    };
    const suggested: Slide = {
      ...repo.slides[1]!,
      tagIds: ['delivery'],
      tagLinks: [{ tagId: 'delivery', source: 'manual' }],
      tagSuggestions: [{ tagId: 'risk', signal: 'vocabulary', score: 0.45 }],
      dismissedTagIds: ['risk', 'metrics'],
    };
    const snapshotSource: SlideRepository = {
      ...repo,
      slides: [withRisk, suggested],
      snapshots: [
        {
          id: 'snap-1',
          hash: 'abc',
          createdAt: NOW,
          message: 'Before delete',
          slides: [withRisk],
        },
      ],
    };

    const next = deleteTagFromLibrary(snapshotSource, 'risk');
    expect(next.tags.some((tag) => tag.id === 'risk')).toBe(false);
    const first = next.slides[0]!;
    expect(first.tagIds).toEqual(['planning']);
    expect(tagLinksOf(first)).toEqual([{ tagId: 'planning', source: 'manual' }]);
    expect(first.tagSuggestions).toBeUndefined();
    expect(first.dismissedTagIds).toBeUndefined();

    const second = next.slides[1]!;
    expect(second.tagIds).toEqual(['delivery']);
    expect(second.tagSuggestions).toBeUndefined();
    expect(second.dismissedTagIds).toEqual(['metrics']);
    expect(next.snapshots[0]?.slides[0]?.tagIds).toEqual(['planning']);
    expect(deleteTagFromLibrary(next, 'risk')).toBe(next);

    expect(purgeTagFromSlide(withRisk, 'risk').tagIds).toEqual(['planning']);
  });

  it('bulk adds and removes tags, recording dismissals on removal', () => {
    const repo = sampleRepository();
    const added = addManualTagToLibrary(repo, ['slide-1', 'slide-5'], 'risk');
    const slide1 = added.slides.find((slide) => slide.id === 'slide-1')!;
    const slide5 = added.slides.find((slide) => slide.id === 'slide-5')!;
    expect(slide1.tagIds).toEqual(['planning', 'delivery', 'risk']);
    expect(slide5.tagIds).toEqual(['risk']);
    expect(tagLinksOf(slide5)).toEqual([{ tagId: 'risk', source: 'manual' }]);
    expect(addManualTagToLibrary(added, ['slide-5'], 'risk')).toBe(added);

    const removed = removeTagFromLibrary(added, ['slide-1', 'slide-5'], 'risk');
    for (const id of ['slide-1', 'slide-5']) {
      const slide = removed.slides.find((entry) => entry.id === id)!;
      expect(slide.tagIds).not.toContain('risk');
      expect(slide.dismissedTagIds).toContain('risk');
    }
    expect(removeTagFromLibrary(removed, ['slide-1', 'slide-5'], 'risk')).toBe(removed);
  });

  it('creates a tag and applies it to several slides in one step', () => {
    const repo = sampleRepository();
    const result = createAndApplyTagToLibrary(repo, ['slide-1', 'slide-2'], '  Board   Pack ');
    expect(result.created).toBe(true);
    expect(result.tag).toEqual({ id: 'board-pack', title: 'Board Pack' });
    expect(result.repository.tags.some((tag) => tag.id === 'board-pack')).toBe(true);
    for (const id of ['slide-1', 'slide-2']) {
      const slide = result.repository.slides.find((entry) => entry.id === id)!;
      expect(slide.tagIds).toContain('board-pack');
      expect(tagLinksOf(slide)).toContainEqual({
        tagId: 'board-pack',
        source: 'manual',
      });
    }
  });
});

describe('suggestion acceptance and dismissal in libraries', () => {
  function suggestionRepo(): SlideRepository {
    const repo = sampleRepository();
    return {
      ...repo,
      slides: [
        {
          ...repo.slides[0]!,
          tagIds: [],
          tagSuggestions: [
            { tagId: 'appendix', signal: 'divider', score: 0.45, label: 'Appendix' },
            { tagId: 'metrics', signal: 'vocabulary', score: 0.4 },
          ],
        },
      ],
    };
  }

  it('accepts a proposed-label suggestion by creating the tag then applying it', () => {
    const repo = suggestionRepo();
    const accepted = acceptTagSuggestionInLibrary(repo, 'slide-1', 'appendix');
    expect(accepted.createdTag).toBe(true);
    expect(accepted.changed).toBe(true);
    expect(accepted.tag).toEqual({ id: 'appendix', title: 'Appendix' });
    expect(accepted.repository.tags.some((tag) => tag.id === 'appendix')).toBe(true);
    const slide = accepted.repository.slides[0]!;
    expect(slide.tagIds).toEqual(['appendix']);
    expect(tagLinksOf(slide)).toEqual([
      { tagId: 'appendix', source: 'auto', signal: 'divider', score: 0.45 },
    ]);
    expect(tagSuggestionsOf(slide).map((entry) => entry.tagId)).toEqual(['metrics']);
    expect(acceptTagSuggestionInLibrary(accepted.repository, 'slide-1', 'appendix').changed).toBe(
      false,
    );
  });

  it('accepts a suggestion that maps to an existing tag id', () => {
    const repo = suggestionRepo();
    const accepted = acceptTagSuggestionInLibrary(repo, 'slide-1', 'metrics');
    expect(accepted.createdTag).toBe(false);
    expect(accepted.repository.tags).toHaveLength(repo.tags.length);
    expect(accepted.repository.slides[0]?.tagIds).toEqual(['metrics']);
  });

  it('dismisses suggestions and blocks re-suggestion after a re-import pass', () => {
    const repo = suggestionRepo();
    const dismissed = dismissTagSuggestionInLibrary(repo, 'slide-1', 'metrics');
    const slide = dismissed.slides[0]!;
    expect(slide.dismissedTagIds).toEqual(['metrics']);
    expect(tagSuggestionsOf(slide).map((entry) => entry.tagId)).toEqual(['appendix']);
    expect(dismissTagSuggestionInLibrary(dismissed, 'slide-1', 'metrics')).toBe(dismissed);

    const rerun = applyTagCandidates(slide, [
      { tagId: 'metrics', signal: 'vocabulary', score: 0.45, decision: 'suggest' },
      { tagId: 'metrics', signal: 'vocabulary', score: 0.9, decision: 'apply' },
    ]);
    expect(rerun.tagIds).not.toContain('metrics');
    expect(tagSuggestionsOf(rerun).some((entry) => entry.tagId === 'metrics')).toBe(false);
    expect(rerun.dismissedTagIds).toContain('metrics');
  });

  it('keeps dismissals through storage normalization and blocks re-suggestion', () => {
    const repo = suggestionRepo();
    const dismissed = dismissTagSuggestionInLibrary(repo, 'slide-1', 'metrics');
    const normalized = normalizeLibraryCollection({
      libraries: [dismissed],
      activeId: dismissed.id,
    });
    const persisted = normalized.libraries[0]!;
    expect(persisted.slides[0]?.dismissedTagIds).toEqual(['metrics']);
    const rerun = applyTagCandidates(persisted.slides[0]!, [
      { tagId: 'metrics', signal: 'vocabulary', score: 0.9, decision: 'apply' },
      { tagId: 'metrics', signal: 'vocabulary', score: 0.45, decision: 'suggest' },
    ]);
    expect(tagSuggestionsOf(rerun).some((entry) => entry.tagId === 'metrics')).toBe(false);
    expect(rerun.tagIds).not.toContain('metrics');
  });
});

describe('aggregated suggestion groups in libraries', () => {
  function groupRepo(): SlideRepository {
    const repo = sampleRepository();
    return {
      ...repo,
      slides: [
        {
          ...repo.slides[0]!,
          tagIds: [],
          tagSuggestions: [
            { tagId: 'appendix', signal: 'divider', score: 0.45, label: 'Appendix' },
            { tagId: 'metrics', signal: 'vocabulary', score: 0.4 },
          ],
        },
        {
          ...repo.slides[1]!,
          tagIds: [],
          tagSuggestions: [
            { tagId: 'appendix', signal: 'divider', score: 0.4, label: 'Appendix' },
          ],
        },
        ...repo.slides.slice(2),
      ],
    };
  }

  it('collects deterministic groups across slides by tag id and label', () => {
    const repo = groupRepo();
    const groups = collectTagSuggestions(repo);
    expect(groups).toEqual([
      {
        tagId: 'appendix',
        label: 'Appendix',
        createsTag: true,
        slideIds: ['slide-1', 'slide-2'],
        slideCount: 2,
        score: 0.45,
        signal: 'divider',
      },
      {
        tagId: 'metrics',
        label: 'Metrics',
        createsTag: false,
        slideIds: ['slide-1'],
        slideCount: 1,
        score: 0.4,
        signal: 'vocabulary',
      },
    ]);
  });

  it('maps labels matching existing titles or aliases to the existing tag', () => {
    const repo = groupRepo();
    repo.tags.push({ id: 'ops', title: 'Operations', aliases: ['Runbook'] });
    repo.slides[0] = {
      ...repo.slides[0]!,
      tagSuggestions: [
        { tagId: 'runbook', signal: 'vocabulary', score: 0.4, label: 'Runbook' },
      ],
    };
    const groups = collectTagSuggestions(repo);
    expect(groups).toContainEqual(
      expect.objectContaining({
        tagId: 'ops',
        label: 'Operations',
        createsTag: false,
      }),
    );
    const accepted = acceptTagSuggestionGroupInLibrary(repo, 'ops', 'Operations', new Date(NOW));
    expect(accepted.createdTag).toBe(false);
    expect(accepted.repository.tags.some((tag) => tag.id === 'runbook')).toBe(false);
    expect(accepted.repository.slides[0]?.tagIds).toContain('ops');
  });

  it('accepting a group creates the tag once and applies it to every matching slide', () => {
    const repo = groupRepo();
    const accepted = acceptTagSuggestionGroupInLibrary(
      repo,
      'appendix',
      'Appendix',
      new Date(NOW),
    );
    expect(accepted.changed).toBe(true);
    expect(accepted.createdTag).toBe(true);
    expect(accepted.acceptedSlides).toBe(2);
    expect(accepted.tag).toEqual({ id: 'appendix', title: 'Appendix' });
    expect(accepted.repository.tags.filter((tag) => tag.id === 'appendix')).toHaveLength(1);

    for (const id of ['slide-1', 'slide-2']) {
      const slideEntry = accepted.repository.slides.find((entry) => entry.id === id)!;
      expect(slideEntry.tagIds).toContain('appendix');
      expect(tagLinksOf(slideEntry)).toContainEqual(
        expect.objectContaining({
          tagId: 'appendix',
          source: 'auto',
          signal: 'divider',
        }),
      );
      expect(
        tagSuggestionsOf(slideEntry).some((suggestion) => suggestion.tagId === 'appendix'),
      ).toBe(false);
    }
    const first = accepted.repository.slides[0]!;
    expect(tagSuggestionsOf(first).map((suggestion) => suggestion.tagId)).toEqual(['metrics']);

    const again = acceptTagSuggestionGroupInLibrary(
      accepted.repository,
      'appendix',
      'Appendix',
      new Date(NOW),
    );
    expect(again.changed).toBe(false);
    expect(again.repository).toBe(accepted.repository);
  });

  it('accepting a group tolerates slides that already lost the suggestion', () => {
    const repo = groupRepo();
    repo.slides[1] = {
      ...repo.slides[1]!,
      tagSuggestions: undefined,
    };
    const accepted = acceptTagSuggestionGroupInLibrary(
      repo,
      'appendix',
      'Appendix',
      new Date(NOW),
    );
    expect(accepted.changed).toBe(true);
    expect(accepted.acceptedSlides).toBe(1);
    expect(accepted.repository.slides[0]?.tagIds).toContain('appendix');
    expect(accepted.repository.slides[1]?.tagIds).toEqual([]);
  });

  it('accepting an existing-tag group applies without creating a tag', () => {
    const repo = groupRepo();
    const accepted = acceptTagSuggestionGroupInLibrary(
      repo,
      'metrics',
      'Metrics',
      new Date(NOW),
    );
    expect(accepted.createdTag).toBe(false);
    expect(accepted.repository.tags).toHaveLength(repo.tags.length);
    expect(accepted.repository.slides[0]?.tagIds).toEqual(['metrics']);
  });

  it('dismissing a group records dismissal on every matching slide and is idempotent', () => {
    const repo = groupRepo();
    const dismissed = dismissTagSuggestionGroupInLibrary(repo, 'appendix', new Date(NOW));
    expect(dismissed).not.toBe(repo);
    for (const id of ['slide-1', 'slide-2']) {
      const slideEntry = dismissed.slides.find((entry) => entry.id === id)!;
      expect(slideEntry.dismissedTagIds).toContain('appendix');
      expect(
        tagSuggestionsOf(slideEntry).some((suggestion) => suggestion.tagId === 'appendix'),
      ).toBe(false);
    }
    const first = dismissed.slides.find((entry) => entry.id === 'slide-1')!;
    expect(tagSuggestionsOf(first).map((suggestion) => suggestion.tagId)).toEqual(['metrics']);
    expect(
      dismissTagSuggestionGroupInLibrary(dismissed, 'appendix', new Date(NOW)),
    ).toBe(dismissed);

    const rerun = applyTagCandidates(first, [
      { tagId: 'appendix', signal: 'divider', score: 0.45, decision: 'suggest', label: 'Appendix' },
    ]);
    expect(tagSuggestionsOf(rerun).some((suggestion) => suggestion.tagId === 'appendix')).toBe(
      false,
    );
  });
});

describe('hash reflects tag metadata deterministically', () => {
  it('changes for provenance, suggestions and dismissals, independent of order', () => {
    const base = slide({ tagIds: ['risk'] });
    const auto = slide({
      tagIds: ['risk'],
      tagLinks: [{ tagId: 'risk', source: 'auto', signal: 'section', score: 1 }],
    });
    const suggested = slide({
      tagIds: ['risk'],
      tagSuggestions: [{ tagId: 'metrics', signal: 'vocabulary', score: 0.4 }],
    });
    const topicSuggested = slide({
      tagIds: ['risk'],
      tagSuggestions: [
        {
          tagId: 'renewal-playbooks',
          signal: 'topic',
          score: 0.4,
          label: 'Renewal Playbooks',
        },
      ],
    });
    const topicApplied = slide({
      tagIds: ['risk'],
      tagLinks: [
        { tagId: 'risk', source: 'auto', signal: 'topic', score: 0.8 },
      ],
    });
    const dismissed = slide({ tagIds: ['risk'], dismissedTagIds: ['delivery'] });
    const hashes = [base, auto, suggested, topicSuggested, topicApplied, dismissed].map((s) =>
      hashSlides([s]),
    );
    expect(new Set(hashes).size).toBe(hashes.length);

    const ordered = slide({
      id: 'a',
      tagLinks: [
        { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
        { tagId: 'metrics', source: 'manual' },
      ],
      tagIds: ['risk', 'metrics'],
    });
    const reordered = {
      ...ordered,
      tagLinks: [...(ordered.tagLinks ?? [])].reverse(),
    };
    expect(hashSlides([ordered])).toBe(hashSlides([reordered]));
  });
});
