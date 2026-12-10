import { useCallback, useMemo, useState } from 'react';
import { planExport, toggleId, toggleTag, type VersionMode } from './lib/selection.ts';
import { buildPptxBlob, downloadBlob } from './lib/download.ts';
import { formatUpdatedAt } from './lib/format.ts';
import { SlidePicker, type SelectionFilter } from './components/SlidePicker.tsx';
import { ExportPanel } from './components/ExportPanel.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { BrandMark } from './components/BrandMark.tsx';
import { BRAND } from './brand.ts';
import {
  ChevronDownIcon,
  ImportIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SlideStackIcon,
  SlidesIcon,
} from './components/icons.tsx';
import { fileImportedSlides, type ImportRequest } from './lib/import.ts';
import { currentHash, recordSnapshot } from './lib/history.ts';
import { shortHash } from './lib/hash.ts';
import {
  activeLibrary,
  addLibrary,
  createCollection,
  selectLibrary,
  updateActive,
} from './lib/libraries.ts';

export function App() {
  const [collection, setCollection] = useState(() => createCollection());
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [filter, setFilter] = useState<SelectionFilter>('all');
  const [mode, setMode] = useState<VersionMode>('latest');
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [fileName, setFileName] = useState('Presentation.pptx');

  const repository = activeLibrary(collection);
  const hash = currentHash(repository);
  const currentSnapshot = repository.snapshots.at(-1) ?? null;

  const plan = useMemo(
    () => planExport(repository.slides, selected, mode, 'Presentation'),
    [repository, selected, mode],
  );

  const slides = useMemo(() => {
    const base =
      filter === 'selected'
        ? repository.slides.filter((s) => selected.has(s.id))
        : repository.slides;
    const needle = query.trim().toLowerCase();
    if (needle === '') return base;
    return base.filter((slide) => {
      const latest = slide.versions[slide.versions.length - 1];
      return latest ? latest.title.toLowerCase().includes(needle) : false;
    });
  }, [repository, filter, selected, query]);

  const handleToggle = useCallback((id: string) => {
    setSelected((prev) => toggleId(prev, id));
  }, []);

  const handleToggleTag = useCallback(
    (tagId: string) => {
      setSelected((prev) => toggleTag(prev, repository.slides, tagId));
    },
    [repository],
  );

  const handleExport = useCallback(async () => {
    if (plan.slides.length === 0) return;
    setExporting(true);
    try {
      const blob = await buildPptxBlob(plan.slides);
      downloadBlob(blob, fileName.trim() || plan.fileName);
      setNotice(
        `Exported ${plan.slideCount} slide${plan.slideCount === 1 ? '' : 's'} as a deck.`,
      );
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  }, [plan, fileName]);

  const handleImport = useCallback((request: ImportRequest) => {
    setCollection((prev) =>
      updateActive(prev, (library) =>
        recordSnapshot(
          fileImportedSlides(library, request),
          `Import: ${request.fileName}`,
        ),
      ),
    );
    setNotice(
      `Filed ${request.slides.length} slide${request.slides.length === 1 ? '' : 's'} from ${request.fileName} into the library.`,
    );
  }, []);

  const handleSelectLibrary = useCallback((id: string) => {
    setCollection((prev) => selectLibrary(prev, id));
    setSelected(new Set());
  }, []);

  const handleNewLibrary = useCallback(() => {
    setCollection((prev) => addLibrary(prev, `Library ${prev.libraries.length + 1}`));
    setSelected(new Set());
  }, []);

  return (
    <div className="app">
      <nav className="rail" aria-label="Main">
        <div className="rail__brand">
          <BrandMark size={28} />
          <span className="rail__brand-text">
            <span className="rail__name">{BRAND.name}</span>
            <span className="rail__tagline">{BRAND.tagline}</span>
          </span>
        </div>

        <button type="button" className="rail__item" aria-current="page">
          <SlidesIcon size={18} />
          Slides
        </button>

        <div className="rail__divider" />

        <button type="button" className="rail__item">
          <SettingsIcon size={18} />
          Settings
        </button>

        <div className="rail__footer">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <SlideStackIcon size={22} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>{repository.name}</div>
              <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
                {repository.slides.length} slides · {repository.snapshots.length} snapshots
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
                Updated {formatUpdatedAt(repository.updatedAt)}
              </div>
            </div>
          </div>
        </div>
      </nav>

      <div className="main">
        <header className="header">
          <label className="header__file">
            <SlideStackIcon size={17} />
            <span className="sr-only">Library</span>
            <select
              className="header__library"
              value={repository.id}
              onChange={(event) => handleSelectLibrary(event.target.value)}
            >
              {collection.libraries.map((library) => (
                <option key={library.id} value={library.id}>
                  {library.name}
                </option>
              ))}
            </select>
            <ChevronDownIcon size={15} />
          </label>
          <button
            type="button"
            className="icon-btn icon-btn--subtle"
            aria-label="New library"
            title="New library"
            onClick={handleNewLibrary}
          >
            <PlusIcon size={16} />
          </button>
          <span
            className="header__chip header__hash"
            title={currentSnapshot ? `Snapshot ${hash}` : 'Not yet snapshotted'}
          >
            {shortHash(hash)}
          </span>

          <label className="header__search">
            <SearchIcon size={16} />
            <span className="sr-only">Search slides</span>
            <input
              type="search"
              placeholder="Search slides…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>

          <button
            type="button"
            className="btn btn--ghost header__import"
            onClick={() => setImportOpen(true)}
          >
            <ImportIcon size={16} />
            Import
          </button>
        </header>

        <div className="workspace">
          <SlidePicker
            repository={repository}
            slides={slides}
            selected={selected}
            filter={filter}
            onFilterChange={setFilter}
            onToggle={handleToggle}
            onToggleTag={handleToggleTag}
          />

          <ExportPanel
            selectedCount={plan.sourceCount}
            totalCount={repository.slides.length}
            mode={mode}
            onModeChange={setMode}
            fileName={fileName}
            onFileNameChange={setFileName}
            onExport={() => void handleExport()}
            exporting={exporting}
          />
        </div>
      </div>

      <ImportDialog
        open={importOpen}
        slideNumbers={repository.slides.map((slide) => ({
          id: slide.id,
          number: slide.number,
          title: slide.versions[slide.versions.length - 1]?.title ?? '',
        }))}
        tags={repository.tags}
        onClose={() => setImportOpen(false)}
        onImport={handleImport}
      />

      {notice ? (
        <div className="toast" role="status">
          {notice}
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss"
            style={{ color: '#fff', width: 24, height: 24 }}
            onClick={() => setNotice(null)}
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
