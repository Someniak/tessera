import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { ImportRequest, ImportReview, ImportReviewSlide } from '../lib/import.ts';
import type { IngestFailure } from '../lib/ingest.ts';
import { getDeck } from '../lib/decks.ts';
import type { SlidePreview, SlideSource } from '../lib/types.ts';
import { useNearViewport } from '../lib/viewport.ts';
import { RenderedSlide } from './RenderedSlide.tsx';
import { SlidePreviewCanvas } from './SlidePreview.tsx';
import { AlertIcon, CloseIcon } from './icons.tsx';

interface ImportReviewPanelProps {
  review: ImportReview;
  requests: readonly ImportRequest[];
  /** Unique per review so pending preview presentations never collide. */
  reviewKey: string;
  failures: readonly IngestFailure[];
  onConfirm: (includedByFile: readonly (readonly number[])[]) => void;
  onCancel: () => void;
}

const STATUS_LABEL: Record<ImportReviewSlide['status'], string> = {
  new: 'New',
  changed: 'Changed',
  unchanged: 'Unchanged',
};

function slideKey(fileIndex: number, slideIndex: number): string {
  return `${fileIndex}:${slideIndex}`;
}

function PreviewFrame({
  preview,
  source,
  bytes,
  title,
  label,
  onExpand,
}: {
  preview: SlidePreview | undefined;
  source?: SlideSource | undefined;
  bytes?: ArrayBuffer | undefined;
  title: string;
  label: string;
  onExpand?: (() => void) | undefined;
}) {
  const { ref, near } = useNearViewport<HTMLSpanElement>('600px');
  const [aspect, setAspect] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const canRender =
    source !== undefined && (bytes !== undefined || getDeck(source.deckId) !== undefined);
  const showLive = near && canRender && ready;
  const ratio = preview
    ? preview.width / preview.height
    : aspect ?? 16 / 9;
  const onAspect = useCallback((next: number) => {
    if (!Number.isFinite(next) || next <= 0) return;
    setAspect((previous) =>
      previous !== null && Math.abs(previous - next) < 1e-4 ? previous : next,
    );
  }, []);
  const onReady = useCallback(() => setReady(true), []);
  const onNotReady = useCallback(() => setReady(false), []);

  const content = (
    <>
      {showLive ? null : preview ? (
        <SlidePreviewCanvas preview={preview} />
      ) : (
        <span className="import-review__shot-fallback">
          {canRender ? 'Rendering preview…' : 'No preview available'}
        </span>
      )}
      {near && canRender && source ? (
        <RenderedSlide
          source={source}
          bytes={bytes}
          cacheKey={`review:${source.deckId}:${source.index}:${label}`}
          rasterWidth={1}
          rasterQuality={0.8}
          active
          cacheActive={false}
          priority="visible"
          onAspect={onAspect}
          onReady={onReady}
          onNotReady={onNotReady}
        />
      ) : null}
    </>
  );

  return (
    <span ref={ref} className="import-review__shot-shell">
      {onExpand ? (
        <button
          type="button"
          className="import-review__shot-frame import-review__shot-frame--button"
          role="img"
          aria-label={`Enlarge ${label} preview: ${title}`}
          title="Click to enlarge preview"
          style={{ aspectRatio: String(ratio) }}
          onClick={onExpand}
        >
          {content}
        </button>
      ) : (
        <span
          className="import-review__shot-frame"
          role="img"
          aria-label={`${label} preview: ${title}`}
          style={{ aspectRatio: String(ratio) }}
        >
          {content}
        </span>
      )}
    </span>
  );
}

function PreviewShot({
  preview,
  source,
  bytes,
  title,
  label,
  onExpand,
}: {
  preview: SlidePreview | undefined;
  source?: SlideSource | undefined;
  bytes?: ArrayBuffer | undefined;
  title: string;
  label: string;
  onExpand?: (() => void) | undefined;
}) {
  return (
    <span className="import-review__shot">
      <PreviewFrame
        preview={preview}
        source={source}
        bytes={bytes}
        title={title}
        label={label}
        onExpand={onExpand}
      />
      <span className="import-review__shot-label">{label}</span>
    </span>
  );
}

