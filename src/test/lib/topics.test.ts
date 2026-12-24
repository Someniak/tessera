import { describe, expect, it } from 'vitest';
import type { Slide, SlideRole, SlideVersion } from '../../lib/types.ts';
import {
  TOPIC_MIN_IDF,
  TOPIC_TEMPLATE_LINE_RATIO,
  extractTopics,
  extractTopicsFromRepository,
  slideMatchesTopic,
  slideMatchesTopics,
  type Topic,
} from '../../lib/topics.ts';

const NOW = '2026-01-01T00:00:00.000Z';

interface SlideOptions {
  visual?: Slide['visual'];
  role?: SlideRole;
  older?: { title: string; body: string[] }[];
}

function makeSlide(
  id: string,
  number: number,
  title: string,
  body: string[] = [],
  options: SlideOptions = {},
): Slide {
  const older = options.older ?? [];
  const versions: SlideVersion[] = [
    ...older.map((version, index) => ({
      version: index + 1,
      updatedAt: NOW,
      title: version.title,
      body: [...version.body],
    })),
    { version: older.length + 1, updatedAt: NOW, title, body: [...body] },
  ];
  return {
    id,
    number,
    tagIds: [],
    visual: options.visual ?? 'text',
    ...(options.role === undefined
      ? {}
      : { classificationOverrides: { role: options.role } }),
    versions,
  };
}

function contentSlides(): Slide[] {
  // Padding content slides so the corpus is not "tiny" and repeated phrases in
  // the test slides have to meet the normal >=2 slide threshold.
  return [
    makeSlide('p1', 1, 'Budget Forecast', ['Cost planning notes']),
    makeSlide('p2', 2, 'Hiring Plan', ['Recruiting pipeline notes']),
    makeSlide('p3', 3, 'Office Move', ['Facilities checklist notes']),
  ];
}

function phraseOf(topics: readonly Topic[], phrase: string): Topic | undefined {
  return topics.find((topic) => topic.phrase.toLowerCase() === phrase.toLowerCase());
}

