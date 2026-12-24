import { useEffect, useId, useRef, useState } from 'react';
import type { Slide, SlideContentType, SlideRole } from '../lib/types.ts';
import { resolveCurrentVersion } from '../lib/selection.ts';
import { normalizeVersionNote } from '../lib/versionMeta.ts';
import {
  CONTENT_TYPE_LABELS,
  ROLE_LABELS,
  SLIDE_CONTENT_TYPES,
  SLIDE_ROLES,
  classificationSignalSummary,
  classificationSourceLabel,
  normalizeClassificationOverrides,
  resolvedContentTypeInfo,
  resolvedRoleInfo,
  type ClassificationOverrideUpdate,
  type ResolvedClassification,
} from '../lib/classify.ts';
import { SettingsIcon } from './icons.tsx';

interface SlideDetailsEditorProps {
  slide: Slide;
  title: string;
  onSetClassification: (slideId: string, update: ClassificationOverrideUpdate) => void;
}

function summaryText(label: string, info: ResolvedClassification<string>, names: Record<string, string>): string {
  const value = names[info.value] ?? info.value;
  return `${label}: ${value} · ${classificationSourceLabel(info)}`;
}

function summaryTitle(info: ResolvedClassification<string>): string {
  const base = classificationSourceLabel(info);
  const signals = classificationSignalSummary(info.signals);
  return signals === '' ? base : `${base} — ${signals}`;
}

/**
 * Compact per-card classification editor. Role and content type have an
 * explicit Auto option that clears the override back to the latest automatic
 * classification. Escape closes and restores focus to the trigger.
 */
export function SlideDetailsEditor({
  slide,
  title,
  onSetClassification,
}: SlideDetailsEditorProps) {
  const [open, setOpen] = useState(false);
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

  const roleInfo = resolvedRoleInfo(slide);
  const contentTypeInfo = resolvedContentTypeInfo(slide);
  const overrides = normalizeClassificationOverrides(slide.classificationOverrides);
  const roleValue = overrides?.role ?? 'auto';
  const contentTypeValue = overrides?.contentType ?? 'auto';
  const version = resolveCurrentVersion(slide);
  const notes = version?.notes ?? [];
  const versionNote = normalizeVersionNote(version?.note);

  const setRole = (value: string) => {
    onSetClassification(slide.id, {
      role: value === 'auto' ? null : (value as SlideRole),
    });
  };
  const setContentType = (value: string) => {
    onSetClassification(slide.id, {
      contentType: value === 'auto' ? null : (value as SlideContentType),
    });
  };

  return (
    <div className="details-editor" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="card__details-trigger"
        aria-label={`Edit details for ${title}`}
        data-tooltip="Slide details"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((previous) => !previous);
        }}
      >
        <SettingsIcon size={11} />
        <span>Details</span>
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          className="details-editor__popover"
          role="dialog"
          aria-label={`Slide details for ${title}`}
        >
          <div className="details-editor__field">
            <label htmlFor={`${id}-role`}>Role</label>
            <select
              id={`${id}-role`}
              className="select select--compact"
              aria-label={`Role for ${title}`}
              value={roleValue}
              onChange={(event) => setRole(event.target.value)}
            >
              <option value="auto">Auto</option>
              {SLIDE_ROLES.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </select>
            <p
              className="details-editor__summary"
              data-classification="role"
              data-source={roleInfo.source}
              data-confidence={roleInfo.confidence ?? ''}
              title={summaryTitle(roleInfo)}
            >
              {summaryText('Role', roleInfo, ROLE_LABELS)}
            </p>
          </div>

          <div className="details-editor__field">
            <label htmlFor={`${id}-content`}>Content type</label>
            <select
              id={`${id}-content`}
              className="select select--compact"
              aria-label={`Content type for ${title}`}
              value={contentTypeValue}
              onChange={(event) => setContentType(event.target.value)}
            >
              <option value="auto">Auto</option>
              {SLIDE_CONTENT_TYPES.map((contentType) => (
                <option key={contentType} value={contentType}>
                  {CONTENT_TYPE_LABELS[contentType]}
                </option>
              ))}
            </select>
            <p
              className="details-editor__summary"
              data-classification="content-type"
              data-source={contentTypeInfo.source}
              data-confidence={contentTypeInfo.confidence ?? ''}
              title={summaryTitle(contentTypeInfo)}
            >
              {summaryText('Content', contentTypeInfo, CONTENT_TYPE_LABELS)}
            </p>
          </div>

          {versionNote || version?.pinned ? (
            <div className="details-editor__notes" data-section="version-annotation">
              <span className="details-editor__label">
                Version {version?.version}
                {version?.pinned ? ' · pinned' : ''}
              </span>
              {versionNote ? (
                <p className="details-editor__note-text">{versionNote}</p>
              ) : null}
            </div>
          ) : null}

          {notes.length > 0 ? (
            <div className="details-editor__notes" data-section="speaker-notes">
              <span className="details-editor__label">Speaker notes</span>
              <div className="details-editor__note-lines">
                {notes.map((line, index) => (
                  <p className="details-editor__note-text" key={index}>
                    {line}
                  </p>
                ))}
              </div>
            </div>
          ) : null}

          <p className="details-editor__hint">
            Auto uses the latest version's offline classification. Manual overrides stay
            until you choose Auto.
          </p>
        </div>
      ) : null}
    </div>
  );
}
