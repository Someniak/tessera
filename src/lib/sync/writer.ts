import type { SyncDirectory } from './directory.ts';
import {
  layerPath,
  makeLayerFileName,
  serializeLayer,
  serializeManifest,
  manifestPath,
  type SyncManifest,
} from './format.ts';
import type { SyncLayer } from './ops.ts';

export interface WrittenLayer {
  fileName: string;
  path: string;
  bytes: string;
  outcome: 'created' | 'exists';
}

/** Serializes a layer deterministically and writes it create-only. */
export async function writeLayer(
  directory: SyncDirectory,
  layer: SyncLayer,
): Promise<WrittenLayer> {
  const fileName = makeLayerFileName({
    hlc: layer.hlc,
    deviceId: layer.deviceId,
    seq: layer.seq,
  });
  const path = layerPath(layer.workspaceId, fileName);
  const bytes = serializeLayer(layer);
  const outcome = await directory.writeImmutable(
    path,
    new TextEncoder().encode(bytes),
  );
  return { fileName, path, bytes, outcome };
}

export interface WrittenSnapshotInput {
  workspaceId: string;
  fileName: string;
  path: string;
  bytes: string;
}

/** Writes a snapshot file (built by `createSnapshotFile`) create-only. */
export async function writeSnapshot(
  directory: SyncDirectory,
  file: WrittenSnapshotInput,
): Promise<{ path: string; outcome: 'created' | 'exists' }> {
  const outcome = await directory.writeImmutable(
    file.path,
    new TextEncoder().encode(file.bytes),
  );
  return { path: file.path, outcome };
}

export async function writeManifest(
  directory: SyncDirectory,
  workspaceId: string,
  manifest: SyncManifest,
): Promise<{ path: string; outcome: 'created' | 'exists' }> {
  const path = manifestPath(workspaceId);
  const bytes = serializeManifest(manifest);
  const outcome = await directory.writeImmutable(
    path,
    new TextEncoder().encode(bytes),
  );
  return { path, outcome };
}
