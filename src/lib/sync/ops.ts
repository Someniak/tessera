import type {
  ActivitySyncValue,
  ClassificationOverrides,
  MovedOffVersionInfo,
  SlidePreview,
  SlideRole,
  SlideContentType,
  SlideSource,
  SlideSourceContext,
  SlideSplitOrigin,
  SlideVisual,
  TagLink,
  TagSignal,
  TagSuggestion,
  TrashEntry,
  VersionClassification,
} from '../types.ts';
import type { ClassifierSettings } from '../classify.ts';
import type { AutoTagSettings } from '../autotag.ts';
import { SYNC_FORMAT_VERSION, SYNC_OP_FORMAT } from './constants.ts';
import { HlcClock } from './hlc.ts';
import type { Hlc } from './hlc.ts';

/**
 * Operation payloads cover every library-model mutation the app can perform.
 * The low-level builders are deliberately plain JSON so they can be emitted by
 * the browser app, tests or any future importer.
 */

export interface VersionInput {
  updatedAt: string;
  title: string;
  body: string[];
  preview?: SlidePreview | undefined;
  source?: SlideSource | undefined;
  classification?: VersionClassification | undefined;
  sourceContext?: SlideSourceContext | undefined;
  contentHash?: string | undefined;
  /** SHA-256 of the source deck's content-addressed blob, when available. */
  sourceBlobHash?: string | undefined;
  /** Speaker notes captured from the source slide notes. */
  notes?: string[] | undefined;
  /** Star/pin this version as important. */
  pinned?: boolean | undefined;
  /** Short annotation note for this version. */
  note?: string | undefined;
}

export interface SlideImportInput {
  id: string;
  visual: SlideVisual;
  imageLabel?: string | undefined;
  classificationOverrides?: ClassificationOverrides | undefined;
  tagIds?: string[] | undefined;
  tagLinks?: TagLink[] | undefined;
  tagSuggestions?: TagSuggestion[] | undefined;
  dismissedTagIds?: string[] | undefined;
  version: VersionInput;
}

export interface OpPayloadMap {
  'library.create': { libraryId: string; name: string };
  'library.rename': { libraryId: string; name: string };
  'library.delete': { libraryId: string };
  'library.historyCursor.set': { libraryId: string; cursor: number | null };
  'slides.import': { libraryId: string; slides: SlideImportInput[] };
  'slide.delete': { libraryId: string; slideId: string };
  /** Explicit Undo/Trash restore; revives a slide tombstoned by slide.delete/merge. */
  'slide.restore': { libraryId: string; slideId: string };
  'slide.version.append': {
    libraryId: string;
    slideId: string;
    version: VersionInput;
  };
  'slide.version.remove': {
    libraryId: string;
    slideId: string;
    observedAddIds: string[];
  };
  'slide.currentVersion.set': {
    libraryId: string;
    slideId: string;
    /** Canonical version content key, or null for the default latest version. */
    versionKey: string | null;
  };
  /** Sets/clears pin and annotation metadata on an existing version. */
  'slide.version.annotate': {
    libraryId: string;
    slideId: string;
    /** Canonical content key (annotations excluded) locating the version. */
    versionKey: string;
    pinned?: boolean | null | undefined;
    note?: string | null | undefined;
  };
  'slide.splitMarkers.set': {
    libraryId: string;
    slideId: string;
    splitFrom: SlideSplitOrigin | null;
    /** Moved-off markers keyed by canonical version content key. */
    movedOffTo: Record<string, MovedOffVersionInfo>;
  };
  'settings.classifier.set': { settings: ClassifierSettings };
  'settings.autoTag.set': { settings: AutoTagSettings };
  'activity.append': { libraryId: string; entry: ActivitySyncValue };
  'activity.remove': { libraryId: string; entryId: string };
  'trash.upsert': { libraryId: string; entry: TrashEntry };
  'trash.remove': { libraryId: string; entryId: string };
  'slide.visual.set': {
    libraryId: string;
    slideId: string;
    visual: SlideVisual;
  };
  'slide.imageLabel.set': {
    libraryId: string;
    slideId: string;
    imageLabel: string | null;
  };
  'slide.classification.override': {
    libraryId: string;
    slideId: string;
    role?: SlideRole | null | undefined;
    contentType?: SlideContentType | null | undefined;
  };
  'tag.create': {
    libraryId: string;
    tagId: string;
    title: string;
    aliases?: string[] | undefined;
  };
  'tag.rename': { libraryId: string; tagId: string; title: string };
  'tag.aliases.set': { libraryId: string; tagId: string; aliases: string[] };
  'tag.delete': { libraryId: string; tagId: string };
  'slide.tag.add': {
    libraryId: string;
    slideId: string;
    tagId: string;
    source: 'manual' | 'auto';
    signal?: TagSignal | undefined;
    score?: number | undefined;
    observedDismissalAddIds?: string[] | undefined;
  };
  'slide.tag.remove': {
    libraryId: string;
    slideId: string;
    tagId: string;
    observedAddIds: string[];
  };
  'slide.tag.dismiss': {
    libraryId: string;
    slideId: string;
    tagId: string;
    observedLinkAddIds?: string[] | undefined;
    observedSuggestionAddIds?: string[] | undefined;
  };
  'slide.tag.undismiss': {
    libraryId: string;
    slideId: string;
    tagId: string;
    observedDismissalAddIds: string[];
  };
  'slide.tag.suggestion.add': {
    libraryId: string;
    slideId: string;
    tagId: string;
    signal: TagSignal;
    score: number;
    label?: string | undefined;
  };
  'slide.tag.suggestion.remove': {
    libraryId: string;
    slideId: string;
    tagId: string;
    observedAddIds: string[];
  };
  'slide.tag.suggestion.accept': {
    libraryId: string;
    slideId: string;
    tagId: string;
    effectiveTagId?: string | undefined;
    signal: TagSignal;
    score: number;
    observedSuggestionAddIds?: string[] | undefined;
    observedDismissalAddIds?: string[] | undefined;
  };
  'duplicate.exclude.add': { libraryId: string; a: string; b: string };
  'duplicate.exclude.remove': {
    libraryId: string;
    a: string;
    b: string;
    observedAddIds: string[];
  };
  'slides.merge': {
    libraryId: string;
    targetId: string;
    sourceIds: string[];
    versions?: VersionInput[] | undefined;
    tagLinks?: TagLink[] | undefined;
    tagSuggestions?: TagSuggestion[] | undefined;
    dismissedTagIds?: string[] | undefined;
    overrides?: ClassificationOverrides | undefined;
    imageLabel?: string | null | undefined;
  };
}

