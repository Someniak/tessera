import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { planExportOrdered, resolveCurrentVersion, type VersionMode } from './lib/selection.ts';
import { toggleTool, type ToolId } from './lib/toolbar.ts';
import {
  addToShortlist,
  coverageHints as selectionCoverageHints,
  moveShortlistId,
  moveShortlistItem,
  reviewSuggestionSlides,
  selectionWarnings,
} from './lib/assistant.ts';
import type { ActivityKind, SlideRepository } from './lib/types.ts';
import { buildDeck, downloadBlob } from './lib/download.ts';
import { SlidePicker, type SelectionFilter } from './components/SlidePicker.tsx';
import { ExportPanel } from './components/ExportPanel.tsx';
import { WorkspacePanel, type SyncFolderInfo } from './components/WorkspacePanel.tsx';
import { SaveStatusIcon, type SaveTone } from './components/SaveStatus.tsx';
import { BrandMark } from './components/BrandMark.tsx';
import { BRAND } from './brand.ts';
import {
  ArchiveIcon,
  AlertIcon,
  CheckIcon,
  CloseIcon,
  ExportIcon,
  HashIcon,
  HistoryIcon,
  ImportIcon,
  PlusIcon,
  PptxGlyph,
  SparkleIcon,
  SearchIcon,
  SettingsIcon,
} from './components/icons.tsx';
import { StorageBanner, type StorageIssue } from './components/StorageBanner.tsx';
import {
  adoptSlideIds,
  applyImportBatch,
  previewImportBatch,
  type ImportRequest,
  type ImportReview,
} from './lib/import.ts';
import {
  formatImportFailure,
  formatImportSummary,
  parsePresentationFiles,
  type IngestFailure,
} from './lib/ingest.ts';
import {
  collectDirectoryPresentations,
  getDirectoryPicker,
  sortFolderFiles,
} from './lib/folder.ts';
import {
  activeLibrary,
  addLibrary,
  createCollection,
  removeLibrary,
  renameLibrary,
  selectLibrary,
  updateActive,
  type LibraryCollection,
} from './lib/libraries.ts';
import {
  restoreVersion,
  returnSplitVersion,
  setVersionAnnotation,
  splitReturnInfo,
  splitVersionToNewSlide,
  type VersionAnnotationUpdate,
} from './lib/versions.ts';
import { keepSlidesSeparateGroup, mergeSlidesInto } from './lib/duplicates.ts';
import {
  acceptTagSuggestionGroupInLibrary,
  acceptTagSuggestionInLibrary,
  addManualTagToLibrary,
  collectTagSuggestions,
  createAndApplyTagToLibrary,
  createTagInLibrary,
  deleteTagFromLibrary,
  dismissTagSuggestionGroupInLibrary,
  dismissTagSuggestionInLibrary,
  removeTagFromLibrary,
  renameTagInLibrary,
  setTagAliasesInLibrary,
} from './lib/tags.ts';
import { autoTagUntaggedSlides } from './lib/topicTags.ts';
import { TagManager } from './components/TagManager.tsx';
import {
  classifierSettingsEqual,
  normalizeClassifierSettings,
  setActiveClassifierSettings,
  setClassificationOverrideInLibrary,
  setClassificationOverridesInLibrary,
  type ClassificationOverrideUpdate,
  type ClassifierSettings,
} from './lib/classify.ts';
import {
  autoTagSettingsEqual,
  normalizeAutoTagSettings,
  setActiveAutoTagSettings,
  type AutoTagSettings,
} from './lib/autotag.ts';
import { adoptDecks, getAllDecks, pruneDecks, storeDeck } from './lib/decks.ts';
import { adoptLibraryIds } from './data/repository.ts';
import {
  clearPersistedCollection,
  clearSyncHandle,
  loadSyncHandle,
  deletePersistedDecks,
  loadPersistedState,
  saveCollection,
  saveDeck,
  saveSyncHandle,
} from './lib/persistence.ts';
import { buildWorkspaceBundle, mergeWorkspace, readWorkspaceBundle } from './lib/workspace.ts';
import { referencedDeckIds } from './lib/workspace-format.ts';
import { clearPreviewPresentations, prunePresentationCache } from './lib/render.ts';
import { setIdNamespace, setSyncDeviceLabel } from './lib/ids.ts';
import {
  asSyncDirectoryHandle,
  createBrowserSyncStore,
  ensureSyncWorkspace,
  FileSystemSyncDirectory,
  getOrCreateDeviceId,
  getOrCreateDeviceLabel,
  pickSyncFolder,
  querySyncPermission,
  requestSyncPermission,
  supportsSyncFolder,
  SyncClient,
  type SyncMergeHint,
} from './lib/sync/index.ts';
import { createLazySearchIndex, type SlideSearchResult } from './lib/search.ts';
import {
  pruneThumbnailsForCollection,
  warmThumbnailsForLibrary,
} from './lib/thumbnails/index.ts';
import { LibrarySwitcher } from './components/LibrarySwitcher.tsx';
import { Drawer } from './components/Drawer.tsx';
import { ImportMenu } from './components/ImportMenu.tsx';
import { ImportReviewPanel } from './components/ImportReviewPanel.tsx';
import { SidePanelHeader } from './components/SidePanelHeader.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { HistoryPanel } from './components/HistoryPanel.tsx';
import {
  deleteSlidesFromLibrary,
  deleteVersionFromLibrary,
  emptyTrashInLibrary,
  forwardLibraryHistory,
  historyStatusOf,
  recordLibraryAction,
  restoreTrashEntryInLibrary,
  revertLibraryHistory,
  trashMergedSlides,
} from './lib/trash.ts';

const SYNC_DEVICE_ID = getOrCreateDeviceId();
const SYNC_DEVICE_LABEL = getOrCreateDeviceLabel();
setIdNamespace(SYNC_DEVICE_ID);
setSyncDeviceLabel(SYNC_DEVICE_LABEL);

interface NoticeAction {
  label: string;
  onClick: () => void;
}

interface Notice {
  id: number;
  message: string;
  tone: 'success' | 'error';
  action?: NoticeAction;
}

interface PendingImportReview {
  token: number;
  requests: ImportRequest[];
  failures: IngestFailure[];
  review: ImportReview;
}

interface ImportReviewDecision {
  apply: boolean;
  includedByFile?: readonly (readonly number[])[] | undefined;
}

