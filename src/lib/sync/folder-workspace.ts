import { BRAND } from '../../brand.ts';
import {
  SYNC_ROOT_DIR,
  SYNC_WORKSPACES_DIR,
} from './constants.ts';
import {
  buildManifest,
  manifestPath,
  parseManifest,
  workspaceRootPath,
} from './format.ts';
import { writeManifest } from './writer.ts';
import type { SyncDirectory } from './directory.ts';
import { sha256Text } from './sha256.ts';

const SAFE_WORKSPACE_ID = /^[A-Za-z0-9._-]+$/;

export interface EnsureWorkspaceResult {
  workspaceId: string;
  created: boolean;
}

export interface EnsureWorkspaceOptions {
  /** Folder name, used for a deterministic id when creating a fresh workspace. */
  folderName?: string | undefined;
  now?: () => number;
}

export const WORKSPACES_DIR_PATH = `${SYNC_ROOT_DIR}/${SYNC_WORKSPACES_DIR}`;

function validWorkspaceId(name: string): boolean {
  return (
    SAFE_WORKSPACE_ID.test(name) &&
    name !== '.' &&
    name !== '..' &&
    name.length > 0
  );
}

function defaultWorkspaceId(folderName: string): string {
  const slug = folderName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const hash = sha256Text(folderName || 'tessera').slice(0, 8);
  return `ws-${slug || 'workspace'}-${hash}`;
}

async function readManifest(
  directory: SyncDirectory,
  workspaceId: string,
): Promise<boolean> {
  let bytes: Uint8Array | null;
  try {
    bytes = await directory.read(manifestPath(workspaceId));
  } catch {
    return false;
  }
  if (!bytes) return false;
  const parsed = parseManifest(bytes);
  return parsed.ok && parsed.value.workspaceId === workspaceId;
}

/**
 * Finds the existing workspace manifest in a shared folder, or creates a fresh
 * workspace with a deterministic id derived from the folder name so two
 * devices picking the same empty synced folder agree. Existing/future-version
 * manifests are never overwritten.
 */
export async function ensureSyncWorkspace(
  directory: SyncDirectory,
  options: EnsureWorkspaceOptions = {},
): Promise<EnsureWorkspaceResult> {
  let entries: readonly string[] = [];
  try {
    entries = await directory.list(WORKSPACES_DIR_PATH);
  } catch {
    entries = [];
  }
  const existing = [...entries].filter(validWorkspaceId).sort();
  for (const name of existing) {
    if (await readManifest(directory, name)) {
      return { workspaceId: name, created: false };
    }
  }

  const now = options.now ?? (() => Date.now());
  let workspaceId = defaultWorkspaceId(options.folderName ?? '');
  if (existing.includes(workspaceId)) {
    let suffix = 2;
    while (existing.includes(`${workspaceId}-${suffix}`)) suffix += 1;
    workspaceId = `${workspaceId}-${suffix}`;
  }

  const manifest = buildManifest({
    workspaceId,
    createdAt: new Date(now()).toISOString(),
    app: BRAND.name,
  });
  try {
    await writeManifest(directory, workspaceId, manifest);
    return { workspaceId, created: true };
  } catch {
    // A concurrent client may have created the same deterministic manifest;
    // accept it when it names the same workspace.
    if (await readManifest(directory, workspaceId)) {
      return { workspaceId, created: false };
    }
    throw new Error(`Could not create sync workspace manifest at ${workspacePathForError(workspaceId)}`);
  }
}

function workspacePathForError(workspaceId: string): string {
  try {
    return workspaceRootPath(workspaceId);
  } catch {
    return workspaceId;
  }
}
