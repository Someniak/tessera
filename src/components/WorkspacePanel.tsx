import { useRef, useState } from 'react';
import type { BackupState } from '../lib/file-system.ts';
import { FileStackIcon, ImportIcon } from './icons.tsx';

export type SyncFolderState =
  | 'unsupported'
  | 'off'
  | 'needs-permission'
  | 'syncing'
  | 'ready'
  | 'error';

export interface SyncFolderInfo {
  state: SyncFolderState;
  folderName: string | null;
  workspaceId: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface WorkspaceLibrary {
  id: string;
  name: string;
  slideCount: number;
  active: boolean;
}

interface WorkspacePanelProps {
  libraries: WorkspaceLibrary[];
  libraryCount: number;
  slideCount: number;
  deckCount: number;
  busy: 'export' | 'import' | null;
  onExport: () => void;
  onImport: (file: File) => void;
  onRenameLibrary: (id: string, name: string) => void;
  onDeleteLibrary: (id: string) => void;
  backupSupported: boolean;
  backupBlocked: boolean;
  backupState: BackupState;
  backupWriting: boolean;
  backupName: string | null;
  backupSavedAt: string | null;
  onSetupBackup: () => void;
  onReconnectBackup: () => void;
  onDisableBackup: () => void;
  sync: SyncFolderInfo;
  onConnectSync: () => void;
  onReconnectSync: () => void;
  onDisconnectSync: () => void;
}

export function WorkspacePanel({
  libraries,
  libraryCount,
  slideCount,
  deckCount,
  busy,
  onExport,
  onImport,
  onRenameLibrary,
  onDeleteLibrary,
  backupSupported,
  backupBlocked,
  backupState,
  backupWriting,
  backupName,
  backupSavedAt,
  onSetupBackup,
  onReconnectBackup,
  onDisableBackup,
  sync,
  onConnectSync,
  onReconnectSync,
  onDisconnectSync,
}: WorkspacePanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const disabled = busy !== null;
  const statusLabel = backupWriting
    ? 'Saving…'
    : backupState === 'ready'
      ? 'On'
      : backupState === 'needs-permission'
        ? 'Needs permission'
        : 'Write failed';
  const dotState = backupWriting ? 'saving' : backupState;

  return (
    <div className="workspace-panel">
      <p className="workspace-panel__lede">
        A workspace bundle contains every library, slide and original .pptx file. Keep it on disk
        or put it in SharePoint/OneDrive to back up or share.
      </p>

      <section className="workspace-panel__section">
        <header className="workspace-panel__head">
          <h3 className="workspace-panel__title">Libraries</h3>
          <span className="workspace-panel__meta">{libraryCount}</span>
        </header>
        <ul className="workspace-panel__libraries">
          {libraries.map((library) => (
            <li key={library.id} className="workspace-panel__library">
              {confirmingId === library.id ? (
                <div className="workspace-panel__confirm">
                  <span>
                    Delete “{library.name}” and its {library.slideCount}{' '}
                    slide{library.slideCount === 1 ? '' : 's'}?
                  </span>
                  <div className="workspace-panel__actions">
                    <button
                      type="button"
                      className="btn btn--sm workspace-panel__danger"
                      disabled={disabled}
                      onClick={() => {
                        onDeleteLibrary(library.id);
                        setConfirmingId(null);
                      }}
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => setConfirmingId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="workspace-panel__library-main">
                    <input
                      key={`${library.id}:${library.name}`}
                      className="workspace-panel__name"
                      defaultValue={library.name}
                      aria-label={`Rename ${library.name}`}
                      title="Rename library"
                      disabled={disabled}
                      onBlur={(event) => {
                        const value = event.target.value.trim();
                        if (!value) {
                          event.target.value = library.name;
                          return;
                        }
                        if (value !== library.name) onRenameLibrary(library.id, value);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                        if (event.key === 'Escape') {
                          event.currentTarget.value = library.name;
                          event.currentTarget.blur();
                        }
                      }}
                    />
                    <span className="workspace-panel__meta">
                      {library.slideCount} slide{library.slideCount === 1 ? '' : 's'}
                      {library.active ? ' · active' : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={disabled || libraries.length <= 1}
                    title={
                      libraries.length <= 1
                        ? 'Keep at least one library'
                        : `Delete ${library.name}`
                    }
                    onClick={() => setConfirmingId(library.id)}
                  >
                    Delete
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="workspace-panel__section" aria-labelledby="sync-folder-title">
        <header className="workspace-panel__head">
          <h3 className="workspace-panel__title" id="sync-folder-title">
            Sync folder
          </h3>
          {sync.state === 'unsupported' ? null : (
            <span className="workspace-panel__meta">local files only</span>
          )}
        </header>
        {sync.state === 'unsupported' ? (
          <p className="workspace-panel__text">
            Live sync folders need a desktop Chromium browser (Chrome, Edge or Brave). Use
            “Download workspace” and “Import workspace…” for manual sharing; the app itself stays
            offline.
          </p>
        ) : sync.state === 'off' ? (
          <>
            <p className="workspace-panel__text">
              Choose a folder inside OneDrive, Google Drive or Dropbox. Tessera reads and writes
              small immutable files there and the cloud client copies them; the app never contacts
              a server.
            </p>
            <button
              type="button"
              className="btn btn--ghost btn--block"
              onClick={onConnectSync}
              disabled={disabled}
            >
              <FileStackIcon size={16} />
              <span className="btn__label">Choose sync folder…</span>
            </button>
          </>
        ) : (
          <>
            <p className="workspace-panel__status" role="status" aria-live="polite" aria-atomic="true">
              <span
                className={`workspace-panel__dot workspace-panel__dot--${
                  sync.state === 'syncing'
                    ? 'saving'
                    : sync.state === 'ready'
                      ? 'ready'
                      : sync.state === 'needs-permission'
                        ? 'needs-permission'
                        : 'error'
                }`}
                aria-hidden
              />
              <span>
                {sync.state === 'syncing'
                  ? 'Syncing…'
                  : sync.state === 'ready'
                    ? 'Connected'
                    : sync.state === 'needs-permission'
                      ? 'Needs permission'
                      : 'Sync error'}
                {sync.folderName ? ` — ${sync.folderName}` : ''}
              </span>
            </p>
            <p className="workspace-panel__text">
              {sync.state === 'syncing'
                ? 'Opening the shared workspace and merging changes.'
                : sync.state === 'needs-permission'
                  ? 'Reconnect to allow Tessera to read and write the chosen folder.'
                  : sync.state === 'error'
                    ? sync.lastError ??
                      'The folder may have moved, lost permission, or hit a read/write failure.'
                    : sync.lastSyncAt
                      ? `Last synced at ${new Date(sync.lastSyncAt).toLocaleTimeString()}.`
                      : 'Watching the folder for changes.'}
            </p>
            <div className="workspace-panel__actions">
              {sync.state === 'needs-permission' || sync.state === 'error' ? (
                <button type="button" className="btn btn--ghost btn--sm" onClick={onReconnectSync}>
                  Reconnect
                </button>
              ) : null}
              <button type="button" className="btn btn--ghost btn--sm" onClick={onDisconnectSync}>
                Disconnect
              </button>
            </div>
          </>
        )}
      </section>

      <section className="workspace-panel__section">
        <header className="workspace-panel__head">
          <h3 className="workspace-panel__title">Back up</h3>
          <span className="workspace-panel__meta">
            {libraryCount} {libraryCount === 1 ? 'library' : 'libraries'} · {slideCount} slides ·{' '}
            {deckCount} {deckCount === 1 ? 'deck' : 'decks'}
          </span>
        </header>
        <p className="workspace-panel__text">
          Downloads a single .zip you can archive, email or upload to SharePoint.
        </p>
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={onExport}
          disabled={disabled}
        >
          <FileStackIcon size={16} />
          <span className="btn__label">{busy === 'export' ? 'Preparing…' : 'Download workspace'}</span>
        </button>
      </section>

      <section className="workspace-panel__section">
        <header className="workspace-panel__head">
          <h3 className="workspace-panel__title">Restore or share</h3>
        </header>
        <p className="workspace-panel__text">
          Adds the bundle’s libraries as new libraries. Nothing you have now is replaced.
        </p>
        <button
          type="button"
          className="btn btn--ghost btn--block"
          onClick={() => inputRef.current?.click()}
          disabled={disabled}
        >
          <ImportIcon size={16} />
          <span className="btn__label">{busy === 'import' ? 'Importing…' : 'Import workspace…'}</span>
        </button>
        <input
          ref={inputRef}
          id="workspace-file"
          type="file"
          accept=".zip,application/zip"
          className="sr-only"
          tabIndex={-1}
          aria-label="Import workspace bundle"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onImport(file);
          }}
        />
      </section>

      <section className="workspace-panel__section">
        <header className="workspace-panel__head">
          <h3 className="workspace-panel__title">Auto-backup</h3>
        </header>
        {!backupSupported ? (
          <p className="workspace-panel__text">
            Auto-backup needs a desktop Chromium browser (Chrome, Edge or Brave). Use “Download
            workspace” for a manual backup.
          </p>
        ) : backupBlocked ? (
          <p className="workspace-panel__text">
            Resolve the storage issue in the banner before enabling auto-backup, so an existing
            backup file cannot be overwritten by an empty recovery state.
          </p>
        ) : backupState === 'off' ? (
          <>
            <p className="workspace-panel__text">
              Choose a new or dedicated file; it is overwritten after every change. Point it at a
              OneDrive-synced folder and SharePoint keeps the copy; the app itself stays offline.
            </p>
            <button
              type="button"
              className="btn btn--ghost btn--block"
              onClick={onSetupBackup}
              disabled={disabled}
            >
              <FileStackIcon size={16} />
              <span className="btn__label">Choose backup file…</span>
            </button>
          </>
        ) : (
          <>
            <p className="workspace-panel__status" role="status" aria-live="polite" aria-atomic="true">
              <span
                className={`workspace-panel__dot workspace-panel__dot--${dotState}`}
                aria-hidden
              />
              <span>
                {statusLabel}
                {backupName ? ` — ${backupName}` : ''}
              </span>
            </p>
            <p className="workspace-panel__text">
              {backupState === 'ready' && !backupWriting && backupSavedAt
                ? `Last written at ${new Date(backupSavedAt).toLocaleTimeString()}.`
                : backupWriting
                  ? 'Writing the latest workspace to the file.'
                  : backupState === 'error'
                    ? 'The file may have moved, been deleted, or lost write permission.'
                    : 'Reconnect to allow writes, or turn auto-backup off.'}
            </p>
            <div className="workspace-panel__actions">
              {backupState === 'error' ? (
                <button type="button" className="btn btn--ghost btn--sm" onClick={onSetupBackup}>
                  Choose new file…
                </button>
              ) : null}
              {backupState !== 'ready' ? (
                <button type="button" className="btn btn--ghost btn--sm" onClick={onReconnectBackup}>
                  Reconnect
                </button>
              ) : (
                <button type="button" className="btn btn--ghost btn--sm" onClick={onSetupBackup}>
                  Change file…
                </button>
              )}
              <button type="button" className="btn btn--ghost btn--sm" onClick={onDisableBackup}>
                Turn off
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