function ImportPreviewModal({
  title,
  existing,
  incoming,
  onClose,
}: {
  title: string;
  existing?: {
    preview?: SlidePreview | undefined;
    source?: SlideSource | undefined;
    title: string;
    label: string;
  } | undefined;
  incoming: {
    preview?: SlidePreview | undefined;
    source?: SlideSource | undefined;
    bytes?: ArrayBuffer | undefined;
    title: string;
    label: string;
  };
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogId = useId();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    closeRef.current?.focus();
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return createPortal(
    <div
      className="import-review-lightbox"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`import-review-lightbox__dialog${
          existing ? ' import-review-lightbox__dialog--compare' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={dialogId}
      >
        <header className="import-review-lightbox__head">
          <h2 className="import-review-lightbox__title" id={dialogId}>
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn dialog__close"
            aria-label="Close large preview"
            onClick={onClose}
          >
            <CloseIcon size={20} />
          </button>
        </header>
        <div className="import-review-lightbox__body">
          {existing ? (
            <figure className="import-review-lightbox__figure">
              <figcaption className="import-review-lightbox__caption">
                {existing.label}
              </figcaption>
              <PreviewFrame
                preview={existing.preview}
                source={existing.source}
                title={existing.title}
                label={existing.label}
              />
            </figure>
          ) : null}
          <figure className="import-review-lightbox__figure">
            <figcaption className="import-review-lightbox__caption">
              {incoming.label}
            </figcaption>
            <PreviewFrame
              preview={incoming.preview}
              source={incoming.source}
              bytes={incoming.bytes}
              title={incoming.title}
              label={incoming.label}
            />
          </figure>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function metaFor(slide: ImportReviewSlide): string {
  if (slide.status === 'new') return 'Will be added as a new slide';
  if (slide.status === 'changed') {
    const version =
      slide.nextVersionNumber !== undefined ? `v${slide.nextVersionNumber}` : 'a new version';
    const oldTitle =
      slide.existingTitle && slide.existingTitle.trim() !== slide.title.trim()
        ? ` · was “${slide.existingTitle}”`
        : '';
    return `Will append ${version}${oldTitle}`;
  }
  const version =
    slide.existingVersionNumber !== undefined ? ` v${slide.existingVersionNumber}` : '';
  return `Matches existing version${version} — no new version`;
}

export function ImportReviewPanel({
  review,
  requests,
  reviewKey,
  failures,
  onConfirm,
  onCancel,
}: ImportReviewPanelProps) {
  const skipRef = useRef<HTMLInputElement>(null);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => {
    const initial = new Set<string>();
    review.files.forEach((file, fileIndex) => {
      for (const slide of file.slides) {
        if (slide.status === 'unchanged') {
          initial.add(slideKey(fileIndex, slide.slideIndex));
        }
      }
    });
    return initial;
  });
  const [expanded, setExpanded] = useState<{
    fileIndex: number;
    slideIndex: number;
  } | null>(null);

  const unchangedKeys = useMemo(
    () =>
      review.files.flatMap((file, fileIndex) =>
        file.slides
          .filter((slide) => slide.status === 'unchanged')
          .map((slide) => slideKey(fileIndex, slide.slideIndex)),
      ),
    [review],
  );
  const excludedUnchanged = unchangedKeys.filter((key) => excluded.has(key)).length;
  const allUnchangedExcluded =
    unchangedKeys.length > 0 && excludedUnchanged === unchangedKeys.length;
  const someUnchangedExcluded =
    excludedUnchanged > 0 && excludedUnchanged < unchangedKeys.length;

  useEffect(() => {
    if (skipRef.current) skipRef.current.indeterminate = someUnchangedExcluded;
  }, [someUnchangedExcluded]);

  const toggleSkipUnchanged = (checked: boolean) => {
    setExcluded((previous) => {
      const next = new Set(previous);
      for (const key of unchangedKeys) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  };

  const toggleSlide = (key: string) => {
    setExcluded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  let plannedCount = 0;
  for (const [fileIndex, file] of review.files.entries()) {
    for (const slide of file.slides) {
      if (!excluded.has(slideKey(fileIndex, slide.slideIndex))) plannedCount += 1;
    }
  }
  const confirmLabel =
    plannedCount === 0
      ? 'Nothing to import'
      : `Import ${plannedCount} slide${plannedCount === 1 ? '' : 's'}`;

  const confirm = () => {
    if (plannedCount === 0) return;
    const includedByFile = review.files.map((file, fileIndex) =>
      file.slides
        .filter((slide) => !excluded.has(slideKey(fileIndex, slide.slideIndex)))
        .map((slide) => slide.slideIndex),
    );
    onConfirm(includedByFile);
  };

  const expandedData = useMemo(() => {
    if (!expanded) return null;
    const file = review.files[expanded.fileIndex];
    const slide = file?.slides.find((entry) => entry.slideIndex === expanded.slideIndex);
    if (!file || !slide) return null;
    const bytes = requests[expanded.fileIndex]?.bytes;
    const incomingSource: SlideSource = {
      deckId: `import-review:${reviewKey}:${expanded.fileIndex}`,
      index: slide.slideIndex,
    };
    return {
      title: slide.title,
      existing:
        slide.status === 'changed'
          ? {
              preview: slide.existingPreview,
              source: slide.existingSource,
              title: slide.existingTitle ?? slide.title,
              label: `Existing${
                slide.existingVersionNumber !== undefined
                  ? ` v${slide.existingVersionNumber}`
                  : ''
              }`,
            }
          : undefined,
      incoming: {
        preview: slide.preview,
        source: incomingSource,
        bytes,
        title: slide.title,
        label:
          slide.status === 'new'
            ? 'New'
            : slide.status === 'changed'
              ? `Incoming${
                  slide.nextVersionNumber !== undefined
                    ? ` v${slide.nextVersionNumber}`
                    : ''
                }`
              : `Matches v${slide.existingVersionNumber ?? ''}`,
      },
    };
  }, [expanded, requests, review.files, reviewKey]);

  return (
    <div className="import-review">
      <div className="import-review__summary" aria-label="Import review summary">
        <span className="import-review__stat" data-status="new">
          <strong>{review.counts.new}</strong> new
        </span>
        <span className="import-review__stat" data-status="changed">
          <strong>{review.counts.changed}</strong> changed
        </span>
        <span className="import-review__stat" data-status="unchanged">
          <strong>{review.counts.unchanged}</strong> unchanged
        </span>
      </div>

      {failures.length > 0 ? (
        <div className="import-review__failures" role="status">
          <AlertIcon size={14} />
          <span>
            Skipped {failures.length} file{failures.length === 1 ? '' : 's'}:{' '}
            {failures.map((failure) => `${failure.fileName} (${failure.message})`).join('; ')}
          </span>
        </div>
      ) : null}

      <label
        className={`import-review__toggle${
          review.counts.unchanged === 0 ? ' is-disabled' : ''
        }`}
      >
        <input
          ref={skipRef}
          type="checkbox"
          checked={allUnchangedExcluded}
          disabled={review.counts.unchanged === 0}
          onChange={(event) => toggleSkipUnchanged(event.target.checked)}
        />
        <span className="import-review__toggle-text">
          <strong>Skip unchanged slides</strong>
          <span>
            {review.counts.unchanged === 0
              ? 'No unchanged slides in this import.'
              : allUnchangedExcluded
                ? `${review.counts.unchanged} unchanged slide${
                    review.counts.unchanged === 1 ? '' : 's'
                  } will reuse existing versions.`
                : someUnchangedExcluded
                  ? `${excludedUnchanged} of ${review.counts.unchanged} unchanged slides will reuse existing versions.`
                  : `All ${review.counts.unchanged} unchanged slide${
                      review.counts.unchanged === 1 ? '' : 's'
                    } will be included.`}
          </span>
        </span>
      </label>

      <div className="import-review__files">
        {review.files.map((file, fileIndex) => (
          <section
            className="import-review__file"
            aria-label={`Review ${file.fileName}`}
            key={`${file.fileName}-${fileIndex}`}
          >
            <div className="import-review__file-head">
              <h3 className="import-review__file-name">{file.fileName}</h3>
              <span className="import-review__file-count">
                {file.slides.length} slide{file.slides.length === 1 ? '' : 's'}
              </span>
            </div>

            {file.tagsAdded.length > 0 ? (
              <div className="import-review__file-tags">
                <span className="import-review__file-tags-label">Tags to add</span>
                <ul className="import-review__tag-list">
                  {file.tagsAdded.map((tag) => (
                    <li
                      className="import-review__tag"
                      data-tag-id={tag.id}
                      data-tag-created={tag.created ? 'true' : 'false'}
                      key={tag.id}
                    >
                      {tag.title}
                      {tag.created ? (
                        <span className="import-review__tag-new">new</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <ol className="import-review__slides">
              {file.slides.map((slide) => {
                const key = slideKey(fileIndex, slide.slideIndex);
                const included = !excluded.has(key);
                const incomingBytes = requests[fileIndex]?.bytes;
                const incomingSource: SlideSource = {
                  deckId: `import-review:${reviewKey}:${fileIndex}`,
                  index: slide.slideIndex,
                };
                const label =
                  slide.status === 'new'
                    ? 'New'
                    : slide.status === 'changed'
                      ? `Incoming${
                          slide.nextVersionNumber !== undefined
                            ? ` v${slide.nextVersionNumber}`
                            : ''
                        }`
                      : `Matches v${slide.existingVersionNumber ?? ''}`;
                const onExpand = () =>
                  setExpanded({ fileIndex, slideIndex: slide.slideIndex });
                return (
                  <li
                    className={`import-review__slide import-review__slide--${slide.status}${
                      included ? '' : ' is-excluded'
                    }`}
                    data-status={slide.status}
                    data-included={included ? 'true' : 'false'}
                    key={`${file.fileName}-${slide.slideIndex}`}
                  >
                    <div className="import-review__previews">
                      {slide.status === 'changed' ? (
                        <>
                          <PreviewShot
                            preview={slide.existingPreview}
                            source={slide.existingSource}
                            title={slide.existingTitle ?? slide.title}
                            label={`Existing${
                              slide.existingVersionNumber !== undefined
                                ? ` v${slide.existingVersionNumber}`
                                : ''
                            }`}
                            onExpand={onExpand}
                          />
                          <PreviewShot
                            preview={slide.preview}
                            source={incomingSource}
                            bytes={incomingBytes}
                            title={slide.title}
                            label={label}
                            onExpand={onExpand}
                          />
                        </>
                      ) : (
                        <PreviewShot
                          preview={slide.preview ?? slide.existingPreview}
                          source={incomingSource}
                          bytes={incomingBytes}
                          title={slide.title}
                          label={label}
                          onExpand={onExpand}
                        />
                      )}
                    </div>
                    <div className="import-review__info">
                      <div className="import-review__title-row">
                        <label
                          className="import-review__include"
                          title={included ? 'Included in import' : 'Excluded from import'}
                        >
                          <input
                            type="checkbox"
                            checked={included}
                            aria-label={`${
                              included ? 'Exclude' : 'Include'
                            } slide ${slide.title}`}
                            onChange={() => toggleSlide(key)}
                          />
                        </label>
                        <span className="import-review__slide-title">{slide.title}</span>
                        <span
                          className={`import-review__status import-review__status--${slide.status}`}
                        >
                          {STATUS_LABEL[slide.status]}
                        </span>
                      </div>
                      <span className="import-review__meta">
                        {included ? metaFor(slide) : 'Excluded — will not be imported'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>

      <div className="import-review__actions">
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={plannedCount === 0}
          onClick={confirm}
        >
          {confirmLabel}
        </button>
      </div>

      {expandedData ? (
        <ImportPreviewModal
          title={expandedData.title}
          existing={expandedData.existing}
          incoming={expandedData.incoming}
          onClose={() => setExpanded(null)}
        />
      ) : null}
    </div>
  );
}
