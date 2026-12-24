import {
  SYNC_BLOBS_DIR,
  SYNC_FORMAT_VERSION,
  SYNC_LAYER_FORMAT,
  SYNC_MANIFEST_FILE,
  SYNC_MANIFEST_FORMAT,
  SYNC_OPS_DIR,
  SYNC_OP_FORMAT,
  SYNC_ROOT_DIR,
  SYNC_SNAPSHOTS_DIR,
  SYNC_SNAPSHOT_FORMAT,
  SYNC_STATE_FORMAT,
  SYNC_WORKSPACES_DIR,
} from './constants.ts';
import { canonicalJson } from './canonical.ts';
import { isValidHlc, hlcFilePart } from './hlc.ts';
import type { Hlc } from './hlc.ts';
import { makeOpId } from './ops.ts';
import type { SyncEmitter, SyncLayer, SyncOp, SyncOpKind } from './ops.ts';
import type {
  LwwValue,
  OrSetState,
  SyncState,
  VersionValue,
} from './state.ts';

export type ParseFailureKind = 'invalid' | 'unsupported';

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: ParseFailureKind; reason: string };

function invalid<T>(reason: string): ParseResult<T> {
  return { ok: false, kind: 'invalid', reason };
}

function unsupported<T>(reason: string): ParseResult<T> {
  return { ok: false, kind: 'unsupported', reason };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function decodeText(input: string | Uint8Array): string {
  return typeof input === 'string' ? input : new TextDecoder().decode(input);
}

function parseJsonObject(
  input: string | Uint8Array,
): ParseResult<Record<string, unknown>> {
  const text = decodeText(input);
  if (text.trim() === '') return invalid('empty-file');
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return invalid('not-an-object');
    return { ok: true, value: parsed };
  } catch {
    return invalid('invalid-json');
  }
}

/* --------------------------------------------------------------------------
 * Paths and file names
 * ------------------------------------------------------------------------ */

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

function assertSafeSegment(value: string, label: string): void {
  if (!SAFE_SEGMENT.test(value) || value === '.' || value === '..') {
    throw new Error(`Unsafe ${label}: ${JSON.stringify(value)}`);
  }
}

export function workspaceRootPath(workspaceId: string): string {
  assertSafeSegment(workspaceId, 'workspace id');
  return `${SYNC_ROOT_DIR}/${SYNC_WORKSPACES_DIR}/${workspaceId}`;
}

export function opsDirPath(workspaceId: string): string {
  return `${workspaceRootPath(workspaceId)}/${SYNC_OPS_DIR}`;
}

export function snapshotsDirPath(workspaceId: string): string {
  return `${workspaceRootPath(workspaceId)}/${SYNC_SNAPSHOTS_DIR}`;
}

export function blobsDirPath(workspaceId: string): string {
  return `${workspaceRootPath(workspaceId)}/${SYNC_BLOBS_DIR}`;
}

export function manifestPath(workspaceId: string): string {
  return `${workspaceRootPath(workspaceId)}/${SYNC_MANIFEST_FILE}`;
}

export function layerPath(workspaceId: string, fileName: string): string {
  return `${opsDirPath(workspaceId)}/${fileName}`;
}

export function snapshotPath(workspaceId: string, fileName: string): string {
  return `${snapshotsDirPath(workspaceId)}/${fileName}`;
}

export interface LayerFileMeta {
  wall: number;
  counter: number;
  deviceId: string;
  seq: number;
}

const LAYER_FILE_PATTERN =
  /^(\d{15})-([0-9a-f]{8})-(.+)-(\d{8})\.json$/;

export function makeLayerFileName(input: {
  hlc: Hlc;
  deviceId: string;
  seq: number;
}): string {
  assertSafeSegment(input.deviceId, 'device id');
  if (!isPositiveInteger(input.seq) || input.seq > 99_999_999) {
    throw new Error(`Invalid layer sequence: ${String(input.seq)}`);
  }
  if (!isValidHlc(input.hlc)) throw new Error('Invalid HLC for layer file name');
  if (input.hlc.counter > 0xffff_ffff) {
    throw new Error('HLC counter does not fit layer file name');
  }
  return `${hlcFilePart(input.hlc)}-${input.deviceId}-${String(input.seq).padStart(
    8,
    '0',
  )}.json`;
}

export function parseLayerFileName(name: string): LayerFileMeta | undefined {
  const match = LAYER_FILE_PATTERN.exec(name);
  if (!match) return undefined;
  const wall = Number(match[1]);
  const counter = Number.parseInt(match[2]!, 16);
  const deviceId = match[3]!;
  const seq = Number(match[4]);
  if (!Number.isSafeInteger(wall) || wall < 0) return undefined;
  if (!Number.isSafeInteger(counter) || counter < 0) return undefined;
  if (!SAFE_SEGMENT.test(deviceId) || deviceId === '.' || deviceId === '..') {
    return undefined;
  }
  if (!Number.isSafeInteger(seq) || seq <= 0) return undefined;
  return { wall, counter, deviceId, seq };
}

