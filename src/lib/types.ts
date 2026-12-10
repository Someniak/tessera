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
  /** Rendered slide geometry captured at import, when one was available. */
  preview?: SlidePreview | undefined;
  /** Original slide part, so export can copy the slide losslessly. */
  source?: SlideSource | undefined;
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
  /** Optional geometry preview of the original slide, used for thumbnails. */
  preview?: SlidePreview | undefined;
  /**
   * Pointer to the original part in the imported package. Export copies that
   * part verbatim, so the deck keeps the source slide's exact appearance.
   */
  source?: SlideSource | undefined;
}

/**
 * Where a slide version came from. The bytes live in the session deck store;
 * the version keeps only the pointer, so snapshots stay cheap.
 */
export interface SlideSource {
  deckId: string;
  /** Zero-based position in the source deck's presentation order. */
  index: number;
}

export interface PreviewRun {
  text: string;
  /** Font size in hundredths of a point, as OOXML stores it. */
  size?: number | undefined;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  underline?: boolean | undefined;
  color?: string | undefined;
}

export interface PreviewParagraph {
  runs: PreviewRun[];
  align?: 'left' | 'center' | 'right' | undefined;
  level?: number | undefined;
  /** Bullet character, when the paragraph is a list item. */
  bullet?: string | undefined;
  /** Space before, in hundredths of a point. */
  spaceBefore?: number | undefined;
}

export type PreviewShape =
  | PreviewBoxShape
  | PreviewTextShape
  | PreviewImageShape
  | PreviewTableShape;

export interface PreviewBox {
  /** Geometry in EMU, matching the slide coordinate space. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PreviewBoxShape extends PreviewBox {
  kind: 'box';
  fill?: string | undefined;
  lineColor?: string | undefined;
  lineWidth?: number | undefined;
  /** Corner radius as a fraction of the shorter side. */
  radius?: number | undefined;
  shape?: 'rect' | 'ellipse' | undefined;
}

export interface PreviewTextShape extends PreviewBox {
  kind: 'text';
  paragraphs: PreviewParagraph[];
  anchor?: 'top' | 'middle' | 'bottom' | undefined;
  padding?: { left: number; top: number; right: number; bottom: number } | undefined;
  fill?: string | undefined;
}

export interface PreviewImageShape extends PreviewBox {
  kind: 'image';
  src: string;
}

export interface PreviewTableShape extends PreviewBox {
  kind: 'table';
  columnWidths: number[];
  rowHeights: number[];
  rows: string[][];
}

export interface SlidePreview {
  /** Slide size in EMU. */
  width: number;
  height: number;
  background: string;
  shapes: PreviewShape[];
}

/** Imported slides land here until they are tagged. */
export const UNSORTED_TAG: Tag = { id: 'unsorted', title: 'Unsorted' };
