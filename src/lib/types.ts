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

/**
 * A library snapshot records a full point-in-time state, the way a git commit
 * records a tree. It carries a content hash so two states can be compared
 * without diffing every slide, and a copy of the slides so it can be restored.
 * There is no visible version number: identity is the hash.
 */
export interface LibrarySnapshot {
  id: string;
  /** Short content fingerprint of the slides at capture time. */
  hash: string;
  createdAt: string;
  message: string;
  /** Full state at capture time, so a restore does not need an object store. */
  slides: Slide[];
}

/**
 * A library is the source of truth: its slides, topic tags and snapshot
 * history. Decks are composed from it at export. Libraries never share slides,
 * so editing one can never leak into another.
 */
export interface SlideRepository {
  id: string;
  name: string;
  updatedAt: string;
  tags: Tag[];
  slides: Slide[];
  /** Append-only history, oldest first. The last entry is the newest state. */
  snapshots: LibrarySnapshot[];
}

export interface ImportedSlide {
  title: string;
  body: string[];
}

/** Imported slides land here until they are tagged. */
export const UNSORTED_TAG: Tag = { id: 'unsorted', title: 'Unsorted' };