export type SyncFileKind = 'layer' | 'junk' | 'unrecognized';

const JUNK_NAME_PATTERNS: readonly RegExp[] = [
  /^\./,
  /^~\$/,
  /\.(?:tmp|temp|partial|lock|swp|bak)$/i,
  /\.(?:pptx|pptm)\.tmp$/i,
  /[._\s(/-](?:conflict|conflicted|copied)(?:[._\s)/-]|$)/i,
  /[._\s(/-]copy(?:[._\s)/-]|$)/i,
  /\s\(\d+\)\.json$/i,
];

export function isJunkSyncFileName(name: string): boolean {
  return JUNK_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

export function classifySyncFileName(name: string): SyncFileKind {
  if (parseLayerFileName(name)) return 'layer';
  if (isJunkSyncFileName(name)) return 'junk';
  return 'unrecognized';
}

/* --------------------------------------------------------------------------
 * Op validation
 * ------------------------------------------------------------------------ */

function isValidVersionInput(value: unknown): value is VersionValue {
  if (!isRecord(value)) return false;
  if (typeof value.updatedAt !== 'string') return false;
  if (typeof value.title !== 'string') return false;
  if (!isStringArray(value.body)) return false;
  if (value.preview !== undefined && !isRecord(value.preview)) return false;
  if (value.source !== undefined && !isRecord(value.source)) return false;
  if (value.classification !== undefined && !isRecord(value.classification)) {
    return false;
  }
  if (value.sourceContext !== undefined && !isRecord(value.sourceContext)) {
    return false;
  }
  if (value.contentHash !== undefined && typeof value.contentHash !== 'string') {
    return false;
  }
  if (value.sourceBlobHash !== undefined && typeof value.sourceBlobHash !== 'string') {
    return false;
  }
  if (value.notes !== undefined && !isStringArray(value.notes)) return false;
  if (value.pinned !== undefined && typeof value.pinned !== 'boolean') return false;
  if (value.note !== undefined && typeof value.note !== 'string') return false;
  return true;
}

function isValidLinkInput(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.tagId)) return false;
  if (value.source !== 'manual' && value.source !== 'auto') return false;
  if (value.signal !== undefined && typeof value.signal !== 'string') return false;
  if (
    value.score !== undefined &&
    (typeof value.score !== 'number' || !Number.isFinite(value.score))
  ) {
    return false;
  }
  return true;
}

function isValidSuggestionInput(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.tagId)) return false;
  if (typeof value.signal !== 'string') return false;
  if (typeof value.score !== 'number' || !Number.isFinite(value.score)) {
    return false;
  }
  if (value.label !== undefined && typeof value.label !== 'string') return false;
  return true;
}

function isValidImportSlide(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (typeof value.visual !== 'string') return false;
  if (!isValidVersionInput(value.version)) return false;
  if (value.imageLabel !== undefined && typeof value.imageLabel !== 'string') {
    return false;
  }
  if (
    value.classificationOverrides !== undefined &&
    !isRecord(value.classificationOverrides)
  ) {
    return false;
  }
  if (value.tagIds !== undefined && !isStringArray(value.tagIds)) return false;
  if (
    value.tagLinks !== undefined &&
    (!Array.isArray(value.tagLinks) || !value.tagLinks.every(isValidLinkInput))
  ) {
    return false;
  }
  if (
    value.tagSuggestions !== undefined &&
    (!Array.isArray(value.tagSuggestions) ||
      !value.tagSuggestions.every(isValidSuggestionInput))
  ) {
    return false;
  }
  if (
    value.dismissedTagIds !== undefined &&
    !isStringArray(value.dismissedTagIds)
  ) {
    return false;
  }
  return true;
}

function isStringListOrUndefined(value: unknown): boolean {
  return value === undefined || isStringArray(value);
}

