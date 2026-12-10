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
  AlertIcon,
  CloseIcon,
  ImportIcon,
  PptxGlyph,
  SplitIcon,
  TagIcon,
  SlideStackIcon,
} from './icons.tsx';
import { Drawer } from './Drawer.tsx';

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
  const [parsed, setParsed] = useState<{
    fileName: string;
    slides: ImportedSlide[];
    bytes: ArrayBuffer;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<ImportPosition>('end');
  const [versioning, setVersioning] = useState<ImportVersioning>('newVersions');
  const [tagChoice, setTagChoice] = useState<string>('unsorted');
  const inputRef = useRef<HTMLInputElement>(null);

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
      const bytes = await file.arrayBuffer();
      const slides = await readPptx(bytes);
      setParsed({ fileName: file.name, slides, bytes });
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
      bytes: parsed.bytes,
    });
    onClose();
  };

  return (
    <Drawer open={open} onClose={onClose} labelledBy="import-title">
      <header className="dialog__head">
        <span className="dialog__badge">
          <ImportIcon size={18} />
        </span>
        <div className="dialog__heading">
          <h2 className="dialog__title" id="import-title">
            Import slides
          </h2>
          <p className="dialog__subtitle">File a PowerPoint deck into the library.</p>
        </div>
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
        {error ? (
          <p className="alert" role="alert">
            <AlertIcon size={16} className="alert__icon" />
            <span>{error}</span>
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
          <span className="dropzone__icon">
            <PptxGlyph size={26} />
          </span>
          <span className="dropzone__text">
            {parsed ? 'Replace with another file' : 'Drag and drop a .pptx file here'}
          </span>
          <span className="dropzone__or">or</span>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => inputRef.current?.click()}
          >
            Choose file
          </button>
          <span className="dropzone__hint">.pptx or .pptm · files stay on this device</span>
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

        {parsed ? (
          <div className="import-summary">
            <span className="import-summary__title">
              <strong>{parsed.slides.length}</strong> slide
              {parsed.slides.length === 1 ? '' : 's'} ready from{' '}
              <strong>{parsed.fileName}</strong>
            </span>
            <span className="import-summary__list">
              {parsed.slides
                .slice(0, 3)
                .map((s) => s.title)
                .join(' · ')}
              {parsed.slides.length > 3 ? ' …' : ''}
            </span>
          </div>
        ) : null}

        <div className="import-options">
          <h3 className="import-options__title">Import options</h3>

          <div className="field-row">
            <label htmlFor="import-tag">
              <TagIcon size={16} />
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
              <SplitIcon size={16} />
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
              <SlideStackIcon size={16} />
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
        <span className="dialog__footer-note">
          {parsed ? 'Ready to file' : 'Waiting for a file'}
        </span>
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
    </Drawer>
  );
}

function trim(title: string): string {
  return title.length > 22 ? `${title.slice(0, 21)}…` : title;
}