describe('topic extraction and display', () => {
  it('extracts readable phrases grouped by normalized stemmed keys', () => {
    const slides = [
      makeSlide('s1', 1, 'Renewal Playbooks', []),
      makeSlide('s2', 2, 'Quarterly Review', ['renewal playbook checklist']),
      ...contentSlides(),
    ];
    const topics = extractTopics(slides);
    const renewal = topics.find((topic) => topic.key === 'renewal playbook');
    expect(renewal).toBeDefined();
    expect(renewal?.id).toBe('renewal-playbook');
    expect(renewal?.phrase).toBe('Renewal Playbooks');
    expect(renewal?.terms).toEqual(['renewal', 'playbook']);
    expect(renewal?.slideCount).toBe(2);
    expect(renewal?.slideIds).toEqual(['s1', 's2']);
    expect(renewal?.slides).toEqual([
      { id: 's1', title: 'Renewal Playbooks' },
      { id: 's2', title: 'Quarterly Review' },
    ]);
  });

  it('only extracts from the current version, not older history', () => {
    const slides = [
      ...contentSlides(),
      makeSlide('s1', 4, 'Fresh Roadmap', ['New priorities'], {
        older: [{ title: 'Legacy Roadmap', body: ['Legacy Roadmap'] }],
      }),
      makeSlide('s2', 5, 'Fresh Roadmap', ['New priorities'], {
        older: [{ title: 'Legacy Roadmap', body: ['Legacy Roadmap'] }],
      }),
    ];
    const topics = extractTopics(slides);
    expect(phraseOf(topics, 'Fresh Roadmap')).toBeDefined();
    expect(topics.some((topic) => topic.terms.includes('legacy'))).toBe(false);
  });

  it('requires phrases and terms to be contiguous content words', () => {
    const slides = [
      makeSlide('s1', 1, 'State of the Art', []),
      makeSlide('s2', 2, 'State of the Art', []),
      ...contentSlides(),
    ];
    const topics = extractTopics(slides);
    expect(topics.some((topic) => topic.phrase.toLowerCase() === 'state art')).toBe(false);
    expect(phraseOf(topics, 'state')).toBeDefined();
    expect(phraseOf(topics, 'art')).toBeDefined();
  });

  it('drops stopwords, pure numbers and punctuation-only noise', () => {
    const slides = [
      makeSlide('s1', 1, '2026 — !!!', ['The and of 42 99']),
      makeSlide('s2', 2, '2026', ['The and of 42']),
      ...contentSlides(),
    ];
    const topics = extractTopics(slides);
    expect(topics.some((topic) => /^[\d#]+$/.test(topic.phrase))).toBe(false);
    expect(
      topics.some((topic) =>
        topic.terms.some((term) => ['the', 'and', 'of', '42', '99', '2026'].includes(term)),
      ),
    ).toBe(false);
  });
});

describe('ranking, title weighting and determinism', () => {
  it('weights title phrases above body-only phrases with the same frequency', () => {
    const slides = [
      makeSlide('t1', 1, 'Renewal Playbook', []),
      makeSlide('t2', 2, 'Customer Retention', ['renewal playbook update']),
      makeSlide('b1', 3, 'Field Notes', ['delivery risk review']),
      makeSlide('b2', 4, 'Budget Notes', ['delivery risk review']),
    ];
    const topics = extractTopics(slides);
    const renewal = topics.find((topic) => topic.key === 'renewal playbook');
    const risk = topics.find((topic) => topic.key === 'delivery risk');
    expect(renewal).toBeDefined();
    expect(risk).toBeDefined();
    expect(renewal!.score).toBeGreaterThan(risk!.score);
  });

  it('uses IDF so a rare phrase can outrank a common phrase', () => {
    const slides = [
      makeSlide('s1', 1, 'Alpha Launch', []),
      makeSlide('s2', 2, 'Alpha Launch', []),
      makeSlide('s3', 3, 'Week One', ['quarterly review milestone']),
      makeSlide('s4', 4, 'Week Two', ['quarterly review milestone']),
      makeSlide('s5', 5, 'Week Three', ['quarterly review milestone']),
      makeSlide('s6', 6, 'Week Four', ['quarterly review milestone']),
      makeSlide('s7', 7, 'Budget Forecast', ['cost planning notes']),
    ];
    const topics = extractTopics(slides);
    const alpha = topics.find((topic) => topic.key === 'alpha launch');
    const common = topics.find((topic) => topic.key === 'quarterly review');
    expect(alpha).toBeDefined();
    expect(common).toBeDefined();
    expect(alpha!.slideCount).toBe(2);
    expect(common!.slideCount).toBe(4);
    expect(alpha!.score).toBeGreaterThan(common!.score);
  });

  it('sorts deterministically by score, slide count and phrase', () => {
    const slides = [
      makeSlide('a1', 1, 'Beta Topic', []),
      makeSlide('a2', 2, 'Beta Topic', []),
      makeSlide('b1', 3, 'Alpha Topic', []),
      makeSlide('b2', 4, 'Alpha Topic', []),
    ];
    const first = extractTopics(slides);
    const second = extractTopics(slides);
    expect(second).toEqual(first);
    expect(first.map((topic) => topic.phrase)).toEqual(['Alpha Topic', 'Beta Topic']);
    expect(first[0]!.score).toBe(first[1]!.score);
    for (let index = 1; index < first.length; index += 1) {
      expect(first[index - 1]!.score).toBeGreaterThanOrEqual(first[index]!.score);
    }
  });

  it('folds single terms into a phrase that covers the same slides', () => {
    const slides = [
      makeSlide('s1', 1, 'Retention Metrics', []),
      makeSlide('s2', 2, 'Board Review', ['retention metrics report']),
      ...contentSlides(),
    ];
    const topics = extractTopics(slides);
    expect(topics.some((topic) => topic.key === 'retention metric')).toBe(true);
    expect(topics.some((topic) => topic.key === 'retention')).toBe(false);
    expect(topics.some((topic) => topic.key === 'metric')).toBe(false);
  });

  it('is exposed through the repository helper and returns no topics for empty input', () => {
    const slides = [
      makeSlide('s1', 1, 'Retention Metrics', []),
      makeSlide('s2', 2, 'Board Review', ['retention metrics report']),
      ...contentSlides(),
    ];
    expect(extractTopicsFromRepository({ slides })).toEqual(extractTopics(slides));
    expect(extractTopics([])).toEqual([]);
    expect(extractTopics(contentSlides(), { limit: 0 })).toEqual([]);
  });
});

describe('suppression thresholds', () => {
  it('suppresses phrases found only on boilerplate role slides', () => {
    const slides = [
      makeSlide('b1', 1, 'Quarterly Roadmap', [], { role: 'title' }),
      makeSlide('b2', 2, 'Quarterly Roadmap', ['quarterly roadmap'], { role: 'agenda' }),
      makeSlide('b3', 3, 'Quarterly Roadmap', ['quarterly roadmap'], { role: 'legal' }),
      makeSlide('c1', 4, 'Retention Metrics', []),
      makeSlide('c2', 5, 'Board Review', ['retention metrics']),
      makeSlide('c3', 6, 'Hiring Plan', ['recruiting pipeline']),
      makeSlide('c4', 7, 'Office Move', ['facilities checklist']),
    ];
    const topics = extractTopics(slides);
    expect(topics.some((topic) => topic.terms.includes('quarterly') || topic.terms.includes('roadmap'))).toBe(false);
    expect(phraseOf(topics, 'Retention Metrics')).toBeDefined();
  });

  it('keeps boilerplate slides out of the slide count for shared phrases', () => {
    const slides = [
      makeSlide('b1', 1, 'Quarterly Roadmap', [], { role: 'title' }),
      makeSlide('b2', 2, 'Quarterly Roadmap', ['quarterly roadmap'], { role: 'closing' }),
      makeSlide('c1', 3, 'Retention Metrics', []),
      makeSlide('c2', 4, 'Board Review', ['retention metrics']),
      makeSlide('c3', 5, 'Hiring Plan', ['recruiting pipeline']),
      makeSlide('c4', 6, 'Office Move', ['facilities checklist']),
      makeSlide('c5', 7, 'Budget Forecast', ['cost planning']),
    ];
    const topics = extractTopics(slides);
    const roadmap = topics.find((topic) => topic.terms.includes('roadmap'));
    expect(roadmap).toBeUndefined();
  });

  it('suppresses repeated template lines and footers at the 60% threshold', () => {
    const slides = [
      makeSlide('s1', 1, 'Alpha Launch', ['Acme Confidential Footer']),
      makeSlide('s2', 2, 'Beta Launch', ['Acme Confidential Footer']),
      makeSlide('s3', 3, 'Gamma Launch', ['Acme Confidential Footer']),
      makeSlide('s4', 4, 'Hiring Plan', ['Recruiting pipeline notes']),
      makeSlide('s5', 5, 'Office Move', ['Facilities checklist notes']),
    ];
    const topics = extractTopics(slides);
    expect(TOPIC_TEMPLATE_LINE_RATIO).toBe(0.6);
    for (const term of ['acme', 'footer', 'confidential']) {
      expect(topics.some((topic) => topic.terms.includes(term))).toBe(false);
    }
    // "Launch" appears on 3/5 slides but not as a repeated full line; the
    // phrase "Alpha Launch" is still below the 2-slide threshold, while the
    // single term "launch" appears on 3 slides and can surface.
    expect(topics.some((topic) => topic.key === 'launch')).toBe(true);
  });

  it('suppresses near-zero-IDF terms present on every slide', () => {
    const slides = [
      makeSlide('s1', 1, 'Overview North', ['Alpha Renewal']),
      makeSlide('s2', 2, 'Overview South', ['Alpha Renewal']),
      makeSlide('s3', 3, 'Overview East', ['Pricing Strategy']),
      makeSlide('s4', 4, 'Overview West', ['Pricing Strategy']),
    ];
    const topics = extractTopics(slides);
    expect(TOPIC_MIN_IDF).toBe(0.15);
    expect(topics.some((topic) => topic.terms.includes('overview'))).toBe(false);
    expect(topics.some((topic) => topic.key === 'alpha renewal')).toBe(true);
  });

  it('suppresses one-off topics in normal corpora and allows them in tiny corpora', () => {
    const normal = [
      ...contentSlides(),
      makeSlide('s1', 4, 'Unique Zebra Topic', []),
    ];
    expect(extractTopics(normal).some((topic) => topic.terms.includes('zebra'))).toBe(false);

    const tiny = [makeSlide('s1', 1, 'Renewal Playbooks', ['Customer churn'])];
    const tinyTopics = extractTopics(tiny);
    expect(tinyTopics.length).toBeGreaterThan(0);
    expect(tinyTopics.every((topic) => topic.slideCount === 1)).toBe(true);
    expect(tinyTopics.some((topic) => topic.key === 'renewal playbook')).toBe(true);

    const two = [
      makeSlide('s1', 1, 'Unique Zebra Topic', []),
      makeSlide('s2', 2, 'Different Giraffe Topic', []),
    ];
    const twoTopics = extractTopics(two);
    expect(twoTopics.some((topic) => topic.terms.includes('zebra'))).toBe(true);
    expect(twoTopics.some((topic) => topic.terms.includes('giraff'))).toBe(true);
  });
});

describe('slide matching helpers', () => {
  const slides = [
    makeSlide('s1', 1, 'Customer Churn', ['Renewal Playbook']),
    makeSlide('s2', 2, 'Customer Churn', ['Pricing Strategy']),
    makeSlide('s3', 3, 'Retention Metrics', ['Renewal Playbook']),
    makeSlide('s4', 4, 'Risk Register', ['Pricing Strategy']),
  ];
  const topics = extractTopics(slides);
  const churn = topics.find((topic) => topic.key === 'customer churn');
  const renewal = topics.find((topic) => topic.key === 'renewal playbook');
  const pricing = phraseOf(topics, 'Pricing Strategy');

  it('matches active topic phrases against current slide text', () => {
    expect(churn).toBeDefined();
    expect(renewal).toBeDefined();
    expect(pricing).toBeDefined();
    expect(slideMatchesTopic(slides[0]!, churn!)).toBe(true);
    expect(slideMatchesTopic(slides[2]!, churn!)).toBe(false);
    expect(slideMatchesTopic(slides[2]!, renewal!)).toBe(true);
  });

  it('matches normalized surface variants and enforces phrase order', () => {
    const customerChurn: Pick<Topic, 'terms'> = { terms: ['customer', 'churn'] };
    expect(
      slideMatchesTopic(makeSlide('m1', 1, 'Customer Churns', []), customerChurn),
    ).toBe(true);
    expect(
      slideMatchesTopic(makeSlide('m2', 2, 'Churn Customer', []), customerChurn),
    ).toBe(false);
    expect(
      slideMatchesTopic(makeSlide('m3', 3, 'Customer of Churn', []), customerChurn),
    ).toBe(false);
  });

  it('intersects multiple active topics with AND semantics', () => {
    const active = [churn!, renewal!];
    expect(slideMatchesTopics(slides[0]!, active)).toBe(true);
    expect(slideMatchesTopics(slides[1]!, active)).toBe(false);
    expect(slideMatchesTopics(slides[2]!, active)).toBe(false);
    expect(slideMatchesTopics(slides[3]!, active)).toBe(false);
    expect(slideMatchesTopics(slides[1]!, [churn!, pricing!])).toBe(true);
    // No active topics means no topic filter.
    expect(slideMatchesTopics(slides[1]!, [])).toBe(true);
  });
});
