import type { LibraryCollection } from '../libraries.ts';
import { ensureDeckWithId, getAllDecks, getDeck, type StoredDeck } from '../decks.ts';
import type { SyncDirectory } from './directory.ts';
import {
  parseLayerFile,
  parseLayerFileName,
  parseSnapshotFile,
  opsDirPath,
  snapshotsDirPath,
  type SyncSnapshotDocument,
} from './format.ts';
import {
  foldLayerDocuments,
  type FoldDiagnostics,
} from './fold.ts';
import { SyncEmitter, type SyncLayer, type SyncOpInput } from './ops.ts';
import { projectCollection } from './project.ts';
import { hashSyncState, emptySyncState, type SyncState } from './state.ts';
import { writeLayer } from './writer.ts';
import { writeBlobTo, sha256Bytes } from './blobs.ts';
import {
  adoptProjectionIntoLocal,
  collectSourceBlobRefs,
  diffCollectionToOps,
  isPristineEmptyCollection,
  mergeProjectedIntoLocal,
  type DeckHashMap,
  type SyncMergeHint,
} from './collection-sync.ts';
import type { SyncLocalStore } from './store.ts';

export interface SyncDeckBridge {
  deckHashes(): DeckHashMap;
  blobBytes(hash: string): Uint8Array | undefined;
  hasBlobDeck(hash: string): boolean;
  ensureBlobDeck(
    hash: string,
    bytes: Uint8Array,
    name: string,
  ): { deck: StoredDeck; created: boolean };
}

const hashCache = new WeakMap<StoredDeck, string>();

