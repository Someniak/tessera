import { useRef, useState } from 'react';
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
  sync: SyncFolderInfo;
  onConnectSync: () => void;
  onReconnectSync: () => void;
  onSyncNow: () => void;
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
  sync,
  onConnectSync,
  onReconnectSync,
  onSyncNow,
  onDisconnectSync,
}: WorkspacePanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const disabled = busy !== null;

  return (
    <div className="workspace-panel">
      <p className="workspace-panel__lede">
        Manage the libraries in this browser, share them live through a sync folder, or download a
        portable workspace bundle for backup and transfer.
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
            The sync folder is the live shared option and needs a desktop Chromium browser (Chrome,
            Edge or Brave). Use the workspace bundle below for manual sharing; the app itself stays
            offline.
          </p>
        ) : sync.state === 'off' ? (
          <>
            <p className="workspace-panel__text">
              Live sharing for multiple people or open windows: choose a folder inside OneDrive,
              Google Drive or Dropbox. Tessera reads and writes small immutable files there and
              the cloud client copies them; the app never contacts a server.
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
              {sync.state === 'syncing' || sync.state === 'ready' || sync.state === 'error' ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm workspace-panel__sync-now"
                  disabled={sync.state === 'syncing' || disabled}
                  onClick={onSyncNow}
                >
                  Sync now
                </button>
              ) : null}
              <button type="button" className="btn btn--ghost btn--sm" onClick={onDisconnectSync}>
                Disconnect
              </button>
            </div>
          </>
        )}
      </section>

      <section className="workspace-panel__section" aria-labelledby="workspace-bundle-title">
        <header className="workspace-panel__head">
          <h3 className="workspace-panel__title" id="workspace-bundle-title">
            Workspace bundle
          </h3>
          <span className="workspace-panel__meta">
            {libraryCount} {libraryCount === 1 ? 'library' : 'libraries'} · {slideCount} slides ·{' '}
            {deckCount} {deckCount === 1 ? 'deck' : 'decks'}
          </span>
        </header>
        <p className="workspace-panel__text">
          A manual snapshot: one .zip with every library, slide and original .pptx file, for
          archive, email, manual transfer, or when live sync is unavailable. Importing adds the
          bundle’s libraries as new libraries and never replaces existing work.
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
    </div>
  );
}
