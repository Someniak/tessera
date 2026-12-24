import type { LibraryCollection } from '../libraries.ts';
import type { SyncDirectory } from './directory.ts';
import { canonicalJson, cloneJson } from './canonical.ts';
import { classifySyncFileName, parseLayerFile, parseLayerFileName, parseSnapshotFile, opsDirPath, snapshotsDirPath, type ParseFailureKind, type SyncSnapshotDocument } from './format.ts';
import { compareHlc } from './hlc.ts';
import { applyOpInPlace } from './apply.ts';
import type { SyncLayer, SyncOp } from './ops.ts';
import { hashCollection, projectCollection } from './project.ts';
import {
  emptySyncState,
  hashSyncState,
  joinSyncState,
  type SyncState,
} from './state.ts';

export interface IgnoredFileDiagnostic {
  path: string;
  name: string;
  reason: string;
}

export interface RejectedFileDiagnostic {
  path: string;
  name: string;
  kind: ParseFailureKind;
  reason: string;
}

export interface FoldDiagnostics {
  filesScanned: number;
  snapshotsApplied: number;
  layersApplied: number;
  duplicateOps: number;
  conflictingOpIds: string[];
  unknownOpKinds: string[];
  ignoredFiles: IgnoredFileDiagnostic[];
  rejectedFiles: RejectedFileDiagnostic[];
  listErrors: { path: string; message: string }[];
}

export interface FoldOptions {
  /** Local active library choice; preserved if it still exists. */
  activeId?: string | undefined;
  /**
   * Base CRDT state to fold new layers onto (incremental sessions). Repeated
   * application of the same layers is idempotent and joins deterministically.
   */
  initialState?: SyncState | undefined;
}

export interface FoldResult {
  state: SyncState;
  collection: LibraryCollection;
  /** SHA-256 of canonical CRDT state (independent of delivery order). */
  hash: string;
  /** SHA-256 of canonical projected collection. */
  collectionHash: string;
  diagnostics: FoldDiagnostics;
}

