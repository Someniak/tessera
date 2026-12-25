import type {
  CoverageHint,
  LikeCandidate,
  SelectionWarning,
  SlideReviewSuggestions,
} from '../lib/assistant.ts';
import type { Slide } from '../lib/types.ts';
import type { DuplicateCluster } from '../lib/duplicates.ts';
import { tagSignalLabel } from '../lib/tags.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { DuplicatesPanel } from './DuplicatesPanel.tsx';
import { AlertIcon, CheckIcon, CloseIcon, PlusIcon, SparkleIcon } from './icons.tsx';
import { SidePanelHeader } from './SidePanelHeader.tsx';

interface SelectionAssistantProps {
  selectedCount: number;
  candidates: readonly LikeCandidate[];
  warnings: readonly SelectionWarning[];
  hints: readonly CoverageHint[];
  suggestionSlides: readonly SlideReviewSuggestions[];
  duplicateClusters: readonly DuplicateCluster[];
  totalDuplicateClusters: number;
  slidesById: ReadonlyMap<string, Slide>;
  onAddToSelection: (ids: readonly string[]) => void;
  onDeselectSlides: (ids: readonly string[]) => void;
  onAcceptSuggestions: (
    slideIds: readonly string[],
    tagId: string,
    label: string | undefined,
  ) => void;
  onDismissSuggestions: (slideIds: readonly string[], tagId: string) => void;
  onMergeDuplicates: (targetId: string, sourceIds: readonly string[]) => void;
  onKeepSlidesSeparate: (slideIds: readonly string[]) => void;
  onClose?: (() => void) | undefined;
}

/**
 * Contextual review panel. When slides are selected it offers duplicate review
 * for those slides, non-blocking selection warnings, more-like-this candidates
 * and coverage ideas; with no selection it still surfaces library-wide
 * duplicate and tag-suggestion review so neither needs a separate top-level tool.
 */