const KNOWN_OP_KINDS: ReadonlySet<string> = new Set<SyncOpKind>([
  'library.create',
  'library.rename',
  'library.delete',
  'library.historyCursor.set',
  'slides.import',
  'slide.delete',
  'slide.restore',
  'slide.version.append',
  'slide.version.remove',
  'slide.currentVersion.set',
  'slide.version.annotate',
  'slide.splitMarkers.set',
  'settings.classifier.set',
  'settings.autoTag.set',
  'activity.append',
  'activity.remove',
  'trash.upsert',
  'trash.remove',
  'slide.visual.set',
  'slide.imageLabel.set',
  'slide.classification.override',
  'tag.create',
  'tag.rename',
  'tag.aliases.set',
  'tag.delete',
  'slide.tag.add',
  'slide.tag.remove',
  'slide.tag.dismiss',
  'slide.tag.undismiss',
  'slide.tag.suggestion.add',
  'slide.tag.suggestion.remove',
  'slide.tag.suggestion.accept',
  'duplicate.exclude.add',
  'duplicate.exclude.remove',
  'slides.merge',
]);

export function isKnownSyncOpKind(kind: string): kind is SyncOpKind {
  return KNOWN_OP_KINDS.has(kind);
}

function validateKnownPayload(kind: SyncOpKind, payload: unknown): string | undefined {
  if (!isRecord(payload)) return 'payload-not-object';
  switch (kind) {
    case 'library.create':
    case 'library.rename':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (typeof payload.name !== 'string') return 'name';
      return undefined;
    case 'library.delete':
      return isNonEmptyString(payload.libraryId) ? undefined : 'libraryId';
    case 'library.historyCursor.set':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (
        payload.cursor !== null &&
        (typeof payload.cursor !== 'number' ||
          !Number.isSafeInteger(payload.cursor) ||
          payload.cursor < 0)
      ) {
        return 'cursor';
      }
      return undefined;
    case 'slides.import':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (
        !Array.isArray(payload.slides) ||
        !payload.slides.every(isValidImportSlide)
      ) {
        return 'slides';
      }
      return undefined;
    case 'slide.delete':
    case 'slide.restore':
    case 'slide.visual.set':
    case 'slide.imageLabel.set':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (
        kind === 'slide.visual.set' &&
        typeof payload.visual !== 'string'
      ) {
        return 'visual';
      }
      if (
        kind === 'slide.imageLabel.set' &&
        payload.imageLabel !== null &&
        typeof payload.imageLabel !== 'string'
      ) {
        return 'imageLabel';
      }
      return undefined;
    case 'slide.version.append':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isValidVersionInput(payload.version)) return 'version';
      return undefined;
    case 'slide.version.remove':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isStringArray(payload.observedAddIds)) return 'observedAddIds';
      return undefined;
    case 'slide.currentVersion.set':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (payload.versionKey !== null && typeof payload.versionKey !== 'string') {
        return 'versionKey';
      }
      return undefined;
    case 'slide.version.annotate':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.versionKey)) return 'versionKey';
      if (
        payload.pinned !== undefined &&
        payload.pinned !== null &&
        typeof payload.pinned !== 'boolean'
      ) {
        return 'pinned';
      }
      if (
        payload.note !== undefined &&
        payload.note !== null &&
        typeof payload.note !== 'string'
      ) {
        return 'note';
      }
      return undefined;
    case 'slide.splitMarkers.set':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isSplitMarkersValue(payload)) return 'splitMarkers';
      return undefined;
    case 'settings.classifier.set':
      if (!isRecord(payload.settings) || !isClassifierSettingsValue(payload.settings)) {
        return 'settings';
      }
      return undefined;
    case 'settings.autoTag.set':
      if (!isRecord(payload.settings) || !isAutoTagSettingsValue(payload.settings)) {
        return 'settings';
      }
      return undefined;
    case 'activity.append':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isActivitySyncValue(payload.entry)) return 'entry';
      return undefined;
    case 'activity.remove':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.entryId)) return 'entryId';
      return undefined;
    case 'trash.upsert':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isTrashEntryValue(payload.entry)) return 'entry';
      return undefined;
    case 'trash.remove':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.entryId)) return 'entryId';
      return undefined;
    case 'slide.classification.override':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (
        payload.role !== undefined &&
        payload.role !== null &&
        typeof payload.role !== 'string'
      ) {
        return 'role';
      }
      if (
        payload.contentType !== undefined &&
        payload.contentType !== null &&
        typeof payload.contentType !== 'string'
      ) {
        return 'contentType';
      }
      return undefined;
    case 'tag.create':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (typeof payload.title !== 'string') return 'title';
      if (payload.aliases !== undefined && !isStringArray(payload.aliases)) {
        return 'aliases';
      }
      return undefined;
    case 'tag.rename':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (typeof payload.title !== 'string') return 'title';
      return undefined;
    case 'tag.aliases.set':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (!isStringArray(payload.aliases)) return 'aliases';
      return undefined;
    case 'tag.delete':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      return undefined;
    case 'slide.tag.add':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (payload.source !== 'manual' && payload.source !== 'auto') return 'source';
      if (payload.signal !== undefined && typeof payload.signal !== 'string') {
        return 'signal';
      }
      if (
        payload.score !== undefined &&
        (typeof payload.score !== 'number' || !Number.isFinite(payload.score))
      ) {
        return 'score';
      }
      if (!isStringListOrUndefined(payload.observedDismissalAddIds)) {
        return 'observedDismissalAddIds';
      }
      return undefined;
    case 'slide.tag.remove':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (!isStringArray(payload.observedAddIds)) return 'observedAddIds';
      return undefined;
    case 'slide.tag.dismiss':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (!isStringListOrUndefined(payload.observedLinkAddIds)) {
        return 'observedLinkAddIds';
      }
      if (!isStringListOrUndefined(payload.observedSuggestionAddIds)) {
        return 'observedSuggestionAddIds';
      }
      return undefined;
    case 'slide.tag.undismiss':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (!isStringArray(payload.observedDismissalAddIds)) {
        return 'observedDismissalAddIds';
      }
      return undefined;
    case 'slide.tag.suggestion.add':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isValidSuggestionInput(payload)) return 'suggestion';
      return undefined;
    case 'slide.tag.suggestion.remove':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (!isStringArray(payload.observedAddIds)) return 'observedAddIds';
      return undefined;
    case 'slide.tag.suggestion.accept':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.slideId)) return 'slideId';
      if (!isNonEmptyString(payload.tagId)) return 'tagId';
      if (typeof payload.signal !== 'string') return 'signal';
      if (typeof payload.score !== 'number' || !Number.isFinite(payload.score)) {
        return 'score';
      }
      if (!isStringListOrUndefined(payload.observedSuggestionAddIds)) {
        return 'observedSuggestionAddIds';
      }
      if (!isStringListOrUndefined(payload.observedDismissalAddIds)) {
        return 'observedDismissalAddIds';
      }
      return undefined;
    case 'duplicate.exclude.add':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.a)) return 'a';
      if (!isNonEmptyString(payload.b)) return 'b';
      return undefined;
    case 'duplicate.exclude.remove':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.a)) return 'a';
      if (!isNonEmptyString(payload.b)) return 'b';
      if (!isStringArray(payload.observedAddIds)) return 'observedAddIds';
      return undefined;
    case 'slides.merge':
      if (!isNonEmptyString(payload.libraryId)) return 'libraryId';
      if (!isNonEmptyString(payload.targetId)) return 'targetId';
      if (!isStringArray(payload.sourceIds)) return 'sourceIds';
      if (
        payload.versions !== undefined &&
        (!Array.isArray(payload.versions) ||
          !payload.versions.every(isValidVersionInput))
      ) {
        return 'versions';
      }
      if (
        payload.tagLinks !== undefined &&
        (!Array.isArray(payload.tagLinks) ||
          !payload.tagLinks.every(isValidLinkInput))
      ) {
        return 'tagLinks';
      }
      if (
        payload.tagSuggestions !== undefined &&
        (!Array.isArray(payload.tagSuggestions) ||
          !payload.tagSuggestions.every(isValidSuggestionInput))
      ) {
        return 'tagSuggestions';
      }
      if (!isStringListOrUndefined(payload.dismissedTagIds)) {
        return 'dismissedTagIds';
      }
      if (payload.overrides !== undefined && !isRecord(payload.overrides)) {
        return 'overrides';
      }
      if (
        payload.imageLabel !== undefined &&
        payload.imageLabel !== null &&
        typeof payload.imageLabel !== 'string'
      ) {
        return 'imageLabel';
      }
      return undefined;
  }
}

