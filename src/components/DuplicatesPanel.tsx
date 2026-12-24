import type { Slide } from '../lib/types.ts';
import type { DuplicateCluster } from '../lib/duplicates.ts';
import { currentVersion } from '../lib/selection.ts';
import { sourceContextLabel, sourceContextOf } from '../lib/source.ts';
import {
  CONTENT_TYPE_LABELS,
  ROLE_LABELS,
  resolvedContentType,
  resolvedRole,
} from '../lib/classify.ts';
import { diffLines } from '../lib/versions.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { CloseIcon } from './icons.tsx';

interface DuplicatesPanelProps {
  clusters: readonly DuplicateCluster[];
  slidesById: ReadonlyMap<string, Slide>;
  open: boolean;
  onMerge: (targetId: string, sourceIds: readonly string[]) => void;
  onKeepSeparate: (slideIds: readonly string[]) => void;
  onClose?: (() => void) | undefined;
  /** Render only the cluster review body inside a parent section. */
  embedded?: boolean | undefined;
  emptyMessage?: string | undefined;
}

function plural(count: number, singular: string, pluralForm: string = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function sharedTermsLabel(titleTerms: readonly string[], bodyTerms: readonly string[]): string {
  const parts: string[] = [];
  if (titleTerms.length > 0) parts.push(`title: ${titleTerms.join(', ')}`);
  if (bodyTerms.length > 0) {
    const shown = bodyTerms.slice(0, 8);
    const hidden = bodyTerms.length - shown.length;
    parts.push(
      `body: ${shown.join(', ')}${hidden > 0 ? ` +${hidden} more` : ''}`,
    );
  }
  return parts.join(' · ');
}

function diffPrefix(kind: 'added' | 'removed' | 'unchanged'): string {
  if (kind === 'added') return '+';
  if (kind === 'removed') return '−';
  return ' ';
}

/**
 * Collapsible duplicate review panel. Each cluster shows candidate slides with
 * thumbnails, source context, version history, a body/title diff from the
 * reference variant, and actions to merge into a chosen main slide or keep the
 * pair(s) separate. Controls never touch pool selection state.
 */
export function DuplicatesPanel({
  clusters,
  slidesById,
  open,
  onMerge,
  onKeepSeparate,
  onClose,
  embedded = false,
  emptyMessage,
}: DuplicatesPanelProps) {
  return (
    <section
      className="duplicates-panel"
      id="duplicates-panel"
      aria-labelledby={embedded ? undefined : 'duplicates-title'}
      aria-label={embedded ? 'Duplicate review' : undefined}
      hidden={!open}
    >
      {embedded ? null : (
      <div className="duplicates-panel__head">
        <div>
          <h2 className="duplicates-panel__title" id="duplicates-title">
            Duplicates
          </h2>
          <p className="duplicates-panel__hint">
            Near-duplicate variants across your library. Merge them into one slide or keep them
            separate so they are never suggested again.
          </p>
        </div>
        <div className="duplicates-panel__head-actions">
          <span className="duplicates-panel__count" aria-label={`${clusters.length} duplicate clusters`}>
            {clusters.length}
          </span>
          {onClose ? (
            <button
              type="button"
              className="icon-btn icon-btn--sm tools-panel__close"
              aria-label="Close tools"
              onClick={onClose}
            >
              <CloseIcon size={16} />
            </button>
          ) : null}
        </div>
      </div>
      )}

      {clusters.length === 0 ? (
        <p className="duplicates-panel__empty">
          {emptyMessage ??
            'No near-duplicate slides found. Slightly reworded or lightly edited slides from other decks will show up here for review.'}
        </p>
      ) : (
        <div className="duplicate-clusters">
          {clusters.map((cluster) => {
            const slides = cluster.slideIds
              .map((id) => slidesById.get(id))
              .filter((slide): slide is Slide => slide !== undefined);
            if (slides.length < 2) return null;
            const reference = currentVersion(slides[0]!);
            const shared = sharedTermsLabel(cluster.sharedTitleTerms, cluster.sharedBodyTerms);
            const signalText = cluster.signals.map((signal) => signal.detail).join(' · ');
            return (
              <article
                className="duplicate-cluster"
                data-cluster-id={cluster.id}
                data-score={cluster.score}
                data-confidence={cluster.confidence}
                data-cross-deck={cluster.crossDeck ? 'true' : 'false'}
                key={cluster.id}
              >
                <header className="duplicate-cluster__head">
                  <div className="duplicate-cluster__heading">
                    <h3 className="duplicate-cluster__title">
                      {plural(slides.length, 'near-duplicate slide')}
                    </h3>
                    <div className="duplicate-cluster__badges">
                      <span
                        className={`duplicate-badge duplicate-badge--${cluster.confidence}`}
                        data-confidence={cluster.confidence}
                      >
                        {cluster.confidence === 'high' ? 'High confidence' : 'Review'}
                      </span>
                      <span className="duplicate-badge">
                        {cluster.crossDeck ? 'Across decks' : cluster.sameDeck ? 'Same deck' : 'Deck unknown'}
                      </span>
                    </div>
                  </div>
                  <p className="duplicate-cluster__meta">
                    <span className="duplicate-cluster__score">
                      {Math.round(cluster.score * 100)}% similarity
                    </span>
                    <span className="duplicate-cluster__provenance">
                      Seen in {plural(cluster.deckCount, 'deck')} /{' '}
                      {plural(cluster.versionCount, 'version')}
                    </span>
                  </p>
                  {shared !== '' || signalText !== '' ? (
                    <p className="duplicate-cluster__signals" title={signalText}>
                      {shared !== '' ? <>Shared terms — {shared}</> : signalText}
                    </p>
                  ) : null}
                  <div className="duplicate-cluster__actions">
                    <button
                      type="button"
                      className="pill duplicate-cluster__keep"
                      title="Never suggest or merge these slides together again"
                      onClick={() => onKeepSeparate(cluster.slideIds)}
                    >
                      Keep separate
                    </button>
                  </div>
                </header>

                <ul className="duplicate-candidates">
                  {slides.map((slide, index) => {
                    const version = currentVersion(slide);
                    const context = sourceContextOf(slide);
                    const contextLabel = context ? sourceContextLabel(context) : '';
                    const isReference = index === 0;
                    const diff = isReference ? [] : diffLines(reference.body, version.body);
                    const titleChanged = !isReference && reference.title !== version.title;
                    return (
                      <li
                        className="duplicate-candidate"
                        data-slide-id={slide.id}
                        data-slide-number={slide.number}
                        data-version={version.version}
                        key={slide.id}
                      >
                        <div className="duplicate-candidate__preview">
                          <span className="duplicate-candidate__thumb">
                            <SlideThumb slide={slide} />
                          </span>
                        </div>
                        <div className="duplicate-candidate__info">
                          <div className="duplicate-candidate__title-row">
                            <span className="duplicate-candidate__title">{version.title}</span>
                            <span className="duplicate-candidate__version">v{version.version}</span>
                          </div>
                          <span className="duplicate-candidate__context">
                            {contextLabel !== '' ? contextLabel : 'No source context'}
                          </span>
                          <span className="duplicate-candidate__classification">
                            {ROLE_LABELS[resolvedRole(slide)]} ·{' '}
                            {CONTENT_TYPE_LABELS[resolvedContentType(slide)]}
                          </span>
                          {version.body.length > 0 ? (
                            <span className="duplicate-candidate__body">
                              {version.body.slice(0, 3).join(' · ')}
                              {version.body.length > 3 ? ' …' : ''}
                            </span>
                          ) : null}

                          {isReference ? (
                            <span className="duplicate-candidate__reference">Reference variant</span>
                          ) : (
                            <div
                              className="duplicate-diff"
                              aria-label={`Diff from ${reference.title} to ${version.title}`}
                            >
                              {titleChanged ? (
                                <span className="duplicate-diff__title">
                                  {reference.title} → {version.title}
                                </span>
                              ) : null}
                              {diff.length > 0 ? (
                                diff.map((line, lineIndex) => (
                                  <span
                                    className={`duplicate-diff__line duplicate-diff__line--${line.kind}`}
                                    key={`${lineIndex}-${line.kind}`}
                                  >
                                    <span className="duplicate-diff__mark" aria-hidden>
                                      {diffPrefix(line.kind)}
                                    </span>
                                    <span className="duplicate-diff__text">{line.text}</span>
                                  </span>
                                ))
                              ) : (
                                <span className="duplicate-diff__line duplicate-diff__line--unchanged">
                                  Body text matches
                                </span>
                              )}
                            </div>
                          )}

                          <div className="duplicate-candidate__actions">
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              aria-label={`Merge into this: ${version.title}`}
                              onClick={() =>
                                onMerge(
                                  slide.id,
                                  cluster.slideIds.filter((id) => id !== slide.id),
                                )
                              }
                            >
                              Merge into this
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
