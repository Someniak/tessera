import { describe, expect, it } from 'vitest';
import type { Slide, SlideRepository, Tag, SlideVersion } from '../../lib/types.ts';
import {
  addToShortlist,
  clearShortlist,
  coverageHints,
  moreLikeThis,
  moveShortlistId,
  moveShortlistItem,
  orderSlidesByIds,
  pageSizeOfSlide,
  removeFromShortlist,
  reorderShortlist,
  reviewSuggestionSlides,
  selectionWarnings,
  toggleShortlistId,
} from '../../lib/assistant.ts';
import { planExportOrdered } from '../../lib/selection.ts';

const EMU_16_9 = { width: 12_192_000, height: 6_858_000 };
const EMU_4_3 = { width: 9_144_000, height: 6_858_000 };
const EMU_16_9_SMALL = { width: 9_144_000, height: 5_143_500 };

function version(
  title: string,
  body: string[],
  extra: Partial<SlideVersion> = {},
  versionNumber = 1,
): SlideVersion {
  return {
    version: versionNumber,
    updatedAt: '2026-01-01T12:00:00.000Z',
    title,
    body,
    ...extra,
  };
}

function slide(
  id: string,
  number: number,
  title: string,
  body: string[],
  tagIds: string[],
  extra: Partial<Slide> = {},
): Slide {
  return {
    id,
    number,
    tagIds,
    visual: 'text',
    versions: [version(title, body)],
    ...extra,
  };
}

const TAGS: Tag[] = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  { id: 'delivery', title: 'Delivery' },
];

function repoWith(slides: Slide[], tags: Tag[] = TAGS): SlideRepository {
  return {
    id: 'library-assistant',
    name: 'Assistant library',
    updatedAt: '2026-01-01T12:00:00.000Z',
    tags,
    slides,
    snapshots: [],
  };
}

function similarRepository(): SlideRepository {
  return repoWith([
    slide('metrics-main', 1, 'Retention Metrics', ['Weekly active users grew', 'Retention improved'], ['metrics']),
    slide(
      'metrics-deep',
      2,
      'Retention Deep Dive',
      ['Weekly active users grew', 'Retention improved', 'Churn analysis'],
      ['metrics', 'risk'],
    ),
    slide('delivery-plan', 3, 'Delivery Plan', ['Ship the rollout roadmap', 'Weekly milestones'], ['delivery']),
    slide('closing', 4, 'Thank You', ['Retention Metrics follow-up'], ['metrics'], {
      visual: 'title',
      classificationOverrides: { role: 'closing' },
    }),
    slide('risk-note', 5, 'Risk Register', ['Weekly active users grew', 'Risk owners assigned'], ['risk']),
  ]);
}

