/**
 * A slide is the owned artifact: it carries its own identity, tags and version
 * history. Slides live in one flat pool — there is no deck or narrative order
 * implied by where a slide sits. Decks are composed from the pool at export.
 */
export type SlideVisual =
  | 'title'
  | 'agenda'
  | 'image'
  | 'chart'
  | 'donut'
  | 'warning'
  | 'leaf'
  | 'gantt'
  | 'checklist'
  | 'text';

export interface SlideVersion {
  version: number;
  updatedAt: string;
  title: string;
  body: string[];
}

export interface Slide {
  id: string;
  /** Stable order in the pool. Decks order slides themselves. */
  number: number;
  /** Tags this slide is filed under. A slide can carry several. */
  tagIds: string[];
  visual: SlideVisual;
  imageLabel?: string;
  /** Oldest first; the last entry is the current version. */
  versions: SlideVersion[];
}

/** A tag groups pool slides by topic. Purely a browsing aid. */
export interface Tag {
  id: string;
  title: string;
}

/** The pool is the source of truth; decks are composed from it at export. */
export interface SlideRepository {
  name: string;
  version: number;
  updatedAt: string;
  tags: Tag[];
  slides: Slide[];
}

export interface ImportedSlide {
  title: string;
  body: string[];
}

/** Imported slides land here until they are tagged. */
export const UNSORTED_TAG: Tag = { id: 'unsorted', title: 'Unsorted' };