function validateOp(value: unknown): ParseResult<SyncOp> {
  if (!isRecord(value)) return invalid('op-not-object');
  if (value.format !== SYNC_OP_FORMAT) return invalid('op-format');
  if (value.version !== SYNC_FORMAT_VERSION) {
    return typeof value.version === 'number' && value.version !== SYNC_FORMAT_VERSION
      ? unsupported('op-version')
      : invalid('op-version');
  }
  if (!isNonEmptyString(value.id)) return invalid('op-id');
  if (!isPositiveInteger(value.seq)) return invalid('op-seq');
  if (!isValidHlc(value.hlc)) return invalid('op-hlc');
  if (!isNonEmptyString(value.kind)) return invalid('op-kind');
  if (!Object.prototype.hasOwnProperty.call(value, 'payload')) {
    return invalid('op-payload-missing');
  }
  if (isKnownSyncOpKind(value.kind)) {
    const reason = validateKnownPayload(value.kind, value.payload);
    if (reason !== undefined) return invalid(`op-payload-${reason}`);
  }
  return { ok: true, value: value as unknown as SyncOp };
}

/* --------------------------------------------------------------------------
 * Layer documents
 * ------------------------------------------------------------------------ */

export function serializeOp(op: SyncOp): string {
  return canonicalJson(op);
}

