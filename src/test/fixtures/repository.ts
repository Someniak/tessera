import type { Slide, SlideRepository, Tag } from '../../lib/types.ts';

/**
 * A small, hand-built library for unit tests. It is never imported by the app:
 * the running app starts empty, so tests own their own fixtures.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Seed {
  tagIds: string[];
  visual: Slide['visual'];
  versions: { agoMs: number; version: number; title: string; body: string[] }[];
}

export const SAMPLE_TAGS: readonly Tag[] = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  { id: 'delivery', title: 'Delivery' },
];

const SEEDS: Seed[] = [
  {
    tagIds: ['planning', 'delivery'],
    visual: 'title',
    versions: [
      { agoMs: 4 * DAY, version: 1, title: 'Plan', body: ['Alpha'] },
      { agoMs: 2 * HOUR, version: 2, title: 'Plan', body: ['Alpha', 'Beta'] },
    ],
  },
  {
    tagIds: ['delivery'],
    visual: 'agenda',
    versions: [{ agoMs: 5 * DAY, version: 1, title: 'Intro', body: ['Intro line'] }],
  },
  {
    tagIds: ['metrics'],
    visual: 'chart',
    versions: [
      { agoMs: 3 * DAY, version: 1, title: 'Metrics', body: ['Old'] },
      { agoMs: DAY, version: 2, title: 'Metrics', body: ['Old', 'New'] },
      { agoMs: 15 * MINUTE, version: 3, title: 'Metrics', body: ['Old', 'New', 'Newest'] },
    ],
  },
  {
    tagIds: ['risk'],
    visual: 'warning',
    versions: [{ agoMs: 2 * DAY, version: 1, title: 'Risk', body: ['Risk line'] }],
  },
  {
    tagIds: [],
    visual: 'text',
    versions: [{ agoMs: 6 * DAY, version: 1, title: 'Loose', body: ['Loose line'] }],
  },
];

/** Slides pre-selected in tests that need a non-empty selection. */
export const SAMPLE_SELECTION = new Set(['slide-1', 'slide-3']);

export function sampleRepository(now: Date = new Date('2026-01-01T12:00:00Z')): SlideRepository {
  const slides: Slide[] = SEEDS.map((seed, index) => ({
    id: `slide-${index + 1}`,
    number: index + 1,
    tagIds: [...seed.tagIds],
    visual: seed.visual,
    versions: seed.versions.map((version) => ({
      version: version.version,
      updatedAt: new Date(now.getTime() - version.agoMs).toISOString(),
      title: version.title,
      body: [...version.body],
    })),
  }));

  return {
    id: 'library-test',
    name: 'Test library',
    updatedAt: new Date(now.getTime() - 15 * MINUTE).toISOString(),
    tags: SAMPLE_TAGS.map((tag) => ({ ...tag })),
    slides,
    snapshots: [],
  };
}
