import { useEffect, type ReactNode } from 'react';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** id of the heading that names the drawer */
  labelledBy: string;
  children: ReactNode;
}

/**
 * Docked side panel. It is a layout column, not a modal: there is no backdrop
 * and the rest of the app stays interactive while it is open.
 */
export function Drawer({ open, onClose, labelledBy, children }: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside className="drawer" role="dialog" aria-modal="false" aria-labelledby={labelledBy}>
      {children}
    </aside>
  );
}
