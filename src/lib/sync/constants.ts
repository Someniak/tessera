/** Stable format identifiers and layout constants for the sync protocol. */
export const SYNC_ROOT_DIR = 'tessera-sync';
export const SYNC_WORKSPACES_DIR = 'workspaces';

export const SYNC_FORMAT_VERSION = 1 as const;
export const SYNC_OP_FORMAT = 'tessera-sync-op' as const;
export const SYNC_LAYER_FORMAT = 'tessera-sync-layer' as const;
export const SYNC_SNAPSHOT_FORMAT = 'tessera-sync-snapshot' as const;
export const SYNC_MANIFEST_FORMAT = 'tessera-sync-manifest' as const;
export const SYNC_STATE_FORMAT = 'tessera-sync-state' as const;

export const SYNC_OPS_DIR = 'ops';
export const SYNC_SNAPSHOTS_DIR = 'snapshots';
export const SYNC_BLOBS_DIR = 'blobs';
export const SYNC_MANIFEST_FILE = 'manifest.json';
