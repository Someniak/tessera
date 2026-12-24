import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Slide, SlideVersion } from '../lib/types.ts';
import { formatUpdatedAt } from '../lib/format.ts';
import { normalizeSourceContext, slideProvenance } from '../lib/source.ts';
import { resolveCurrentVersion } from '../lib/selection.ts';
import type { SplitReturnInfo, VersionAnnotationUpdate } from '../lib/versions.ts';
import { normalizeVersionNote } from '../lib/versionMeta.ts';
import { compareVersions, type VersionDiffBox } from '../lib/versionDiff.ts';
import { SlideThumb } from './SlideThumb.tsx';
import {
  ChevronRightIcon,
  CloseIcon,
  CompareIcon,
  MoreIcon,
  OpenIcon,
  RestoreIcon,
  SplitIcon,
  StarIcon,
  TrashIcon,
} from './icons.tsx';

interface SlideHoverPreviewProps {
  slide: Slide;
  anchor: DOMRect;
}

/**
 * Larger slide rendition rendered in a portal next to the hovered thumbnail.
 * Pointer events stay off so it never traps or delays the mouseleave that
 * removes it, and it is positioned inside the viewport beside the card.
 */
export function SlideHoverPreview({ slide, anchor }: SlideHoverPreviewProps) {
  if (typeof document === 'undefined') return null;
  const width = Math.min(460, Math.max(280, window.innerWidth - 24));
  const estimatedHeight = (width * 9) / 16 + 18;
  const margin = 12;
  let left = anchor.right + margin;
  if (left + width > window.innerWidth - margin) {
    left = anchor.left - width - margin;
  }
  if (left < margin) {
    left = Math.max(margin, window.innerWidth - width - margin);
  }
  let top = anchor.top + anchor.height / 2 - estimatedHeight / 2;
  top = Math.max(margin, Math.min(top, window.innerHeight - estimatedHeight - margin));

  return createPortal(
    <div
      className="slide-hover-preview"
      aria-hidden
      style={{ left, top, width }}
    >
      <SlideThumb slide={slide} />
    </div>,
    document.body,
  );
}

interface SlideLightboxProps {
  slide: Slide;
  onClose: () => void;
  onPrevious?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  positionLabel?: string | undefined;
  initialCompare?: boolean | undefined;
  onRestoreVersion?: ((versionNumber: number) => void) | undefined;
  onSplitVersion?: ((versionNumber: number) => void) | undefined;
  onDeleteVersion?: ((versionNumber: number) => void) | undefined;
  onSetVersionAnnotation?:
    | ((versionNumber: number, update: VersionAnnotationUpdate) => void)
    | undefined;
  onReturnSplit?: ((sourceSlideId: string, versionNumber: number) => void) | undefined;
  onOpenSlide?: ((slideId: string) => void) | undefined;
  resolveSplitReturn?:
    | ((sourceSlideId: string, versionNumber: number) => SplitReturnInfo | undefined)
    | undefined;
}

function DiffOverlay({ boxes }: { boxes: readonly VersionDiffBox[] }) {
  if (boxes.length === 0) return null;
  return (
    <div className="slide-lightbox__overlay" aria-hidden>
      {boxes.map((box) => (
        <span
          className={`slide-diff-box slide-diff-box--${box.change}`}
          style={{
            left: `${box.x * 100}%`,
            top: `${box.y * 100}%`,
            width: `${box.width * 100}%`,
            height: `${box.height * 100}%`,
          }}
          title={box.label}
          key={box.id}
        />
      ))}
    </div>
  );
}

function versionDeckName(version: SlideVersion): string {
  return normalizeSourceContext(version.sourceContext)?.deckName ?? 'Unknown deck';
}

function versionLabel(version: SlideVersion): string {
  return `v${version.version} · ${versionDeckName(version)} · ${formatUpdatedAt(version.updatedAt)}`;
}