function emptyDiagnostics(): FoldDiagnostics {
  return {
    filesScanned: 0,
    snapshotsApplied: 0,
    layersApplied: 0,
    duplicateOps: 0,
    conflictingOpIds: [],
    unknownOpKinds: [],
    ignoredFiles: [],
    rejectedFiles: [],
    listErrors: [],
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortSnapshots(
  snapshots: readonly SyncSnapshotDocument[],
): SyncSnapshotDocument[] {
  return [...snapshots].sort(
    (a, b) =>
      compareHlc(a.hlc, b.hlc) ||
      compareText(a.snapshotId, b.snapshotId) ||
      compareText(a.workspaceId, b.workspaceId),
  );
}

function collectUniqueOps(
  layers: readonly SyncLayer[],
  diagnostics: FoldDiagnostics,
): SyncOp[] {
  const unique = new Map<string, { op: SyncOp; canonical: string }>();
  for (const layer of layers) {
    for (const op of layer.ops) {
      const canonical = canonicalJson(op);
      const existing = unique.get(op.id);
      if (!existing) {
        unique.set(op.id, { op, canonical });
        continue;
      }
      diagnostics.duplicateOps += 1;
      if (existing.canonical !== canonical) {
        if (!diagnostics.conflictingOpIds.includes(op.id)) {
          diagnostics.conflictingOpIds.push(op.id);
        }
        // Deterministic tiebreak for conflicting duplicate ids: keep the
        // lexicographically smaller canonical op, independent of file order.
        if (canonical < existing.canonical) {
          unique.set(op.id, { op, canonical });
        }
      }
    }
  }
  return [...unique.values()]
    .map((entry) => entry.op)
    .sort(
      (a, b) =>
        compareHlc(a.hlc, b.hlc) ||
        compareText(a.id, b.id) ||
        compareText(canonicalJson(a.payload), canonicalJson(b.payload)),
    );
}

function applyCollectedOps(
  state: SyncState,
  ops: readonly SyncOp[],
  diagnostics: FoldDiagnostics,
): void {
  for (const op of ops) {
    const applied = applyOpInPlace(state, op);
    if (!applied && !diagnostics.unknownOpKinds.includes(op.kind)) {
      diagnostics.unknownOpKinds.push(op.kind);
    }
  }
  diagnostics.unknownOpKinds.sort(compareText);
  diagnostics.conflictingOpIds.sort(compareText);
}

function finishFold(
  state: SyncState,
  diagnostics: FoldDiagnostics,
  options: FoldOptions,
): FoldResult {
  const collection = projectCollection(state, { activeId: options.activeId });
  return {
    state,
    collection,
    hash: hashSyncState(state),
    collectionHash: hashCollection(collection),
    diagnostics,
  };
}

export function foldLayerDocuments(
  layers: readonly SyncLayer[],
  snapshots: readonly SyncSnapshotDocument[] = [],
  options: FoldOptions = {},
): FoldResult {
  const diagnostics = emptyDiagnostics();
  diagnostics.layersApplied = layers.length;
  diagnostics.snapshotsApplied = snapshots.length;
  diagnostics.filesScanned = layers.length + snapshots.length;

  let state = options.initialState ? cloneJson(options.initialState) : emptySyncState();
  for (const snapshot of sortSnapshots(snapshots)) {
    state = joinSyncState(state, cloneJson(snapshot.state));
  }
  const ops = collectUniqueOps(layers, diagnostics);
  applyCollectedOps(state, ops, diagnostics);
  return finishFold(state, diagnostics, options);
}

/** Fold a bare list of ops (useful for incremental client simulations). */
export function foldOps(
  ops: readonly SyncOp[],
  options: FoldOptions & { initial?: SyncState | undefined } = {},
): FoldResult {
  const diagnostics = emptyDiagnostics();
  diagnostics.layersApplied = 1;
  diagnostics.filesScanned = 1;
  const inlineLayer: SyncLayer = {
    format: 'tessera-sync-layer',
    version: 1,
    workspaceId: 'inline',
    deviceId: 'inline',
    seq: 1,
    hlc: { wall: 0, counter: 0, deviceId: 'inline' },
    ops: [...ops],
  };
  const unique = collectUniqueOps([inlineLayer], diagnostics);
  const state = options.initial ? cloneJson(options.initial) : emptySyncState();
  applyCollectedOps(state, unique, diagnostics);
  return finishFold(state, diagnostics, options);
}

async function safeList(
  directory: SyncDirectory,
  dirPath: string,
  diagnostics: FoldDiagnostics,
): Promise<readonly string[]> {
  try {
    const entries = await directory.list(dirPath);
    return [...entries];
  } catch (cause) {
    diagnostics.listErrors.push({
      path: dirPath,
      message: cause instanceof Error ? cause.message : 'list failed',
    });
    return [];
  }
}

/**
 * Scans a workspace folder and folds snapshots + ops into deterministic state.
 * Non-matching/junk names and invalid/future-version files are ignored and
 * reported; they are never modified or deleted. A file that vanishes mid-scan
 * or cannot be read is skipped so the next scan can converge.
 */
export async function foldSyncDirectory(
  directory: SyncDirectory,
  workspaceId: string,
  options: FoldOptions = {},
): Promise<FoldResult> {
  const diagnostics = emptyDiagnostics();
  const layers: SyncLayer[] = [];
  const snapshots: SyncSnapshotDocument[] = [];

  const scanDir = async (
    dirPath: string,
    kind: 'layer' | 'snapshot',
  ): Promise<void> => {
    const names = await safeList(directory, dirPath, diagnostics);
    const sorted = [...names].sort(compareText);
    for (const name of sorted) {
      const filePath = `${dirPath}/${name}`;
      const fileKind = classifySyncFileName(name);
      if (!parseLayerFileName(name)) {
        diagnostics.ignoredFiles.push({
          path: filePath,
          name,
          reason: fileKind === 'junk' ? 'junk-name' : 'unrecognized-name',
        });
        continue;
      }
      diagnostics.filesScanned += 1;
      let bytes: Uint8Array | null;
      try {
        bytes = await directory.read(filePath);
      } catch (cause) {
        diagnostics.ignoredFiles.push({
          path: filePath,
          name,
          reason: `read-error:${cause instanceof Error ? cause.message : 'unknown'}`,
        });
        continue;
      }
      if (bytes === null) {
        diagnostics.ignoredFiles.push({
          path: filePath,
          name,
          reason: 'vanished-mid-scan',
        });
        continue;
      }
      if (kind === 'snapshot') {
        const parsed = parseSnapshotFile(name, bytes);
        if (!parsed.ok) {
          diagnostics.rejectedFiles.push({
            path: filePath,
            name,
            kind: parsed.kind,
            reason: parsed.reason,
          });
          continue;
        }
        snapshots.push(parsed.value.snapshot);
      } else {
        const parsed = parseLayerFile(name, bytes);
        if (!parsed.ok) {
          diagnostics.rejectedFiles.push({
            path: filePath,
            name,
            kind: parsed.kind,
            reason: parsed.reason,
          });
          continue;
        }
        layers.push(parsed.value.layer);
      }
    }
  };

  await scanDir(snapshotsDirPath(workspaceId), 'snapshot');
  await scanDir(opsDirPath(workspaceId), 'layer');

  diagnostics.snapshotsApplied = snapshots.length;
  diagnostics.layersApplied = layers.length;
  let state = options.initialState ? cloneJson(options.initialState) : emptySyncState();
  for (const snapshot of sortSnapshots(snapshots)) {
    state = joinSyncState(state, cloneJson(snapshot.state));
  }
  const ops = collectUniqueOps(layers, diagnostics);
  applyCollectedOps(state, ops, diagnostics);
  return finishFold(state, diagnostics, options);
}