describe('moreLikeThis', () => {
  it('ranks unselected similar slides by combined text and tag score', () => {
    const repo = similarRepository();
    const results = moreLikeThis(repo, new Set(['metrics-main']));
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((candidate) => candidate.slideId !== 'metrics-main')).toBe(true);
    const best = results[0]!;
    expect(best.slideId).toBe('metrics-deep');
    expect(best.title).toBe('Retention Deep Dive');
    expect(best.score).toBeGreaterThan(0.5);
    expect(best.score).toBe(
      Math.round((best.textScore * 0.75 + best.tagScore * 0.25) * 10_000) / 10_000,
    );
    expect(best.sharedTags).toEqual(['metrics']);
    expect(best.sharedTagTitles).toEqual(['Metrics']);
    expect(best.sharedTerms).toContain('retention');
    expect(best.reason).toMatch(/Shares tag Metrics/);
    expect(best.reason).toMatch(/similar text/);
  });

  it('excludes boilerplate candidates by default and can opt in', () => {
    const repo = similarRepository();
    const excluded = moreLikeThis(repo, new Set(['metrics-main']), { limit: 10 });
    expect(excluded.some((candidate) => candidate.slideId === 'closing')).toBe(false);
    const included = moreLikeThis(repo, new Set(['metrics-main']), {
      limit: 10,
      includeBoilerplate: true,
    });
    expect(included.some((candidate) => candidate.slideId === 'closing')).toBe(true);
  });

  it('is deterministic and breaks ties by pool order then id', () => {
    const slides = [
      slide('tie-b', 4, 'Alpha Report', ['Shared topic line'], ['metrics']),
      slide('tie-a', 2, 'Alpha Report', ['Shared topic line'], ['metrics']),
      slide('source', 1, 'Alpha Report', ['Shared topic line'], ['metrics']),
    ];
    const repo = repoWith(slides);
    const first = moreLikeThis(repo, new Set(['source']));
    const second = moreLikeThis(repo, new Set(['source']));
    expect(first.map((candidate) => candidate.slideId)).toEqual(['tie-a', 'tie-b']);
    expect(second).toEqual(first);
    expect(first[0]!.score).toBe(first[1]!.score);
  });

  it('handles empty selection, unknown ids, no candidates and limit zero', () => {
    const repo = similarRepository();
    expect(moreLikeThis(repo, new Set())).toEqual([]);
    expect(moreLikeThis(repo, new Set(['missing']))).toEqual([]);
    expect(moreLikeThis(repo, new Set(repo.slides.map((s) => s.id)))).toEqual([]);
    expect(moreLikeThis(repo, new Set(['metrics-main']), { limit: 0 })).toEqual([]);
    expect(moreLikeThis(repo, new Set(['metrics-main']), { limit: 1 })).toHaveLength(1);
  });

  it('only matches shared tags when no text matches', () => {
    const repo = repoWith([
      slide('a', 1, 'Alpha', ['Alpha specifics'], ['hybrid']),
      slide('b', 2, 'Beta', ['Beta outcomes'], ['hybrid']),
    ], [{ id: 'hybrid', title: 'Hybrid' }]);
    const [candidate] = moreLikeThis(repo, new Set(['a']));
    expect(candidate?.slideId).toBe('b');
    expect(candidate?.textScore).toBe(0);
    expect(candidate?.tagScore).toBe(1);
    expect(candidate?.score).toBe(0.25);
    expect(candidate?.sharedTerms).toEqual([]);
    expect(candidate?.reason).toBe('Shares tag Hybrid');
  });

  it('does not mutate the repository', () => {
    const repo = similarRepository();
    const snapshot = JSON.stringify(repo);
    moreLikeThis(repo, new Set(['metrics-main']));
    expect(JSON.stringify(repo)).toBe(snapshot);
  });
});

