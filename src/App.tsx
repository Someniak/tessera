import { useCallback, useMemo, useState } from 'react';
import { planExport, toggleId, toggleTag, type VersionMode } from './lib/selection.ts';
import { buildPptxBlob, downloadBlob } from './lib/download.ts';
import { SlidePicker, type SelectionFilter } from './components/SlidePicker.tsx';
import { ExportPanel } from './components/ExportPanel.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { BrandMark } from './components/BrandMark.tsx';
import { BRAND } from './brand.ts';
import {
  CloseIcon,
  ExportIcon,
  ImportIcon,
  PlusIcon,
  SearchIcon,
} from './components/icons.tsx';
import { fileImportedSlides, type ImportRequest } from './lib/import.ts';
import { recordSnapshot } from './lib/history.ts';
import { activeLibrary, addLibrary, createCollection, selectLibrary, updateActive } from './lib/libraries.ts';
import { LibrarySwitcher } from './components/LibrarySwitcher.tsx';
import { Drawer } from './components/Drawer.tsx';

export function App() {
  const [collection, setCollection] = useState(() => createCollection());
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [filter, setFilter] = useState<SelectionFilter>('all');
  const [mode, setMode] = useState<VersionMode>('latest');
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [fileName, setFileName] = useState('Presentation.pptx');

  const repository = activeLibrary(collection);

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
      <div className={`main${importOpen || exportOpen ? ' main--drawer' : ''}`}>
        <header className="header">
          <div className="header__brand">
            <BrandMark size={24} />
            <span className="header__brand-name">{BRAND.name}</span>
          </div>

          <div className="header__library">
            <LibrarySwitcher 
              libraries={collection.libraries} 
              activeId={repository.id} 
              onSelect={handleSelectLibrary} 
            />
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--subtle"
            aria-label="New library"
            title="New library"
            onClick={handleNewLibrary}
          >
            <PlusIcon size={16} />
          </button>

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
            onClick={() => {
              setExportOpen(false);
              setImportOpen(true);
            }}
          >
            <ImportIcon size={16} />
            <span className="btn__label">Import</span>
          </button>

          <button
            type="button"
            className="btn btn--primary header__export"
            onClick={() => {
              setImportOpen(false);
              setExportOpen(true);
            }}
          >
            <ExportIcon size={16} />
            <span className="btn__label">Export</span>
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

        <Drawer open={exportOpen} onClose={() => setExportOpen(false)} labelledBy="export-title">
          <header className="dialog__head">
            <ExportIcon size={22} />
            <h2 className="dialog__title" id="export-title">
              Export
            </h2>
            <button
              type="button"
              className="icon-btn dialog__close"
              aria-label="Close"
              onClick={() => setExportOpen(false)}
            >
              <CloseIcon size={18} />
            </button>
          </header>
          <div className="drawer__body">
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
        </Drawer>
      </div>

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
