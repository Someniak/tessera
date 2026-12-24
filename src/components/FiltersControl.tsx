import { useEffect, useId, useRef, useState } from 'react';
import { popoverFilterCount } from '../lib/toolbar.ts';
import { ChevronDownIcon } from './icons.tsx';

interface FiltersControlProps {
  deck: string;
  deckOptions: readonly string[];
  section: string;
  sectionOptions: readonly string[];
  hideBoilerplate: boolean;
  /** Shows Reset for any active filter, including search and tag filters. */
  canReset: boolean;
  onDeckChange: (deck: string) => void;
  onSectionChange: (section: string) => void;
  onHideBoilerplateChange: (hide: boolean) => void;
  onReset: () => void;
}

/**
 * Secondary filters live in one popover so the toolbar stays calm. The
 * controls are rendered only while open; Escape or clicking outside closes the
 * popover and returns focus to the trigger.
 */
export function FiltersControl({
  deck,
  deckOptions,
  section,
  sectionOptions,
  hideBoilerplate,
  canReset,
  onDeckChange,
  onSectionChange,
  onHideBoilerplateChange,
  onReset,
}: FiltersControlProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = `${id}-filters`;
  const activeCount = popoverFilterCount({ deck, section, hideBoilerplate });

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
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      popoverRef.current?.querySelector<HTMLElement>('select, button')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return (
    <div className="filters-control" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="filters-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={
          activeCount > 0 ? `Filters, ${activeCount} active` : 'Filters'
        }
        onClick={() => setOpen((previous) => !previous)}
      >
        <span>Filters</span>
        {activeCount > 0 ? (
          <span className="toolbar__badge" aria-hidden>
            {activeCount}
          </span>
        ) : null}
        <ChevronDownIcon size={13} className={open ? 'filters-trigger__chevron is-open' : 'filters-trigger__chevron'} />
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          className="filters-popover"
          role="dialog"
          aria-label="Filters"
        >
          <div className="filters-popover__head">
            <span className="filters-popover__title">Filters</span>
            {canReset ? (
              <button type="button" className="text-btn" onClick={onReset}>
                Reset
              </button>
            ) : null}
          </div>

          <div className="filters-popover__group" role="group" aria-label="Source">
            <span className="filters-popover__group-title">Source</span>
            <label className="filters-popover__field">
              <span className="filter__label">Deck</span>
              <select
                className="select"
                aria-label="Filter by deck"
                data-active={deck !== 'all'}
                value={deck}
                onChange={(event) => onDeckChange(event.target.value)}
              >
                <option value="all">All decks</option>
                {deckOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>

            <label className="filters-popover__field">
              <span className="filter__label">Section</span>
              <select
                className="select"
                aria-label="Filter by section"
                data-active={section !== 'all'}
                value={section}
                onChange={(event) => onSectionChange(event.target.value)}
              >
                <option value="all">All sections</option>
                {sectionOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <button
            type="button"
            className="filters-popover__toggle"
            aria-pressed={hideBoilerplate}
            aria-label="Hide boilerplate"
            title="Hide slides classified as title, agenda, divider, closing or legal"
            onClick={() => onHideBoilerplateChange(!hideBoilerplate)}
          >
            <span className="filters-popover__check" aria-hidden>
              {hideBoilerplate ? '✓' : ''}
            </span>
            <span>Hide boilerplate</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