describe('selectionWarnings', () => {
  it('returns no warnings for an empty selection', () => {
    expect(selectionWarnings(similarRepository(), new Set())).toEqual([]);
  });

  it('flags near-duplicate variants selected together', () => {
    const repo = repoWith([
      slide('a', 1, 'Q3 Roadmap', ['Milestone one', 'Milestone two'], ['planning'], {
        versions: [
          version('Q3 Roadmap', ['Milestone one', 'Milestone two'], {
            sourceContext: { deckName: 'deck-one.pptx' },
          }),
        ],
      }),
      slide('b', 2, 'Q3 Roadmap', ['Milestone one', 'Milestone two'], ['planning'], {
        versions: [
          version('Q3 Roadmap', ['Milestone one', 'Milestone two'], {
            sourceContext: { deckName: 'deck-two.pptx' },
          }),
        ],
      }),
    ]);
    const warnings = selectionWarnings(repo, ['a', 'b']);
    const duplicate = warnings.find((warning) => warning.kind === 'duplicate');
    expect(duplicate).toBeDefined();
    expect(duplicate?.slideIds).toEqual(['a', 'b']);
    expect(duplicate?.message).toMatch(/Similar variants selected/);
    expect(duplicate?.suggestion).toMatch(/keep one/i);
    expect(selectionWarnings(repo, new Set(['a'])).some((w) => w.kind === 'duplicate')).toBe(false);
  });

  it('flags boilerplate roles selected', () => {
    const repo = repoWith([
      slide('title', 1, 'Deck Cover', ['Welcome'], [], {
        classificationOverrides: { role: 'title' },
      }),
      slide('agenda', 2, 'Agenda', ['Topics'], [], {
        classificationOverrides: { role: 'agenda' },
      }),
      slide('team', 3, 'Our Team', ['People'], [], {
        classificationOverrides: { role: 'team' },
      }),
      slide('content', 4, 'Results', ['Numbers'], []),
    ]);
    const warnings = selectionWarnings(repo, ['title', 'agenda', 'team', 'content']);
    const boilerplate = warnings.find((warning) => warning.kind === 'boilerplate');
    expect(boilerplate?.slideIds).toEqual(['title', 'agenda']);
    expect(boilerplate?.message).toMatch(/Boilerplate slides selected/);
    expect(selectionWarnings(repo, ['team', 'content']).some((w) => w.kind === 'boilerplate')).toBe(false);
  });

  it('flags mixed page sizes from preview dimensions', () => {
    const repo = repoWith([
      slide('wide', 1, 'Wide', ['A'], [], {
        versions: [version('Wide', ['A'], { preview: { ...EMU_16_9, background: '#fff', shapes: [] } })],
      }),
      slide('classic', 2, 'Classic', ['B'], [], {
        versions: [version('Classic', ['B'], { preview: { ...EMU_4_3, background: '#fff', shapes: [] } })],
      }),
      slide('no-preview', 3, 'Unknown', ['C'], []),
    ]);
    const warnings = selectionWarnings(repo, ['wide', 'classic', 'no-preview']);
    const mixed = warnings.find((warning) => warning.kind === 'mixed-page-sizes');
    expect(mixed).toBeDefined();
    expect(mixed?.message).toMatch(/mix page sizes/);
    expect(mixed?.message).toMatch(/16:9/);
    expect(mixed?.message).toMatch(/4:3/);
    expect(mixed?.suggestion).toMatch(/selection/);
    expect(selectionWarnings(repo, ['wide', 'no-preview']).some((w) => w.kind === 'mixed-page-sizes')).toBe(false);

    const smallWide = repoWith([
      slide('wide', 1, 'Wide', ['A'], [], {
        versions: [version('Wide', ['A'], { preview: { ...EMU_16_9, background: '#fff', shapes: [] } })],
      }),
      slide('wide-small', 2, 'Wide small', ['B'], [], {
        versions: [version('Wide small', ['B'], { preview: { ...EMU_16_9_SMALL, background: '#fff', shapes: [] } })],
      }),
    ]);
    expect(
      selectionWarnings(smallWide, ['wide', 'wide-small']).some(
        (warning) => warning.kind === 'mixed-page-sizes',
      ),
    ).toBe(true);
  });

  it('derives page size metadata for slides with previews', () => {
    const wide = slide('wide', 1, 'Wide', [], [], {
      versions: [version('Wide', [], { preview: { ...EMU_16_9, background: '#fff', shapes: [] } })],
    });
    expect(pageSizeOfSlide(wide)?.label).toContain('16:9');
    expect(pageSizeOfSlide(slide('none', 2, 'None', [], []))).toBeUndefined();
  });

  it('combines duplicate, boilerplate and mixed-size warnings without blocking', () => {
    const repo = repoWith([
      slide('a', 1, 'Agenda', ['Same line'], [], {
        classificationOverrides: { role: 'agenda' },
        versions: [version('Agenda', ['Same line'], { preview: { ...EMU_16_9, background: '#fff', shapes: [] } })],
      }),
      slide('b', 2, 'Agenda', ['Same line'], [], {
        classificationOverrides: { role: 'agenda' },
        versions: [version('Agenda', ['Same line'], { preview: { ...EMU_4_3, background: '#fff', shapes: [] } })],
      }),
    ]);
    const kinds = selectionWarnings(repo, ['a', 'b']).map((warning) => warning.kind);
    expect(kinds).toEqual(['duplicate', 'boilerplate', 'mixed-page-sizes']);
  });
});