export function parseOp(input: string | Uint8Array): ParseResult<SyncOp> {
  const parsed = parseJsonObject(input);
  if (!parsed.ok) return parsed;
  return validateOp(parsed.value);
}

export function serializeLayer(layer: SyncLayer): string {
  return canonicalJson(layer);
}

export function validateLayer(value: unknown): ParseResult<SyncLayer> {
  if (!isRecord(value)) return invalid('layer-not-object');
  if (value.format !== SYNC_LAYER_FORMAT) {
    return typeof value.format === 'string' && value.format.startsWith('tessera-sync')
      ? unsupported('layer-format')
      : invalid('layer-format');
  }
  if (value.version !== SYNC_FORMAT_VERSION) {
    return typeof value.version === 'number'
      ? unsupported('layer-version')
      : invalid('layer-version');
  }
  if (!isNonEmptyString(value.workspaceId)) return invalid('workspace-id');
  if (!isNonEmptyString(value.deviceId)) return invalid('device-id');
  if (!isPositiveInteger(value.seq)) return invalid('layer-seq');
  if (!isValidHlc(value.hlc)) return invalid('layer-hlc');
  if (!Array.isArray(value.ops) || value.ops.length === 0) {
    return invalid('layer-ops');
  }
  const ops: SyncOp[] = [];
  for (const rawOp of value.ops) {
    const result = validateOp(rawOp);
    if (!result.ok) return result;
    ops.push(result.value);
  }
  return {
    ok: true,
    value: {
      format: SYNC_LAYER_FORMAT,
      version: SYNC_FORMAT_VERSION,
      workspaceId: value.workspaceId,
      deviceId: value.deviceId,
      seq: value.seq,
      hlc: value.hlc as unknown as Hlc,
      ops,
    },
  };
}

export function parseLayer(input: string | Uint8Array): ParseResult<SyncLayer> {
  const parsed = parseJsonObject(input);
  if (!parsed.ok) return parsed;
  return validateLayer(parsed.value);
}

export function parseLayerFile(
  fileName: string,
  input: string | Uint8Array,
): ParseResult<{ meta: LayerFileMeta; layer: SyncLayer }> {
  const meta = parseLayerFileName(fileName);
  if (!meta) return invalid('invalid-layer-filename');
  const parsed = parseLayer(input);
  if (!parsed.ok) return parsed;
  return { ok: true, value: { meta, layer: parsed.value } };
}

/* --------------------------------------------------------------------------
 * Snapshot documents and CRDT state validation
 * ------------------------------------------------------------------------ */

export interface SyncSnapshotDocument {
  format: typeof SYNC_SNAPSHOT_FORMAT;
  version: typeof SYNC_FORMAT_VERSION;
  workspaceId: string;
  snapshotId: string;
  deviceId: string;
  seq: number;
  hlc: Hlc;
  state: SyncState;
}

function isLwwValue(
  value: unknown,
  guard: (entry: unknown) => boolean,
): value is LwwValue<unknown> {
  if (!isRecord(value)) return false;
  if (!isValidHlc(value.hlc)) return false;
  if (typeof value.opId !== 'string') return false;
  if (!Object.prototype.hasOwnProperty.call(value, 'value')) return false;
  return guard(value.value);
}

function isNullableLwwValue(
  value: unknown,
  guard: (entry: unknown) => boolean,
): boolean {
  return value === null || isLwwValue(value, guard);
}

function isOrSetState(
  value: unknown,
  guard: (entry: unknown) => boolean,
): value is OrSetState<unknown> {
  if (!isRecord(value)) return false;
  if (!isRecord(value.adds) || !isRecord(value.removed)) return false;
  for (const add of Object.values(value.adds)) {
    if (!isRecord(add)) return false;
    if (!isValidHlc(add.hlc)) return false;
    if (!Object.prototype.hasOwnProperty.call(add, 'value')) return false;
    if (!guard(add.value)) return false;
  }
  for (const removed of Object.values(value.removed)) {
    if (removed !== true) return false;
  }
  return true;
}

function isVersionValue(value: unknown): boolean {
  return isValidVersionInput(value);
}

function isLinkValue(value: unknown): boolean {
  return isValidLinkInput(value);
}

function isSuggestionValue(value: unknown): boolean {
  return isValidSuggestionInput(value);
}

function isDismissalValue(value: unknown): boolean {
  return isRecord(value) && isNonEmptyString(value.tagId);
}

function isExclusionValue(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.a) &&
    isNonEmptyString(value.b)
  );
}

