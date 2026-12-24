import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDownIcon,
  FileIcon,
  FolderIcon,
  ImportIcon,
} from './icons.tsx';

interface ImportMenuProps {
  onImportFiles: () => void;
  onImportFolder: () => void;
}

/**
 * Single header import entry point. Presents files or a folder as two choices
 * in one menu so the header keeps one Import control while both picker paths
 * remain available.
 */
export function ImportMenu({ onImportFiles, onImportFolder }: ImportMenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = `${id}-menu`;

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
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <div className="import-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn--ghost btn--sm header__import"
        aria-label="Import"
        title="Import presentations"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((previous) => !previous)}
      >
        <ImportIcon size={16} />
        <span className="btn__label">Import</span>
        <ChevronDownIcon
          size={12}
          className={open ? 'import-menu__chevron is-open' : 'import-menu__chevron'}
        />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="import-menu__popover"
          role="menu"
          aria-label="Import"
        >
          <button
            type="button"
            role="menuitem"
            className="import-menu__item"
            onClick={() => choose(onImportFiles)}
          >
            <span className="import-menu__icon" aria-hidden>
              <FileIcon size={16} />
            </span>
            <span className="import-menu__label">
              <strong>Files</strong>
              <span>Choose one or more .pptx files</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="import-menu__item"
            onClick={() => choose(onImportFolder)}
          >
            <span className="import-menu__icon" aria-hidden>
              <FolderIcon size={16} />
            </span>
            <span className="import-menu__label">
              <strong>Folder</strong>
              <span>Scan a folder and its subfolders</span>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
