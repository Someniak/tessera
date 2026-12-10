import { useState, useRef, useEffect } from 'react';
import { 
  ChevronDownIcon, 
  CheckIcon, 
  SlideStackIcon 
} from './icons.tsx';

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
  const containerRef = useRef<HTMLDivElement>(null);

  const activeLibrary = libraries.find((l) => l.id === activeId);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="library-switcher" ref={containerRef}>
      <button
        type="button"
        className="library-switcher__trigger"
        onClick={() => setIsOpen(!isOpen)}
        aria-haspopup="true"
        aria-expanded={isOpen}
      >
        <SlideStackIcon size={17} />
        <span className="sr-only">Library</span>
        <span className="library-switcher__name">{activeLibrary?.name || 'Select Library'}</span>
        <ChevronDownIcon size={15} className={`library-switcher__chevron ${isOpen ? 'is-open' : ''}`} />
      </button>

      {isOpen && (
        <div className="library-switcher__menu">
          {libraries.map((library) => (
            <button
              key={library.id}
              type="button"
              className={`library-switcher__item ${library.id === activeId ? 'is-active' : ''}`}
              onClick={() => {
                onSelect(library.id);
                setIsOpen(false);
              }}
            >
              <span className="library-switcher__label">{library.name}</span>
              {library.id === activeId && (
                <CheckIcon size={16} className="library-switcher__check" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
