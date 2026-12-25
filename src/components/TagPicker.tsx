import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Slide, Tag } from '../lib/types.ts';
import {
  collectSlideTagSuggestions,
  tagAliasesOf,
  tagSignalLabel,
} from '../lib/tags.ts';
import { CheckIcon, CloseIcon, PlusIcon, SearchIcon } from './icons.tsx';

interface TagPickerProps {
  tags: readonly Tag[];
  /** Slides the picker acts on: one card, the selection, or a whole group. */
  targets: readonly Slide[];
  triggerLabel: string;
  triggerAriaLabel: string;
  /** Additional class on the trigger button, e.g. to reuse pill/group styles. */
  triggerClassName?: string | undefined;
  triggerTooltip?: string | undefined;
  className?: string | undefined;
  onAddTag: (tagId: string) => void;
  onRemoveTag: (tagId: string) => void;
  onCreateTag: (title: string) => void;
  onAcceptSuggestion?: (
    slideIds: readonly string[],
    tagId: string,
    label: string | undefined,
  ) => void;
  onDismissSuggestion?: (slideIds: readonly string[], tagId: string) => void;
  onReviewSuggestions?: (() => void) | undefined;
}

const POPOVER_SUGGESTION_LIMIT = 4;

type TagApplyState = 'none' | 'some' | 'all';

interface PopoverPlacement {
  align: 'start' | 'end';
  vertical: 'bottom' | 'top';
}

/**
 * Shared compact tag editor used on slide cards, the selection toolbar and
 * group headers. Suggestions live inside the same popover as applied tags so
 * there is one place to tag slides and one place to accept or dismiss proposed
 * labels. Escape closes it and restores focus to the trigger; clicking an
 * action never bubbles into the card's selection control.
 */