describe('coverageHints', () => {
  function coverageRepo(): SlideRepository {
    return repoWith(
      [
        slide('metrics', 1, 'Current Metrics', ['Retention Metrics'], ['metrics']),
        slide('risk', 2, 'Delivery Risks', ['Delivery Risks'], ['risk']),
        slide('delivery-1', 3, 'Next Steps', ['Rollout plan'], ['delivery']),
        slide('delivery-2', 4, 'Launch Checklist', ['Rollout plan'], ['delivery']),
        slide('planning', 5, 'Roadmap', ['Roadmap detail'], ['planning']),
      ],
      [
        ...TAGS,
        { id: 'empty-tag', title: 'Empty Tag' },
      ],
    );
  }

  it('suggests missing tags with available slides and a deterministic sample', () => {
    const repo = coverageRepo();
    const hints = coverageHints(repo, ['metrics', 'risk'], { includeTopics: false });
    const delivery = hints.find((hint) => hint.kind === 'tag' && hint.label === 'Delivery');
    expect(delivery).toBeDefined();
    expect(delivery?.referenceId).toBe('delivery');
    expect(delivery?.availableCount).toBe(2);
    expect(delivery?.sampleSlideId).toBe('delivery-1');
    expect(delivery?.sampleTitle).toBe('Next Steps');
    expect(delivery?.message).toBe(
      'Selection has Metrics and Risk; no Delivery slide — 2 available.',
    );
    expect(hints.some((hint) => hint.label === 'Empty Tag')).toBe(false);
    expect(hints.some((hint) => hint.label === 'Metrics')).toBe(false);
  });

  it('never emits hints for tags with no matching slides or fully covered selections', () => {
    const repo = coverageRepo();
    const all = coverageHints(
      repo,
      repo.slides.map((slide) => slide.id),
      { includeTopics: false },
    );
    expect(all).toEqual([]);
    expect(coverageHints(repo, [], { includeTopics: false })).toEqual([]);
    const onlyMissingEmpty = coverageHints(repo, ['metrics', 'risk', 'delivery-1', 'delivery-2', 'planning'], { includeTopics: false });
    expect(onlyMissingEmpty).toEqual([]);
  });

  it('can include topic hints and dedupes topics matching tag titles', () => {
    const repo = coverageRepo();
    const hints = coverageHints(repo, ['metrics']);
    expect(hints.some((hint) => hint.kind === 'topic')).toBe(true);
    const topic = hints.find((hint) => hint.kind === 'topic');
    expect(topic?.availableCount).toBeGreaterThan(0);
    expect(topic?.sampleSlideId).toBeTruthy();
    const noTopics = coverageHints(repo, ['metrics'], { includeTopics: false });
    expect(noTopics.every((hint) => hint.kind === 'tag')).toBe(true);
    expect(coverageHints(repo, ['metrics'], { limit: 0 })).toEqual([]);
  });

  it('respects deterministic order and limit', () => {
    const repo = coverageRepo();
    const first = coverageHints(repo, ['metrics'], { includeTopics: false, limit: 2 });
    const second = coverageHints(repo, ['metrics'], { includeTopics: false, limit: 2 });
    expect(first).toEqual(second);
    expect(first).toHaveLength(2);
    expect(first.map((hint) => hint.label)).toEqual(['Planning', 'Risk']);
  });
});

describe('reviewSuggestionSlides', () => {
  it('lists only slides with pending suggestions, Needs review first in pool order', () => {
    const pending = [
      { tagId: 'metrics', signal: 'vocabulary' as const, score: 0.45 },
      { tagId: 'appendix', signal: 'divider' as const, score: 0.4, label: 'Appendix' },
    ];
    const slides = [
      slide('tagged', 1, 'Tagged slide', ['Body'], ['planning'], {
        tagSuggestions: [{ tagId: 'metrics', signal: 'vocabulary', score: 0.3 }],
      }),
      slide('plain', 2, 'Plain slide', ['Body'], ['metrics']),
      slide('review-b', 4, 'Review B', ['Body'], [], { tagSuggestions: pending }),
      slide('review-a', 3, 'Review A', ['Body'], [], {
        tagSuggestions: [{ tagId: 'appendix', signal: 'divider', score: 0.4, label: 'Appendix' }],
      }),
    ];
    const entries = reviewSuggestionSlides(TAGS, slides);
    expect(entries.map((entry) => entry.slide.id)).toEqual([
      'review-a',
      'review-b',
      'tagged',
    ]);
    expect(entries.map((entry) => entry.needsReview)).toEqual([true, true, false]);
    expect(entries[1]?.title).toBe('Review B');
    expect(entries[1]?.suggestions.map((group) => group.tagId)).toEqual([
      'metrics',
      'appendix',
    ]);
    expect(entries[1]?.suggestions[1]?.createsTag).toBe(true);
    expect(entries[1]?.suggestions[1]?.slideIds).toEqual(['review-b']);
  });

  it('returns an empty list when no slide has pending suggestions', () => {
    const slides = [slide('plain', 1, 'Plain slide', ['Body'], ['metrics'])];
    expect(reviewSuggestionSlides(TAGS, slides)).toEqual([]);
  });
});