function hashDeck(deck: StoredDeck): string {
  let hash = hashCache.get(deck);
  if (!hash) {
    hash = sha256Bytes(new Uint8Array(deck.bytes));
    hashCache.set(deck, hash);
  }
  return hash;
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

export function createDeckStoreBridge(): SyncDeckBridge {
  return {
    deckHashes() {
      const map = new Map<string, string>();
      for (const deck of getAllDecks()) map.set(deck.id, hashDeck(deck));
      return map;
    },
    blobBytes(hash) {
      for (const deck of getAllDecks()) {
        if (hashDeck(deck) === hash) return new Uint8Array(deck.bytes);
      }
      return undefined;
    },
    hasBlobDeck(hash) {
      return getDeck(`blob-${hash}`) !== undefined;
    },
    ensureBlobDeck(hash, bytes, name) {
      return ensureDeckWithId(
        `blob-${hash}`,
        name,
        arrayBufferOf(bytes),
        new Date().toISOString(),
      );
    },
  };
}

export interface SyncClientOptions {
  directory: SyncDirectory;
  workspaceId: string;
  deviceId: string;
  store: SyncLocalStore;
  now?: (() => number) | undefined;
  decks?: SyncDeckBridge | undefined;
  onDeckEnsured?: ((deck: StoredDeck) => void) | undefined;
}

export interface SyncScanDiagnostics {
  listedOps: number;
  listedSnapshots: number;
  readNew: number;
  listErrors: string[];
  readErrors: string[];
  rejectedFiles: { name: string; kind: string; reason: string }[];
  ignoredFiles: number;
  foldDiagnostics?: FoldDiagnostics | undefined;
}

export interface SyncEmitResult {
  emitted: boolean;
  ops: number;
  blobsCreated: number;
  fileName?: string | undefined;
  path?: string | undefined;
}

export interface SyncPollResult {
  changed: boolean;
  blobsFetched: number;
  collection?: LibraryCollection | undefined;
  diagnostics: SyncScanDiagnostics;
  stateHash: string;
}

export interface SyncInitializeResult {
  collection: LibraryCollection;
  adoptedRemote: boolean;
  diagnostics: SyncScanDiagnostics;
  stateHash: string;
}

function emptyScanDiagnostics(): SyncScanDiagnostics {
  return {
    listedOps: 0,
    listedSnapshots: 0,
    readNew: 0,
    listErrors: [],
    readErrors: [],
    rejectedFiles: [],
    ignoredFiles: 0,
  };
}

function collectBlobHashes(inputs: readonly SyncOpInput[]): string[] {
  const hashes = new Set<string>();
  for (const input of inputs) {
    if (input.kind === 'slides.import') {
      for (const slide of input.payload.slides) {
        if (slide.version.sourceBlobHash) hashes.add(slide.version.sourceBlobHash);
      }
    } else if (input.kind === 'slide.version.append') {
      if (input.payload.version.sourceBlobHash) {
        hashes.add(input.payload.version.sourceBlobHash);
      }
    } else if (input.kind === 'slides.merge') {
      for (const version of input.payload.versions ?? []) {
        if (version.sourceBlobHash) hashes.add(version.sourceBlobHash);
      }
    }
  }
  return [...hashes].sort();
}

/**
 * One profile's sync session over a directory. It reads/writes the layered
 * append-only protocol through SyncDirectory, tracks parsed layers with a
 * local seen index/cached CRDT state, emits diffs for local collection edits,
 * folds unseen remote layers and merges projection back into app collections
 * while preserving local-only fields (trash, changelog, snapshots, etc.).
 */
export class SyncClient {
  readonly directory: SyncDirectory;
  readonly workspaceId: string;
  readonly deviceId: string;
  readonly store: SyncLocalStore;
  readonly emitter: SyncEmitter;
  readonly decks: SyncDeckBridge;
  private readonly onDeckEnsured: ((deck: StoredDeck) => void) | undefined;
  private state: SyncState;
  private seenOps: Set<string>;
  private seenSnapshots: Set<string>;
  private hasCachedState: boolean;
  private missingBlobs = new Set<string>();
  private diagnostics: SyncScanDiagnostics = emptyScanDiagnostics();

  private constructor(
    options: SyncClientOptions,
    state: SyncState,
    hasCachedState: boolean,
    seenOps: Set<string>,
    seenSnapshots: Set<string>,
  ) {
    this.directory = options.directory;
    this.workspaceId = options.workspaceId;
    this.deviceId = options.deviceId;
    this.store = options.store;
    this.decks = options.decks ?? createDeckStoreBridge();
    this.onDeckEnsured = options.onDeckEnsured;
    this.state = state;
    this.hasCachedState = hasCachedState;
    this.seenOps = seenOps;
    this.seenSnapshots = seenSnapshots;
    this.emitter = new SyncEmitter({
      deviceId: options.deviceId,
      workspaceId: options.workspaceId,
      ...(options.now ? { now: options.now } : {}),
    });
  }

  static async open(options: SyncClientOptions): Promise<SyncClient> {
    const meta = await options.store.loadMeta(options.workspaceId);
    const cached = await options.store.loadState(options.workspaceId);
    const hasCachedState = cached !== null;
    const state = cached ?? emptySyncState();
    const seenOps = new Set<string>(hasCachedState ? meta?.seenOps ?? [] : []);
    const seenSnapshots = new Set<string>(
      hasCachedState ? meta?.seenSnapshots ?? [] : [],
    );
    const client = new SyncClient(
      options,
      state,
      hasCachedState,
      seenOps,
      seenSnapshots,
    );
    // Reconstruct the emitter with persisted seq/HLC. Assigning through a
    // fresh emitter keeps the readonly fields while preserving monotonicity.
    if (meta) {
      (client as unknown as { emitter: SyncEmitter }).emitter = new SyncEmitter({
        deviceId: options.deviceId,
        workspaceId: options.workspaceId,
        ...(options.now ? { now: options.now } : {}),
        startSeq: meta.lastSeq,
        ...(meta.lastHlc ? { initialHlc: meta.lastHlc } : {}),
      });
    }
    return client;
  }

  getState(): SyncState {
    return this.state;
  }

  getStateHash(): string {
    return hashSyncState(this.state);
  }

  getDiagnostics(): SyncScanDiagnostics {
    return this.diagnostics;
  }

  getMissingBlobs(): readonly string[] {
    return [...this.missingBlobs].sort();
  }

  private async saveMetaNow(): Promise<void> {
    await this.store.saveMeta({
      workspaceId: this.workspaceId,
      lastSeq: this.emitter.lastSeq,
      lastHlc: this.emitter.clock.peek() ?? null,
      seenOps: [...this.seenOps].sort(),
      seenSnapshots: [...this.seenSnapshots].sort(),
    });
  }

  private async saveAll(): Promise<void> {
    await this.store.saveState(this.workspaceId, this.state);
    await this.saveMetaNow();
  }

  async initialize(localCollection: LibraryCollection): Promise<SyncInitializeResult> {
    let adoptedRemote = false;
    if (!this.hasCachedState) {
      const scan = await this.scanAndFold({ full: true });
      const remoteProjected = projectCollection(this.state, {
        activeId: localCollection.activeId,
      });
      if (
        remoteProjected.libraries.length > 0 &&
        isPristineEmptyCollection(localCollection)
      ) {
        adoptedRemote = true;
        await this.hydrateBlobs();
        const collection = adoptProjectionIntoLocal(remoteProjected, localCollection);
        await this.saveAll();
        return {
          collection,
          adoptedRemote,
          diagnostics: scan.diagnostics,
          stateHash: this.getStateHash(),
        };
      }
      const target = mergeProjectedIntoLocal(
        remoteProjected,
        localCollection,
        this.state,
      );
      await this.emitCollection(target, { allowDeletes: false });
      await this.hydrateBlobs();
      const projected = projectCollection(this.state, {
        activeId: localCollection.activeId,
      });
      const collection = mergeProjectedIntoLocal(
        projected,
        localCollection,
        this.state,
      );
      await this.saveAll();
      this.hasCachedState = true;
      return {
        collection,
        adoptedRemote,
        diagnostics: scan.diagnostics,
        stateHash: this.getStateHash(),
      };
    }

    // Cached session: flush offline local edits first, then pull unseen remote
    // layers and merge.
    await this.syncLocal(localCollection);
    const poll = await this.poll(localCollection, { forceCollection: true });
    this.hasCachedState = true;
    return {
      collection: poll.collection ?? localCollection,
      adoptedRemote,
      diagnostics: poll.diagnostics,
      stateHash: poll.stateHash,
    };
  }

  async syncLocal(
    collection: LibraryCollection,
    options: { hint?: SyncMergeHint | undefined } = {},
  ): Promise<SyncEmitResult> {
    return this.emitCollection(collection, {
      allowDeletes: true,
      ...(options.hint ? { hint: options.hint } : {}),
    });
  }

  async emitCollection(
    collection: LibraryCollection,
    options: {
      allowDeletes?: boolean | undefined;
      hint?: SyncMergeHint | undefined;
      collectionForFoldActiveId?: string | undefined;
    } = {},
  ): Promise<SyncEmitResult> {
    const deckHashes = this.decks.deckHashes();
    const inputs = diffCollectionToOps(this.state, collection, {
      deckHashes,
      allowDeletes: options.allowDeletes,
      hint: options.hint,
    });
    if (inputs.length === 0) {
      return { emitted: false, ops: 0, blobsCreated: 0 };
    }
    const layer = this.emitter.nextLayer(inputs);
    // Persist the consumed sequence and HLC before any file becomes visible.
    await this.saveMetaNow();
    let blobsCreated = 0;
    for (const hash of collectBlobHashes(inputs)) {
      const bytes = this.decks.blobBytes(hash);
      if (!bytes) continue;
      const ensured = this.decks.ensureBlobDeck(
        hash,
        bytes,
        `${hash.slice(0, 8)}.pptx`,
      );
      if (ensured.created) this.onDeckEnsured?.(ensured.deck);
      const written = await writeBlobTo(this.directory, this.workspaceId, bytes);
      if (!written.deduped) blobsCreated += 1;
    }
    const written = await writeLayer(this.directory, layer);
    this.seenOps.add(written.fileName);
    const folded = foldLayerDocuments([layer], [], {
      initialState: this.state,
      activeId: collection.activeId,
    });
    this.state = folded.state;
    await this.saveAll();
    this.hasCachedState = true;
    return {
      emitted: true,
      ops: inputs.length,
      blobsCreated,
      fileName: written.fileName,
      path: written.path,
    };
  }

  private async scanAndFold(options: {
    full: boolean;
    activeId?: string | undefined;
  }): Promise<{ changed: boolean; diagnostics: SyncScanDiagnostics }> {
    const diagnostics = emptyScanDiagnostics();
    this.diagnostics = diagnostics;
    const newLayers: SyncLayer[] = [];
    const newSnapshots: SyncSnapshotDocument[] = [];

    const scanDir = async (dirPath: string, kind: 'layer' | 'snapshot'): Promise<void> => {
      let names: readonly string[];
      try {
        names = [...(await this.directory.list(dirPath))].sort();
      } catch (error) {
        diagnostics.listErrors.push(
          `${dirPath}: ${error instanceof Error ? error.message : 'list failed'}`,
        );
        return;
      }
      if (kind === 'layer') diagnostics.listedOps = names.length;
      else diagnostics.listedSnapshots = names.length;
      for (const name of names) {
        if (!parseLayerFileName(name)) {
          diagnostics.ignoredFiles += 1;
          continue;
        }
        const seen = kind === 'layer' ? this.seenOps : this.seenSnapshots;
        if (!options.full && seen.has(name)) continue;
        const filePath = `${dirPath}/${name}`;
        let bytes: Uint8Array | null;
        try {
          bytes = await this.directory.read(filePath);
        } catch (error) {
          diagnostics.readErrors.push(
            `${name}: ${error instanceof Error ? error.message : 'read failed'}`,
          );
          continue;
        }
        if (bytes === null) {
          diagnostics.readErrors.push(`${name}: vanished-mid-scan`);
          continue;
        }
        diagnostics.readNew += 1;
        if (kind === 'snapshot') {
          const parsed = parseSnapshotFile(name, bytes);
          if (!parsed.ok) {
            diagnostics.rejectedFiles.push({
              name,
              kind: parsed.kind,
              reason: parsed.reason,
            });
            continue;
          }
          newSnapshots.push(parsed.value.snapshot);
          this.seenSnapshots.add(name);
        } else {
          const parsed = parseLayerFile(name, bytes);
          if (!parsed.ok) {
            diagnostics.rejectedFiles.push({
              name,
              kind: parsed.kind,
              reason: parsed.reason,
            });
            continue;
          }
          newLayers.push(parsed.value.layer);
          this.seenOps.add(name);
        }
      }
    };

    await scanDir(snapshotsDirPath(this.workspaceId), 'snapshot');
    await scanDir(opsDirPath(this.workspaceId), 'layer');

    if (newLayers.length === 0 && newSnapshots.length === 0) {
      if (diagnostics.readNew > 0) await this.saveMetaNow();
      return { changed: false, diagnostics };
    }

    let observed = false;
    for (const layer of newLayers) {
      this.emitter.observe(layer.hlc);
      for (const op of layer.ops) this.emitter.observe(op.hlc);
      observed = true;
    }
    for (const snapshot of newSnapshots) {
      this.emitter.observe(snapshot.hlc);
      observed = true;
    }
    const beforeHash = hashSyncState(this.state);
    const folded = foldLayerDocuments(newLayers, newSnapshots, {
      initialState: this.state,
      ...(options.activeId ? { activeId: options.activeId } : {}),
    });
    diagnostics.foldDiagnostics = folded.diagnostics;
    this.state = folded.state;
    this.diagnostics = diagnostics;
    const changed = folded.hash !== beforeHash;
    if (observed) await this.saveMetaNow();
    await this.store.saveState(this.workspaceId, this.state);
    await this.saveMetaNow();
    return { changed, diagnostics };
  }

  private async hydrateBlobs(): Promise<number> {
    let ensuredCount = 0;
    const projected = projectCollection(this.state);
    const refs = collectSourceBlobRefs(projected);
    const stillMissing = new Set<string>();
    for (const ref of refs) {
      if (this.decks.hasBlobDeck(ref.hash)) {
        this.missingBlobs.delete(ref.hash);
        continue;
      }
      let bytes: Uint8Array | null | undefined = this.decks.blobBytes(ref.hash);
      if (!bytes) {
        try {
          bytes = await this.directory.readBlob(this.workspaceId, ref.hash);
        } catch {
          bytes = null;
        }
      }
      if (!bytes) {
        stillMissing.add(ref.hash);
        continue;
      }
      const ensured = this.decks.ensureBlobDeck(ref.hash, bytes, ref.name);
      if (ensured.created) {
        ensuredCount += 1;
        this.onDeckEnsured?.(ensured.deck);
      }
      this.missingBlobs.delete(ref.hash);
    }
    // Keep any hashes that could not be resolved for a retry next poll.
    for (const hash of stillMissing) this.missingBlobs.add(hash);
    return ensuredCount;
  }

  async poll(
    localCollection: LibraryCollection,
    options: { forceCollection?: boolean | undefined } = {},
  ): Promise<SyncPollResult> {
    const scan = await this.scanAndFold({
      full: false,
      activeId: localCollection.activeId,
    });
    const blobsFetched = await this.hydrateBlobs();
    const shouldMerge =
      scan.changed ||
      blobsFetched > 0 ||
      options.forceCollection === true;
    if (!shouldMerge) {
      return {
        changed: false,
        blobsFetched,
        diagnostics: scan.diagnostics,
        stateHash: this.getStateHash(),
      };
    }
    const projected = projectCollection(this.state, {
      activeId: localCollection.activeId,
    });
    const collection = mergeProjectedIntoLocal(
      projected,
      localCollection,
      this.state,
    );
    return {
      changed: scan.changed || blobsFetched > 0,
      blobsFetched,
      collection,
      diagnostics: scan.diagnostics,
      stateHash: this.getStateHash(),
    };
  }
}

export async function openSyncClient(
  options: SyncClientOptions,
): Promise<SyncClient> {
  return SyncClient.open(options);
}