export type SyncOpKind = keyof OpPayloadMap;

export type SyncOpInput = {
  [K in SyncOpKind]: { kind: K; payload: OpPayloadMap[K] };
}[SyncOpKind];

export interface SyncOp {
  format: typeof SYNC_OP_FORMAT;
  version: typeof SYNC_FORMAT_VERSION;
  /** Deterministic unique op id derived from device id + per-device sequence. */
  id: string;
  /** Per-device sequence number, shared by layers and snapshots. */
  seq: number;
  hlc: Hlc;
  /** Known kinds are listed in SyncOpKind; unknown future kinds are tolerated. */
  kind: string;
  payload: unknown;
}

export interface SyncLayer {
  format: 'tessera-sync-layer';
  version: typeof SYNC_FORMAT_VERSION;
  workspaceId: string;
  deviceId: string;
  seq: number;
  hlc: Hlc;
  ops: SyncOp[];
}

export function makeOpId(deviceId: string, seq: number): string {
  return `op:${deviceId}:${String(seq).padStart(8, '0')}`;
}

export interface SyncEmitterOptions {
  deviceId: string;
  workspaceId: string;
  now?: (() => number) | undefined;
  startSeq?: number | undefined;
  initialHlc?: Hlc | undefined;
}

/**
 * Deterministic per-profile op emitter. The device id and physical clock are
 * injectable so concurrency/skew tests can drive time explicitly. Sequence
 * numbers are strictly increasing per device and shared between ops/snapshots.
 */
export class SyncEmitter {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly clock: HlcClock;
  private seq: number;

  constructor(options: SyncEmitterOptions) {
    if (options.workspaceId.trim() === '') {
      throw new Error('Sync workspace id must not be empty');
    }
    this.deviceId = options.deviceId;
    this.workspaceId = options.workspaceId;
    this.seq = options.startSeq ?? 0;
    this.clock = new HlcClock({
      deviceId: options.deviceId,
      ...(options.now ? { now: options.now } : {}),
      ...(options.initialHlc ? { initial: options.initialHlc } : {}),
    });
  }

  get lastSeq(): number {
    return this.seq;
  }

  observe(hlc: Hlc): Hlc {
    return this.clock.observe(hlc);
  }

  nextStamp(): { seq: number; hlc: Hlc } {
    this.seq += 1;
    return { seq: this.seq, hlc: this.clock.tick() };
  }

  nextOp(input: SyncOpInput): SyncOp {
    const stamp = this.nextStamp();
    return {
      format: SYNC_OP_FORMAT,
      version: SYNC_FORMAT_VERSION,
      id: makeOpId(this.deviceId, stamp.seq),
      seq: stamp.seq,
      hlc: stamp.hlc,
      kind: input.kind,
      payload: input.payload,
    };
  }

  /** Emit a batch into one immutable layer file. */
  nextLayer(inputs: readonly SyncOpInput[]): SyncLayer {
    if (inputs.length === 0) {
      throw new Error('A sync layer must contain at least one op');
    }
    const ops = inputs.map((input) => this.nextOp(input));
    const last = ops[ops.length - 1]!;
    return {
      format: 'tessera-sync-layer',
      version: SYNC_FORMAT_VERSION,
      workspaceId: this.workspaceId,
      deviceId: this.deviceId,
      seq: last.seq,
      hlc: last.hlc,
      ops,
    };
  }
}

export function createSyncEmitter(options: SyncEmitterOptions): SyncEmitter {
  return new SyncEmitter(options);
}