function isSplitOriginValue(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.sourceSlideId) &&
    typeof value.sourceVersionNumber === 'number' &&
    Number.isFinite(value.sourceVersionNumber) &&
    typeof value.splitAt === 'string'
  );
}

function isMovedOffValue(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.slideId) &&
    typeof value.movedAt === 'string'
  );
}

function isSplitMarkersValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.splitFrom !== null && !isSplitOriginValue(value.splitFrom)) return false;
  if (!isRecord(value.movedOffTo)) return false;
  return Object.values(value.movedOffTo).every(isMovedOffValue);
}

function isClassifierSettingsValue(value: unknown): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.boilerplateRoles) &&
    value.boilerplateRoles.every((entry) => typeof entry === 'string')
  );
}

function isAutoTagSettingsValue(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.sectionAutoTag === 'boolean' &&
    Array.isArray(value.ignoredSectionNames) &&
    value.ignoredSectionNames.every((entry) => typeof entry === 'string')
  );
}

function isTrashEntryValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (typeof value.deletedAt !== 'string') return false;
  if (value.kind === 'slide') {
    return (
      isRecord(value.slide) &&
      isNonEmptyString(value.slide.id) &&
      Array.isArray(value.slide.versions) &&
      typeof value.title === 'string'
    );
  }
  if (value.kind === 'version') {
    return (
      isNonEmptyString(value.sourceSlideId) &&
      isRecord(value.version) &&
      typeof value.version.title === 'string' &&
      Array.isArray(value.version.body)
    );
  }
  return false;
}

function isActivitySyncValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (!isNonEmptyString(value.at)) return false;
  if (!isNonEmptyString(value.kind)) return false;
  if (!isNonEmptyString(value.message)) return false;
  if (
    value.originDeviceId !== undefined &&
    (typeof value.originDeviceId !== 'string' || value.originDeviceId.trim() === '')
  ) {
    return false;
  }
  if (
    value.originDeviceLabel !== undefined &&
    (typeof value.originDeviceLabel !== 'string' || value.originDeviceLabel.trim() === '')
  ) {
    return false;
  }
  if (value.slideId !== undefined && typeof value.slideId !== 'string') return false;
  if (
    value.versionNumber !== undefined &&
    (typeof value.versionNumber !== 'number' || !Number.isFinite(value.versionNumber))
  ) {
    return false;
  }
  if (
    value.trashEntryId !== undefined &&
    typeof value.trashEntryId !== 'string'
  ) {
    return false;
  }
  if (value.groupId !== undefined && typeof value.groupId !== 'string') return false;
  if (value.permanent !== undefined && typeof value.permanent !== 'boolean') return false;
  return true;
}

function isTagState(
  value: unknown,
): value is Record<string, unknown> & { id: string } {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (!isNullableLwwValue(value.exists, (entry) => typeof entry === 'boolean')) {
    return false;
  }
  if (value.deletedAt !== null && !isValidHlc(value.deletedAt)) return false;
  if (value.createdHlc !== null && !isValidHlc(value.createdHlc)) return false;
  if (!isNullableLwwValue(value.title, (entry) => typeof entry === 'string')) {
    return false;
  }
  if (
    !isNullableLwwValue(
      value.aliases,
      (entry) => Array.isArray(entry) && entry.every((item) => typeof item === 'string'),
    )
  ) {
    return false;
  }
  return true;
}

function isSlideState(
  value: unknown,
): value is Record<string, unknown> & { id: string } {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (!isNullableLwwValue(value.exists, (entry) => typeof entry === 'boolean')) {
    return false;
  }
  if (typeof value.deleted !== 'boolean') return false;
  if (value.deletedAt !== null && !isValidHlc(value.deletedAt)) return false;
  if (value.createdHlc !== null && !isValidHlc(value.createdHlc)) return false;
  if (!isNonNegativeInteger(value.createOrder)) return false;
  if (typeof value.createOpId !== 'string') return false;
  if (!isNullableLwwValue(value.visual, (entry) => typeof entry === 'string')) {
    return false;
  }
  if (
    !isNullableLwwValue(
      value.imageLabel,
      (entry) => entry === null || typeof entry === 'string',
    )
  ) {
    return false;
  }
  if (
    !isNullableLwwValue(
      value.overrideRole,
      (entry) => entry === null || typeof entry === 'string',
    )
  ) {
    return false;
  }
  if (
    !isNullableLwwValue(
      value.overrideContentType,
      (entry) => entry === null || typeof entry === 'string',
    )
  ) {
    return false;
  }
  if (!isOrSetState(value.versions, isVersionValue)) return false;
  if (!isOrSetState(value.tagLinks, isLinkValue)) return false;
  if (!isOrSetState(value.suggestions, isSuggestionValue)) return false;
  if (!isOrSetState(value.dismissals, isDismissalValue)) return false;
  if (
    value.currentVersionKey !== undefined &&
    !isNullableLwwValue(
      value.currentVersionKey,
      (entry) => entry === null || typeof entry === 'string',
    )
  ) {
    return false;
  }
  if (
    value.splitMarkers !== undefined &&
    !isNullableLwwValue(value.splitMarkers, isSplitMarkersValue)
  ) {
    return false;
  }
  return true;
}

