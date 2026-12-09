import { useEffect, useState } from 'react';
import type { VersionMode } from '../lib/selection.ts';
import {
  ChevronDownIcon,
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
    <aside className="panel export" aria-labelledby="export-title">
      <div className="export__head">
        <ExportIcon size={22} />
        <h2 className="export__title" id="export-title">
          Export
        </h2>
      </div>
      <p className="export__hint">
        Compose these slides into a PowerPoint deck.
      </p>

      <div className="export__card">
        <div className="export__row">
          <SlideStackIcon size={18} />
          <span>
            <strong>{selectedCount}</strong> slide{selectedCount === 1 ? '' : 's'} selected
            {selectedCount === 0 ? (
              <span className="export__row-sub">of {totalCount} in the library</span>
            ) : null}
          </span>
        </div>

        <div className="export__row export__row--select">
          <FileStackIcon size={18} />
          <span className="export__row-label">
            Including versions
            <span className="export__row-sub">
              {mode === 'latest'
                ? 'Latest version of each slide'
                : 'All saved versions per slide'}
            </span>
          </span>
          <select
            className="select"
            aria-label="Including versions"
            value={mode}
            onChange={(e) => onModeChange(e.target.value as VersionMode)}
          >
            <option value="latest">Latest only</option>
            <option value="withHistory">All versions</option>
          </select>
        </div>

        <div className="export__row">
          <PptxGlyph size={18} />
          <span className="export__row-label">
            Output
            <span className="export__row-sub">PowerPoint (.pptx)</span>
          </span>
          <ChevronDownIcon size={16} className="export__row-chevron" />
        </div>

        <div className="export__row">
          <FileIcon size={18} />
          <span className="export__row-label" style={{ flex: 1 }}>
            File name
            <input
              className="export__file"
              aria-label="File name"
              value={fileName}
              onChange={(e) => onFileNameChange(e.target.value)}
            />
          </span>
        </div>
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
    </aside>
  );
}
