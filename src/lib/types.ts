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
  | 'table'
  | 'kpi'
  | 'quote'
  | 'text';

/** Primary narrative role of a slide, derived offline or set manually. */
export type SlideRole =
  | 'title'
  | 'agenda'
  | 'divider'
  | 'content'
  | 'closing'
  | 'legal'
  | 'team';

/** What the slide mostly contains, used by the Type filter and thumbnails. */
export type SlideContentType = 'text' | 'chart' | 'table' | 'image' | 'kpi' | 'quote';

/** One deterministic piece of evidence behind an automatic classification. */
export interface ClassificationSignal {
  /** Stable rule id, e.g. `layout:title-slide` or `text:numeric-lines`. */
  id: string;
  /** Relative evidence weight used by the classifier. */
  weight: number;
  /** Optional human-readable excerpt, e.g. the matched keyword or ratio. */
  detail?: string | undefined;
}

/** A classified value with a deterministic confidence in [0, 1]. */
export interface Classification<T extends string> {
  value: T;
  confidence: number;
  signals: ClassificationSignal[];
}

/** Automatic classification stored on each imported slide version. */
export interface VersionClassification {
  role: Classification<SlideRole>;
  contentType: Classification<SlideContentType>;
}

/** Manual per-slide overrides; missing fields fall back to auto classification. */
export interface ClassificationOverrides {
  role?: SlideRole | undefined;
  contentType?: SlideContentType | undefined;
}

/** Title and zero-based deck index of the adjacent slide in the source deck. */
export interface SlideSourceNeighbor {
  index: number;
  title: string;
}

/**
 * Where a version came from, independent of `SlideSource` (which may be
 * stripped when original deck bytes are unavailable). Deck name, section and
 * neighbour titles stay useful for browsing/filtering either way.
 */
export interface SlideSourceContext {
  deckName?: string | undefined;
  section?: string | undefined;
  /** Zero-based position in the source deck. */
  index?: number | undefined;
  /** Number of slides in the source deck. */
  total?: number | undefined;
  previous?: SlideSourceNeighbor | undefined;
  next?: SlideSourceNeighbor | undefined;
}

/** OOXML, layout and geometry cues captured at import for classification. */
export interface SlideCues {
  layoutName?: string | undefined;
  layoutType?: string | undefined;
  /** Placeholder types (`title`, `ctrTitle`, `subTitle`, `body`, …). */
  placeholders?: string[] | undefined;
  /** Non-empty shape names from `p:cNvPr`. */
  shapeNames?: string[] | undefined;
  hasChart?: boolean | undefined;
  chartTypes?: string[] | undefined;
  hasTable?: boolean | undefined;
  hasPicture?: boolean | undefined;
  /** Zero-based deck position and deck length, when read from a package. */
  slideIndex?: number | undefined;
  slideCount?: number | undefined;
  /** Largest title/body font sizes from the captured text geometry. */
  titleFontSize?: number | undefined;
  maxFontSize?: number | undefined;
  bodyFontSizes?: number[] | undefined;
  hidden?: boolean | undefined;
}
export interface MovedOffVersionInfo {
  /** Slide id created when this version was split off. */
  slideId: string;
  movedAt: string;
}

export interface SlideSplitOrigin {
  sourceSlideId: string;
  sourceVersionNumber: number;
  splitAt: string;
}

export interface SlideVersion {
  version: number;
  updatedAt: string;
  title: string;
  body: string[];
  /** Rendered slide geometry captured at import, when one was available. */
  preview?: SlidePreview | undefined;
  /** Original slide part, so export can copy the slide losslessly. */
  source?: SlideSource | undefined;
  /** Automatic offline classification of this version's content. */
  classification?: VersionClassification | undefined;
  /** Source deck/section/neighbour metadata; survives missing deck bytes. */
  sourceContext?: SlideSourceContext | undefined;
  /** Set when this version was split into a separate slide. */
  movedOffTo?: MovedOffVersionInfo | undefined;
  /** Content fingerprint of the source slide XML and its referenced parts. */
  contentHash?: string | undefined;
  /** SHA-256 of the original deck bytes in the sync blob store. */
  sourceBlobHash?: string | undefined;
  /** Speaker notes captured from the source notesSlide, if any. */
  notes?: string[] | undefined;
  /** Star/pin this version as important for quick navigation. */
  pinned?: boolean | undefined;
  /** Short annotation label for this version (for example “Client feedback”). */
  note?: string | undefined;
}

/** Which signal applied, or suggested, a tag during automatic tagging. */
export type TagSignal = 'section' | 'divider' | 'vocabulary' | 'topic' | 'similarity';

/** Provenance for one tag attached to a slide. Missing links mean manual. */
export interface TagLink {
  tagId: string;
  source: 'manual' | 'auto';
  signal?: TagSignal | undefined;
  score?: number | undefined;
}

/**
 * A low-confidence auto-tag suggestion. It is not part of `tagIds` until a
 * user accepts it. `label` is present when the suggestion proposes a tag that
 * is not in the library yet (for example an unmatched divider title).
 */
export interface TagSuggestion {
  tagId: string;
  signal: TagSignal;
  score: number;
  label?: string | undefined;
}