function isLibraryState(
  value: unknown,
): value is Record<string, unknown> & { id: string } {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.id)) return false;
  if (!isNullableLwwValue(value.exists, (entry) => typeof entry === 'boolean')) {
    return false;
  }
  if (typeof value.deleted !== 'boolean') return false;
  if (value.deletedAt !== null && !isValidHlc(value.deletedAt)) return false;
  if (value.createdHlc !== null && !isValidHlc(value.createdHlc)) return false;
  if (value.maxHlc !== null && !isValidHlc(value.maxHlc)) return false;
  if (!isNullableLwwValue(value.name, (entry) => typeof entry === 'string')) {
    return false;
  }
  if (!isRecord(value.tags)) return false;
  for (const [tagId, tag] of Object.entries(value.tags)) {
    if (!isTagState(tag) || tag.id !== tagId) return false;
  }
  if (!isRecord(value.slides)) return false;
  for (const [slideId, slide] of Object.entries(value.slides)) {
    if (!isSlideState(slide) || slide.id !== slideId) return false;
  }
  if (!isOrSetState(value.exclusions, isExclusionValue)) return false;
  if (value.activity !== undefined) {
    if (!isRecord(value.activity)) return false;
    for (const [entryId, register] of Object.entries(value.activity)) {
      if (
        !isLwwValue(
          register,
          (entry) =>
            entry === null ||
            (isActivitySyncValue(entry) && (entry as { id: string }).id === entryId),
        )
      ) {
        return false;
      }
    }
  }
  if (value.trash !== undefined) {
    if (!isRecord(value.trash)) return false;
    for (const [entryId, register] of Object.entries(value.trash)) {
      if (
        !isLwwValue(
          register,
          (entry) =>
            entry === null ||
            (isTrashEntryValue(entry) && (entry as { id: string }).id === entryId),
        )
      ) {
        return false;
      }
    }
  }
  if (
    value.historyCursor !== undefined &&
    !isNullableLwwValue(
      value.historyCursor,
      (entry) =>
        entry === null ||
        (typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 0),
    )
  ) {
    return false;
  }
  return true;
}

export function validateSyncState(value: unknown): ParseResult<SyncState> {
  if (!isRecord(value)) return invalid('state-not-object');
  if (value.format !== SYNC_STATE_FORMAT) return invalid('state-format');
  if (value.version !== SYNC_FORMAT_VERSION) {
    return typeof value.version === 'number'
      ? unsupported('state-version')
      : invalid('state-version');
  }
  if (!isRecord(value.libraries)) return invalid('state-libraries');
  for (const [libraryId, library] of Object.entries(value.libraries)) {
    if (!isLibraryState(library) || library.id !== libraryId) {
      return invalid('state-library-shape');
    }
  }
  if (value.settings !== undefined) {
    if (!isRecord(value.settings)) return invalid('state-settings-shape');
    if (
      value.settings.classifier !== undefined &&
      !isNullableLwwValue(value.settings.classifier, isClassifierSettingsValue)
    ) {
      return invalid('state-settings-classifier');
    }
    if (
      value.settings.autoTag !== undefined &&
      !isNullableLwwValue(value.settings.autoTag, isAutoTagSettingsValue)
    ) {
      return invalid('state-settings-autotag');
    }
  }
  return { ok: true, value: value as unknown as SyncState };
}

export function buildSnapshotDocument(input: {
  workspaceId: string;
  deviceId: string;
  seq: number;
  hlc: Hlc;
  state: SyncState;
  snapshotId?: string | undefined;
}): SyncSnapshotDocument {
  return {
    format: SYNC_SNAPSHOT_FORMAT,
    version: SYNC_FORMAT_VERSION,
    workspaceId: input.workspaceId,
    snapshotId: input.snapshotId ?? makeOpId(input.deviceId, input.seq),
    deviceId: input.deviceId,
    seq: input.seq,
    hlc: input.hlc,
    state: input.state,
  };
}

export function serializeSnapshot(document: SyncSnapshotDocument): string {
  return canonicalJson(document);
}

