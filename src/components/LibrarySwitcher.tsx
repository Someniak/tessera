import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDownIcon, CheckIcon, SlideStackIcon } from './icons.tsx';

interface Library {
  id: string;
  name: string;
}

interface LibrarySwitcherProps {
  libraries: Library[];
  activeId: string;
  onSelect: (id: string) => void;
}

export function LibrarySwitcher({ libraries, activeId, onSelect }: LibrarySwitcherProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  const activeLibrary = libraries.find((library) => library.id === activeId);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (isOpen) itemRefs.current[activeIndex]?.focus();
  }, [isOpen, activeIndex]);

  const open = (index = Math.max(0, libraries.findIndex((library) => library.id === activeId))) => {
    setActiveIndex(index);
    setIsOpen(true);
  };

  const close = (restoreFocus = true) => {
    setIsOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const choose = (id: string) => {
    onSelect(id);
    close();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = libraries.length - 1;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((index) => (index >= last ? 0 : index + 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((index) => (index <= 0 ? last : index - 1));
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(last);
        break;
      case 'Escape':
        event.preventDefault();
        close();
        break;
      case 'Tab':
        setIsOpen(false);
        break;
      default:
        break;
    }
  };

  return (
    <div className="library-switcher" ref={containerRef}>
      <button
        type="button"
        ref={triggerRef}
        className="library-switcher__trigger"
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            open();
          }
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label={`Switch library, current ${activeLibrary?.name || 'none'}`}
      >
        <SlideStackIcon size={16} />
        <span className="library-switcher__name">{activeLibrary?.name || 'Select library'}</span>
        <ChevronDownIcon
          size={14}
          className={`library-switcher__chevron${isOpen ? ' is-open' : ''}`}
        />
      </button>

      {isOpen ? (
        <div
          id={menuId}
          className="library-switcher__menu"
          role="menu"
          aria-label="Libraries"
          onKeyDown={onMenuKeyDown}
        >
          <p className="library-switcher__eyebrow" aria-hidden>
            Libraries
          </p>
          {libraries.map((library, index) => (
            <button
              key={library.id}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={library.id === activeId}
              tabIndex={-1}
              className={`library-switcher__item${library.id === activeId ? ' is-active' : ''}`}
              onClick={() => choose(library.id)}
            >
              <span className="library-switcher__label">{library.name}</span>
              {library.id === activeId ? (
                <CheckIcon size={16} className="library-switcher__check" />
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
