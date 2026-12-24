import type { ReactNode } from 'react';
import { CloseIcon } from './icons.tsx';

interface SidePanelHeaderProps {
  id: string;
  title: string;
  subtitle: ReactNode;
  icon: ReactNode;
  onClose?: (() => void) | undefined;
  closeLabel?: string;
  closeClassName?: string | undefined;
  /** Extra spacing modifiers for headers nested inside a tools-panel body. */
  className?: string | undefined;
}

/**
 * Shared header for every right-hand side panel (drawers and tools panels):
 * accent icon badge, title, subtitle and top-right close button.
 */
export function SidePanelHeader({
  id,
  title,
  subtitle,
  icon,
  onClose,
  closeLabel = 'Close',
  closeClassName,
  className,
}: SidePanelHeaderProps) {
  return (
    <header className={`dialog__head${className ? ` ${className}` : ''}`}>
      <span className="dialog__badge" aria-hidden>
        {icon}
      </span>
      <div className="dialog__heading">
        <h2 className="dialog__title" id={id}>
          {title}
        </h2>
        <p className="dialog__subtitle">{subtitle}</p>
      </div>
      {onClose ? (
        <button
          type="button"
          className={`icon-btn dialog__close${closeClassName ? ` ${closeClassName}` : ''}`}
          aria-label={closeLabel}
          onClick={onClose}
        >
          <CloseIcon size={18} />
        </button>
      ) : null}
    </header>
  );
}
