import { useEffect, useId, useRef, useState } from 'react';
import {
  CONTENT_TYPE_LABELS,
  ROLE_LABELS,
  SLIDE_CONTENT_TYPES,
  SLIDE_ROLES,
  type ClassificationOverrideUpdate,
} from '../lib/classify.ts';
import type { SlideContentType, SlideRole } from '../lib/types.ts';
import { SettingsIcon } from './icons.tsx';

interface BulkClassificationPickerProps {
  selectedCount: number;
  onApply: (update: ClassificationOverrideUpdate) => void;
}

/**
 * Compact bulk override editor for the current selection. Each field defaults
 * to Keep so changing only role does not clear content-type overrides (and
 * vice versa); Auto explicitly clears an override back to classification.
 */
export function BulkClassificationPicker({
  selectedCount,
  onApply,
}: BulkClassificationPickerProps) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState('');
  const [contentType, setContentType] = useState('');
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = `${id}-popover`;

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
      popoverRef.current?.querySelector<HTMLElement>('select')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const close = () => {
    setOpen(false);
    setRole('');
    setContentType('');
  };

  const update: ClassificationOverrideUpdate = {
    ...(role !== ''
      ? { role: role === 'auto' ? null : (role as SlideRole) }
      : {}),
    ...(contentType !== ''
      ? { contentType: contentType === 'auto' ? null : (contentType as SlideContentType) }
      : {}),
  };
  const canApply = Object.keys(update).length > 0 && selectedCount > 0;

  return (
    <div className="tag-picker bulk-classify" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="tag-picker__trigger toolbar__bulk-tag bulk-classify__trigger"
        aria-label={`Classify ${selectedCount} selected slide${
          selectedCount === 1 ? '' : 's'
        }`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={() => setOpen((previous) => !previous)}
      >
        <SettingsIcon size={12} />
        <span>Classify</span>
      </button>
      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          className="tag-picker__popover bulk-classify__popover"
          role="dialog"
          aria-label="Bulk classification"
        >
          <label className="bulk-classify__field">
            <span className="bulk-classify__label">Role</span>
            <select
              className="select select--compact"
              aria-label="Bulk role"
              value={role}
              onChange={(event) => setRole(event.target.value)}
            >
              <option value="">Keep current</option>
              <option value="auto">Auto (clear override)</option>
              {SLIDE_ROLES.map((value) => (
                <option key={value} value={value}>
                  {ROLE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="bulk-classify__field">
            <span className="bulk-classify__label">Content type</span>
            <select
              className="select select--compact"
              aria-label="Bulk content type"
              value={contentType}
              onChange={(event) => setContentType(event.target.value)}
            >
              <option value="">Keep current</option>
              <option value="auto">Auto (clear override)</option>
              {SLIDE_CONTENT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {CONTENT_TYPE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <div className="bulk-classify__actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm bulk-classify__apply"
              disabled={!canApply}
              onClick={() => {
                if (!canApply) return;
                onApply(update);
                close();
              }}
            >
              Apply to {selectedCount}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