describe('shortlist ordering helpers', () => {
  it('adds ids with dedupe while preserving order and never mutates input', () => {
    const base = ['a', 'b'];
    const next = addToShortlist(base, ['b', 'c', 'a', 'd', 'c', '']);
    expect(next).toEqual(['a', 'b', 'c', 'd']);
    expect(base).toEqual(['a', 'b']);
    expect(addToShortlist([], ['x', 'x', 'y'])).toEqual(['x', 'y']);
  });

  it('removes and toggles ids', () => {
    expect(removeFromShortlist(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    expect(removeFromShortlist(['a'], 'missing')).toEqual(['a']);
    expect(toggleShortlistId(['a', 'b'], 'b')).toEqual(['a']);
    expect(toggleShortlistId(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(toggleShortlistId(['a'], '')).toEqual(['a']);
  });

  it('moves items up, down and to arbitrary indexes', () => {
    const list = ['a', 'b', 'c'];
    expect(moveShortlistItem(list, 'b', 'up')).toEqual(['b', 'a', 'c']);
    expect(moveShortlistItem(list, 'b', 'down')).toEqual(['a', 'c', 'b']);
    expect(moveShortlistItem(list, 'a', 'up')).toEqual(['a', 'b', 'c']);
    expect(moveShortlistItem(list, 'c', 'down')).toEqual(['a', 'b', 'c']);
    expect(moveShortlistItem(list, 'missing', 'up')).toEqual(['a', 'b', 'c']);
    expect(reorderShortlist(list, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(reorderShortlist(list, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(reorderShortlist(list, 1, 99)).toEqual(['a', 'c', 'b']);
    expect(reorderShortlist(list, -1, 1)).toEqual(['a', 'b', 'c']);
    expect(moveShortlistId(list, 'c', 1)).toEqual(['a', 'c', 'b']);
    expect(list).toEqual(['a', 'b', 'c']);
  });

  it('clears the shortlist', () => {
    expect(clearShortlist(['a', 'b'])).toEqual([]);
    expect(clearShortlist()).toEqual([]);
  });

  it('resolves ordered ids to slides, dropping unknown and duplicate ids', () => {
    const repo = similarRepository();
    const ordered = orderSlidesByIds(repo.slides, [
      'risk-note',
      'missing',
      'metrics-main',
      'risk-note',
    ]);
    expect(ordered.map((slide) => slide.id)).toEqual(['risk-note', 'metrics-main']);
    expect(ordered.map((slide) => slide.number)).toEqual([5, 1]);
  });

  it('keeps pool numbering, order and selection untouched across shortlist use and discard', () => {
    const repo = similarRepository();
    const before = JSON.stringify(repo);
    const selected = new Set(['metrics-main', 'risk-note']);
    const selectedBefore = [...selected];
    let shortlist: readonly string[] = [];
    shortlist = addToShortlist(shortlist, ['risk-note', 'metrics-main']);
    shortlist = moveShortlistItem(shortlist, 'metrics-main', 'up');
    shortlist = toggleShortlistId(shortlist, 'delivery-plan');
    const plan = planExportOrdered(repo.slides, shortlist, 'latest', 'Composed');
    expect(plan.slides.map((slide) => slide.title)).toEqual([
      'Retention Metrics',
      'Risk Register',
      'Delivery Plan',
    ]);
    expect(repo.slides.map((slide) => slide.id)).toEqual([
      'metrics-main',
      'metrics-deep',
      'delivery-plan',
      'closing',
      'risk-note',
    ]);
    expect(repo.slides.map((slide) => slide.number)).toEqual([1, 2, 3, 4, 5]);
    shortlist = clearShortlist(shortlist);
    expect(shortlist).toEqual([]);
    expect([...selected]).toEqual(selectedBefore);
    expect(JSON.stringify(repo)).toBe(before);
  });
});