export function SelectionAssistant({
  selectedCount,
  candidates,
  warnings,
  hints,
  suggestionSlides,
  duplicateClusters,
  totalDuplicateClusters,
  slidesById,
  onAddToSelection,
  onDeselectSlides,
  onAcceptSuggestions,
  onDismissSuggestions,
  onMergeDuplicates,
  onKeepSlidesSeparate,
  onClose,
}: SelectionAssistantProps) {
  const hasSelection = selectedCount > 0;
  const duplicatesHint =
    !hasSelection
      ? 'Near-duplicate variants across your library. Merge them into one slide or keep them separate so they are never suggested again.'
      : duplicateClusters.length > 0
        ? 'Near-duplicate variants involving the selected slides.'
        : totalDuplicateClusters > 0
          ? `No duplicates involve the selected slides. ${totalDuplicateClusters} duplicate cluster${
              totalDuplicateClusters === 1 ? '' : 's'
            } elsewhere in the library — clear the selection to review.`
          : 'No duplicates involve the selected slides.';
  const duplicatesEmpty = !hasSelection
    ? undefined
    : totalDuplicateClusters > duplicateClusters.length
      ? `No duplicates involve the selected slides. ${totalDuplicateClusters} cluster${
          totalDuplicateClusters === 1 ? '' : 's'
        } elsewhere in the library.`
      : 'No duplicate conflicts for the selected slides.';

  return (
    <section
      className="assistant-panel"
      id="selection-assistant"
      aria-labelledby="assistant-title"
    >
      <SidePanelHeader
        id="assistant-title"
        title="Assistant"
        subtitle={
          hasSelection
            ? `Duplicate review, suggestions and warnings for the ${selectedCount} selected slide${
                selectedCount === 1 ? '' : 's'
              }.`
            : 'Duplicate and tag suggestions for your library.'
        }
        icon={<SparkleIcon size={18} />}
        onClose={onClose}
        closeLabel="Close tools"
        closeClassName="tools-panel__close"
        className="side-panel__head"
      />

      {hasSelection ? null : (
        <p className="assistant-panel__empty">
          Select one or more slides to see more-like-this candidates, coverage ideas and
          non-blocking warnings. Duplicate and tag suggestions are shown below.
        </p>
      )}

      <div className="assistant-grid">
        {hasSelection ? (
          <section className="assistant-section" aria-labelledby="assistant-warnings-title">
            <h3 className="assistant-section__title" id="assistant-warnings-title">
              Warnings
            </h3>
            {warnings.length === 0 ? (
              <p className="assistant-section__empty">No selection conflicts detected.</p>
            ) : (
              <ul className="assistant-list">
                {warnings.map((warning) => (
                  <li
                    className="assistant-warning"
                    data-kind={warning.kind}
                    key={warning.id}
                  >
                    <span className="assistant-warning__icon" aria-hidden>
                      <AlertIcon size={14} />
                    </span>
                    <span className="assistant-warning__body">
                      <span className="assistant-warning__message">{warning.message}</span>
                      <span className="assistant-warning__suggestion">
                        {warning.suggestion}
                      </span>
                      {warning.kind === 'boilerplate' ? (
                        <button
                          type="button"
                          className="text-btn assistant-warning__action"
                          onClick={() => onDeselectSlides(warning.slideIds)}
                        >
                          Deselect boilerplate
                        </button>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        <section
          className="assistant-section assistant-section--suggestions"
          aria-labelledby="assistant-suggestions-title"
        >
          <div className="assistant-section__head">
            <h3 className="assistant-section__title" id="assistant-suggestions-title">
              Review suggestions
            </h3>
            <span
              className="assistant-section__count"
              aria-label={`${suggestionSlides.length} slide${
                suggestionSlides.length === 1 ? '' : 's'
              } with pending suggestions`}
            >
              {suggestionSlides.length}
            </span>
          </div>
          <p className="assistant-suggestions__hint">
            Pending tag suggestions across your library. Accept to apply a tag or
            create it when it is new; dismiss to hide it for that slide.
          </p>
          {suggestionSlides.length === 0 ? (
            <p className="assistant-section__empty">
              No pending tag suggestions. Use “Suggest tags for slides needing
              review” in the Tags tab of the Tags &amp; Topics panel to scan untagged
              slides.
            </p>
          ) : (
            <ul className="assistant-list">
              {suggestionSlides.map((entry) => (
                <li
                  className="assistant-suggestion-slide"
                  data-slide-id={entry.slide.id}
                  data-needs-review={entry.needsReview ? 'true' : 'false'}
                  key={entry.slide.id}
                >
                  <span className="assistant-suggestion-slide__thumb">
                    <SlideThumb slide={entry.slide} />
                  </span>
                  <div className="assistant-suggestion-slide__body">
                    <div className="assistant-suggestion-slide__head">
                      <span className="assistant-suggestion-slide__title">
                        {entry.title}
                      </span>
                      {entry.needsReview ? (
                        <span className="assistant-suggestion-slide__badge">
                          Needs review
                        </span>
                      ) : null}
                    </div>
                    <ul
                      className="assistant-suggestion-list"
                      aria-label={`Tag suggestions for ${entry.title}`}
                    >
                      {entry.suggestions.map((group) => {
                        const percent = Math.round(group.score * 100);
                        const reason = tagSignalLabel(group.signal).replace(
                          'Auto-tagged from',
                          'Suggested from',
                        );
                        const action = group.createsTag
                          ? 'Create tag and apply'
                          : 'Apply';
                        const tooltip = `${reason} (${percent}%) · ${action}`;
                        return (
                          <li
                            className="assistant-suggestion"
                            data-tag-id={group.tagId}
                            data-tag-signal={group.signal}
                            data-creates-tag={group.createsTag ? 'true' : 'false'}
                            title={tooltip}
                            key={group.tagId}
                          >
                            <button
                              type="button"
                              className="assistant-suggestion__accept"
                              aria-label={`Accept suggestion ${group.label}`}
                              title={tooltip}
                              onClick={() =>
                                onAcceptSuggestions(
                                  group.slideIds,
                                  group.tagId,
                                  group.createsTag ? group.label : undefined,
                                )
                              }
                            >
                              <CheckIcon size={12} strokeWidth={2.4} />
                              <span className="assistant-suggestion__label">
                                {group.label}
                              </span>
                              <span className="assistant-suggestion__reason">
                                {reason}
                              </span>
                              <span className="assistant-suggestion__action">
                                {group.createsTag ? 'Create tag & apply' : 'Apply'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="assistant-suggestion__dismiss"
                              aria-label={`Dismiss suggestion ${group.label}`}
                              title={`${tooltip}. Dismiss`}
                              onClick={() =>
                                onDismissSuggestions(group.slideIds, group.tagId)
                              }
                            >
                              <CloseIcon size={11} strokeWidth={2.2} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          className="assistant-section assistant-section--duplicates"
          aria-labelledby="assistant-duplicates-title"
        >
          <div className="assistant-section__head">
            <h3 className="assistant-section__title" id="assistant-duplicates-title">
              Duplicates
            </h3>
            <span
              className="assistant-section__count"
              aria-label={`${duplicateClusters.length} duplicate clusters`}
            >
              {duplicateClusters.length}
            </span>
          </div>
          <p className="assistant-duplicates__hint">{duplicatesHint}</p>
          <DuplicatesPanel
            clusters={duplicateClusters}
            slidesById={slidesById}
            open
            embedded
            onMerge={onMergeDuplicates}
            onKeepSeparate={onKeepSlidesSeparate}
            emptyMessage={duplicatesEmpty}
          />
        </section>

        {hasSelection ? (
          <>
            <section className="assistant-section" aria-labelledby="assistant-like-title">
              <h3 className="assistant-section__title" id="assistant-like-title">
                More like this
              </h3>
              {candidates.length === 0 ? (
                <p className="assistant-section__empty">
                  No unselected similar slides found in this library.
                </p>
              ) : (
                <ul className="assistant-list">
                  {candidates.map((candidate) => (
                    <li
                      className="assistant-candidate"
                      data-slide-id={candidate.slideId}
                      data-score={candidate.score}
                      key={candidate.slideId}
                    >
                      <span className="assistant-candidate__thumb">
                        <SlideThumb slide={candidate.slide} />
                      </span>
                      <span className="assistant-candidate__body">
                        <span className="assistant-candidate__head">
                          <span className="assistant-candidate__title">
                            {candidate.title}
                          </span>
                          <span className="assistant-candidate__score">
                            {Math.round(candidate.score * 100)}% match
                          </span>
                        </span>
                        <span className="assistant-candidate__reason">
                          {candidate.reason}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm assistant-candidate__add"
                        aria-label={`Add ${candidate.title} to selection`}
                        onClick={() => onAddToSelection([candidate.slideId])}
                      >
                        <PlusIcon size={13} />
                        Add
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              className="assistant-section"
              aria-labelledby="assistant-coverage-title"
            >
              <h3 className="assistant-section__title" id="assistant-coverage-title">
                Coverage ideas
              </h3>
              {hints.length === 0 ? (
                <p className="assistant-section__empty">
                  Every tag and phrase group with slides is represented in this selection.
                </p>
              ) : (
                <ul className="assistant-list">
                  {hints.map((hint) => (
                    <li className="assistant-hint" data-kind={hint.kind} key={hint.id}>
                      <span className="assistant-hint__body">
                        <span className="assistant-hint__message">{hint.message}</span>
                        <span className="assistant-hint__sample">
                          Sample: {hint.sampleTitle}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm assistant-hint__add"
                        aria-label={`Add sample ${hint.sampleTitle} to selection`}
                        onClick={() => onAddToSelection([hint.sampleSlideId])}
                      >
                        <PlusIcon size={13} />
                        Add sample
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </div>
    </section>
  );
}
