import type { ImportReview, ImportReviewSlide } from '../lib/import.ts';
import type { IngestFailure } from '../lib/ingest.ts';
import type { SlidePreview } from '../lib/types.ts';
import { SlidePreviewCanvas } from './SlidePreview.tsx';
import { AlertIcon } from './icons.tsx';

interface ImportReviewPanelProps {
  review: ImportReview;
  failures: readonly IngestFailure[];
  skipUnchanged: boolean;
  onSkipUnchangedChange: (skip: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

const STATUS_LABEL: Record<ImportReviewSlide['status'], string> = {
  new: 'New',
  changed: 'Changed',
  unchanged: 'Unchanged',
};

function PreviewShot({
  preview,
  title,
  label,
}: {
  preview: SlidePreview | undefined;
  title: string;
  label: string;
}) {
  return (
    <span className="import-review__shot">
      <span
        className="import-review__shot-frame"
        role="img"
        aria-label={`${label} preview: ${title}`}
        style={preview ? { aspectRatio: `${preview.width} / ${preview.height}` } : undefined}
      >
        {preview ? (
          <SlidePreviewCanvas preview={preview} />
        ) : (
          <span className="import-review__shot-fallback">{title}</span>
        )}
      </span>
      <span className="import-review__shot-label">{label}</span>
    </span>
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
  failures,
  skipUnchanged,
  onSkipUnchangedChange,
  onConfirm,
  onCancel,
}: ImportReviewPanelProps) {
  const plannedCount =
    review.counts.new +
    review.counts.changed +
    (skipUnchanged ? 0 : review.counts.unchanged);
  const confirmLabel =
    plannedCount === 0
      ? 'Nothing to import'
      : `Import ${plannedCount} slide${plannedCount === 1 ? '' : 's'}`;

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
          type="checkbox"
          checked={skipUnchanged}
          disabled={review.counts.unchanged === 0}
          onChange={(event) => onSkipUnchangedChange(event.target.checked)}
        />
        <span className="import-review__toggle-text">
          <strong>Skip unchanged slides</strong>
          <span>
            {review.counts.unchanged === 0
              ? 'No unchanged slides in this import.'
              : `${review.counts.unchanged} unchanged slide${
                  review.counts.unchanged === 1 ? '' : 's'
                } will reuse existing versions.`}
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
              {file.slides.map((slide) => (
                <li
                  className={`import-review__slide import-review__slide--${slide.status}`}
                  data-status={slide.status}
                  key={`${file.fileName}-${slide.slideIndex}`}
                >
                  <div className="import-review__previews">
                    {slide.status === 'changed' ? (
                      <>
                        <PreviewShot
                          preview={slide.existingPreview}
                          title={slide.existingTitle ?? slide.title}
                          label={`Existing${
                            slide.existingVersionNumber !== undefined
                              ? ` v${slide.existingVersionNumber}`
                              : ''
                          }`}
                        />
                        <PreviewShot
                          preview={slide.preview}
                          title={slide.title}
                          label={`Incoming${
                            slide.nextVersionNumber !== undefined
                              ? ` v${slide.nextVersionNumber}`
                              : ''
                          }`}
                        />
                      </>
                    ) : (
                      <PreviewShot
                        preview={slide.preview ?? slide.existingPreview}
                        title={slide.title}
                        label={
                          slide.status === 'new'
                            ? 'New'
                            : `Matches v${slide.existingVersionNumber ?? ''}`
                        }
                      />
                    )}
                  </div>
                  <div className="import-review__info">
                    <div className="import-review__title-row">
                      <span className="import-review__slide-title">{slide.title}</span>
                      <span
                        className={`import-review__status import-review__status--${slide.status}`}
                      >
                        {STATUS_LABEL[slide.status]}
                      </span>
                    </div>
                    <span className="import-review__meta">{metaFor(slide)}</span>
                  </div>
                </li>
              ))}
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
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
