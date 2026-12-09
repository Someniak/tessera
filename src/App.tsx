import { useCallback, useMemo, useState } from 'react';
import { buildRepository, DEFAULT_SELECTION } from './data/demoRepository.ts';
import type { SlideRepository } from './lib/types.ts';
import { planExport, toggleId, toggleTag, type VersionMode } from './lib/selection.ts';
import { buildPptxBlob, downloadBlob } from './lib/download.ts';
import { formatUpdatedAt } from './lib/format.ts';
import { SlidePicker, type SelectionFilter } from './components/SlidePicker.tsx';
import { ExportPanel } from './components/ExportPanel.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { VersionsView } from './components/VersionsView.tsx';
import { BrandMark } from './components/BrandMark.tsx';
import { BRAND } from './brand.ts';
import {
  BellIcon,
  ChevronDownIcon,
  ExportIcon,
  HelpIcon,
  HistoryIcon,
  ImportIcon,
  SearchIcon,
  SettingsIcon,
  SlideStackIcon,
  SlidesIcon,
  VersionsIcon,
} from './components/icons.tsx';
import { fileImportedSlides, type ImportRequest } from './lib/import.ts';
import { restoreVersion } from './lib/versions.ts';

type View = 'slides' | 'versions';

const NAV = [
  { id: 'slides', label: 'Slides', Icon: SlidesIcon },
  { id: 'versions', label: 'Versions', Icon: VersionsIcon },
] as const satisfies readonly { id: View; label: string; Icon: typeof SlidesIcon }[];

export function App() {
  const [repository, setRepository] = useState<SlideRepository>(() => buildRepository());
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(DEFAULT_SELECTION),
  );
  const [filter, setFilter] = useState<SelectionFilter>('all');
  const [mode, setMode] = useState<VersionMode>('latest');
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [fileName, setFileName] = useState('Presentation.pptx');
  const [view, setView] = useState<View>('slides');
  const [versionSlideId, setVersionSlideId] = useState<string | null>(null);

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

  const handleRestore = useCallback((slideId: string, versionNumber: number) => {
    setRepository((prev) => {
      const { repository: next, restored } = restoreVersion(prev, slideId, versionNumber);
      setNotice(
        restored
          ? `Restored v${versionNumber} as v${restored.version}.`
          : 'That version is already current.',
      );
      return next;
    });
  }, []);

  const handleImport = useCallback((request: ImportRequest) => {
    setRepository((prev) => fileImportedSlides(prev, request));
    setNotice(
      `Filed ${request.slides.length} slide${request.slides.length === 1 ? '' : 's'} from ${request.fileName} into the library.`,
    );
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

        {NAV.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className="rail__item"
            aria-current={view === id ? 'page' : undefined}
            onClick={() => setView(id)}
          >
            <Icon size={18} />
            {label}
          </button>
        ))}

        <div className="rail__divider" />

        <button type="button" className="rail__item">
          <ExportIcon size={18} />
          Export
        </button>

        <button
          type="button"
          className="rail__item"
          onClick={() => setImportOpen(true)}
        >
          <ImportIcon size={18} />
          Import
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
                {repository.slides.length} slides · v{repository.version}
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
          <div className="header__file">
            <SlideStackIcon size={17} />
            {repository.name}
            <ChevronDownIcon size={15} />
          </div>
          <span className="header__chip">v{repository.version} (current)</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Version history"
            aria-current={view === 'versions' ? 'page' : undefined}
            onClick={() => setView('versions')}
          >
            <HistoryIcon size={18} />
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

          <div className="header__actions">
            <button type="button" className="icon-btn" aria-label="Notifications">
              <BellIcon size={18} />
            </button>
            <button type="button" className="icon-btn" aria-label="Help">
              <HelpIcon size={18} />
            </button>
            <span className="avatar" aria-hidden>
              SC
            </span>
          </div>
        </header>

        {view === 'slides' ? (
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
        ) : (
          <div className="workspace workspace--single">
            <VersionsView
              repository={repository}
              onRestore={handleRestore}
              {...(versionSlideId === null ? {} : { slide: repository.slides.find((s) => s.id === versionSlideId) })}
              onSelectSlide={setVersionSlideId}
            />
          </div>
        )}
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
