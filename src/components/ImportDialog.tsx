import { useEffect, useRef, useState } from 'react';
import type { ImportedSlide, Tag } from '../lib/types.ts';
import {
  type ImportPosition,
  type ImportRequest,
  type ImportTags,
  type ImportVersioning,
} from '../lib/import.ts';
import { readPptx } from '../lib/pptx/read.ts';
import {
  CloseIcon,
  ImportIcon,
  PptxGlyph,
  SplitIcon,
  TagIcon,
  SlideStackIcon,
} from './icons.tsx';

interface ImportDialogProps {
  open: boolean;
  /** Existing slides, used to populate the "file after" choices. */
  slideNumbers: { id: string; number: number; title: string }[];
  /** Tags that imported slides can be filed under. */
  tags: Tag[];
  onClose: () => void;
  onImport: (request: ImportRequest) => void;
}

export function ImportDialog({ open, slideNumbers, tags, onClose, onImport }: ImportDialogProps) {
  const [dragging, setDragging] = useState(false);
  const [parsed, setParsed] = useState<{ fileName: string; slides: ImportedSlide[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<ImportPosition>('end');
  const [versioning, setVersioning] = useState<ImportVersioning>('newVersions');
  const [tagChoice, setTagChoice] = useState<string>('unsorted');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) return;
    setDragging(false);
    setParsed(null);
    setError(null);
    setPosition('end');
    setVersioning('newVersions');
    setTagChoice('unsorted');
  }, [open]);

  if (!open) return null;

  const accept = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!/\.pptx?$/i.test(file.name) && !/\.pptm$/i.test(file.name)) {
      setError('Choose a .pptx file. Other formats are not supported yet.');
      return;
    }
    try {
      const slides = await readPptx(file);
      setParsed({ fileName: file.name, slides });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read that file.');
      setParsed(null);
    }
  };

  const submit = () => {
    if (!parsed) return;
    const tagsValue: ImportTags = tagChoice === 'unsorted' ? 'unsorted' : { tagId: tagChoice };
    onImport({
      slides: parsed.slides,
      position,
      versioning,
      tags: tagsValue,
      fileName: parsed.fileName,
    });
    onClose();
  };

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <header className="dialog__head">
          <ImportIcon size={22} />
          <h2 className="dialog__title" id="import-title">
            Import slides
          </h2>
          <button
            type="button"
            className="icon-btn dialog__close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="dialog__body">
          <p className="dialog__hint">
            File slides from a PowerPoint deck into the slide library.
          </p>

          {error ? (
            <p className="alert" role="alert">
              {error}
            </p>
          ) : null}

          {parsed ? (
            <p className="import-summary">
              <strong>{parsed.slides.length}</strong> slide
              {parsed.slides.length === 1 ? '' : 's'} ready from{' '}
              <strong>{parsed.fileName}</strong>
              <br />
              <span className="export__row-sub">
                {parsed.slides
                  .slice(0, 3)
                  .map((s) => s.title)
                  .join(' · ')}
                {parsed.slides.length > 3 ? ' …' : ''}
              </span>
            </p>
          ) : null}

          <div
            className="dropzone"
            data-active={dragging}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void accept(event.dataTransfer.files[0]);
            }}
          >
            <PptxGlyph size={40} />
            <span className="dropzone__text">Drag and drop a .pptx file here</span>
            <span className="dropzone__or">or</span>
            <button type="button" className="btn btn--ghost" onClick={() => inputRef.current?.click()}>
              Choose file
            </button>
            <input
              ref={inputRef}
              type="file"
              className="sr-only"
              accept=".pptx,.pptm,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              onChange={(event) => {
                void accept(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>

          <div className="import-options">
            <h3 className="import-options__title">Import options</h3>

            <div className="field-row">
              <label htmlFor="import-tag">
                <TagIcon size={17} />
                File under tag
              </label>
              <select
                id="import-tag"
                value={tagChoice}
                onChange={(e) => setTagChoice(e.target.value)}
              >
                <option value="unsorted">Unsorted</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-row">
              <label htmlFor="import-versioning">
                <SplitIcon size={17} />
                Versioning
              </label>
              <select
                id="import-versioning"
                value={versioning}
                onChange={(e) => setVersioning(e.target.value as ImportVersioning)}
              >
                <option value="newVersions">Create new versions</option>
                <option value="replace">Add as new slides</option>
              </select>
            </div>

            <div className="field-row">
              <label htmlFor="import-position">
                <SlideStackIcon size={17} />
                File after
              </label>
              <select
                id="import-position"
                value={position}
                onChange={(e) => setPosition(e.target.value as ImportPosition)}
              >
                <option value="end">End of pool</option>
                <option value="start">Start of pool</option>
                {slideNumbers.map((slide) => (
                  <option key={slide.id} value={`after:${slide.id}`}>
                    {trim(slide.title)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <footer className="dialog__footer">
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={!parsed}
            onClick={submit}
          >
            Import
          </button>
        </footer>
      </div>
    </div>
  );
}

function trim(title: string): string {
  return title.length > 22 ? `${title.slice(0, 21)}…` : title;
}
