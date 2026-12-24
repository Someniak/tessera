import { useState } from 'react';
import type { ActivityEntry, TrashEntry } from '../lib/types.ts';
import { resolveCurrentVersion } from '../lib/selection.ts';
import { formatUpdatedAt } from '../lib/format.ts';
import { currentIdNamespace } from '../lib/ids.ts';
import { slideForTrashEntry, type HistoryStatus } from '../lib/trash.ts';
import { activityOriginLabel } from '../lib/sync/activity.ts';
import { SlideThumb } from './SlideThumb.tsx';
import {
  HistoryIcon,
  RedoIcon,
  RestoreIcon,
  TrashIcon,
  UndoIcon,
} from './icons.tsx';

interface HistoryPanelProps {
  trash: readonly TrashEntry[];
  activity: readonly ActivityEntry[];
  historyStatus: HistoryStatus;
  onRestore: (entryId: string) => void;
  onEmptyTrash: () => void;
  onRevert: () => void;
  onForward: () => void;
}

function entryTitle(entry: TrashEntry): string {
  if (entry.kind === 'slide') {
    return resolveCurrentVersion(entry.slide)?.title ?? entry.title;
  }
  return entry.version.title;
}

function entryMeta(entry: TrashEntry): string {
  if (entry.kind === 'slide') {
    const versions = entry.slide.versions.length;
    const parts = [
      `Slide #${entry.originalNumber}`,
      `${versions} version${versions === 1 ? '' : 's'}`,
    ];
    if (entry.deckName) parts.push(entry.deckName);
    if (entry.reason) parts.push(entry.reason);
    return parts.join(' · ');
  }
  const parts = [
    `v${entry.versionNumber} of slide #${entry.sourceSlideNumber}`,
    entry.sourceSlideTitle,
  ];
  if (entry.deckName) parts.push(entry.deckName);
  if (entry.reason) parts.push(entry.reason);
  return parts.join(' · ');
}

/**
 * Durable Trash and activity changelog. Deleted slides/versions live here until
 * restored or permanently removed with Empty trash.
 */
