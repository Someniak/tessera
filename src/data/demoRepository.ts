import { BRAND } from '../brand.ts';
import type { Slide, SlideRepository, SlideVersion, SlideVisual } from '../lib/types.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface SlideSeed {
  tagIds: string[];
  visual: SlideVisual;
  imageLabel?: string;
  /** Oldest first. `title` of the last entry is the slide's current title. */
  versions: { agoMs: number; version: number; title: string; body: string[] }[];
}

/** Topic tags. Order here only decides the order groups appear in the UI. */
export const TAG_SEEDS = [
  { id: 'planning', title: 'Planning' },
  { id: 'metrics', title: 'Metrics' },
  { id: 'risk', title: 'Risk' },
  { id: 'delivery', title: 'Delivery' },
] as const;

/**
 * A flat pool of reusable slides. The numbering is just stable identity, not a
 * narrative order; slides are grouped for browsing by their tags.
 */
export const SLIDE_SEEDS: SlideSeed[] = [
  {
    tagIds: ['planning'],
    visual: 'title',
    versions: [
      {
        agoMs: 8 * DAY,
        version: 11,
        title: 'Project Plan',
        body: ['Quarterly delivery plan', 'Owner: Platform team'],
      },
      {
        agoMs: 15 * MINUTE,
        version: 12,
        title: 'Project Plan',
        body: ['Quarterly delivery plan', 'Owner: Platform team', 'Status: on track'],
      },
    ],
  },
  {
    tagIds: ['planning', 'delivery'],
    visual: 'agenda',
    versions: [
      {
        agoMs: 6 * DAY,
        version: 10,
        title: 'Agenda',
        body: ['Introduction', 'Analysis', 'Plan'],
      },
      {
        agoMs: DAY + 3 * HOUR,
        version: 11,
        title: 'Agenda',
        body: ['Introduction and context', 'Analysis: findings and risks', 'Plan: roadmap'],
      },
    ],
  },
  {
    tagIds: ['planning'],
    visual: 'image',
    imageLabel: 'Context',
    versions: [
      {
        agoMs: 20 * DAY,
        version: 10,
        title: 'Context',
        body: ['Where the project started'],
      },
      {
        agoMs: 2 * HOUR,
        version: 11,
        title: 'Context',
        body: ['Where the project started', 'Regulatory deadline in Q3'],
      },
      {
        agoMs: 15 * MINUTE,
        version: 12,
        title: 'Context',
        body: [
          'Where the project started',
          'Regulatory deadline in Q3',
          'Two teams already migrated',
        ],
      },
    ],
  },
  {
    tagIds: ['metrics'],
    visual: 'chart',
    versions: [
      {
        agoMs: 14 * DAY,
        version: 10,
        title: 'Current state',
        body: ['Three of nine services migrated', 'Manual release process'],
      },
    ],
  },
  {
    tagIds: ['metrics'],
    visual: 'donut',
    versions: [
      {
        agoMs: 5 * DAY,
        version: 11,
        title: 'Key findings',
        body: ['Manual steps cost 6 engineer-hours per release'],
      },
      {
        agoMs: 15 * MINUTE,
        version: 12,
        title: 'Key findings',
        body: [
          'Manual steps cost 6 engineer-hours per release',
          'Rollbacks are the slowest path',
          'Test coverage is uneven across services',
        ],
      },
    ],
  },
  {
    tagIds: ['risk'],
    visual: 'warning',
    versions: [
      {
        agoMs: 3 * DAY,
        version: 11,
        title: 'Risks',
        body: ['Single owner for the deploy pipeline'],
      },
      {
        agoMs: 15 * MINUTE,
        version: 12,
        title: 'Risks',
        body: [
          'Single owner for the deploy pipeline',
          'Regulatory sign-off has a 3-week lead time',
          'No rollback rehearsal since Q1',
        ],
      },
    ],
  },
  {
    tagIds: ['risk', 'metrics'],
    visual: 'leaf',
    versions: [
      {
        agoMs: DAY + 3 * HOUR,
        version: 11,
        title: 'Opportunities',
        body: ['Reuse the pipeline from the billing migration'],
      },
    ],
  },
  {
    tagIds: ['planning', 'delivery'],
    visual: 'gantt',
    versions: [
      {
        agoMs: 9 * DAY,
        version: 11,
        title: 'Roadmap',
        body: ['Q1: pipeline rework', 'Q2: migrate remaining services'],
      },
      {
        agoMs: 15 * MINUTE,
        version: 12,
        title: 'Roadmap',
        body: ['Q1: pipeline rework', 'Q2: migrate remaining services', 'Q3: regulatory sign-off'],
      },
    ],
  },
  {
    tagIds: ['delivery'],
    visual: 'checklist',
    versions: [
      {
        agoMs: DAY + 8 * HOUR,
        version: 10,
        title: 'Next steps',
        body: ['Confirm owners', 'Book the rollback rehearsal'],
      },
      {
        agoMs: DAY + 9 * HOUR,
        version: 11,
        title: 'Next steps',
        body: ['Confirm owners', 'Book the rollback rehearsal', 'Publish the migration plan'],
      },
    ],
  },
];

/** Selections pre-checked on first load, matching the reference design. */
export const DEFAULT_SELECTION = new Set<string>([
  'slide-1',
  'slide-3',
  'slide-5',
  'slide-6',
]);

export function buildRepository(now: Date = new Date()): SlideRepository {
  const slides: Slide[] = SLIDE_SEEDS.map((seed, index) => ({
    id: `slide-${index + 1}`,
    number: index + 1,
    tagIds: [...seed.tagIds],
    visual: seed.visual,
    ...(seed.imageLabel === undefined ? {} : { imageLabel: seed.imageLabel }),
    versions: seed.versions.map<SlideVersion>((v) => ({
      version: v.version,
      updatedAt: new Date(now.getTime() - v.agoMs).toISOString(),
      title: v.title,
      body: [...v.body],
    })),
  }));

  return {
    name: BRAND.libraryName,
    version: 12,
    updatedAt: new Date(now.getTime() - 15 * MINUTE).toISOString(),
    tags: TAG_SEEDS.map((t) => ({ id: t.id, title: t.title })),
    slides,
  };
}