export interface Slide {
  id: string;
  /** Stable order in the pool. Decks order slides themselves. */
  number: number;
  /** Tags this slide is filed under. A slide can carry several. */
  tagIds: string[];
  /**
   * Provenance for each tagged link. Legacy slides without this field treat
   * every entry in `tagIds` as manual, which is the safe default.
   */
  tagLinks?: TagLink[] | undefined;
  /** Low-confidence suggestions, stored separately from `tagIds`. */
  tagSuggestions?: TagSuggestion[] | undefined;
  /** Rejected auto tags that must never be re-applied or re-suggested. */
  dismissedTagIds?: string[] | undefined;
  visual: SlideVisual;
  /** Manual classification overrides; resolution always prefers these. */
  classificationOverrides?: ClassificationOverrides | undefined;
  /** Set on a slide created by splitting a version off another slide. */
  splitFrom?: SlideSplitOrigin | undefined;
  imageLabel?: string;
  /** Oldest first; usually the last entry is current unless overridden below. */
  versions: SlideVersion[];
  /** Explicit current/default version; defaults to the last array entry. */
  currentVersionNumber?: number | undefined;
}

/** A tag groups pool slides by topic. Purely a browsing aid. */
export interface Tag {
  id: string;
  title: string;
  /** Alternative names that also match this tag during search/tagging. */
  aliases?: string[] | undefined;
}

/**
 * A symmetric manual "keep separate" decision between two slides. Ids are
 * stored in canonical lexicographic order so a pair has one representation.
 */
export interface DuplicatePair {
  a: string;
  b: string;
}

/**
 * A library snapshot records a full point-in-time state, the way a git commit
 * records a tree. It carries a content hash so two states can be compared
 * without diffing every slide, and a copy of the slides so it can be restored.
 * There is no visible version number: identity is the hash.
 */
export interface TrashSlideEntry {
  kind: 'slide';
  id: string;
  deletedAt: string;
  /** Deep copy of the deleted slide, including all versions. */
  slide: Slide;
  /** Zero-based pool index before deletion, for restoring position. */
  originalIndex: number;
  /** Original pool number before deletion. */
  originalNumber: number;
  title: string;
  deckName?: string | undefined;
  reason?: string | undefined;
  /** Keep-separate pairs involving this slide, restored when possible. */
  duplicateExclusions?: DuplicatePair[] | undefined;
}

export interface TrashSlideMeta {
  tagIds: string[];
  tagLinks?: TagLink[] | undefined;
  tagSuggestions?: TagSuggestion[] | undefined;
  dismissedTagIds?: string[] | undefined;
  visual: SlideVisual;
  classificationOverrides?: ClassificationOverrides | undefined;
  splitFrom?: SlideSplitOrigin | undefined;
  imageLabel?: string | undefined;
}

export interface TrashVersionEntry {
  kind: 'version';
  id: string;
  deletedAt: string;
  sourceSlideId: string;
  sourceSlideNumber: number;
  sourceSlideTitle: string;
  versionNumber: number;
  wasCurrent: boolean;
  version: SlideVersion;
  /** Slide-level fields needed if the source slide no longer exists. */
  slideMeta: TrashSlideMeta;
  deckName?: string | undefined;
  reason?: string | undefined;
}

export type TrashEntry = TrashSlideEntry | TrashVersionEntry;

export type ActivityKind =
  | 'delete-slide'
  | 'delete-version'
  | 'restore-slide'
  | 'restore-version'
  | 'empty-trash'
  | 'merge-slide'
  | 'sync'
  | 'import'
  | 'tag'
  | 'version'
  | 'classification'
  | 'split'
  | 'settings'
  | 'change';

/** Content state captured for changelog revert/forward navigation. */
export interface HistoryState {
  slides: Slide[];
  duplicateExclusions?: DuplicatePair[] | undefined;
  trash?: TrashEntry[] | undefined;
}

export interface ActivityEntry {
  id: string;
  at: string;
  kind: ActivityKind;
  message: string;
  /** Per-profile device id that created this entry; absent for legacy entries. */
  originDeviceId?: string | undefined;
  /** Friendly per-profile label for display only; labels never match identity. */
  originDeviceLabel?: string | undefined;
  slideId?: string | undefined;
  versionNumber?: number | undefined;
  trashEntryId?: string | undefined;
  /** Entries created by one user action share a group id and step together. */
  groupId?: string | undefined;
  /** Content state after this action, used for revert and forward. */
  history?: HistoryState | undefined;
  /** Permanent boundary (Empty trash); earlier states cannot be restored. */
  permanent?: boolean | undefined;
}

/** Synced changelog metadata; history/trash snapshots stay local. */
export type ActivitySyncValue = Omit<ActivityEntry, 'history'>;

export interface LibrarySnapshot {
  id: string;
  /** Short content fingerprint of the slides at capture time. */
  hash: string;
  createdAt: string;
  message: string;
  /** Full state at capture time, so a restore does not need an object store. */
  slides: Slide[];
  /** Keep-separate decisions captured at the same point in time. */
  duplicateExclusions?: DuplicatePair[] | undefined;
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
  /**
   * Symmetric pairs the user marked "keep separate". Detection never suggests
   * them and ingest never auto-merges the pair; stale pairs are pruned.
   */
  duplicateExclusions?: DuplicatePair[] | undefined;
  /** Soft-deleted slides and versions that can be restored. */
  trash?: TrashEntry[] | undefined;
  /** Append-only changelog of delete/restore/merge actions. */
  activity?: ActivityEntry[] | undefined;
  /** Content state before the first changelog entry, for reverting it. */
  historyBase?: HistoryState | undefined;
  /** Number of applied changelog entries when rewound; omitted at the tip. */
  historyCursor?: number | undefined;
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
  /** PowerPoint section name, when the deck defines sections. */
  section?: string | undefined;
  /** Deterministic OOXML/layout/geometry cues used during ingest. */
  cues?: SlideCues | undefined;
  /** Fingerprint of the source slide XML and referenced package parts. */
  contentHash?: string | undefined;
  /** Speaker notes captured from the source notesSlide, if any. */
  notes?: string[] | undefined;
  /** Optional version annotation metadata when importing/merging. */
  pinned?: boolean | undefined;
  note?: string | undefined;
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