export function App() {
  const [collection, setCollection] = useState(() => createCollection());
  const [hydrated, setHydrated] = useState(false);
  // One ordered working set: selection membership and export composition are
  // the same list, so there is no separate shortlist concept.
  const [selectedIds, setSelectedIds] = useState<readonly string[]>(() => []);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const [filter, setFilter] = useState<SelectionFilter>('all');
  const [mode, setMode] = useState<VersionMode>('latest');
  const [exportOpen, setExportOpen] = useState(false);
  const [activeTool, setActiveTool] = useState<ToolId | null>(null);
  const [assistantBadge, setAssistantBadge] = useState({ count: 0, warning: false });
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [workspaceBusy, setWorkspaceBusy] = useState<'export' | 'import' | null>(null);
  const [syncFolder, setSyncFolder] = useState<SyncFolderInfo>(() => ({
    state: supportsSyncFolder() ? 'off' : 'unsupported',
    folderName: null,
    workspaceId: null,
    lastSyncAt: null,
    lastError: null,
  }));
  const [storageIssue, setStorageIssue] = useState<StorageIssue | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const collectionRef = useRef(collection);
  const syncHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const syncClientRef = useRef<SyncClient | null>(null);
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const syncTokenRef = useRef(0);
  const lastSyncedLocalRef = useRef<LibraryCollection | null>(null);
  const remoteAppliedRef = useRef<LibraryCollection | null>(null);
  const syncHintsRef = useRef(new WeakMap<LibraryCollection, SyncMergeHint>());
  const syncConnectingRef = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [query, setQuery] = useState('');
  const [fileName, setFileName] = useState('Presentation.pptx');
  const [dragActive, setDragActive] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImportReview | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const importQueueRef = useRef<File[]>([]);
  const importRunningRef = useRef(false);
  const importReviewResolveRef = useRef<((decision: ImportReviewDecision) => void) | null>(
    null,
  );
  const importReviewIdRef = useRef(0);
  const noticeIdRef = useRef(0);

  const repository = activeLibrary(collection);
  const drawerOpen =
    exportOpen ||
    workspaceOpen ||
    tagManagerOpen ||
    settingsOpen ||
    historyOpen ||
    pendingImport !== null;
  const classifierSettings = useMemo(() => {
    const normalized = normalizeClassifierSettings(collection.classifierSettings);
    setActiveClassifierSettings(normalized);
    return normalized;
  }, [collection.classifierSettings]);
  const autoTagSettings = useMemo(() => {
    const normalized = normalizeAutoTagSettings(collection.autoTagSettings);
    setActiveAutoTagSettings(normalized);
    return normalized;
  }, [collection.autoTagSettings]);
  const suggestedTagGroups = useMemo(
    () => collectTagSuggestions(repository),
    [repository],
  );
  const assistantSuggestionSlides = useMemo(
    () =>
      activeTool === 'assistant'
        ? reviewSuggestionSlides(repository.tags, repository.slides)
        : [],
    [activeTool, repository],
  );
  const historyStatus = useMemo(() => historyStatusOf(repository), [repository]);

  const plan = useMemo(
    () => planExportOrdered(repository.slides, selectedIds, mode, 'Presentation'),
    [repository.slides, selectedIds, mode],
  );
  const compositionIds = selectedIds;
  // Export-panel warnings/hints are only needed while the drawer is open.
  const exportWarnings = useMemo(
    () => (exportOpen ? selectionWarnings(repository, compositionIds) : []),
    [exportOpen, repository, compositionIds],
  );
  const exportCoverageHints = useMemo(
    () => (exportOpen ? selectionCoverageHints(repository, compositionIds) : []),
    [exportOpen, repository, compositionIds],
  );

  // Build the search index lazily on the first real query, then reuse it while
  // the repository object is unchanged. The deferred query keeps typing
  // responsive while the first index build runs at lower priority.
  const lazySearch = useMemo(() => createLazySearchIndex(repository), [repository]);
  const deferredQuery = useDeferredValue(query);
  const searchQuery = query.trim() === '' ? '' : deferredQuery;
  const queryActive = searchQuery.trim() !== '';
  const ranked = useMemo(
    () => (queryActive ? lazySearch.search(searchQuery) : null),
    [lazySearch, searchQuery, queryActive],
  );
  const scopedSlides = useMemo(
    () =>
      filter === 'selected'
        ? repository.slides.filter((slide) => selected.has(slide.id))
        : repository.slides,
    [repository.slides, filter, selected],
  );
  const results = useMemo<SlideSearchResult[]>(() => {
    if (!ranked) {
      return scopedSlides.map((slide) => ({
        slide,
        score: 0,
        titleRanges: [],
        snippet: '',
        snippetRanges: [],
        matchedTerms: [],
      }));
    }
    const allowed = new Set(scopedSlides.map((slide) => slide.id));
    return ranked.filter((result) => allowed.has(result.slide.id));
  }, [scopedSlides, ranked]);

  const pushNotice = useCallback(
    (message: string, tone: Notice['tone'] = 'success', action?: NoticeAction) => {
      noticeIdRef.current += 1;
      setNotice({
        id: noticeIdRef.current,
        message,
        tone,
        ...(action ? { action } : {}),
      });
    },
    [],
  );

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.action ? 12_000 : 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Browser tests append ?fresh=1 so each run starts from an empty library.
  const persistenceOff = new URLSearchParams(window.location.search).has('fresh');
  const persistenceErrorShown = useRef(false);

  // Keep async handlers (workspace import) on the latest state.
  useEffect(() => {
    collectionRef.current = collection;
  }, [collection]);

  // Derived raster cache cleanup: after hydration and a quiet delay, drop
  // thumbnails no slide version references any more. Never runs before load,
  // so an empty startup state cannot sweep an existing cache.
  useEffect(() => {
    if (!hydrated || persistenceOff || storageIssue) return;
    const timer = setTimeout(() => {
      void pruneThumbnailsForCollection(collection).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [collection, hydrated, persistenceOff, storageIssue]);

  // Release original deck bytes and parsed presentations that no current
  // slide, trash payload or history state references any more. Debounced so
  // edit/undo flows settle first.
  useEffect(() => {
    if (!hydrated || storageIssue) return;
    const timer = setTimeout(() => {
      const referenced = referencedDeckIds(collection);
      prunePresentationCache(referenced);
      const removed = pruneDecks(referenced);
      if (!persistenceOff && removed.length > 0) {
        void deletePersistedDecks(removed.map((deck) => deck.id)).catch(() => {});
      }
    }, 2000);
    return () => clearTimeout(timer);
  }, [collection, hydrated, persistenceOff, storageIssue]);

  // Idle pre-warming: after import/library load settles, queue bounded
  // background rasterization of source-backed slides so the first scroll hits
  // cached images. The queue pauses on hidden/scroll and skips warm/visible
  // cards; errors are swallowed inside the queue.
  useEffect(() => {
    if (!hydrated || persistenceOff || storageIssue) return;
    const timer = setTimeout(() => {
      try {
        warmThumbnailsForLibrary(repository);
      } catch {
        // Warming is best-effort and must never affect import/rendering.
      }
    }, 1100);
    return () => clearTimeout(timer);
  }, [repository.slides, hydrated, persistenceOff, storageIssue]);

  // Selection is ephemeral UI state; drop ids whose slides no longer exist.
  useEffect(() => {
    setSelectedIds((previous) => {
      if (previous.length === 0) return previous;
      const valid = new Set(repository.slides.map((slide) => slide.id));
      const next = previous.filter((id) => valid.has(id));
      return next.length === previous.length ? previous : next;
    });
  }, [repository.slides]);

  const enqueueSync = useCallback((task: () => Promise<void>): Promise<void> => {
    const run = syncQueueRef.current.then(task, task);
    syncQueueRef.current = run.catch(() => {});
    return run;
  }, []);

  const applyRemoteCollection = useCallback((next: LibraryCollection): void => {
    lastSyncedLocalRef.current = next;
    remoteAppliedRef.current = next;
    collectionRef.current = next;
    setCollection(next);
  }, []);

  const connectSyncFolder = useCallback(
    async (handle: FileSystemDirectoryHandle): Promise<void> => {
      if (syncConnectingRef.current) return;
      syncConnectingRef.current = true;
      const token = ++syncTokenRef.current;
      setSyncFolder((previous) => ({
        ...previous,
        state: 'syncing',
        folderName: handle.name,
        lastError: null,
      }));
      try {
        const directory = new FileSystemSyncDirectory(asSyncDirectoryHandle(handle));
        const { workspaceId } = await ensureSyncWorkspace(directory, {
          folderName: handle.name,
        });
        if (syncTokenRef.current !== token) return;
        const client = await SyncClient.open({
          directory,
          workspaceId,
          deviceId: SYNC_DEVICE_ID,
          store: createBrowserSyncStore(),
          onDeckEnsured: (deck) => {
            if (!persistenceOff) void saveDeck(deck).catch(() => {});
          },
        });
        if (syncTokenRef.current !== token) return;
        syncClientRef.current = client;
        await enqueueSync(async () => {
          if (syncTokenRef.current !== token) return;
          const started = collectionRef.current;
          const result = await client.initialize(started);
          if (syncTokenRef.current !== token) return;
          if (collectionRef.current !== started) {
            const latest = collectionRef.current;
            await client.syncLocal(latest);
            lastSyncedLocalRef.current = latest;
            const merged = await client.poll(latest, { forceCollection: true });
            if (syncTokenRef.current !== token) return;
            applyRemoteCollection(merged.collection ?? latest);
          } else {
            applyRemoteCollection(result.collection);
          }
        });
        if (syncTokenRef.current !== token) return;
        setSyncFolder((previous) => ({
          ...previous,
          state: 'ready',
          folderName: handle.name,
          workspaceId,
          lastSyncAt: new Date().toISOString(),
          lastError: null,
        }));
      } catch (cause) {
        if (syncTokenRef.current !== token) return;
        syncClientRef.current = null;
        const message =
          cause instanceof Error ? cause.message : 'Could not connect the sync folder.';
        setSyncFolder((previous) => ({ ...previous, state: 'error', lastError: message }));
        pushNotice(
          'Could not connect the sync folder. Check its permission and try again.',
          'error',
        );
      } finally {
        syncConnectingRef.current = false;
      }
    },
    [applyRemoteCollection, enqueueSync, persistenceOff, pushNotice],
  );

  const handleSetupSyncFolder = useCallback(async () => {
    try {
      const picked = await pickSyncFolder();
      if (!picked) return;
      const handle = picked as unknown as FileSystemDirectoryHandle;
      syncHandleRef.current = handle;
      try {
        await saveSyncHandle(handle);
      } catch {
        // Handle is remembered for this session only; sync still works.
      }
      await connectSyncFolder(handle);
      if (syncClientRef.current) pushNotice('Sync folder connected.');
    } catch {
      setSyncFolder((previous) => ({
        ...previous,
        state: 'error',
        lastError: 'Could not open that folder. Check its permission and try again.',
      }));
      pushNotice('Could not open that sync folder.', 'error');
    }
  }, [connectSyncFolder, pushNotice]);

  const handleReconnectSyncFolder = useCallback(async () => {
    const handle = syncHandleRef.current;
    if (!handle) return;
    try {
      const permission = await requestSyncPermission(asSyncDirectoryHandle(handle));
      if (permission === 'granted') {
        await connectSyncFolder(handle);
        if (syncClientRef.current) pushNotice('Sync folder reconnected.');
      } else {
        setSyncFolder((previous) => ({
          ...previous,
          state: 'needs-permission',
          lastError: null,
        }));
        pushNotice('Sync folder still needs read/write permission.', 'error');
      }
    } catch {
      setSyncFolder((previous) => ({
        ...previous,
        state: 'error',
        lastError: 'Could not request permission for the sync folder.',
      }));
      pushNotice('Could not reconnect the sync folder.', 'error');
    }
  }, [connectSyncFolder, pushNotice]);

  const handleDisconnectSyncFolder = useCallback(async () => {
    syncTokenRef.current += 1;
    syncClientRef.current = null;
    syncHandleRef.current = null;
    lastSyncedLocalRef.current = null;
    remoteAppliedRef.current = null;
    syncConnectingRef.current = false;
    try {
      await clearSyncHandle();
    } catch {
      // Still disconnect for this session if the stored handle cannot be cleared.
    }
    setSyncFolder({
      state: supportsSyncFolder() ? 'off' : 'unsupported',
      folderName: null,
      workspaceId: null,
      lastSyncAt: null,
      lastError: null,
    });
    pushNotice('Sync folder disconnected.');
  }, [pushNotice]);

  const handleSyncNow = useCallback(() => {
    const activeClient = syncClientRef.current;
    if (!activeClient) {
      pushNotice('Reconnect the sync folder to sync now.', 'error');
      return;
    }
    setSyncFolder((previous) =>
      previous.state === 'off' ||
      previous.state === 'unsupported' ||
      previous.state === 'needs-permission'
        ? previous
        : { ...previous, state: 'syncing', lastError: null },
    );
    void enqueueSync(async () => {
      if (syncClientRef.current !== activeClient) return;
      try {
        // Same serialized queue and retry loop as polling: flush any local
        // edit still pending, then fold remote layers and merge into the UI.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (syncClientRef.current !== activeClient) return;
          const base = collectionRef.current;
          if (lastSyncedLocalRef.current !== base) {
            const hint = syncHintsRef.current.get(base);
            syncHintsRef.current.delete(base);
            await activeClient.syncLocal(base, hint ? { hint } : {});
            if (syncClientRef.current !== activeClient) return;
            lastSyncedLocalRef.current = base;
          }
          const result = await activeClient.poll(base, { forceCollection: true });
          if (syncClientRef.current !== activeClient) return;
          if (collectionRef.current !== base) continue;
          if (result.collection) applyRemoteCollection(result.collection);
          const problem =
            result.diagnostics.listErrors.length > 0 ||
            result.diagnostics.readErrors.length > 0;
          setSyncFolder((previous) => {
            if (
              previous.state === 'off' ||
              previous.state === 'unsupported' ||
              previous.state === 'needs-permission'
            ) {
              return previous;
            }
            return {
              ...previous,
              state: problem ? 'error' : 'ready',
              lastError: problem
                ? 'Some sync files could not be read; retrying on the next check.'
                : null,
              lastSyncAt: new Date().toISOString(),
            };
          });
          return;
        }
        if (syncClientRef.current === activeClient) {
          setSyncFolder((previous) => {
            if (
              previous.state === 'off' ||
              previous.state === 'unsupported' ||
              previous.state === 'needs-permission'
            ) {
              return previous;
            }
            return {
              ...previous,
              state: 'ready',
              lastError: null,
              lastSyncAt: new Date().toISOString(),
            };
          });
        }
      } catch (cause) {
        if (syncClientRef.current !== activeClient) return;
        const message =
          cause instanceof Error ? cause.message : 'Could not read the sync folder.';
        setSyncFolder((previous) => ({ ...previous, state: 'error', lastError: message }));
      }
    });
  }, [applyRemoteCollection, enqueueSync, pushNotice]);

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
            'Library changes could not be saved in this browser. Open Workspace to download a workspace bundle.',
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
    if (!hydrated) return;
    if (!supportsSyncFolder()) {
      setSyncFolder((previous) =>
        previous.state === 'off' ? { ...previous, state: 'unsupported' } : previous,
      );
      return;
    }
    if (persistenceOff) return;
    let cancelled = false;
    const token = syncTokenRef.current;
    void (async () => {
      const handle = await loadSyncHandle();
      if (cancelled || !handle || syncTokenRef.current !== token) return;
      syncHandleRef.current = handle;
      let permission: PermissionState = 'denied';
      try {
        permission = await querySyncPermission(asSyncDirectoryHandle(handle));
      } catch {
        permission = 'denied';
      }
      if (cancelled || syncTokenRef.current !== token) return;
      if (permission === 'granted') {
        await connectSyncFolder(handle);
      } else {
        setSyncFolder({
          state: 'needs-permission',
          folderName: handle.name,
          workspaceId: null,
          lastSyncAt: null,
          lastError: null,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connectSyncFolder, hydrated, persistenceOff]);

  // Emit local app mutations (including Undo and workspace imports) as small
  // immutable layers. Applying remote state sets remoteAppliedRef so it never
  // feeds back into a new local layer.
  useEffect(() => {
    if (!hydrated) return;
    const client = syncClientRef.current;
    if (!client) return;
    if (remoteAppliedRef.current === collection) {
      remoteAppliedRef.current = null;
      return;
    }
    if (lastSyncedLocalRef.current === collection) return;
    void enqueueSync(async () => {
      const activeClient = syncClientRef.current;
      if (!activeClient) return;
      const latest = collectionRef.current;
      if (lastSyncedLocalRef.current === latest) return;
      const hint = syncHintsRef.current.get(latest);
      syncHintsRef.current.delete(latest);
      try {
        await activeClient.syncLocal(latest, hint ? { hint } : {});
        if (syncClientRef.current !== activeClient) return;
        lastSyncedLocalRef.current = latest;
        setSyncFolder((previous) =>
          previous.state === 'off' ||
          previous.state === 'unsupported' ||
          previous.state === 'needs-permission'
            ? previous
            : {
                ...previous,
                state: 'ready',
                lastError: null,
                lastSyncAt: new Date().toISOString(),
              },
        );
      } catch (cause) {
        if (syncClientRef.current !== activeClient) return;
        const message =
          cause instanceof Error ? cause.message : 'Could not write to the sync folder.';
        setSyncFolder((previous) => ({ ...previous, state: 'error', lastError: message }));
      }
    });
  }, [collection, enqueueSync, hydrated]);

  // Poll the sync folder while the page is visible and on focus/visibility.
  useEffect(() => {
    if (!syncClientRef.current) return;
    if (
      syncFolder.state === 'off' ||
      syncFolder.state === 'unsupported' ||
      syncFolder.state === 'needs-permission'
    ) {
      return;
    }
    const runPoll = () => {
      if (document.visibilityState === 'hidden') return;
      const activeClient = syncClientRef.current;
      if (!activeClient) return;
      void enqueueSync(async () => {
        if (syncClientRef.current !== activeClient) return;
        try {
          // If a local edit lands while folder reads are in flight, retry the
          // merge against the newer collection instead of overwriting it.
          for (let attempt = 0; attempt < 3; attempt += 1) {
            if (syncClientRef.current !== activeClient) return;
            const base = collectionRef.current;
            if (lastSyncedLocalRef.current !== base) {
              const hint = syncHintsRef.current.get(base);
              syncHintsRef.current.delete(base);
              await activeClient.syncLocal(base, hint ? { hint } : {});
              if (syncClientRef.current !== activeClient) return;
              lastSyncedLocalRef.current = base;
            }
            const result = await activeClient.poll(
              base,
              attempt > 0 ? { forceCollection: true } : {},
            );
            if (syncClientRef.current !== activeClient) return;
            if (collectionRef.current !== base) continue;
            if (result.collection) applyRemoteCollection(result.collection);
            const problem =
              result.diagnostics.listErrors.length > 0 ||
              result.diagnostics.readErrors.length > 0;
            setSyncFolder((previous) => {
              if (
                previous.state === 'off' ||
                previous.state === 'unsupported' ||
                previous.state === 'needs-permission'
              ) {
                return previous;
              }
              return {
                ...previous,
                state: problem ? 'error' : 'ready',
                lastError: problem
                  ? 'Some sync files could not be read; retrying on the next check.'
                  : null,
                lastSyncAt: new Date().toISOString(),
              };
            });
            return;
          }
        } catch (cause) {
          if (syncClientRef.current !== activeClient) return;
          const message =
            cause instanceof Error ? cause.message : 'Could not read the sync folder.';
          setSyncFolder((previous) => ({ ...previous, state: 'error', lastError: message }));
        }
      });
    };
    const timer = window.setInterval(runPoll, 3000);
    const onFocus = () => runPoll();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') runPoll();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [applyRemoteCollection, enqueueSync, syncFolder.state]);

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
    setSelectedIds((previous) =>
      previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id],
    );
  }, []);

  const handleAddToSelection = useCallback((ids: readonly string[]) => {
    setSelectedIds((previous) => addToShortlist(previous, ids));
  }, []);

  const handleDeselectSlides = useCallback((ids: readonly string[]) => {
    const drop = new Set(ids);
    setSelectedIds((previous) =>
      previous.some((id) => drop.has(id))
        ? previous.filter((id) => !drop.has(id))
        : previous,
    );
  }, []);

  const handleMoveSelectionItem = useCallback(
    (id: string, direction: 'up' | 'down') => {
      setSelectedIds((previous) => moveShortlistItem(previous, id, direction));
    },
    [],
  );

  const handleReorderSelection = useCallback((id: string, toIndex: number) => {
    setSelectedIds((previous) => moveShortlistId(previous, id, toIndex));
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds([]);
  }, []);

  const handleToggleSlides = useCallback((ids: readonly string[]) => {
    setSelectedIds((previous) => {
      const set = new Set(previous);
      const allSelected = ids.length > 0 && ids.every((id) => set.has(id));
      if (allSelected) {
        const drop = new Set(ids);
        return previous.filter((id) => !drop.has(id));
      }
      return addToShortlist(previous, ids);
    });
  }, []);

  /**
   * Applies a change to the active library, keeps the async collection ref in
   * sync, and records a revertible changelog action when a message is supplied.
   * Returns false when the mutation was a no-op.
   */
  const mutateActiveLibrary = useCallback(
    (
      change: (repository: SlideRepository) => SlideRepository,
      activityMessage?: string,
      activityKind: ActivityKind = 'change',
    ): boolean => {
      const previous = collectionRef.current;
      let changed = false;
      const next = updateActive(previous, (library) => {
        const updated = change(library);
        if (updated === library) return library;
        changed = true;
        if (!activityMessage) return updated;
        return recordLibraryAction(
          library,
          updated,
          activityMessage,
          activityKind,
        );
      });
      if (!changed) return false;
      collectionRef.current = next;
      setCollection(next);
      return true;
    },
    [],
  );

  const handleCreateTag = useCallback(
    (title: string): boolean => {
      const display = title.trim().replace(/\s+/g, ' ');
      return mutateActiveLibrary(
        (repo) => createTagInLibrary(repo, title).repository,
        `Tag created: ${display}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleRenameTag = useCallback(
    (tagId: string, title: string): boolean => {
      const library = activeLibrary(collectionRef.current);
      const oldTitle = library.tags.find((tag) => tag.id === tagId)?.title ?? tagId;
      return mutateActiveLibrary(
        (repo) => renameTagInLibrary(repo, tagId, title),
        `Tag renamed: ${oldTitle} → ${title.trim()}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleSetTagAliases = useCallback(
    (tagId: string, aliases: string): boolean => {
      const library = activeLibrary(collectionRef.current);
      const title = library.tags.find((tag) => tag.id === tagId)?.title ?? tagId;
      return mutateActiveLibrary(
        (repo) => setTagAliasesInLibrary(repo, tagId, aliases),
        `Tag aliases updated: ${title}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleDeleteTag = useCallback(
    (tagId: string): void => {
      const tagTitle =
        activeLibrary(collectionRef.current).tags.find((tag) => tag.id === tagId)?.title ??
        tagId;
      mutateActiveLibrary(
        (repo) => deleteTagFromLibrary(repo, tagId),
        `Tag deleted: ${tagTitle}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleAddTag = useCallback(
    (slideIds: readonly string[], tagId: string): void => {
      const library = activeLibrary(collectionRef.current);
      const tagTitle = library.tags.find((tag) => tag.id === tagId)?.title ?? tagId;
      mutateActiveLibrary(
        (repo) => addManualTagToLibrary(repo, slideIds, tagId),
        `Tag added: ${tagTitle}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleRemoveTag = useCallback(
    (slideIds: readonly string[], tagId: string): void => {
      const library = activeLibrary(collectionRef.current);
      const tagTitle = library.tags.find((tag) => tag.id === tagId)?.title ?? tagId;
      mutateActiveLibrary(
        (repo) => removeTagFromLibrary(repo, slideIds, tagId),
        `Tag removed: ${tagTitle}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleCreateAndAddTag = useCallback(
    (slideIds: readonly string[], title: string): void => {
      const display = title.trim().replace(/\s+/g, ' ');
      if (display === '') return;
      mutateActiveLibrary(
        (repo) => createAndApplyTagToLibrary(repo, slideIds, display).repository,
        `Tag created: ${display}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleAcceptSuggestions = useCallback(
    (slideIds: readonly string[], tagId: string, label: string | undefined): void => {
      const library = activeLibrary(collectionRef.current);
      const tagTitle =
        label ?? library.tags.find((tag) => tag.id === tagId)?.title ?? tagId;
      mutateActiveLibrary(
        (repo) => {
          let next = repo;
          for (const slideId of slideIds) {
            next = acceptTagSuggestionInLibrary(next, slideId, tagId).repository;
          }
          return next;
        },
        `Tag suggestion accepted: ${tagTitle}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleDismissSuggestions = useCallback(
    (slideIds: readonly string[], tagId: string): void => {
      mutateActiveLibrary(
        (repo) => {
          let next = repo;
          for (const slideId of slideIds) {
            next = dismissTagSuggestionInLibrary(next, slideId, tagId);
          }
          return next;
        },
        'Tag suggestion dismissed',
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleAcceptSuggestionGroup = useCallback(
    (tagId: string, label: string): void => {
      mutateActiveLibrary(
        (repo) => acceptTagSuggestionGroupInLibrary(repo, tagId, label).repository,
        `Tag suggestion accepted: ${label}`,
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleDismissSuggestionGroup = useCallback(
    (tagId: string): void => {
      mutateActiveLibrary(
        (repo) => dismissTagSuggestionGroupInLibrary(repo, tagId),
        'Tag suggestions dismissed',
        'tag',
      );
    },
    [mutateActiveLibrary],
  );

  const handleSuggestForUntagged = useCallback((): void => {
    const previous = collectionRef.current;
    const library = activeLibrary(previous);
    const result = autoTagUntaggedSlides(library);
    if (!result.changed) {
      pushNotice(
        result.untaggedCount === 0
          ? 'Every slide already has a tag.'
          : 'No new tags or suggestions were found for slides needing review.',
      );
      return;
    }
    const parts: string[] = [];
    if (result.taggedSlides > 0) {
      parts.push(
        `applied existing tags to ${result.taggedSlides} slide${result.taggedSlides === 1 ? '' : 's'}`,
      );
    }
    if (result.suggestedSlides > 0) {
      parts.push(
        `suggested tags for ${result.suggestedSlides} slide${result.suggestedSlides === 1 ? '' : 's'}`,
      );
    }
    const withActivity = recordLibraryAction(
      library,
      result.repository,
      parts.join('; '),
      'tag',
    );
    const next = updateActive(previous, () => withActivity);
    collectionRef.current = next;
    setCollection(next);
    pushNotice(`${parts.join('; ')}.`, 'success', {
      label: 'Undo',
      onClick: () => {
        collectionRef.current = previous;
        setCollection(previous);
        pushNotice('Tag suggestions undone.');
      },
    });
  }, [pushNotice]);

  const handleSetClassification = useCallback(
    (slideId: string, update: ClassificationOverrideUpdate): void => {
      const library = activeLibrary(collectionRef.current);
      const slide = library.slides.find((entry) => entry.id === slideId);
      const title = (slide ? resolveCurrentVersion(slide)?.title : undefined) ?? slideId;
      mutateActiveLibrary(
        (repo) => setClassificationOverrideInLibrary(repo, slideId, update),
        `Slide details: ${title}`,
        'classification',
      );
    },
    [mutateActiveLibrary],
  );

  const handleBulkClassify = useCallback(
    (slideIds: readonly string[], update: ClassificationOverrideUpdate): void => {
      if (slideIds.length === 0) return;
      const label = `${slideIds.length} slide${slideIds.length === 1 ? '' : 's'}`;
      mutateActiveLibrary(
        (repo) => setClassificationOverridesInLibrary(repo, slideIds, update),
        `Classification updated for ${label}`,
        'classification',
      );
    },
    [mutateActiveLibrary],
  );

  const handleSetVersionAnnotation = useCallback(
    (
      slideId: string,
      versionNumber: number,
      update: VersionAnnotationUpdate,
    ): void => {
      const library = activeLibrary(collectionRef.current);
      const slide = library.slides.find((entry) => entry.id === slideId);
      const version = slide?.versions.find((entry) => entry.version === versionNumber);
      if (!slide || !version) return;
      const title = version.title;
      let message = `Updated v${versionNumber} of “${title}”`;
      if ('pinned' in update) {
        message = update.pinned
          ? `Pinned v${versionNumber} of “${title}”`
          : `Unpinned v${versionNumber} of “${title}”`;
      } else if ('note' in update) {
        message = `Version note updated on v${versionNumber} of “${title}”`;
      }
      mutateActiveLibrary(
        (repo) => setVersionAnnotation(repo, slideId, versionNumber, update),
        message,
        'version',
      );
    },
    [mutateActiveLibrary],
  );

  const handleRestoreVersion = useCallback(
    (slideId: string, versionNumber: number): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const slide = library.slides.find((entry) => entry.id === slideId);
      if (!slide) return;
      const restoredFrom = slide.versions.find((entry) => entry.version === versionNumber);
      if (!restoredFrom) return;
      const result = restoreVersion(library, slideId, versionNumber);
      if (!result.restored) return;
      const message = `Restored v${versionNumber} of “${restoredFrom.title}” as current`;
      const withActivity = recordLibraryAction(
        library,
        result.repository,
        message,
        'version',
      );
      const next = updateActive(previous, () => withActivity);
      collectionRef.current = next;
      setCollection(next);
      pushNotice(
        `Restored v${versionNumber} as current. Earlier versions were kept.`,
        'success',
        {
          label: 'Undo',
          onClick: () => {
            collectionRef.current = previous;
            setCollection(previous);
            pushNotice('Version restore undone.');
          },
        },
      );
    },
    [pushNotice],
  );

  const handleSplitVersion = useCallback(
    (slideId: string, versionNumber: number): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const slide = library.slides.find((entry) => entry.id === slideId);
      if (!slide) return;
      const source = slide.versions.find((entry) => entry.version === versionNumber);
      if (!source) return;
      const result = splitVersionToNewSlide(library, slideId, versionNumber);
      if (!result.newSlide) return;
      const message = `Split v${versionNumber} of “${source.title}” into a new slide`;
      const withActivity = recordLibraryAction(
        library,
        result.repository,
        message,
        'split',
      );
      const next = updateActive(previous, () => withActivity);
      collectionRef.current = next;
      setCollection(next);
      pushNotice(
        `Split v${versionNumber} into new slide #${result.newSlide.number}.`,
        'success',
        {
          label: 'Undo',
          onClick: () => {
            collectionRef.current = previous;
            setCollection(previous);
            pushNotice('Split undone.');
          },
        },
      );
    },
    [pushNotice],
  );

  const handleReturnSplit = useCallback(
    (sourceSlideId: string, versionNumber: number): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const result = returnSplitVersion(library, sourceSlideId, versionNumber);
      if (!result.removedSlideId) {
        const info = splitReturnInfo(library, sourceSlideId, versionNumber);
        pushNotice(info?.reason ?? 'This split slide cannot be returned.', 'error');
        return;
      }
      const message = `Returned split slide to v${versionNumber}`;
      const withActivity = recordLibraryAction(
        library,
        result.repository,
        message,
        'split',
      );
      const next = updateActive(previous, () => withActivity);
      collectionRef.current = next;
      setCollection(next);
      setSelectedIds((selected) =>
        selected.includes(result.removedSlideId!)
          ? selected.filter((id) => id !== result.removedSlideId)
          : selected,
      );
      pushNotice(
        `Returned split slide to version history of v${versionNumber}.`,
        'success',
        {
          label: 'Undo',
          onClick: () => {
            collectionRef.current = previous;
            setCollection(previous);
            pushNotice('Return split undone.');
          },
        },
      );
    },
    [pushNotice],
  );

  const handleDeleteSlide = useCallback(
    (slideId: string): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const result = deleteSlidesFromLibrary(library, [slideId]);
      if (result.entries.length === 0) return;
      const entry = result.entries[0]!;
      const next = updateActive(previous, () => result.repository);
      collectionRef.current = next;
      setCollection(next);
      setSelectedIds((selected) =>
        selected.includes(slideId) ? selected.filter((id) => id !== slideId) : selected,
      );
      pushNotice(`Moved slide “${entry.title}” to Trash.`, 'success', {
        label: 'Undo',
        onClick: () => {
          collectionRef.current = previous;
          setCollection(previous);
          pushNotice('Delete undone.');
        },
      });
    },
    [pushNotice],
  );

  const handleBulkDeleteSlides = useCallback(
    (slideIds: readonly string[]): void => {
      if (slideIds.length === 0) return;
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const result = deleteSlidesFromLibrary(library, slideIds);
      if (result.entries.length === 0) return;
      const next = updateActive(previous, () => result.repository);
      collectionRef.current = next;
      setCollection(next);
      const removed = new Set(result.entries.map((entry) => entry.slide.id));
      setSelectedIds((selected) =>
        selected.some((id) => removed.has(id))
          ? selected.filter((id) => !removed.has(id))
          : selected,
      );
      const count = result.entries.length;
      pushNotice(
        `Moved ${count} slide${count === 1 ? '' : 's'} to Trash.`,
        'success',
        {
          label: 'Undo',
          onClick: () => {
            collectionRef.current = previous;
            setCollection(previous);
            pushNotice('Delete undone.');
          },
        },
      );
    },
    [pushNotice],
  );

  const handleDeleteVersion = useCallback(
    (slideId: string, versionNumber: number): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const result = deleteVersionFromLibrary(library, slideId, versionNumber);
      if (!result.entry || !result.deleted) return;
      const next = updateActive(previous, () => result.repository);
      collectionRef.current = next;
      setCollection(next);
      if (result.deleted === 'slide') {
        setSelectedIds((selected) =>
          selected.includes(slideId) ? selected.filter((id) => id !== slideId) : selected,
        );
      }
      const message =
        result.deleted === 'slide'
          ? `Moved slide “${result.title ?? ''}” to Trash.`
          : `Moved v${versionNumber} of “${result.title ?? ''}” to Trash.`;
      pushNotice(message, 'success', {
        label: 'Undo',
        onClick: () => {
          collectionRef.current = previous;
          setCollection(previous);
          pushNotice('Delete undone.');
        },
      });
    },
    [pushNotice],
  );

  const handleRestoreTrashEntry = useCallback(
    (entryId: string): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const result = restoreTrashEntryInLibrary(library, entryId);
      if (!result.restored) return;
      const restored = result.restored;
      const message =
        restored.kind === 'slide'
          ? `Restored slide “${restored.title}”.`
          : restored.asNewSlide
            ? `Restored v${restored.versionNumber ?? 1} of “${restored.title}” as a new slide.`
            : `Restored v${restored.versionNumber ?? ''} of “${restored.title}”.`;
      const next = updateActive(previous, () => result.repository);
      collectionRef.current = next;
      setCollection(next);
      pushNotice(message, 'success', {
        label: 'Undo',
        onClick: () => {
          collectionRef.current = previous;
          setCollection(previous);
          pushNotice('Restore undone.');
        },
      });
    },
    [pushNotice],
  );

  const handleEmptyTrash = useCallback((): void => {
    const previous = collectionRef.current;
    const library = activeLibrary(previous);
    const nextLibrary = emptyTrashInLibrary(library);
    if (nextLibrary === library) return;
    const next = updateActive(previous, () => nextLibrary);
    collectionRef.current = next;
    setCollection(next);
    pushNotice('Trash emptied.', 'success');
  }, [pushNotice]);

  const handleHistoryNavigation = useCallback(
    (direction: 'revert' | 'forward'): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      const result =
        direction === 'revert'
          ? revertLibraryHistory(library)
          : forwardLibraryHistory(library);
      if (!result.changed) return;
      const next = updateActive(previous, () => result.repository);
      collectionRef.current = next;
      setCollection(next);
      const validIds = new Set(activeLibrary(next).slides.map((slide) => slide.id));
      setSelectedIds((selected) =>
        selected.some((id) => !validIds.has(id))
          ? selected.filter((id) => validIds.has(id))
          : selected,
      );
      const prefix = direction === 'revert' ? 'Reverted' : 'Forwarded';
      pushNotice(
        result.message ? `${prefix}: ${result.message}` : `${prefix} changelog step.`,
        'success',
      );
    },
    [pushNotice],
  );

  const handleRevertHistory = useCallback(
    (): void => handleHistoryNavigation('revert'),
    [handleHistoryNavigation],
  );

  const handleForwardHistory = useCallback(
    (): void => handleHistoryNavigation('forward'),
    [handleHistoryNavigation],
  );

  const handleMergeDuplicateSlides = useCallback(
    (targetId: string, sourceIds: readonly string[]): void => {
      const previous = collectionRef.current;
      const library = activeLibrary(previous);
      if (!library.slides.some((slide) => slide.id === targetId)) return;
      const result = mergeSlidesInto(library, targetId, sourceIds);
      if (!result.changed) return;
      const mergedTarget = result.repository.slides.find((slide) => slide.id === targetId);
      const title =
        (mergedTarget ? resolveCurrentVersion(mergedTarget)?.title : undefined) ?? 'slide';
      const removedIds = new Set(result.removedIds);
      const removedForTrash = library.slides
        .map((slide, index) => ({ slide, originalIndex: index }))
        .filter((entry) => removedIds.has(entry.slide.id));
      const repositoryWithTrash = trashMergedSlides(
        result.repository,
        removedForTrash,
        title,
        new Date(),
        library,
      );
      const next = updateActive(previous, () => repositoryWithTrash);
      syncHintsRef.current.set(next, {
        kind: 'merge',
        libraryId: next.activeId,
        targetId,
        sourceIds: result.removedIds,
      });
      collectionRef.current = next;
      setCollection(next);

      const removed = new Set(result.removedIds);
      setSelectedIds((previousSelection) =>
        previousSelection.some((id) => removed.has(id))
          ? previousSelection.filter((id) => !removed.has(id))
          : previousSelection,
      );

      const count = result.removedIds.length;
      pushNotice(
        `Merged ${count} slide${count === 1 ? '' : 's'} into ${title}.`,
        'success',
        {
          label: 'Undo',
          onClick: () => {
            collectionRef.current = previous;
            setCollection(previous);
            pushNotice('Merge undone.');
          },
        },
      );
    },
    [pushNotice],
  );

  const handleKeepSlidesSeparate = useCallback(
    (slideIds: readonly string[]): void => {
      const changed = mutateActiveLibrary(
        (repo) => keepSlidesSeparateGroup(repo, slideIds),
        'Marked slides as separate',
        'change',
      );
      if (changed) pushNotice('Marked slides as separate.');
    },
    [mutateActiveLibrary, pushNotice],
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

  const handleConfirmImportReview = useCallback(
    (includedByFile: readonly (readonly number[])[]) => {
      const resolve = importReviewResolveRef.current;
      if (!resolve) return;
      resolve({ apply: true, includedByFile });
    },
    [],
  );

  const handleCancelImportReview = useCallback(() => {
    const resolve = importReviewResolveRef.current;
    if (!resolve) return;
    resolve({ apply: false });
  }, []);

  const processImportBatch = useCallback(
    async (files: File[]) => {
      const { requests, failures } = await parsePresentationFiles(files);
      if (requests.length === 0) {
        pushNotice(formatImportFailure(failures), 'error');
        return;
      }

      const review = previewImportBatch(collectionRef.current, requests);
      setWorkspaceOpen(false);
      setTagManagerOpen(false);
      setExportOpen(false);
      setSettingsOpen(false);
      setHistoryOpen(false);
      setActiveTool(null);
      importReviewIdRef.current += 1;
      const token = importReviewIdRef.current;
      const decision = await new Promise<ImportReviewDecision>((resolve) => {
        importReviewResolveRef.current = resolve;
        setPendingImport({ token, requests, failures, review });
      });
      importReviewResolveRef.current = null;
      setPendingImport(null);
      clearPreviewPresentations();
      if (!decision.apply) return;

      const selectedRequests = requests
        .map((request, fileIndex) => {
          const included = decision.includedByFile?.[fileIndex];
          if (included === undefined) return request;
          return { ...request, includedSlideIndexes: included };
        })
        .filter(
          (request) =>
            request.includedSlideIndexes === undefined ||
            request.includedSlideIndexes.length > 0,
        );
      if (selectedRequests.length === 0) return;

      const prepared = selectedRequests.map((request) => {
        const deck = request.bytes ? storeDeck(request.fileName, request.bytes) : undefined;
        return {
          request: deck ? { ...request, deckId: deck.id } : request,
          deck,
        };
      });

      let saveFailed = false;
      if (!persistenceOff) {
        const results = await Promise.allSettled(
          prepared.flatMap((entry) => (entry.deck ? [saveDeck(entry.deck)] : [])),
        );
        saveFailed = results.some((result) => result.status === 'rejected');
      }

      const previous = collectionRef.current;
      const applied = applyImportBatch(
        previous,
        prepared.map((entry) => entry.request),
      );
      const importMessage = `Import: ${prepared
        .map((entry) => entry.request.fileName)
        .join(', ')}`;
      const withActivity = recordLibraryAction(
        activeLibrary(previous),
        activeLibrary(applied.collection),
        importMessage,
        'import',
      );
      const nextCollection = updateActive(applied.collection, () => withActivity);
      collectionRef.current = nextCollection;
      setCollection(nextCollection);

      const importedCount = applied.summary.slidesAdded + applied.summary.versionsAppended;
      const undo: NoticeAction | undefined =
        importedCount > 0
          ? {
              label: 'Undo',
              onClick: () => {
                collectionRef.current = applied.previous;
                setCollection(applied.previous);
                pushNotice('Import undone.');
              },
            }
          : undefined;

      pushNotice(
        formatImportSummary(applied.summary, failures, { saveFailed }),
        saveFailed ? 'error' : 'success',
        undo,
      );
    },
    [persistenceOff, pushNotice],
  );

  const queueImportFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      importQueueRef.current.push(...files);
      if (importRunningRef.current) return;
      importRunningRef.current = true;
      void (async () => {
        try {
          while (importQueueRef.current.length > 0) {
            const batch = importQueueRef.current.splice(0, importQueueRef.current.length);
            try {
              await processImportBatch(batch);
            } catch (cause) {
              pushNotice(
                cause instanceof Error ? cause.message : 'Could not import those files.',
                'error',
              );
            }
          }
        } finally {
          importRunningRef.current = false;
        }
      })();
    },
    [processImportBatch, pushNotice],
  );

  useEffect(() => {
    if (!hydrated) return;
    const input = folderInputRef.current;
    if (!input) return;
    // React's HTML input typings do not know these directory-upload attributes.
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
  }, [hydrated]);

  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => {
      const types = event.dataTransfer?.types;
      if (!types) return false;
      for (let index = 0; index < types.length; index += 1) {
        if (types[index] === 'Files') return true;
      }
      return false;
    };
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDragActive(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      if (event.relatedTarget === null) {
        depth = 0;
        setDragActive(false);
        return;
      }
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (event: DragEvent) => {
      const files = event.dataTransfer ? Array.from(event.dataTransfer.files) : [];
      if (!hasFiles(event) && files.length === 0) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      queueImportFiles(files);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [queueImportFiles]);

  const handleSelectLibrary = useCallback((id: string) => {
    const next = selectLibrary(collectionRef.current, id);
    collectionRef.current = next;
    setCollection(next);
    setSelectedIds([]);
  }, []);

  const handleNewLibrary = useCallback(() => {
    const previous = collectionRef.current;
    const next = addLibrary(previous, `Library ${previous.libraries.length + 1}`);
    collectionRef.current = next;
    setCollection(next);
    setSelectedIds([]);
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
        collectionRef.current = merged.collection;
        setCollection(merged.collection);
        setSelectedIds([]);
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
    const previous = collectionRef.current;
    const next = renameLibrary(previous, id, name);
    if (next === previous) return;
    const before = previous.libraries.find((library) => library.id === id);
    const after = next.libraries.find((library) => library.id === id);
    const updated =
      before && after
        ? {
            ...next,
            libraries: next.libraries.map((library) =>
              library.id === id
                ? recordLibraryAction(
                    before,
                    after,
                    `Library renamed to “${after.name}”`,
                    'change',
                  )
                : library,
            ),
          }
        : next;
    collectionRef.current = updated;
    setCollection(updated);
  }, []);

  const handleDeleteLibrary = useCallback((id: string) => {
    const next = removeLibrary(collectionRef.current, id);
    collectionRef.current = next;
    setCollection(next);
    setSelectedIds([]);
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

  const openWorkspace = useCallback(() => {
    setExportOpen(false);
    setTagManagerOpen(false);
    setSettingsOpen(false);
    setHistoryOpen(false);
    setWorkspaceOpen(true);
  }, []);

  const openTagManager = useCallback(() => {
    setExportOpen(false);
    setWorkspaceOpen(false);
    setSettingsOpen(false);
    setHistoryOpen(false);
    setTagManagerOpen(true);
  }, []);

  const openImport = useCallback(() => {
    importInputRef.current?.click();
  }, []);

  const openExport = useCallback(() => {
    setWorkspaceOpen(false);
    setTagManagerOpen(false);
    setSettingsOpen(false);
    setHistoryOpen(false);
    setExportOpen(true);
  }, []);

  const selectHeaderTool = useCallback((tool: ToolId) => {
    setWorkspaceOpen(false);
    setTagManagerOpen(false);
    setExportOpen(false);
    setSettingsOpen(false);
    setHistoryOpen(false);
    setActiveTool((current) => toggleTool(current, tool));
  }, []);

  const toggleSettings = useCallback(() => {
    setWorkspaceOpen(false);
    setTagManagerOpen(false);
    setExportOpen(false);
    setHistoryOpen(false);
    setSettingsOpen((previous) => {
      const next = !previous;
      if (next) setActiveTool(null);
      return next;
    });
  }, []);

  const toggleHistory = useCallback(() => {
    setWorkspaceOpen(false);
    setTagManagerOpen(false);
    setExportOpen(false);
    setSettingsOpen(false);
    setHistoryOpen((previous) => {
      const next = !previous;
      if (next) setActiveTool(null);
      return next;
    });
  }, []);

  const handleClassifierSettingsChange = useCallback((next: ClassifierSettings) => {
    const normalized = normalizeClassifierSettings(next);
    setActiveClassifierSettings(normalized);
    const previous = collectionRef.current;
    if (
      classifierSettingsEqual(
        normalizeClassifierSettings(previous.classifierSettings),
        normalized,
      )
    ) {
      return;
    }
    const library = activeLibrary(previous);
    const updatedLibrary = recordLibraryAction(
      library,
      library,
      'Classifier settings updated',
      'settings',
    );
    const updated = updateActive(
      { ...previous, classifierSettings: normalized },
      () => updatedLibrary,
    );
    collectionRef.current = updated;
    setCollection(updated);
  }, []);

  const handleAutoTagSettingsChange = useCallback((next: AutoTagSettings) => {
    const normalized = normalizeAutoTagSettings(next);
    setActiveAutoTagSettings(normalized);
    const previous = collectionRef.current;
    const previousSettings = normalizeAutoTagSettings(previous.autoTagSettings);
    if (autoTagSettingsEqual(previousSettings, normalized)) {
      return;
    }
    const updated = updateActive(
      { ...previous, autoTagSettings: normalized },
      (library) =>
        previousSettings.sectionAutoTag === normalized.sectionAutoTag
          ? library
          : recordLibraryAction(
              library,
              library,
              'Auto-tag settings updated',
              'settings',
            ),
    );
    collectionRef.current = updated;
    setCollection(updated);
  }, []);

  const handleAssistantBadgeChange = useCallback(
    (count: number, warning: boolean) => {
      setAssistantBadge((previous) =>
        previous.count === count && previous.warning === warning
          ? previous
          : { count, warning },
      );
    },
    [],
  );

  const handleFolderInput = useCallback(
    (files: readonly File[]) => {
      const presentations = sortFolderFiles(files);
      if (presentations.length === 0) {
        if (files.length > 0) {
          pushNotice('No .pptx or .pptm presentations were found in that folder.');
        }
        return;
      }
      queueImportFiles(presentations);
    },
    [queueImportFiles, pushNotice],
  );

  const handleChooseFolder = useCallback(() => {
    const picker = getDirectoryPicker();
    if (!picker) {
      folderInputRef.current?.click();
      return;
    }
    void (async () => {
      try {
        const handle = await picker({ mode: 'read' });
        const presentations = await collectDirectoryPresentations(handle);
        if (presentations.length === 0) {
          pushNotice('No .pptx or .pptm presentations were found in that folder.');
          return;
        }
        queueImportFiles(presentations.map((entry) => entry.file));
      } catch (cause) {
        if (
          typeof cause === 'object' &&
          cause !== null &&
          'name' in cause &&
          (cause as { name?: unknown }).name === 'AbortError'
        ) {
          return;
        }
        pushNotice('Could not read that folder. Check its permissions and try again.', 'error');
      }
    })();
  }, [queueImportFiles, pushNotice]);

  const runNoticeAction = useCallback(() => {
    if (!notice?.action) return;
    const action = notice.action;
    setNotice(null);
    action.onClick();
  }, [notice]);

  const saveStatus: { label: string; short: string; tone: SaveTone } | null = persistenceOff
    ? { label: 'Session only', short: 'Session', tone: 'local' }
    : storageIssue
      ? {
          label:
            storageIssue.kind === 'invalid'
              ? 'Storage needs attention'
              : 'Storage unavailable',
          short: 'Storage',
          tone: 'error',
        }
      : saveFailed
        ? { label: 'Local save failed', short: 'Save failed', tone: 'error' }
        : null;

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

      <input
        ref={importInputRef}
        id="import-file"
        type="file"
        className="sr-only"
        accept=".pptx,.pptm,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        multiple
        tabIndex={-1}
        aria-label="Import presentation files"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          queueImportFiles(files);
        }}
      />

      <input
        ref={folderInputRef}
        id="import-folder"
        type="file"
        className="sr-only"
        multiple
        tabIndex={-1}
        aria-label="Import folder"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          handleFolderInput(files);
        }}
      />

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
            aria-label={`Workspace${saveStatus ? ` — ${saveStatus.label}` : ''}`}
            title={`Workspace${saveStatus ? ` — ${saveStatus.label}` : ''}`}
            onClick={openWorkspace}
          >
            <ArchiveIcon size={16} />
            <span className="btn__label">Workspace</span>
            {saveStatus ? (
              <span
                className={`header__save-badge header__save-badge--${saveStatus.tone}`}
                aria-hidden
              >
                <SaveStatusIcon tone={saveStatus.tone} size={12} />
                <span className="header__save-text">{saveStatus.short}</span>
              </span>
            ) : null}
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {saveStatus?.label ?? ''}
          </span>

          <button
            type="button"
            className="btn btn--ghost btn--sm header__history"
            aria-label={`History and trash${(repository.trash?.length ?? 0) > 0 ? `, ${repository.trash?.length} deleted item${repository.trash?.length === 1 ? '' : 's'}` : ''}`}
            title="History and trash"
            aria-pressed={historyOpen}
            aria-expanded={historyOpen}
            onClick={toggleHistory}
          >
            <HistoryIcon size={16} />
            <span className="btn__label">History</span>
            {(repository.trash?.length ?? 0) > 0 ? (
              <span className="header__history-count" aria-hidden>
                {repository.trash?.length}
              </span>
            ) : null}
          </button>

          <ImportMenu
            onImportFiles={openImport}
            onImportFolder={handleChooseFolder}
          />

          <button
            type="button"
            className="btn btn--ghost btn--sm header__topics"
            data-tool="topics"
            aria-label="Topics"
            title="Explore salient topic phrases from slide text"
            aria-pressed={activeTool === 'topics'}
            aria-expanded={activeTool === 'topics'}
            aria-controls="tools-panel"
            onClick={() => selectHeaderTool('topics')}
          >
            <HashIcon size={16} />
            <span className="btn__label">Topics</span>
          </button>

          <button
            type="button"
            className="btn btn--ghost btn--sm header__assistant"
            data-tool="assistant"
            aria-label={
              assistantBadge.count > 0
                ? `Assistant, ${assistantBadge.count} ${
                    assistantBadge.warning ? 'warning' : 'suggestion'
                  }${assistantBadge.count === 1 ? '' : 's'}`
                : 'Assistant'
            }
            title="Duplicate review, selection warnings, more-like-this and coverage ideas"
            aria-pressed={activeTool === 'assistant'}
            aria-expanded={activeTool === 'assistant'}
            aria-controls="tools-panel"
            onClick={() => selectHeaderTool('assistant')}
          >
            <SparkleIcon size={16} />
            <span className="btn__label">Assistant</span>
            {assistantBadge.count > 0 ? (
              <span
                className={`tool-btn__count${
                  assistantBadge.warning ? ' tool-btn__count--warn' : ''
                }`}
                aria-hidden
              >
                {assistantBadge.count}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            className="btn btn--ghost btn--sm header__settings"
            aria-label="Settings"
            title="Configure the auto classifier"
            aria-pressed={settingsOpen}
            aria-expanded={settingsOpen}
            onClick={toggleSettings}
          >
            <SettingsIcon size={16} />
            <span className="btn__label">Settings</span>
          </button>

          <button
            type="button"
            className="btn btn--primary btn--sm header__export"
            data-tool="shortlist"
            aria-label="Export"
            title="Choose and order slides to export"
            aria-pressed={activeTool === 'shortlist'}
            aria-expanded={activeTool === 'shortlist'}
            aria-controls="tools-panel"
            onClick={() => selectHeaderTool('shortlist')}
          >
            <ExportIcon size={16} />
            <span className="btn__label">Export</span>
            <span className="header__export-count" aria-hidden>
              {selectedIds.length}
            </span>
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
            results={results}
            selected={selected}
            filter={filter}
            query={query}
            onFilterChange={setFilter}
            onToggle={handleToggle}
            onToggleSlides={handleToggleSlides}
            onClearSelection={handleClearSelection}
            onClearQuery={() => setQuery('')}
            onImport={openImport}
            onManageTags={openTagManager}
            onAddTag={handleAddTag}
            onRemoveTag={handleRemoveTag}
            onCreateAndAddTag={handleCreateAndAddTag}
            onAcceptSuggestions={handleAcceptSuggestions}
            onDismissSuggestions={handleDismissSuggestions}
            suggestionSlides={assistantSuggestionSlides}
            onSetClassification={handleSetClassification}
            onBulkClassify={handleBulkClassify}
            onDeleteSlide={handleDeleteSlide}
            onBulkDelete={handleBulkDeleteSlides}
            onSetVersionAnnotation={handleSetVersionAnnotation}
            onDeleteVersion={handleDeleteVersion}
            onRestoreVersion={handleRestoreVersion}
            onSplitVersion={handleSplitVersion}
            onReturnSplit={handleReturnSplit}
            onMergeSlides={handleMergeDuplicateSlides}
            onKeepSlidesSeparate={handleKeepSlidesSeparate}
            selectionOrder={selectedIds}
            onMoveSelectionItem={handleMoveSelectionItem}
            onReorderSelection={handleReorderSelection}
            onAddToSelection={handleAddToSelection}
            onDeselectSlides={handleDeselectSlides}
            onExportSelection={openExport}
            activeTool={activeTool}
            onActiveToolChange={setActiveTool}
            onAssistantBadgeChange={handleAssistantBadgeChange}
            classifierSettings={classifierSettings}
            drawerOpen={drawerOpen}
          />
        </main>

        <Drawer
          open={pendingImport !== null}
          onClose={handleCancelImportReview}
          labelledBy="import-review-title"
        >
          <SidePanelHeader
            id="import-review-title"
            title="Import review"
            subtitle="Review new, changed and unchanged slides before importing."
            icon={<ImportIcon size={18} />}
            onClose={handleCancelImportReview}
            closeLabel="Cancel import review"
          />
          <div className="drawer__body">
            {pendingImport ? (
              <ImportReviewPanel
                review={pendingImport.review}
                requests={pendingImport.requests}
                reviewKey={String(pendingImport.token)}
                failures={pendingImport.failures}
                onConfirm={handleConfirmImportReview}
                onCancel={handleCancelImportReview}
              />
            ) : null}
          </div>
        </Drawer>

        <Drawer open={exportOpen} onClose={() => setExportOpen(false)} labelledBy="export-title">
          <SidePanelHeader
            id="export-title"
            title="Export"
            subtitle="Compose the selected slides into a deck."
            icon={<ExportIcon size={18} />}
            onClose={() => setExportOpen(false)}
          />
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
              warnings={exportWarnings}
              coverageHints={exportCoverageHints}
            />
          </div>
        </Drawer>

        <Drawer open={workspaceOpen} onClose={() => setWorkspaceOpen(false)} labelledBy="workspace-title">
          <SidePanelHeader
            id="workspace-title"
            title="Workspace"
            subtitle="Libraries, live sync folder and workspace bundle."
            icon={<ArchiveIcon size={18} />}
            onClose={() => setWorkspaceOpen(false)}
          />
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
              sync={syncFolder}
              onConnectSync={() => void handleSetupSyncFolder()}
              onReconnectSync={() => void handleReconnectSyncFolder()}
              onSyncNow={handleSyncNow}
              onDisconnectSync={() => void handleDisconnectSyncFolder()}
            />
          </div>
        </Drawer>

        <Drawer
          open={tagManagerOpen}
          onClose={() => setTagManagerOpen(false)}
          labelledBy="tags-title"
        >
          <SidePanelHeader
            id="tags-title"
            title="Tags"
            subtitle="Manage this library's vocabulary and review suggested tags."
            icon={<SettingsIcon size={18} />}
            onClose={() => setTagManagerOpen(false)}
          />
          <div className="drawer__body">
            <TagManager
              tags={repository.tags}
              slides={repository.slides}
              suggestions={suggestedTagGroups}
              onCreate={handleCreateTag}
              onRename={handleRenameTag}
              onSetAliases={handleSetTagAliases}
              onDelete={handleDeleteTag}
              onAcceptSuggestion={handleAcceptSuggestionGroup}
              onDismissSuggestion={handleDismissSuggestionGroup}
              onSuggestForUntagged={handleSuggestForUntagged}
            />
          </div>
        </Drawer>
        <Drawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          labelledBy="settings-title"
        >
          <SidePanelHeader
            id="settings-title"
            title="Settings"
            subtitle="Configure automatic classification and section tagging."
            icon={<SettingsIcon size={18} />}
            onClose={() => setSettingsOpen(false)}
          />
          <div className="drawer__body">
            <SettingsPanel
              settings={classifierSettings}
              onChange={handleClassifierSettingsChange}
              autoTagSettings={autoTagSettings}
              onAutoTagChange={handleAutoTagSettingsChange}
            />
          </div>
        </Drawer>
        <Drawer
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          labelledBy="history-title"
        >
          <SidePanelHeader
            id="history-title"
            title="History"
            subtitle="Restore deleted slides and versions, or review the changelog."
            icon={<HistoryIcon size={18} />}
            onClose={() => setHistoryOpen(false)}
          />
          <div className="drawer__body">
            <HistoryPanel
              trash={repository.trash ?? []}
              activity={repository.activity ?? []}
              historyStatus={historyStatus}
              onRestore={handleRestoreTrashEntry}
              onEmptyTrash={handleEmptyTrash}
              onRevert={handleRevertHistory}
              onForward={handleForwardHistory}
            />
          </div>
        </Drawer>
      </div>

      {dragActive ? (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay__card">
            <span className="drop-overlay__icon">
              <PptxGlyph size={32} />
            </span>
            <span className="drop-overlay__title">Drop presentations to import</span>
            <span className="drop-overlay__hint">
              .pptx or .pptm · one or several files · files stay on this device
            </span>
          </div>
        </div>
      ) : null}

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
          {notice.action ? (
            <button
              type="button"
              className="toast__action"
              onClick={runNoticeAction}
            >
              {notice.action.label}
            </button>
          ) : null}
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
