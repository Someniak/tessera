import { AlertIcon } from './icons.tsx';

export type StorageIssue =
  | { kind: 'invalid'; raw: unknown }
  | { kind: 'unavailable' };

interface StorageBannerProps {
  issue: StorageIssue;
  canDownload: boolean;
  onDownload: () => void;
  onStartFresh: () => void;
  onOpenWorkspace: () => void;
}

export function StorageBanner({
  issue,
  canDownload,
  onDownload,
  onStartFresh,
  onOpenWorkspace,
}: StorageBannerProps) {
  return (
    <div className={`storage-banner storage-banner--${issue.kind}`} role="alert">
      <span className="storage-banner__icon" aria-hidden>
        <AlertIcon size={17} />
      </span>
      <div className="storage-banner__body">
        <p className="storage-banner__title">
          {issue.kind === 'invalid'
            ? 'Saved library could not be read'
            : 'This browser cannot save locally'}
        </p>
        <p className="storage-banner__text">
          {issue.kind === 'invalid'
            ? 'The saved data is still in this browser, but its format was not recognised. Download it before starting fresh. Auto-backup is paused until this is resolved.'
            : 'Work is kept in memory for this session only. Download a workspace to keep a copy, or use a normal browser profile instead of private mode.'}
        </p>
      </div>
      <div className="storage-banner__actions">
        {issue.kind === 'invalid' && canDownload ? (
          <button type="button" className="btn btn--ghost btn--sm" onClick={onDownload}>
            Download stored data
          </button>
        ) : null}
        {issue.kind === 'invalid' ? (
          <button type="button" className="btn btn--ghost btn--sm" onClick={onStartFresh}>
            Start fresh
          </button>
        ) : null}
        <button type="button" className="btn btn--ghost btn--sm" onClick={onOpenWorkspace}>
          Backup options
        </button>
      </div>
    </div>
  );
}
