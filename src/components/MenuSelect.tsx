import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { CheckIcon, ChevronDownIcon } from './icons.tsx';

export interface MenuSelectOption {
  value: string;
  label: string;
}

interface MenuSelectProps {
  /** Accessible name for the control, e.g. "Filter by tag". */
  label: string;
  /** Optional stable hook for styling/tests, e.g. "tag". */
  filterId?: string | undefined;
  /** Selected option values; empty means no filter applied. */
  values: readonly string[];
  options: readonly MenuSelectOption[];
  onChange: (values: readonly string[]) => void;
  /** Trigger text when nothing is selected, e.g. "All tags". */
  allLabel: string;
  /** Trigger summary when more than one option is selected. */
  summaryLabel?: ((count: number) => string) | undefined;
  className?: string | undefined;
}

/**
 * Custom accessible multi-select menu used by toolbar filters. Renders a
 * compact trigger with a styled listbox popover (checkbox marks, selected
 * highlights and Arrow/Home/End/Escape keyboard navigation) instead of the
 * native OS menu. Selecting an option keeps the menu open for quick
 * multi-select; Escape, click-outside or the trigger closes it.
 */
export function MenuSelect({
  label,
  filterId,
  values,
  options,
  onChange,
  allLabel,
  summaryLabel,
  className,
}: MenuSelectProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = `${id}-menu`;
  const selected = new Set(values);
  const selectedOptions = options.filter((option) => selected.has(option.value));
  const displayLabel =
    selectedOptions.length === 0
      ? allLabel
      : selectedOptions.length === 1
        ? selectedOptions[0]!.label
        : (summaryLabel?.(selectedOptions.length) ?? `${selectedOptions.length} selected`);
  const active = selectedOptions.length > 0;
  const firstSelectedIndex = Math.max(
    0,
    options.findIndex((option) => selected.has(option.value)),
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const target = optionRefs.current[firstSelectedIndex] ?? optionRefs.current[0];
    target?.focus();
  }, [open, firstSelectedIndex]);

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const toggle = (nextValue: string) => {
    const next = new Set(values);
    if (next.has(nextValue)) next.delete(nextValue);
    else next.add(nextValue);
    onChange([...next]);
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    const count = options.length;
    if (count === 0) return;
    const focusedIndex = optionRefs.current.findIndex(
      (element) => element === document.activeElement,
    );
    const baseIndex = focusedIndex >= 0 ? focusedIndex : firstSelectedIndex;
    let next: number | undefined;
    if (event.key === 'ArrowDown') {
      next = (baseIndex + 1) % count;
    } else if (event.key === 'ArrowUp') {
      next = (baseIndex - 1 + count) % count;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = count - 1;
    }
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    optionRefs.current[next]?.focus();
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        setOpen(true);
      } else {
        const target = optionRefs.current[firstSelectedIndex] ?? optionRefs.current[0];
        target?.focus();
      }
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  return (
    <div
      className={`menu-select${className ? ` ${className}` : ''}`}
      ref={rootRef}
      {...(filterId !== undefined ? { 'data-filter': filterId } : {})}
    >
      <button
        ref={triggerRef}
        type="button"
        className="menu-select__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`${label}: ${displayLabel}`}
        data-active={active ? 'true' : undefined}
        onClick={() => setOpen((previous) => !previous)}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="menu-select__value">{displayLabel}</span>
        <ChevronDownIcon
          size={13}
          className={open ? 'menu-select__chevron is-open' : 'menu-select__chevron'}
        />
      </button>

      {open ? (
        <div
          id={menuId}
          className="menu-select__menu"
          role="listbox"
          aria-label={label}
          aria-multiselectable="true"
          onKeyDown={onMenuKeyDown}
        >
          {options.length === 0 ? (
            <span className="menu-select__empty">No options</span>
          ) : null}
          {options.map((option, index) => {
            const isSelected = selected.has(option.value);
            return (
              <button
                key={option.value}
                ref={(element) => {
                  optionRefs.current[index] = element;
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`menu-select__option${isSelected ? ' is-selected' : ''}`}
                data-value={option.value}
                tabIndex={-1}
                onClick={() => toggle(option.value)}
              >
                <span className="menu-select__check" aria-hidden>
                  {isSelected ? <CheckIcon size={11} strokeWidth={2.8} /> : null}
                </span>
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
