import { canonicalJson } from './canonical.ts';
import { blobsDirPath } from './format.ts';
import { sha256Hex, utf8Encode } from './sha256.ts';
import type { SyncDirectory } from './directory.ts';

/**
 * Content-addressed write-once deck blobs. Bytes are hashed with SHA-256; the
 * file name is `<sha256>.pptx`. Writing the same bytes twice dedupes to one
 * immutable blob, and an existing blob is never modified or overwritten.
 */
export const BLOB_HASH_PATTERN = /^[0-9a-f]{64}$/;
export const BLOB_FILE_PATTERN = /^([0-9a-f]{64})\.pptx$/;

export interface BlobWriteResult {
  hash: string;
  path: string;
  fileName: string;
  deduped: boolean;
}

export function sha256Bytes(bytes: Uint8Array): string {
  return sha256Hex(bytes);
}

export function blobHashOfText(text: string): string {
  return sha256Hex(utf8Encode(text));
}

export function blobFileName(hash: string): string {
  if (!BLOB_HASH_PATTERN.test(hash)) {
    throw new Error(`Invalid blob hash: ${JSON.stringify(hash)}`);
  }
  return `${hash}.pptx`;
}

export function blobPath(workspaceId: string, hash: string): string {
  return `${blobsDirPath(workspaceId)}/${blobFileName(hash)}`;
}

export function blobPathForBytes(
  workspaceId: string,
  bytes: Uint8Array,
): { hash: string; fileName: string; path: string } {
  const hash = sha256Bytes(bytes);
  const fileName = blobFileName(hash);
  return { hash, fileName, path: blobPath(workspaceId, hash) };
}

export async function readBlobFrom(
  directory: SyncDirectory,
  workspaceId: string,
  hash: string,
): Promise<Uint8Array | null> {
  return directory.read(blobPath(workspaceId, hash));
}

export async function writeBlobTo(
  directory: SyncDirectory,
  workspaceId: string,
  bytes: Uint8Array,
): Promise<BlobWriteResult> {
  const hash = sha256Bytes(bytes);
  const fileName = blobFileName(hash);
  const path = blobPath(workspaceId, hash);
  const outcome = await directory.writeImmutable(path, bytes);
  return { hash, path, fileName, deduped: outcome === 'exists' };
}

export async function hasBlob(
  directory: SyncDirectory,
  workspaceId: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const hash = sha256Bytes(bytes);
  const existing = await readBlobFrom(directory, workspaceId, hash);
  return existing !== null;
}

/** Stable canonical byte helper for tests/hashing arbitrary JSON values. */
export function canonicalBytes(value: unknown): Uint8Array {
  return utf8Encode(canonicalJson(value));
}
