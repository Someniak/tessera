import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { planExport, toggleId, toggleTag, type VersionMode } from './lib/selection.ts';
import { buildDeck, downloadBlob } from './lib/download.ts';
import { SlidePicker, type SelectionFilter } from './components/SlidePicker.tsx';
import { ExportPanel } from './components/ExportPanel.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { WorkspacePanel } from './components/WorkspacePanel.tsx';
import { SaveStatusIcon, type SaveTone } from './components/SaveStatus.tsx';
import { BrandMark } from './components/BrandMark.tsx';
import { BRAND } from './brand.ts';
import {
  ArchiveIcon,
  AlertIcon,
  CheckIcon,
  CloseIcon,
  ExportIcon,
  ImportIcon,
  PlusIcon,
  SearchIcon,
} from './components/icons.tsx';
import { StorageBanner, type StorageIssue } from './components/StorageBanner.tsx';
import { fileImportedSlides, adoptSlideIds, type ImportRequest } from './lib/import.ts';
import { recordSnapshot } from './lib/history.ts';
import {
  activeLibrary,
  addLibrary,
  createCollection,
  removeLibrary,
  renameLibrary,
  selectLibrary,
  updateActive,
} from './lib/libraries.ts';
import { adoptDecks, getAllDecks, storeDeck } from './lib/decks.ts';
import { adoptLibraryIds } from './data/repository.ts';
import {
  clearBackupHandle,
  clearPersistedCollection,
  loadBackupHandle,
  loadPersistedState,
  saveBackupHandle,
  saveCollection,
  saveDeck,
} from './lib/persistence.ts';
import {
  pickBackupFile,
  queryBackupPermission,
  requestBackupPermission,
  supportsAutoBackup,
  writeWorkspaceFile,
  type BackupState,
} from './lib/file-system.ts';
import { buildWorkspaceBundle, mergeWorkspace, readWorkspaceBundle } from './lib/workspace.ts';
import { LibrarySwitcher } from './components/LibrarySwitcher.tsx';
import { Drawer } from './components/Drawer.tsx';

interface Notice {
  id: number;
  message: string;
  tone: 'success' | 'error';
}

