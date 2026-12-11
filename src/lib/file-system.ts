/**
 * Minimal File System Access helpers for optional auto-backup. The app only
 * reads and writes a local file; OneDrive/SharePoint sync, if present, runs
 * outside the app, so the no-network guarantee is unaffected.
 *
 * `showSaveFilePicker` and the permission methods are Chromium-only and are not
 * in the standard DOM typings, hence the small local types.
 */

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}

interface FilePickerWindow extends Window {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
}

interface WritePermissionDescriptor {
  mode?: 'read' | 'readwrite';
}

export interface PermissionAwareFileHandle extends FileSystemFileHandle {
  queryPermission?(descriptor?: WritePermissionDescriptor): Promise<PermissionState>;
  requestPermission?(descriptor?: WritePermissionDescriptor): Promise<PermissionState>;
}

export type BackupState = 'off' | 'ready' | 'needs-permission' | 'error';

export function supportsAutoBackup(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as FilePickerWindow).showSaveFilePicker === 'function'
  );
}

/** Opens the browser save picker. Returns null when the user cancels. */
export async function pickBackupFile(): Promise<FileSystemFileHandle | null> {
  const picker = (window as FilePickerWindow).showSaveFilePicker;
  if (!picker) return null;
  try {
    return await picker({
      suggestedName: 'tessera-workspace.zip',
      types: [{ description: 'Tessera workspace', accept: { 'application/zip': ['.zip'] } }],
    });
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
}

export async function queryBackupPermission(
  handle: FileSystemFileHandle,
): Promise<PermissionState> {
  const method = (handle as PermissionAwareFileHandle).queryPermission;
  return method ? method.call(handle, { mode: 'readwrite' }) : 'granted';
}

export async function requestBackupPermission(
  handle: FileSystemFileHandle,
): Promise<PermissionState> {
  const method = (handle as PermissionAwareFileHandle).requestPermission;
  return method ? method.call(handle, { mode: 'readwrite' }) : 'granted';
}

export async function writeWorkspaceFile(
  handle: FileSystemFileHandle,
  blob: Blob,
): Promise<void> {
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

function isAbort(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: string }).name === 'AbortError'
  );
}