export function TagPicker({
  tags,
  targets,
  triggerLabel,
  triggerAriaLabel,
  triggerClassName,
  triggerTooltip,
  className,
  onAddTag,
  onRemoveTag,
  onCreateTag,
  onAcceptSuggestion,
  onDismissSuggestion,
  onReviewSuggestions,
}: TagPickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [filter, setFilter] = useState('');
  const [placement, setPlacement] = useState<PopoverPlacement>({
    align: 'start',
    vertical: 'bottom',
  });
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = `${id}-popover`;
  const total = targets.length;
  const showSearch = tags.length > 5;
  const normalizedFilter = filter.trim().toLowerCase();
  const visibleTags =
    normalizedFilter === ''
      ? tags
      : tags.filter(
          (tag) =>
            tag.title.toLowerCase().includes(normalizedFilter) ||
            tagAliasesOf(tag).some((alias) =>
              alias.toLowerCase().includes(normalizedFilter),
            ),
        );
  const suggestions = useMemo(
    () => collectSlideTagSuggestions(tags, targets),
    [tags, targets],
  );
  const visibleSuggestions = suggestions.slice(0, POPOVER_SUGGESTION_LIMIT);
  const hiddenSuggestionCount = suggestions.length - visibleSuggestions.length;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setFilter('');
      return;
    }
    const frame = requestAnimationFrame(() => {
      const popover = popoverRef.current;
      if (!popover) return;
      const target = popover.querySelector<HTMLElement>(
        'input:not([disabled]), button:not([disabled])',
      );
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Keep the popover inside the viewport in cards, toolbars and group headers.
  // On narrow screens CSS pins it to a bottom sheet, so this only applies on
  // wider layouts where it is anchored to the trigger.
  useLayoutEffect(() => {
    if (!open) return;
    const updatePlacement = () => {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;
      if (window.innerWidth <= 560) return;
      const triggerRect = trigger.getBoundingClientRect();
      const popoverRect = popover.getBoundingClientRect();
      const width = popoverRect.width || 260;
      const height = popoverRect.height || 280;
      const margin = 12;
      const spaceRight = window.innerWidth - triggerRect.left - margin;
      const spaceLeft = triggerRect.right - margin;
      const align: PopoverPlacement['align'] =
        spaceRight < width && spaceLeft > spaceRight ? 'end' : 'start';
      const spaceBelow = window.innerHeight - triggerRect.bottom - margin;
      const spaceAbove = triggerRect.top - margin;
      const vertical: PopoverPlacement['vertical'] =
        spaceBelow < height && spaceAbove > spaceBelow ? 'top' : 'bottom';
      setPlacement((previous) =>
        previous.align === align && previous.vertical === vertical
          ? previous
          : { align, vertical },
      );
    };
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
    };
  }, [open, showSearch, visibleTags.length, suggestions.length]);

  const stateFor = (tagId: string): { state: TagApplyState; count: number } => {
    if (total === 0) return { state: 'none', count: 0 };
    const count = targets.filter((slide) => slide.tagIds.includes(tagId)).length;
    const state: TagApplyState =
      count === 0 ? 'none' : count === total ? 'all' : 'some';
    return { state, count };
  };

  return (
    <div className={`tag-picker${className ? ` ${className}` : ''}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`tag-picker__trigger${triggerClassName ? ` ${triggerClassName}` : ''}`}
        aria-label={triggerAriaLabel}
        {...(triggerTooltip !== undefined ? { 'data-tooltip': triggerTooltip } : {})}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((previous) => !previous);
        }}
      >
        <PlusIcon size={12} />
        <span>{triggerLabel}</span>
        {suggestions.length > 0 ? (
          <span className="tag-picker__trigger-count" aria-hidden>
            {suggestions.length}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          className="tag-picker__popover"
          role="dialog"
          aria-label={triggerAriaLabel}
          data-align={placement.align}
          data-placement={placement.vertical}
        >
          {suggestions.length > 0 ? (
            <div
              className="tag-picker__suggestions"
              role="group"
              aria-label="Suggested tags"
            >
              <div className="tag-picker__suggestions-head">
                <span className="tag-picker__section-label">Suggested</span>
                {hiddenSuggestionCount > 0 && onReviewSuggestions ? (
                  <button
                    type="button"
                    className="tag-picker__suggestions-review"
                    onClick={(event) => {
                      event.stopPropagation();
                      setOpen(false);
                      onReviewSuggestions();
                    }}
                  >
                    Review all {suggestions.length}
                  </button>
                ) : hiddenSuggestionCount > 0 ? (
                  <span className="tag-picker__section-label">
                    +{hiddenSuggestionCount} more
                  </span>
                ) : null}
              </div>
              {visibleSuggestions.map((group) => {
                const percent = Math.round(group.score * 100);
                const reason = `${tagSignalLabel(group.signal).replace(
                  'Auto-tagged from',
                  'Suggested from',
                )} (${percent}%)`;
                const countLabel = `${group.slideCount} slide${
                  group.slideCount === 1 ? '' : 's'
                }`;
                const tooltip = `${reason} · ${countLabel}`;
                return (
                  <div
                    className="tag-picker__suggestion"
                    data-tag-id={group.tagId}
                    data-tag-signal={group.signal}
                    title={tooltip}
                    key={group.tagId}
                  >
                    <span className="tag-picker__suggestion-label">{group.label}</span>
                    {group.slideCount > 1 ? (
                      <span className="tag-picker__status">{countLabel}</span>
                    ) : null}
                    <span className="tag-picker__suggestion-actions">
                      <button
                        type="button"
                        className="tag-picker__suggestion-accept"
                        aria-label={`Accept suggestion ${group.label}`}
                        title={`${tooltip}. ${
                          group.createsTag ? 'Create tag and apply' : 'Apply'
                        }`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onAcceptSuggestion?.(
                            group.slideIds,
                            group.tagId,
                            group.createsTag ? group.label : undefined,
                          );
                        }}
                      >
                        <CheckIcon size={11} strokeWidth={2.4} />
                        <span>{group.createsTag ? 'Create' : 'Apply'}</span>
                      </button>
                      <button
                        type="button"
                        className="tag-picker__suggestion-dismiss"
                        aria-label={`Dismiss suggestion ${group.label}`}
                        title={`${tooltip}. Dismiss`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDismissSuggestion?.(group.slideIds, group.tagId);
                        }}
                      >
                        <CloseIcon size={10} strokeWidth={2.2} />
                      </button>
                    </span>
                  </div>
                );
              })}
              {hiddenSuggestionCount > 0 && !onReviewSuggestions ? (
                <span className="tag-picker__suggestions-more">
                  {hiddenSuggestionCount} more suggestion
                  {hiddenSuggestionCount === 1 ? '' : 's'} — review in Tags &amp; Topics
                </span>
              ) : null}
            </div>
          ) : null}

          {showSearch ? (
            <label className="tag-picker__search">
              <SearchIcon size={13} className="tag-picker__search-icon" />
              <input
                className="tag-picker__search-input"
                type="search"
                aria-label="Filter tags"
                placeholder="Filter tags…"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
          ) : null}

          <div className="tag-picker__list" role="group" aria-label="Tags">
            {tags.length === 0 ? (
              <p className="tag-picker__empty">No tags yet. Create one below.</p>
            ) : visibleTags.length === 0 ? (
              <p className="tag-picker__empty">No matching tags.</p>
            ) : (
              visibleTags.map((tag) => {
                const { state, count } = stateFor(tag.id);
                if (state === 'some') {
                  return (
                    <div
                      className="tag-picker__row tag-picker__row--partial"
                      data-state={state}
                      key={tag.id}
                    >
                      <span
                        className="tag-picker__check tag-picker__check--mixed"
                        aria-hidden="true"
                      />
                      <span className="tag-picker__name">{tag.title}</span>
                      <span className="tag-picker__status">
                        {count} of {total}
                      </span>
                      <span className="tag-picker__actions">
                        <button
                          type="button"
                          className="tag-picker__action"
                          aria-label={`Add ${tag.title} to all`}
                          onClick={() => onAddTag(tag.id)}
                        >
                          Add all
                        </button>
                        <button
                          type="button"
                          className="tag-picker__action tag-picker__action--remove"
                          aria-label={`Remove ${tag.title} from all`}
                          onClick={() => onRemoveTag(tag.id)}
                        >
                          Remove all
                        </button>
                      </span>
                    </div>
                  );
                }
                return (
                  <button
                    type="button"
                    className="tag-picker__row"
                    data-state={state}
                    aria-pressed={state === 'all'}
                    aria-label={state === 'all' ? `Remove ${tag.title}` : `Add ${tag.title}`}
                    key={tag.id}
                    onClick={() =>
                      state === 'all' ? onRemoveTag(tag.id) : onAddTag(tag.id)
                    }
                  >
                    <span className="tag-picker__check" aria-hidden="true">
                      {state === 'all' ? <CheckIcon size={11} strokeWidth={2.4} /> : null}
                    </span>
                    <span className="tag-picker__name">{tag.title}</span>
                  </button>
                );
              })
            )}
          </div>

          <form
            className="tag-picker__create"
            onSubmit={(event) => {
              event.preventDefault();
              const title = draft.trim();
              if (title === '') return;
              onCreateTag(title);
              setDraft('');
            }}
          >
            <input
              className="tag-picker__input"
              type="text"
              aria-label="New tag name"
              placeholder="New tag name…"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              type="submit"
              className="btn btn--primary btn--sm tag-picker__create-btn"
              aria-label="Create and add"
              title="Create and add tag"
              disabled={draft.trim() === ''}
            >
              Create
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