/** Click-to-open large slide preview dialog with version history and compare. */
export function SlideLightbox({
  slide,
  onClose,
  onPrevious,
  onNext,
  positionLabel,
  initialCompare = false,
  onRestoreVersion,
  onSplitVersion,
  onDeleteVersion,
  onSetVersionAnnotation,
  onReturnSplit,
  onOpenSlide,
  resolveSplitReturn,
}: SlideLightboxProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const versions = slide.versions;
  const current = resolveCurrentVersion(slide) ?? versions[versions.length - 1]!;
  const currentIndex = versions.findIndex((version) => version.version === current.version);
  const priorVersion =
    currentIndex > 0
      ? versions[currentIndex - 1]!
      : versions.find((version) => version.version !== current.version) ?? current;
  const defaultBefore =
    currentIndex > 0 ? priorVersion : current;
  const defaultAfter =
    currentIndex > 0 ? current : versions.find((version) => version.version !== current.version) ?? current;
  const [selectedVersionNumber, setSelectedVersionNumber] = useState(current.version);
  const [compareMode, setCompareMode] = useState(
    initialCompare && versions.length > 1,
  );
  const [beforeNumber, setBeforeNumber] = useState(defaultBefore.version);
  const [afterNumber, setAfterNumber] = useState(defaultAfter.version);
  const [highlight, setHighlight] = useState(true);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(current.note ?? '');
  const actionsMenuRef = useRef<HTMLDivElement>(null);
  const previousSlideId = useRef(slide.id);

  useEffect(() => {
    if (previousSlideId.current === slide.id) return;
    previousSlideId.current = slide.id;
    setSelectedVersionNumber(current.version);
    setBeforeNumber(defaultBefore.version);
    setAfterNumber(defaultAfter.version);
    setHighlight(true);
    setCompareMode((active) => versions.length > 1 && active);
  }, [slide.id, current.version, defaultBefore.version, defaultAfter.version, versions.length]);

  const previousCurrentNumber = useRef(current.version);

  useEffect(() => {
    if (previousCurrentNumber.current === current.version) return;
    previousCurrentNumber.current = current.version;
    setSelectedVersionNumber(current.version);
    setBeforeNumber(defaultBefore.version);
    setAfterNumber(defaultAfter.version);
  }, [current.version, defaultBefore.version, defaultAfter.version]);

  const selectedVersion =
    versions.find((version) => version.version === selectedVersionNumber) ?? current;
  const beforeVersion =
    versions.find((version) => version.version === beforeNumber) ?? defaultBefore;
  const afterVersion =
    versions.find((version) => version.version === afterNumber) ?? defaultAfter;

  useEffect(() => {
    setNoteDraft(selectedVersion.note ?? '');
  }, [selectedVersion.version, selectedVersion.note, slide.id]);

  const commitNote = () => {
    const normalized = normalizeVersionNote(noteDraft) ?? '';
    const existing = normalizeVersionNote(selectedVersion.note) ?? '';
    if (normalized === existing) {
      setNoteDraft(normalized);
      return;
    }
    onSetVersionAnnotation?.(selectedVersion.version, {
      note: normalized === '' ? null : normalized,
    });
    setNoteDraft(normalized);
  };
  const comparison = useMemo(
    () => compareVersions(beforeVersion, afterVersion),
    [beforeVersion, afterVersion],
  );
  const beforeBoxes = comparison.boxes.filter((box) => box.side === 'before');
  const afterBoxes = comparison.boxes.filter((box) => box.side === 'after');
  const canCompare = versions.length > 1;
  const selectedDeckName = versionDeckName(selectedVersion);
  const beforeDeckName = versionDeckName(beforeVersion);
  const afterDeckName = versionDeckName(afterVersion);
  const deckHistory = useMemo(
    () => slideProvenance(slide).deckVersions,
    [slide],
  );
  const selectedSplitInfo = selectedVersion.movedOffTo
    ? resolveSplitReturn?.(slide.id, selectedVersion.version)
    : undefined;
  const originSplitInfo = slide.splitFrom
    ? resolveSplitReturn?.(slide.splitFrom.sourceSlideId, slide.splitFrom.sourceVersionNumber)
    : undefined;
  const canReturnOrigin =
    slide.splitFrom !== undefined &&
    slide.versions.length === 1 &&
    originSplitInfo?.canReturn === true &&
    originSplitInfo.targetSlideId === slide.id;
  const hasReturnMenu =
    (selectedVersion.movedOffTo && selectedSplitInfo !== undefined) ||
    (slide.splitFrom !== undefined && onReturnSplit !== undefined);

  useEffect(() => {
    if (!actionsOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const root = actionsMenuRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setActionsOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [actionsOpen]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (actionsOpen) {
          setActionsOpen(false);
          return;
        }
        onClose();
        return;
      }
      if (actionsOpen) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'SELECT' ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onPrevious?.();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onNext?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose, onPrevious, onNext, actionsOpen]);

  const changedTextLines = comparison.textDiff.filter((line) => line.kind !== 'unchanged');

  return createPortal(
    <div
      className="slide-lightbox"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`slide-lightbox__dialog${compareMode ? ' slide-lightbox__dialog--compare' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${compareMode ? afterVersion.title : selectedVersion.title}`}
      >
        <header className="slide-lightbox__head">
          <div className="slide-lightbox__heading">
            <h2 className="slide-lightbox__title">
              {compareMode ? afterVersion.title : selectedVersion.title}
            </h2>
            <p className="slide-lightbox__meta">
              Slide {slide.number}
              {compareMode
                ? ` · comparing v${beforeVersion.version} (${beforeDeckName}) → v${afterVersion.version} (${afterDeckName})`
                : ` · v${selectedVersion.version} · ${selectedDeckName}`}
              {positionLabel ? ` · ${positionLabel}` : ''}
            </p>
          </div>
          <div className="slide-lightbox__head-actions">
            {!canCompare && !compareMode && onDeleteVersion ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm slide-lightbox__icon-btn slide-lightbox__delete"
                aria-label={`Delete v${selectedVersion.version}`}
                data-tooltip={`Delete v${selectedVersion.version}`}
                data-tooltip-pos="bottom"
                onClick={() => onDeleteVersion(selectedVersion.version)}
              >
                <TrashIcon size={16} />
              </button>
            ) : null}
            {hasReturnMenu && !compareMode ? (
              <div className="slide-lightbox__actions-wrap" ref={actionsMenuRef}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Version actions"
                  aria-haspopup="menu"
                  aria-expanded={actionsOpen}
                  data-tooltip="Version actions"
                  data-tooltip-pos="bottom"
                  onClick={() => setActionsOpen((open) => !open)}
                >
                  <MoreIcon size={20} />
                </button>
                {actionsOpen ? (
                  <div className="slide-lightbox__actions-menu" role="menu" aria-label="Version actions">
                    {selectedVersion.movedOffTo && selectedSplitInfo ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="slide-lightbox__actions-item set-action--return"
                        disabled={!selectedSplitInfo.canReturn || !onReturnSplit}
                        onClick={() => {
                          if (!selectedSplitInfo.canReturn || !onReturnSplit) return;
                          setActionsOpen(false);
                          onReturnSplit(slide.id, selectedVersion.version);
                        }}
                      >
                        <RestoreIcon size={16} />
                        <span>
                          <strong>Return split slide v{selectedVersion.version}</strong>
                          <small>
                            {selectedSplitInfo.canReturn
                              ? `Remove slide #${selectedSplitInfo.targetSlideNumber ?? '?'} and restore this version to normal history`
                              : selectedSplitInfo.reason ?? 'Cannot return this split slide'}
                          </small>
                        </span>
                      </button>
                    ) : null}
                    {slide.splitFrom && onReturnSplit ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="slide-lightbox__actions-item slide-lightbox__actions-item--primary"
                        disabled={!canReturnOrigin}
                        onClick={() => {
                          if (!canReturnOrigin || !slide.splitFrom || !onReturnSplit) return;
                          setActionsOpen(false);
                          onReturnSplit(
                            slide.splitFrom.sourceSlideId,
                            slide.splitFrom.sourceVersionNumber,
                          );
                        }}
                      >
                        <RestoreIcon size={16} />
                        <span>
                          <strong>Return to original slide</strong>
                          <small>
                            {canReturnOrigin
                              ? `Remove this split slide and restore original v${slide.splitFrom.sourceVersionNumber}`
                              : originSplitInfo?.reason ??
                                'This split slide has changed and cannot be returned.'}
                          </small>
                        </span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            <button
              ref={closeRef}
              type="button"
              className="icon-btn dialog__close"
              aria-label="Close preview"
              data-tooltip="Close preview"
              data-tooltip-pos="bottom"
              onClick={onClose}
            >
              <CloseIcon size={20} />
            </button>
          </div>
        </header>

        {canCompare ? (
          <div className="slide-lightbox__toolbar">
            {compareMode ? (
              <div className="slide-lightbox__compare-controls">
                <label className="slide-lightbox__version-select">
                  <span>Before</span>
                  <select
                    aria-label="Before version"
                    value={beforeNumber}
                    onChange={(event) => setBeforeNumber(Number(event.target.value))}
                  >
                    {versions.map((version) => (
                      <option value={version.version} key={version.version}>
                        {versionLabel(version)}
                        {version.version === current.version ? ' (current)' : ''}
                        {version.movedOffTo ? ' (moved off)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="slide-lightbox__arrow" aria-hidden>
                  →
                </span>
                <label className="slide-lightbox__version-select">
                  <span>After</span>
                  <select
                    aria-label="After version"
                    value={afterNumber}
                    onChange={(event) => setAfterNumber(Number(event.target.value))}
                  >
                    {versions.map((version) => (
                      <option value={version.version} key={version.version}>
                        {versionLabel(version)}
                        {version.version === current.version ? ' (current)' : ''}
                        {version.movedOffTo ? ' (moved off)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="slide-lightbox__highlight-toggle">
                  <input
                    type="checkbox"
                    checked={highlight}
                    disabled={!comparison.hasGeometry}
                    onChange={(event) => setHighlight(event.target.checked)}
                  />
                  <span>Highlight changes</span>
                </label>
              </div>
            ) : (
              <div className="slide-lightbox__versions" role="group" aria-label="Versions">
                <span className="slide-lightbox__versions-label">Version</span>
                <div className="slide-lightbox__version-scroll">
                {versions.map((version) => (
                  <button
                    type="button"
                    className={`slide-lightbox__version-chip${
                      selectedVersion.version === version.version ? ' is-active' : ''
                    }${version.version === current.version ? ' is-current' : ''}${
                      version.movedOffTo ? ' is-moved-off' : ''
                    }${version.pinned ? ' is-pinned' : ''}${
                      versionDeckName(version) === selectedDeckName ? ' is-in-active-deck' : ''
                    }`}
                    data-deck={versionDeckName(version)}
                    aria-pressed={selectedVersion.version === version.version}
                    aria-current={version.version === current.version ? 'true' : undefined}
                    aria-label={
                      version.movedOffTo
                        ? `v${version.version}${
                            version.version === current.version ? ' (current)' : ''
                          }${version.pinned ? ' (pinned)' : ''} (moved off)`
                        : version.version === current.version
                          ? `v${version.version} (current)${version.pinned ? ' (pinned)' : ''}`
                          : `v${version.version}${version.pinned ? ' (pinned)' : ''}`
                    }
                    title={`${versionLabel(version)}${
                      version.pinned ? ' · Pinned' : ''
                    }${version.note ? ` · ${version.note}` : ''}${
                      version.movedOffTo ? ' · Moved off' : ''
                    }`}
                    onClick={() => setSelectedVersionNumber(version.version)}
                    key={version.version}
                  >
                    {version.pinned ? (
                      <StarIcon size={10} className="slide-lightbox__version-star" />
                    ) : null}
                    v{version.version}
                  </button>
                ))}
                </div>
              </div>
            )}
            <div className="slide-lightbox__toolbar-actions" role="group" aria-label="Version actions">
              {!compareMode && onRestoreVersion ? (
                selectedVersion.movedOffTo ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm slide-lightbox__icon-btn slide-lightbox__restore slide-lightbox__restore--disabled"
                    aria-label={`Restore v${selectedVersion.version} as current`}
                    aria-disabled="true"
                    disabled
                    data-tooltip="Not possible: moved-off version. Return the split slide first."
                    data-tooltip-pos="bottom"
                  >
                    <RestoreIcon size={17} />
                  </button>
                ) : selectedVersion.version !== current.version ? (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm slide-lightbox__icon-btn slide-lightbox__restore"
                    aria-label={`Restore v${selectedVersion.version} as current`}
                    data-tooltip={`Restore v${selectedVersion.version} as current`}
                    data-tooltip-pos="bottom"
                    onClick={() => onRestoreVersion(selectedVersion.version)}
                  >
                    <RestoreIcon size={17} />
                  </button>
                ) : null
              ) : null}
              {!compareMode && !selectedVersion.movedOffTo && onSplitVersion ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm slide-lightbox__icon-btn slide-lightbox__split"
                  aria-label={`Split v${selectedVersion.version} into a new slide`}
                  data-tooltip={`Split v${selectedVersion.version} into a new slide`}
                  data-tooltip-pos="bottom"
                  onClick={() => onSplitVersion(selectedVersion.version)}
                >
                  <SplitIcon size={17} />
                </button>
              ) : null}
              {!compareMode && onDeleteVersion ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm slide-lightbox__icon-btn slide-lightbox__delete"
                  aria-label={`Delete v${selectedVersion.version}`}
                  data-tooltip={`Delete v${selectedVersion.version}`}
                  data-tooltip-pos="bottom"
                  onClick={() => onDeleteVersion(selectedVersion.version)}
                >
                  <TrashIcon size={16} />
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn--ghost btn--sm slide-lightbox__icon-btn slide-lightbox__compare-toggle"
                aria-pressed={compareMode}
                aria-label={compareMode ? 'Single view' : 'Compare versions'}
                data-tooltip={compareMode ? 'Single view' : 'Compare versions'}
                data-tooltip-pos="bottom"
                onClick={() => setCompareMode((active) => !active)}
              >
                <CompareIcon size={17} />
              </button>
            </div>
          </div>
        ) : null}

        {canCompare && deckHistory.length > 0 ? (
          <div className="slide-lightbox__decks" aria-label="Decks in version history">
            <span className="slide-lightbox__decks-label">Decks</span>
            <div className="slide-lightbox__deck-scroll">
            {deckHistory.map((deck) => {
              const isBefore = compareMode && beforeDeckName === deck.name;
              const isAfter = compareMode && afterDeckName === deck.name;
              const isActive = compareMode
                ? isBefore || isAfter
                : selectedDeckName === deck.name;
              const deckVersions = versions.filter(
                (version) => versionDeckName(version) === deck.name,
              );
              const highestInDeck = (list: readonly SlideVersion[]) =>
                [...list].sort((a, b) => b.version - a.version)[0];
              const latestInDeck =
                highestInDeck(deckVersions.filter((version) => !version.movedOffTo)) ??
                highestInDeck(deckVersions);
              return (
                <button
                  type="button"
                  className={`slide-lightbox__deck-chip${isActive ? ' is-active' : ''}`}
                  aria-pressed={isActive}
                  title={
                    latestInDeck
                      ? `Jump to v${latestInDeck.version} from ${deck.name}`
                      : deck.name
                  }
                  onClick={() => {
                    if (!latestInDeck) return;
                    if (compareMode) setAfterNumber(latestInDeck.version);
                    else setSelectedVersionNumber(latestInDeck.version);
                  }}
                  key={deck.name}
                >
                  {compareMode && isBefore ? (
                    <span className="slide-lightbox__deck-side">Before</span>
                  ) : null}
                  {compareMode && isAfter ? (
                    <span className="slide-lightbox__deck-side">After</span>
                  ) : null}
                  <span className="slide-lightbox__deck-name">{deck.name}</span>
                  <span className="slide-lightbox__deck-count">
                    {deck.versions} version{deck.versions === 1 ? '' : 's'}
                  </span>
                </button>
              );
            })}
            </div>
          </div>
        ) : null}

        {!compareMode && onSetVersionAnnotation ? (
          <div className="slide-lightbox__annotation-bar">
            <button
              type="button"
              className={`btn btn--ghost btn--sm slide-lightbox__pin-btn${
                selectedVersion.pinned ? ' is-pinned' : ''
              }`}
              aria-pressed={selectedVersion.pinned === true}
              aria-label={
                selectedVersion.pinned
                  ? `Unpin v${selectedVersion.version}`
                  : `Pin v${selectedVersion.version}`
              }
              onClick={() =>
                onSetVersionAnnotation(selectedVersion.version, {
                  pinned: selectedVersion.pinned !== true,
                })
              }
            >
              <StarIcon
                size={15}
                className={
                  selectedVersion.pinned ? 'slide-lightbox__pin-icon is-pinned' : 'slide-lightbox__pin-icon'
                }
              />
              <span>{selectedVersion.pinned ? 'Pinned' : 'Pin version'}</span>
            </button>
            <label className="slide-lightbox__note-field">
              <span>Note</span>
              <input
                type="text"
                value={noteDraft}
                maxLength={200}
                placeholder="Add a short note…"
                aria-label={`Note for v${selectedVersion.version}`}
                onChange={(event) => setNoteDraft(event.target.value)}
                onBlur={commitNote}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitNote();
                    event.currentTarget.blur();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setNoteDraft(selectedVersion.note ?? '');
                  }
                }}
              />
            </label>
            {selectedVersion.note ? (
              <span className="slide-lightbox__note-saved" title={selectedVersion.note}>
                Saved note
              </span>
            ) : null}
          </div>
        ) : null}

        {compareMode ? (
          <div className="slide-lightbox__stage slide-lightbox__stage--compare">
            <div className="slide-lightbox__compare">
              <figure className="slide-lightbox__pane">
                <figcaption className="slide-lightbox__pane-label">
                  Before · {versionLabel(beforeVersion)}
                  {beforeVersion.movedOffTo ? ' · moved off' : ''}
                </figcaption>
                <div className="slide-lightbox__frame">
                  <SlideThumb slide={slide} versionOverride={beforeVersion} />
                  {highlight && comparison.hasGeometry ? (
                    <DiffOverlay boxes={beforeBoxes} />
                  ) : null}
                </div>
              </figure>
              <figure className="slide-lightbox__pane">
                <figcaption className="slide-lightbox__pane-label">
                  After · {versionLabel(afterVersion)}
                  {afterVersion.movedOffTo ? ' · moved off' : ''}
                </figcaption>
                <div className="slide-lightbox__frame">
                  <SlideThumb slide={slide} versionOverride={afterVersion} />
                  {highlight && comparison.hasGeometry ? (
                    <DiffOverlay boxes={afterBoxes} />
                  ) : null}
                </div>
              </figure>
            </div>
            {comparison.hasGeometry ? (
              <div className="slide-lightbox__legend">
                <span className="slide-diff-legend slide-diff-legend--added">
                  Added {comparison.changes.added}
                </span>
                <span className="slide-diff-legend slide-diff-legend--changed">
                  Changed {comparison.changes.changed}
                </span>
                <span className="slide-diff-legend slide-diff-legend--moved">
                  Moved {comparison.changes.moved}
                </span>
                <span className="slide-diff-legend slide-diff-legend--removed">
                  Removed {comparison.changes.removed}
                </span>
                {comparison.titleChanged ? (
                  <span className="slide-diff-legend slide-diff-legend--title">
                    Title changed
                  </span>
                ) : null}
              </div>
            ) : (
              <div className="slide-lightbox__text-diff" aria-label="Text changes">
                <p className="slide-lightbox__text-diff-title">
                  Captured geometry is unavailable for these versions — showing text changes.
                </p>
                {comparison.titleChanged ? (
                  <p className="slide-diff-line slide-diff-line--changed">
                    {beforeVersion.title} → {afterVersion.title}
                  </p>
                ) : null}
                {changedTextLines.length === 0 && !comparison.titleChanged ? (
                  <p className="slide-lightbox__text-diff-empty">No text changes detected.</p>
                ) : (
                  <ul className="slide-diff-lines">
                    {changedTextLines.map((line, index) => (
                      <li
                        className={`slide-diff-line slide-diff-line--${line.kind}`}
                        key={`${index}-${line.kind}`}
                      >
                        <span aria-hidden>{line.kind === 'added' ? '+' : '−'}</span>
                        {line.text}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="slide-lightbox__stage">
            <div className="slide-lightbox__single-wrap">
            <div
              className={`slide-lightbox__single-frame${
                selectedVersion.movedOffTo ? ' is-moved-off' : ''
              }`}
            >
              <SlideThumb slide={slide} versionOverride={selectedVersion} />
              {selectedVersion.movedOffTo ? (
                <div className="slide-lightbox__moved-off-veil" aria-hidden>
                  <span className="slide-lightbox__moved-off-stamp">Moved off</span>
                </div>
              ) : null}
              {selectedVersion.movedOffTo ? (
                <div className="slide-lightbox__slide-banner" role="status">
                  <span className="slide-lightbox__slide-banner-label">Moved off</span>
                  <span className="slide-lightbox__slide-banner-detail">
                    no longer part of this slide · now slide #
                    {selectedSplitInfo?.targetSlideNumber ?? '?'}
                  </span>
                  {selectedSplitInfo?.targetSlideNumber !== undefined && onOpenSlide ? (
                    <button
                      type="button"
                      className="slide-lightbox__banner-action slide-lightbox__banner-action--icon slide-lightbox__banner-open"
                      aria-label={`Open slide #${selectedSplitInfo.targetSlideNumber}`}
                      data-tooltip={`Open slide #${selectedSplitInfo.targetSlideNumber}`}
                      data-tooltip-pos="bottom"
                      onClick={() => onOpenSlide(selectedSplitInfo.targetSlideId)}
                    >
                      <OpenIcon size={13} />
                    </button>
                  ) : null}
                  {selectedSplitInfo?.canReturn && onReturnSplit ? (
                    <button
                      type="button"
                      className="slide-lightbox__banner-action slide-lightbox__banner-action--icon slide-lightbox__banner-return"
                      aria-label="Return split slide"
                      data-tooltip="Return split slide"
                      data-tooltip-pos="bottom"
                      onClick={() => onReturnSplit(slide.id, selectedVersion.version)}
                    >
                      <RestoreIcon size={13} />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="slide-lightbox__banner-action slide-lightbox__banner-action--icon slide-lightbox__banner-return"
                        disabled
                        aria-label="Return split slide"
                        aria-disabled="true"
                        data-tooltip={selectedSplitInfo?.reason ?? 'Return unavailable.'}
                        data-tooltip-pos="bottom"
                      >
                        <RestoreIcon size={13} />
                      </button>
                      <span className="slide-lightbox__banner-reason">
                        {selectedSplitInfo?.reason ?? 'Return unavailable.'}
                      </span>
                    </>
                  )}
                </div>
              ) : null}
              {slide.splitFrom && !selectedVersion.movedOffTo ? (
                <div className="slide-lightbox__slide-banner slide-lightbox__slide-banner--origin" role="status">
                  <span className="slide-lightbox__slide-banner-label">Split off</span>
                  <span className="slide-lightbox__slide-banner-detail">
                    independent slide from v{slide.splitFrom.sourceVersionNumber}
                  </span>
                  {originSplitInfo && onOpenSlide ? (
                    <button
                      type="button"
                      className="slide-lightbox__banner-action slide-lightbox__banner-action--icon slide-lightbox__banner-open"
                      aria-label="Open original slide"
                      data-tooltip="Open original slide"
                      data-tooltip-pos="bottom"
                      onClick={() => onOpenSlide(slide.splitFrom!.sourceSlideId)}
                    >
                      <OpenIcon size={13} />
                    </button>
                  ) : null}
                  {canReturnOrigin && onReturnSplit ? (
                    <button
                      type="button"
                      className="slide-lightbox__banner-action slide-lightbox__banner-action--icon slide-lightbox__banner-return"
                      aria-label="Return to original slide"
                      data-tooltip="Return to original slide"
                      data-tooltip-pos="bottom"
                      onClick={() =>
                        onReturnSplit(
                          slide.splitFrom!.sourceSlideId,
                          slide.splitFrom!.sourceVersionNumber,
                        )
                      }
                    >
                      <RestoreIcon size={13} />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="slide-lightbox__banner-action slide-lightbox__banner-action--icon slide-lightbox__banner-return"
                        disabled
                        aria-label="Return to original slide"
                        aria-disabled="true"
                        data-tooltip={
                          originSplitInfo?.reason ??
                          'This split slide has changed and cannot be returned.'
                        }
                        data-tooltip-pos="bottom"
                      >
                        <RestoreIcon size={13} />
                      </button>
                      <span className="slide-lightbox__banner-reason">
                        {originSplitInfo?.reason ??
                          'This split slide has changed and cannot be returned.'}
                      </span>
                    </>
                  )}
                </div>
              ) : null}
            </div>
            {selectedVersion.notes && selectedVersion.notes.length > 0 ? (
              <section
                className="slide-lightbox__notes"
                aria-label={`Speaker notes for v${selectedVersion.version}`}
              >
                <span className="slide-lightbox__notes-label">Speaker notes</span>
                {selectedVersion.notes.map((line, index) => (
                  <p className="slide-lightbox__note-line" key={index}>
                    {line}
                  </p>
                ))}
              </section>
            ) : null}
            </div>
          </div>
        )}

        <button
          type="button"
          className="slide-lightbox__nav slide-lightbox__nav--prev"
          aria-label="Previous slide"
          data-tooltip="Previous slide"
          data-tooltip-pos="bottom"
          disabled={!onPrevious}
          onClick={onPrevious}
        >
          <ChevronRightIcon size={20} />
        </button>
        <button
          type="button"
          className="slide-lightbox__nav slide-lightbox__nav--next"
          aria-label="Next slide"
          data-tooltip="Next slide"
          data-tooltip-pos="bottom"
          disabled={!onNext}
          onClick={onNext}
        >
          <ChevronRightIcon size={20} />
        </button>
      </div>
    </div>,
    document.body,
  );
}