export function App() {
  const [collection, setCollection] = useState(() => createCollection());
  const [hydrated, setHydrated] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [filter, setFilter] = useState<SelectionFilter>('all');
  const [mode, setMode] = useState<VersionMode>('latest');
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceBusy, setWorkspaceBusy] = useState<'export' | 'import' | null>(null);
  const [backupHandle, setBackupHandle] = useState<FileSystemFileHandle | null>(null);
  const [backupState, setBackupState] = useState<BackupState>('off');
  const [backupWriting, setBackupWriting] = useState(false);
  const [backupSavedAt, setBackupSavedAt] = useState<string | null>(null);
  const [storageIssue, setStorageIssue] = useState<StorageIssue | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const collectionRef = useRef(collection);
  const backupWritingRef = useRef(false);
  const backupPendingRef = useRef(false);
  const backupSuspendedRef = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [query, setQuery] = useState('');
  const [fileName, setFileName] = useState('Presentation.pptx');
  const searchRef = useRef<HTMLInputElement>(null);

  const repository = activeLibrary(collection);
  const drawerOpen = importOpen || exportOpen || workspaceOpen;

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

  const pushNotice = useCallback((message: string, tone: Notice['tone'] = 'success') => {
    setNotice({ id: Date.now(), message, tone });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Browser tests append ?fresh=1 so each run starts from an empty library.
  const persistenceOff = new URLSearchParams(window.location.search).has('fresh');
  const persistenceErrorShown = useRef(false);

  // Keep async handlers (workspace import, auto-backup) on the latest state.
  useEffect(() => {
    collectionRef.current = collection;
  }, [collection]);

  const writeBackup = useCallback(
    async (handle: FileSystemFileHandle): Promise<void> => {
      if (backupWritingRef.current) {
        backupPendingRef.current = true;
        return;
      }
      backupWritingRef.current = true;
      setBackupWriting(true);
      try {
        const blob = await buildWorkspaceBundle(collectionRef.current);
        await writeWorkspaceFile(handle, blob);
        setBackupSavedAt(new Date().toISOString());
        setBackupState('ready');
      } catch {
        setBackupState('error');
        pushNotice(
          'Auto-backup could not write the workspace file. Open Workspace to reconnect or choose a new file.',
          'error',
        );
      } finally {
        backupWritingRef.current = false;
        setBackupWriting(false);
        if (backupPendingRef.current) {
          backupPendingRef.current = false;
          void writeBackup(handle);
        }
      }
    },
    [pushNotice],
  );

  useEffect(() => {
    if (persistenceOff) {
      setHydrated(true);
      return;
    }
    let cancelled = false;
    void loadPersistedState()
      .then((result) => {
        if (cancelled) return;
        if (result.status === 'loaded' && result.state) {
          adoptDecks(result.state.decks);
          adoptLibraryIds(result.state.collection.libraries.map((library) => library.id));
          adoptSlideIds(result.state.collection.libraries.flatMap((library) => library.slides));
          setCollection(result.state.collection);
        } else if (result.status === 'invalid') {
          setStorageIssue({ kind: 'invalid', raw: result.raw });
          // Do not let a stored auto-backup resume and overwrite a good file
          // with the empty recovery state. Clear it; the user can re-select.
          backupSuspendedRef.current = true;
          setBackupHandle(null);
          setBackupState('off');
          void clearBackupHandle().catch(() => {});
        } else if (result.status === 'unavailable') {
          setStorageIssue({ kind: 'unavailable' });
        }
      })
      .catch(() => {
        if (!cancelled) setStorageIssue({ kind: 'unavailable' });
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [persistenceOff]);

  useEffect(() => {
    if (!hydrated || persistenceOff || storageIssue) return;
    const timer = setTimeout(() => {
      void saveCollection(collection)
        .then(() => {
          setSaveFailed(false);
          persistenceErrorShown.current = false;
        })
        .catch(() => {
          setSaveFailed(true);
          if (persistenceErrorShown.current) return;
          persistenceErrorShown.current = true;
          pushNotice(
            'Library changes could not be saved in this browser. Open Workspace to download a backup.',
            'error',
          );
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [collection, hydrated, persistenceOff, storageIssue, pushNotice]);

  // Best-effort flush if the tab is hidden or closed inside the debounce window.
  useEffect(() => {
    if (!hydrated || persistenceOff || storageIssue) return;
    const flush = () => {
      void saveCollection(collectionRef.current).catch(() => {});
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hydrated, persistenceOff, storageIssue]);

  useEffect(() => {
    if (persistenceOff || storageIssue?.kind === 'invalid' || backupSuspendedRef.current) return;
    let cancelled = false;
    void loadBackupHandle()
      .then(async (handle) => {
        if (cancelled || !handle) return;
        setBackupHandle(handle);
        const permission = await queryBackupPermission(handle);
        if (cancelled) return;
        setBackupState(
          permission === 'granted'
            ? 'ready'
            : permission === 'prompt'
              ? 'needs-permission'
              : 'error',
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [persistenceOff, storageIssue]);

  useEffect(() => {
    if (
      !hydrated ||
      persistenceOff ||
      storageIssue?.kind === 'invalid' ||
      backupState !== 'ready' ||
      !backupHandle
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void writeBackup(backupHandle);
    }, 1200);
    return () => clearTimeout(timer);
  }, [collection, hydrated, persistenceOff, storageIssue, backupState, backupHandle, writeBackup]);

  // "/" focuses search, the way most library and editor tools behave.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = document.activeElement;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
      const built = await buildDeck(plan.slides);
      downloadBlob(built.blob, fileName.trim() || plan.fileName);
      const count = `${plan.slideCount} slide${plan.slideCount === 1 ? '' : 's'}`;
      pushNotice(
        !built.lossless
          ? `Exported ${count} as a deck.`
          : built.mixedSizes
            ? `Exported ${count}, original formatting preserved. The selection mixes page sizes, so PowerPoint uses the first slide's size.`
            : `Exported ${count} with original formatting preserved.`,
      );
    } catch (cause) {
      pushNotice(cause instanceof Error ? cause.message : 'Export failed.', 'error');
    } finally {
      setExporting(false);
    }
  }, [plan, fileName, pushNotice]);

  const handleImport = useCallback(
    (request: ImportRequest) => {
      const deck = request.bytes ? storeDeck(request.fileName, request.bytes) : undefined;
      if (deck && !persistenceOff) {
        void saveDeck(deck).catch(() => {
          if (persistenceErrorShown.current) return;
          persistenceErrorShown.current = true;
          pushNotice('The imported file could not be saved for reloads.', 'error');
        });
      }
      const deckId = deck?.id;
      setCollection((prev) =>
        updateActive(prev, (library) =>
          recordSnapshot(
            fileImportedSlides(library, { ...request, deckId }),
            `Import: ${request.fileName}`,
          ),
        ),
      );
      pushNotice(
        `Filed ${request.slides.length} slide${request.slides.length === 1 ? '' : 's'} from ${request.fileName} into the library.`,
      );
    },
    [persistenceOff, pushNotice],
  );

  const handleSelectLibrary = useCallback((id: string) => {
    setCollection((prev) => selectLibrary(prev, id));
    setSelected(new Set());
  }, []);

  const handleNewLibrary = useCallback(() => {
    setCollection((prev) => addLibrary(prev, `Library ${prev.libraries.length + 1}`));
    setSelected(new Set());
  }, []);

  const handleWorkspaceExport = useCallback(async () => {
    setWorkspaceBusy('export');
    try {
      const blob = await buildWorkspaceBundle(collection);
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `tessera-workspace-${stamp}.zip`);
      pushNotice('Workspace bundle downloaded.');
    } catch {
      pushNotice('Could not create the workspace bundle.', 'error');
    } finally {
      setWorkspaceBusy(null);
    }
  }, [collection, pushNotice]);

  const handleWorkspaceImport = useCallback(
    async (file: File) => {
      setWorkspaceBusy('import');
      try {
        const contents = await readWorkspaceBundle(file);
        const merged = mergeWorkspace(collectionRef.current, contents);
        if (!persistenceOff) {
          for (const deck of merged.decks) {
            void saveDeck(deck).catch(() => {
              if (persistenceErrorShown.current) return;
              persistenceErrorShown.current = true;
              pushNotice('An imported deck could not be saved for reloads.', 'error');
            });
          }
        }
        setCollection(merged.collection);
        setSelected(new Set());
        pushNotice(
          `Imported ${merged.addedLibraries} librar${merged.addedLibraries === 1 ? 'y' : 'ies'} with ${merged.addedSlides} slide${merged.addedSlides === 1 ? '' : 's'}.`,
        );
      } catch (error) {
        pushNotice(
          error instanceof Error ? error.message : 'Could not import the workspace.',
          'error',
        );
      } finally {
        setWorkspaceBusy(null);
      }
    },
    [persistenceOff, pushNotice],
  );

  const handleRenameLibrary = useCallback((id: string, name: string) => {
    setCollection((previous) => renameLibrary(previous, id, name));
  }, []);

  const handleDeleteLibrary = useCallback((id: string) => {
    setCollection((previous) => removeLibrary(previous, id));
    setSelected(new Set());
  }, []);

  const handleDownloadRecovered = useCallback(() => {
    if (storageIssue?.kind !== 'invalid' || storageIssue.raw == null) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(storageIssue.raw, null, 2)], {
      type: 'application/json',
    });
    downloadBlob(blob, `tessera-recovered-${stamp}.json`);
  }, [storageIssue]);

  const handleStartFresh = useCallback(async () => {
    if (
      !window.confirm(
        'Discard the unreadable saved library and start saving the current workspace?',
      )
    ) {
      return;
    }
    try {
      await clearPersistedCollection();
      setStorageIssue(null);
      pushNotice('Local saving is available again.');
    } catch {
      pushNotice('Could not reset local storage.', 'error');
    }
  }, [pushNotice]);

  const handleSetupBackup = useCallback(async () => {
    try {
      const handle = await pickBackupFile();
      if (!handle) return;
      try {
        await saveBackupHandle(handle);
      } catch {
        // The handle is remembered for this session only; the file still works.
      }
      backupSuspendedRef.current = false;
      setBackupHandle(handle);
      setBackupState('ready');
      pushNotice('Auto-backup is on. Changes write to the chosen file.');
    } catch {
      setBackupState('error');
      pushNotice('Could not set up auto-backup. Check the file permission and try again.', 'error');
    }
  }, [pushNotice]);

  const handleReconnectBackup = useCallback(async () => {
    if (!backupHandle) return;
    try {
      const permission = await requestBackupPermission(backupHandle);
      if (permission === 'granted') {
        setBackupState('ready');
        pushNotice('Auto-backup reconnected.');
      } else {
        setBackupState('needs-permission');
        pushNotice('Auto-backup still needs write permission.', 'error');
      }
    } catch {
      setBackupState('error');
      pushNotice('Could not reconnect auto-backup.', 'error');
    }
  }, [backupHandle, pushNotice]);

  const handleDisableBackup = useCallback(async () => {
    try {
      await clearBackupHandle();
    } catch {
      // Turning it off for this session is still useful if the handle cannot be cleared.
    }
    setBackupHandle(null);
    setBackupState('off');
    setBackupSavedAt(null);
    pushNotice('Auto-backup is off.');
  }, [pushNotice]);

  const openWorkspace = useCallback(() => {
    setImportOpen(false);
    setExportOpen(false);
    setWorkspaceOpen(true);
  }, []);

  const openImport = useCallback(() => {
    setExportOpen(false);
    setWorkspaceOpen(false);
    setImportOpen(true);
  }, []);

  const saveLabel = persistenceOff
    ? 'Session only'
    : storageIssue
      ? storageIssue.kind === 'invalid'
        ? 'Storage needs attention'
        : 'Storage unavailable'
      : saveFailed
        ? 'Local save failed'
        : backupWriting
          ? 'Backing up…'
          : backupState === 'ready'
            ? 'Backup on'
            : backupState === 'needs-permission'
              ? 'Backup needs permission'
              : backupState === 'error'
                ? 'Backup needs attention'
                : 'Saved locally';

  const saveTone: SaveTone = persistenceOff
    ? 'local'
    : storageIssue || saveFailed
      ? 'error'
      : backupWriting
        ? 'busy'
        : backupState === 'ready'
          ? 'ok'
          : backupState === 'off'
            ? 'local'
            : backupState === 'error'
              ? 'error'
              : 'warn';

  const saveShortLabel = persistenceOff
    ? 'Session'
    : storageIssue || saveFailed
      ? 'Attention'
      : backupWriting
        ? 'Saving'
        : backupState === 'ready'
          ? 'Backup on'
          : backupState === 'needs-permission'
            ? 'Permission'
            : backupState === 'error'
              ? 'Attention'
              : 'Saved';

  if (!hydrated) {
    return (
      <div className="boot" role="status">
        Loading library…
      </div>
    );
  }

  return (
    <div className="app">
      <a className="skip-link" href="#library">
        Skip to slide library
      </a>

      <div className={`main${drawerOpen ? ' main--drawer' : ''}`}>
        <header className="header">
          <div className="header__brand">
            <BrandMark size={28} />
            <span className="header__wordmark">
              <span className="header__brand-name">{BRAND.name}</span>
              <span className="header__brand-tag">{BRAND.tagline}</span>
            </span>
          </div>

          <span className="header__divider" aria-hidden />

          <div className="header__library">
            <LibrarySwitcher
              libraries={collection.libraries}
              activeId={repository.id}
              onSelect={handleSelectLibrary}
            />
            <button
              type="button"
              className="icon-btn icon-btn--sm icon-btn--onDark"
              aria-label="New library"
              title="New library"
              onClick={handleNewLibrary}
            >
              <PlusIcon size={16} />
            </button>
          </div>

          <div className="header__spacer" />

          <label className="search">
            <SearchIcon size={16} className="search__icon" />
            <span className="sr-only">Search slides</span>
            <input
              ref={searchRef}
              type="search"
              placeholder="Search slides…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setQuery('');
                  event.currentTarget.blur();
                }
              }}
            />
            {query === '' ? (
              <kbd className="search__hint" aria-hidden>
                /
              </kbd>
            ) : null}
          </label>

          <button
            type="button"
            className="btn btn--ghost btn--sm header__workspace"
            aria-label={`Workspace and backup — ${saveLabel}`}
            title={`Workspace and backup — ${saveLabel}`}
            onClick={openWorkspace}
          >
            <ArchiveIcon size={16} />
            <span className="btn__label">Workspace</span>
            <span className={`header__save-badge header__save-badge--${saveTone}`} aria-hidden>
              <SaveStatusIcon tone={saveTone} size={12} />
              <span className="header__save-text">{saveShortLabel}</span>
            </span>
          </button>

          <button
            type="button"
            className="btn btn--ghost btn--sm header__import"
            aria-label="Import"
            onClick={openImport}
          >
            <ImportIcon size={16} />
            <span className="btn__label">Import</span>
          </button>

          <button
            type="button"
            className="btn btn--primary btn--sm header__export"
            aria-label="Export"
            onClick={() => {
              setImportOpen(false);
              setWorkspaceOpen(false);
              setExportOpen(true);
            }}
          >
            <ExportIcon size={16} />
            <span className="btn__label">Export</span>
          </button>
        </header>

        <main className="workspace" id="library" tabIndex={-1}>
          {storageIssue ? (
            <StorageBanner
              issue={storageIssue}
              canDownload={storageIssue.kind === 'invalid' && storageIssue.raw != null}
              onDownload={handleDownloadRecovered}
              onStartFresh={() => void handleStartFresh()}
              onOpenWorkspace={openWorkspace}
            />
          ) : null}
          <SlidePicker
            repository={repository}
            slides={slides}
            selected={selected}
            filter={filter}
            query={query}
            onFilterChange={setFilter}
            onToggle={handleToggle}
            onToggleTag={handleToggleTag}
            onClearSelection={() => setSelected(new Set())}
            onClearQuery={() => setQuery('')}
            onImport={openImport}
            saveLabel={saveLabel}
            saveTone={saveTone}
            onOpenWorkspace={openWorkspace}
          />
        </main>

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
            <span className="dialog__badge">
              <ExportIcon size={18} />
            </span>
            <div className="dialog__heading">
              <h2 className="dialog__title" id="export-title">
                Export
              </h2>
              <p className="dialog__subtitle">Compose the selected slides into a deck.</p>
            </div>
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

        <Drawer open={workspaceOpen} onClose={() => setWorkspaceOpen(false)} labelledBy="workspace-title">
          <header className="dialog__head">
            <span className="dialog__badge">
              <ArchiveIcon size={18} />
            </span>
            <div className="dialog__heading">
              <h2 className="dialog__title" id="workspace-title">
                Workspace
              </h2>
              <p className="dialog__subtitle">Back up, restore or share every library.</p>
            </div>
            <button
              type="button"
              className="icon-btn dialog__close"
              aria-label="Close"
              onClick={() => setWorkspaceOpen(false)}
            >
              <CloseIcon size={18} />
            </button>
          </header>
          <div className="drawer__body">
            <WorkspacePanel
              libraries={collection.libraries.map((library) => ({
                id: library.id,
                name: library.name,
                slideCount: library.slides.length,
                active: library.id === repository.id,
              }))}
              libraryCount={collection.libraries.length}
              slideCount={collection.libraries.reduce(
                (total, library) => total + library.slides.length,
                0,
              )}
              deckCount={getAllDecks().length}
              busy={workspaceBusy}
              onExport={() => void handleWorkspaceExport()}
              onImport={(file) => void handleWorkspaceImport(file)}
              onRenameLibrary={handleRenameLibrary}
              onDeleteLibrary={handleDeleteLibrary}
              backupSupported={!persistenceOff && supportsAutoBackup()}
              backupBlocked={storageIssue?.kind === 'invalid'}
              backupState={backupState}
              backupWriting={backupWriting}
              backupName={backupHandle?.name ?? null}
              backupSavedAt={backupSavedAt}
              onSetupBackup={() => void handleSetupBackup()}
              onReconnectBackup={() => void handleReconnectBackup()}
              onDisableBackup={() => void handleDisableBackup()}
            />
          </div>
        </Drawer>
      </div>

      {notice ? (
        <div
          key={notice.id}
          className={`toast toast--${notice.tone}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          <span className="toast__icon" aria-hidden>
            {notice.tone === 'error' ? <AlertIcon size={15} /> : <CheckIcon size={15} strokeWidth={2.6} />}
          </span>
          <span className="toast__text">{notice.message}</span>
          <button
            type="button"
            className="toast__close"
            aria-label="Dismiss notification"
            onClick={() => setNotice(null)}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
