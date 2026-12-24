import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** id of the heading that names the drawer */
  labelledBy: string;
  children: ReactNode;
}

const NARROW_QUERY = '(max-width: 900px)';
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useIsNarrow(): boolean {
  const matches = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(NARROW_QUERY).matches;
  const [narrow, setNarrow] = useState(matches);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  return narrow;
}

/**
 * Docked side panel on wide screens, modal sheet on narrow screens. The narrow
 * form gets a backdrop, a focus trap and body scroll lock because it covers the
 * app; the wide form stays a non-modal column.
 */
export function Drawer({ open, onClose, labelledBy, children }: DrawerProps) {
  const modal = useIsNarrow();
  const panelRef = useRef<HTMLElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();

    const previousOverflow = document.body.style.overflow;
    if (modal) document.body.style.overflow = 'hidden';
    return () => {
      if (modal) document.body.style.overflow = previousOverflow;
      restoreRef.current?.focus();
    };
  }, [open, modal]);

  const onTrapKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!modal || event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.tabIndex >= 0 && element.offsetParent !== null,
    );
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  return (
    <>
      {modal ? <div className="drawer-backdrop" onClick={onClose} aria-hidden /> : null}
      <aside
        ref={panelRef}
        className="drawer"
        role="dialog"
        aria-modal={modal}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
      >
        {children}
      </aside>
    </>
  );
}
