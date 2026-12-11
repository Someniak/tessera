import { useRef } from 'react';
import type { BackupState } from '../lib/file-system.ts';
import { FileStackIcon, ImportIcon } from './icons.tsx';

interface WorkspacePanelProps {
  libraryCount: number;
  slideCount: number;
  deckCount: number;
  busy: 'export' | 'import' | null;
  onExport: () => void;
  onImport: (file: File) => void;
  backupSupported: boolean;
  backupState: BackupState;
  backupName: string | null;
  backupSavedAt: string | null;
  onSetupBackup: () => void;
  onReconnectBackup: () => void;
  onDisableBackup: () => void;
}

export function WorkspacePanel({
  libraryCount,
  slideCount,
  deckCount,
  busy,
  onExport,
  onImport,
  backupSupported,
  backupState,
  backupName,
  backupSavedAt,
  onSetupBackup,
  onReconnectBackup,
  onDisableBackup,
}: WorkspacePanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const disabled = busy !== null;

  return (
    <div className="workspace-panel">
      <p className="workspace-panel__lede">
        A workspace bundle contains every library, slide and original .pptx file. Keep it on disk
        or put it in SharePoint/OneDrive to back up or share.
      </p>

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
            Auto-backup needs Chrome or Edge. Use “Download workspace” for a manual backup.
          </p>
        ) : backupState === 'off' ? (
          <>
            <p className="workspace-panel__text">
              Writes the workspace to a file after every change. Point it at a OneDrive-synced
              folder and SharePoint keeps the copy; the app itself stays offline.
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
            <p className="workspace-panel__status">
              <span
                className={`workspace-panel__dot workspace-panel__dot--${backupState}`}
                aria-hidden
              />
              <span>
                {backupState === 'ready'
                  ? 'On'
                  : backupState === 'needs-permission'
                    ? 'Needs permission'
                    : 'Write failed'}
                {backupName ? ` — ${backupName}` : ''}
              </span>
            </p>
            <p className="workspace-panel__text">
              {backupState === 'ready' && backupSavedAt
                ? `Last written at ${new Date(backupSavedAt).toLocaleTimeString()}.`
                : 'Reconnect to allow writes, or turn auto-backup off.'}
            </p>
            <div className="workspace-panel__actions">
              {backupState !== 'ready' ? (
                <button type="button" className="btn btn--ghost btn--sm" onClick={onReconnectBackup}>
                  Reconnect
                </button>
              ) : null}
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