export function validateSnapshot(
  value: unknown,
): ParseResult<SyncSnapshotDocument> {
  if (!isRecord(value)) return invalid('snapshot-not-object');
  if (value.format !== SYNC_SNAPSHOT_FORMAT) {
    return typeof value.format === 'string' && value.format.startsWith('tessera-sync')
      ? unsupported('snapshot-format')
      : invalid('snapshot-format');
  }
  if (value.version !== SYNC_FORMAT_VERSION) {
    return typeof value.version === 'number'
      ? unsupported('snapshot-version')
      : invalid('snapshot-version');
  }
  if (!isNonEmptyString(value.workspaceId)) return invalid('workspace-id');
  if (!isNonEmptyString(value.snapshotId)) return invalid('snapshot-id');
  if (!isNonEmptyString(value.deviceId)) return invalid('device-id');
  if (!isPositiveInteger(value.seq)) return invalid('snapshot-seq');
  if (!isValidHlc(value.hlc)) return invalid('snapshot-hlc');
  const state = validateSyncState(value.state);
  if (!state.ok) return state;
  return {
    ok: true,
    value: {
      format: SYNC_SNAPSHOT_FORMAT,
      version: SYNC_FORMAT_VERSION,
      workspaceId: value.workspaceId,
      snapshotId: value.snapshotId,
      deviceId: value.deviceId,
      seq: value.seq,
      hlc: value.hlc as unknown as Hlc,
      state: state.value,
    },
  };
}

export function parseSnapshot(
  input: string | Uint8Array,
): ParseResult<SyncSnapshotDocument> {
  const parsed = parseJsonObject(input);
  if (!parsed.ok) return parsed;
  return validateSnapshot(parsed.value);
}

export function parseSnapshotFile(
  fileName: string,
  input: string | Uint8Array,
): ParseResult<{ meta: LayerFileMeta; snapshot: SyncSnapshotDocument }> {
  const meta = parseLayerFileName(fileName);
  if (!meta) return invalid('invalid-snapshot-filename');
  const parsed = parseSnapshot(input);
  if (!parsed.ok) return parsed;
  return { ok: true, value: { meta, snapshot: parsed.value } };
}

export function createSnapshotFile(input: {
  emitter: SyncEmitter;
  state: SyncState;
}): { fileName: string; path: string; document: SyncSnapshotDocument; bytes: string } {
  const stamp = input.emitter.nextStamp();
  const document = buildSnapshotDocument({
    workspaceId: input.emitter.workspaceId,
    deviceId: input.emitter.deviceId,
    seq: stamp.seq,
    hlc: stamp.hlc,
    state: input.state,
  });
  const fileName = makeLayerFileName({
    hlc: stamp.hlc,
    deviceId: input.emitter.deviceId,
    seq: stamp.seq,
  });
  return {
    fileName,
    path: snapshotPath(input.emitter.workspaceId, fileName),
    document,
    bytes: serializeSnapshot(document),
  };
}

/* --------------------------------------------------------------------------
 * Manifest
 * ------------------------------------------------------------------------ */

export interface SyncManifest {
  format: typeof SYNC_MANIFEST_FORMAT;
  version: typeof SYNC_FORMAT_VERSION;
  workspaceId: string;
  createdAt: string;
  app?: string | undefined;
}

export function buildManifest(input: {
  workspaceId: string;
  createdAt: string;
  app?: string | undefined;
}): SyncManifest {
  return {
    format: SYNC_MANIFEST_FORMAT,
    version: SYNC_FORMAT_VERSION,
    workspaceId: input.workspaceId,
    createdAt: input.createdAt,
    ...(input.app !== undefined ? { app: input.app } : {}),
  };
}

export function serializeManifest(manifest: SyncManifest): string {
  return canonicalJson(manifest);
}

export function parseManifest(input: string | Uint8Array): ParseResult<SyncManifest> {
  const parsed = parseJsonObject(input);
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  if (value.format !== SYNC_MANIFEST_FORMAT) {
    return typeof value.format === 'string' && value.format.startsWith('tessera-sync')
      ? unsupported('manifest-format')
      : invalid('manifest-format');
  }
  if (value.version !== SYNC_FORMAT_VERSION) {
    return typeof value.version === 'number'
      ? unsupported('manifest-version')
      : invalid('manifest-version');
  }
  if (!isNonEmptyString(value.workspaceId)) return invalid('workspace-id');
  if (typeof value.createdAt !== 'string') return invalid('created-at');
  if (value.app !== undefined && typeof value.app !== 'string') return invalid('app');
  return {
    ok: true,
    value: {
      format: SYNC_MANIFEST_FORMAT,
      version: SYNC_FORMAT_VERSION,
      workspaceId: value.workspaceId,
      createdAt: value.createdAt,
      ...(value.app !== undefined ? { app: value.app } : {}),
    },
  };
}