export function HistoryPanel({
  trash,
  activity,
  historyStatus,
  onRestore,
  onEmptyTrash,
  onRevert,
  onForward,
}: HistoryPanelProps) {
  const [tab, setTab] = useState<'trash' | 'activity'>('trash');
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const recentActivity = activity
    .map((entry, index) => ({ entry, index }))
    .reverse();
  const localDeviceId = currentIdNamespace();

  return (
    <div className="history-panel">
      <div className="history-tabs" role="tablist" aria-label="History">
        <button
          type="button"
          role="tab"
          className={`history-tab${tab === 'trash' ? ' is-active' : ''}`}
          aria-selected={tab === 'trash'}
          onClick={() => setTab('trash')}
        >
          Trash
          <span className="history-tab__count" aria-hidden>
            {trash.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          className={`history-tab${tab === 'activity' ? ' is-active' : ''}`}
          aria-selected={tab === 'activity'}
          onClick={() => setTab('activity')}
        >
          Changelog
          <span className="history-tab__count" aria-hidden>
            {activity.length}
          </span>
        </button>
      </div>

      {tab === 'trash' ? (
        <section className="history-section" aria-label="Trash">
          <div className="history-section__head">
            <div>
              <h3 className="history-section__title">Deleted items</h3>
              <p className="history-section__hint">
                Restore slides and versions, or permanently remove them.
              </p>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--sm history-section__empty"
              disabled={trash.length === 0}
              onClick={() => setConfirmEmpty(true)}
            >
              <TrashIcon size={13} />
              Empty trash
            </button>
          </div>

          {confirmEmpty ? (
            <div className="history-confirm" role="alert">
              <span>
                Permanently delete {trash.length} item{trash.length === 1 ? '' : 's'} from
                Trash? This cannot be undone.
              </span>
              <div className="history-confirm__actions">
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => setConfirmEmpty(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn--primary btn--sm history-confirm__danger"
                  onClick={() => {
                    setConfirmEmpty(false);
                    onEmptyTrash();
                  }}
                >
                  Empty trash
                </button>
              </div>
            </div>
          ) : null}

          {trash.length === 0 ? (
            <p className="history-empty">
              <HistoryIcon size={18} />
              <span>Trash is empty. Deleted slides and versions will appear here.</span>
            </p>
          ) : (
            <ul className="history-list">
              {trash.map((entry) => {
                const slide = slideForTrashEntry(entry);
                return (
                  <li className="history-item" data-trash-kind={entry.kind} key={entry.id}>
                    <span className="history-item__thumb" aria-hidden>
                      <SlideThumb
                        slide={slide}
                        versionOverride={entry.kind === 'version' ? entry.version : undefined}
                      />
                    </span>
                    <span className="history-item__body">
                      <span className="history-item__title">{entryTitle(entry)}</span>
                      <span className="history-item__meta">{entryMeta(entry)}</span>
                      <span className="history-item__meta">
                        Deleted {formatUpdatedAt(entry.deletedAt)}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm history-item__restore"
                      aria-label={`Restore ${entryTitle(entry)}`}
                      data-tooltip={
                        entry.kind === 'version'
                          ? 'Restore this version'
                          : 'Restore this slide'
                      }
                      onClick={() => onRestore(entry.id)}
                    >
                      <RestoreIcon size={13} />
                      Restore
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <section className="history-section" aria-label="Changelog">
          <div className="history-section__head">
            <div>
              <h3 className="history-section__title">Changelog</h3>
              <p className="history-section__hint">
                Revert or forward through changes; permanent steps stay locked.
              </p>
            </div>
          </div>
          <div className="history-nav" role="group" aria-label="Changelog navigation">
            <button
              type="button"
              className="btn btn--ghost btn--sm history-nav__button history-revert"
              disabled={!historyStatus.canRevert}
              aria-label={
                historyStatus.revertMessage
                  ? `Revert: ${historyStatus.revertMessage}`
                  : 'Revert last change'
              }
              data-tooltip={
                historyStatus.revertMessage
                  ? `Revert: ${historyStatus.revertMessage}`
                  : 'Nothing to revert'
              }
              onClick={onRevert}
            >
              <UndoIcon size={13} />
              Revert
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm history-nav__button history-forward"
              disabled={!historyStatus.canForward}
              aria-label={
                historyStatus.forwardMessage
                  ? `Forward: ${historyStatus.forwardMessage}`
                  : 'Forward reverted change'
              }
              data-tooltip={
                historyStatus.forwardMessage
                  ? `Forward: ${historyStatus.forwardMessage}`
                  : 'Nothing to forward'
              }
              onClick={onForward}
            >
              <RedoIcon size={13} />
              Forward
            </button>
          </div>
          {historyStatus.floor > 0 ? (
            <p className="history-boundary" role="note">
              <TrashIcon size={12} />
              <span>
                Trash was emptied. Earlier changelog steps are permanent and cannot be
                reverted.
              </span>
            </p>
          ) : null}
          {recentActivity.length === 0 ? (
            <p className="history-empty">
              <HistoryIcon size={18} />
              <span>No activity yet.</span>
            </p>
          ) : (
            <ol className="history-activity">
              {recentActivity.map(({ entry, index }) => {
                const applied = index < historyStatus.cursor;
                const upstream =
                  entry.originDeviceId !== undefined &&
                  localDeviceId !== undefined &&
                  entry.originDeviceId !== localDeviceId;
                return (
                  <li
                    className={`history-activity__item${applied ? '' : ' is-undone'}`}
                    data-activity-kind={entry.kind}
                    data-history-state={applied ? 'applied' : 'undone'}
                    data-activity-origin={
                      upstream
                        ? 'upstream'
                        : entry.originDeviceId !== undefined
                          ? 'local'
                          : undefined
                    }
                    key={entry.id}
                  >
                    <span className="history-activity__dot" aria-hidden />
                    <span className="history-activity__body">
                      <span className="history-activity__message">{entry.message}</span>
                      <span className="history-activity__time">
                        {formatUpdatedAt(entry.at)}
                      </span>
                    </span>
                    {upstream ? (
                      <span
                        className="history-activity__badge history-activity__badge--upstream"
                        title={`Created in another window or device (${activityOriginLabel(entry) ?? entry.originDeviceId ?? 'another device'})`}
                      >
                        Upstream
                      </span>
                    ) : null}
                    {!applied ? (
                      <span className="history-activity__badge">Undone</span>
                    ) : null}
                    {entry.permanent ? (
                      <span className="history-activity__badge history-activity__badge--permanent">
                        Permanent
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
