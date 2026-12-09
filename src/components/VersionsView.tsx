import { useMemo, useState } from 'react';
import type { Slide, SlideRepository, SlideVersion } from '../lib/types.ts';
import {
  diffAgainstPrevious,
  isCurrentVersion,
  latestOf,
  type DiffLine,
} from '../lib/versions.ts';
import { formatUpdatedAt } from '../lib/format.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { HistoryIcon, RestoreIcon, VersionsIcon } from './icons.tsx';

interface VersionsViewProps {
  repository: SlideRepository;
  /** Restores a version by appending it; never rewrites history. */
  onRestore: (slideId: string, versionNumber: number) => void;
  /** Slides with more than one version, most recently updated first. */
  slide?: Slide | undefined;
  onSelectSlide?: ((slideId: string) => void) | undefined;
}

/** Slides that have a history worth showing, newest activity first. */
export function slidesWithHistory(repository: SlideRepository): Slide[] {
  return repository.slides
    .filter((slide) => slide.versions.length > 1)
    .toSorted((a, b) => {
      const aAt = latestOf(a)?.updatedAt ?? '';
      const bAt = latestOf(b)?.updatedAt ?? '';
      return bAt.localeCompare(aAt);
    });
}

export function VersionsView({ repository, onRestore, slide, onSelectSlide }: VersionsViewProps) {
  const history = useMemo(() => slidesWithHistory(repository), [repository]);
  const [internalId, setInternalId] = useState<string | null>(null);

  const activeId = slide?.id ?? internalId ?? history[0]?.id ?? null;
  const active = repository.slides.find((s) => s.id === activeId) ?? history[0];
  const activeTags = active
    ? repository.tags.filter((t) => active.tagIds.includes(t.id)).map((t) => t.title)
    : [];

  const select = (id: string) => {
    setInternalId(id);
    onSelectSlide?.(id);
  };

  return (
    <section className="panel versions" aria-labelledby="versions-title">
      <header className="panel__head">
        <div>
          <h1 className="panel__title" id="versions-title">
            Versions
          </h1>
          <p className="panel__subtitle">
            Every save of a slide is kept. Restoring an older version adds it as a new one, so
            nothing in the history is lost.
          </p>
        </div>
      </header>

      {history.length === 0 ? (
        <p className="empty">No slide has more than one version yet.</p>
      ) : (
        <div className="versions__body">
          <ul className="versions__slides" aria-label="Slides with history">
            {history.map((item) => {
              const current = latestOf(item);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="versions__slide"
                    aria-pressed={item.id === active?.id}
                    onClick={() => select(item.id)}
                  >
                    <span className="versions__slide-title">{current?.title ?? 'Untitled'}</span>
                    <span className="versions__slide-meta">
                      {item.versions.length} versions · v{current?.version}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {active ? (
            <div className="versions__detail">
              <div className="versions__detail-head">
                <div>
                  <h2 className="versions__detail-title">{latestOf(active)?.title}</h2>
                  <p className="versions__detail-sub">
                    {activeTags.length > 0 ? activeTags.join(' · ') : 'Untagged'} ·{' '}
                    {active.versions.length} versions
                  </p>
                </div>
                <div className="versions__preview">
                  <SlideThumb slide={active} />
                </div>
              </div>

              <ol className="versions__list">
                {[...active.versions].reverse().map((version) => (
                  <VersionRow
                    key={version.version}
                    slide={active}
                    version={version}
                    onRestore={() => onRestore(active.id, version.version)}
                  />
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

interface VersionRowProps {
  slide: Slide;
  version: SlideVersion;
  onRestore: () => void;
}

function VersionRow({ slide, version, onRestore }: VersionRowProps) {
  const isCurrent = isCurrentVersion(slide, version.version);
  const diff = useMemo(() => diffAgainstPrevious(slide, version.version), [slide, version]);
  const changed = diff.filter((line) => line.kind !== 'unchanged');
  const unchanged = diff.length - changed.length;

  return (
    <li className="version" data-current={isCurrent}>
      <div className="version__head">
        <span className="version__badge">v{version.version}</span>
        <span className="version__time">{formatUpdatedAt(version.updatedAt)}</span>
        {isCurrent ? (
          <span className="version__tag version__tag--current">Current</span>
        ) : (
          <button type="button" className="version__restore" onClick={onRestore}>
            <RestoreIcon size={14} />
            Restore
          </button>
        )}
      </div>

      {version.version === slide.versions[0]?.version ? (
        <p className="version__note">
          <HistoryIcon size={13} /> First version · {version.body.length} line
          {version.body.length === 1 ? '' : 's'}
        </p>
      ) : changed.length === 0 ? (
        <p className="version__note">No text changes</p>
      ) : (
        <ul className="version__diff">
          {diff.map((line, index) => (
            <DiffRow key={`${line.kind}-${index}`} line={line} />
          ))}
        </ul>
      )}

      {unchanged > 0 && version.version !== slide.versions[0]?.version ? (
        <p className="version__note">
          {unchanged} unchanged line{unchanged === 1 ? '' : 's'}
        </p>
      ) : null}
    </li>
  );
}

function DiffRow({ line }: { line: DiffLine }) {
  if (line.kind === 'unchanged') return null;
  return (
    <li className={`version__line version__line--${line.kind}`}>
      <span aria-hidden>{line.kind === 'added' ? '+' : '−'}</span>
      <span>{line.text || '—'}</span>
      <span className="sr-only">{line.kind === 'added' ? 'added' : 'removed'}</span>
    </li>
  );
}

export { VersionsIcon };
