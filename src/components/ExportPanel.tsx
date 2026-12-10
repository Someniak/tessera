import { useEffect, useState } from 'react';
import type { VersionMode } from '../lib/selection.ts';
import {
  ExportIcon,
  FileIcon,
  FileStackIcon,
  PptxGlyph,
  SlideStackIcon,
} from './icons.tsx';

interface ExportPanelProps {
  selectedCount: number;
  totalCount: number;
  mode: VersionMode;
  onModeChange: (mode: VersionMode) => void;
  fileName: string;
  onFileNameChange: (name: string) => void;
  onExport: () => void;
  exporting: boolean;
}

export function ExportPanel({
  selectedCount,
  totalCount,
  mode,
  onModeChange,
  fileName,
  onFileNameChange,
  onExport,
  exporting,
}: ExportPanelProps) {
  const [busyLabel, setBusyLabel] = useState('Preparing…');

  useEffect(() => {
    if (!exporting) return;
    const timer = setTimeout(() => setBusyLabel('Writing .pptx…'), 400);
    return () => clearTimeout(timer);
  }, [exporting]);

  const disabled = selectedCount === 0 || exporting;

  return (
    <div className="export">
      <div className="export__card">
        <div className="export__row">
          <span className="export__icon">
            <SlideStackIcon size={17} />
          </span>
          <span className="export__row-label">
            <span className="export__row-title">
              {selectedCount === 0 ? 'No slides selected' : (
                <>
                  <strong>{selectedCount}</strong> slide{selectedCount === 1 ? '' : 's'} selected
                </>
              )}
            </span>
            <span className="export__row-sub">
              {selectedCount === 0
                ? `Pick from ${totalCount} slide${totalCount === 1 ? '' : 's'} in the library`
                : `of ${totalCount} in the library`}
            </span>
          </span>
        </div>

        <div className="export__row export__row--select">
          <span className="export__icon">
            <FileStackIcon size={17} />
          </span>
          <span className="export__row-label">
            <span className="export__row-title">Versions</span>
            <span className="export__row-sub">
              {mode === 'latest'
                ? 'Latest version of each slide'
                : 'Every saved version, oldest first'}
            </span>
          </span>
          <select
            className="select select--compact"
            aria-label="Including versions"
            value={mode}
            onChange={(e) => onModeChange(e.target.value as VersionMode)}
          >
            <option value="latest">Latest only</option>
            <option value="withHistory">All versions</option>
          </select>
        </div>

        <div className="export__row">
          <span className="export__icon">
            <PptxGlyph size={17} />
          </span>
          <span className="export__row-label">
            <span className="export__row-title">Format</span>
            <span className="export__row-sub">PowerPoint presentation</span>
          </span>
          <span className="export__value">.pptx</span>
        </div>

        <label className="export__row export__row--field">
          <span className="export__icon">
            <FileIcon size={17} />
          </span>
          <span className="export__row-label">
            <span className="export__row-title">File name</span>
            <input
              className="export__file"
              value={fileName}
              onChange={(e) => onFileNameChange(e.target.value)}
            />
          </span>
        </label>
      </div>

      <button
        type="button"
        className="btn btn--primary btn--block"
        disabled={disabled}
        onClick={onExport}
      >
        <ExportIcon size={17} />
        {exporting
          ? busyLabel
          : `Export ${selectedCount} slide${selectedCount === 1 ? '' : 's'}`}
      </button>

      <p className="export__note">
        Slides are copied into a new file. Nothing in the library changes, and the deck is not
        stored — export again whenever you need it.
      </p>
    </div>
  );
}
