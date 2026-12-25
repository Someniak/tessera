import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
} from 'react';
import type { SlideContentType, SlideRepository } from '../lib/types.ts';
import { filterSearchResults, type SlideSearchResult } from '../lib/search.ts';
import { NEEDS_REVIEW, groupByTag, needsReview, type SlideGroup } from '../lib/grouping.ts';
import { DEFAULT_PAGE_SIZE, paginateFlat, paginateGroups } from '../lib/pagination.ts';
import {
  adaptiveOverscan,
  buildFlatRows,
  buildGroupedRows,
  computeGridMetrics,
  computeVirtualWindow,
  layoutVirtualRows,
  mergeRenderedRowIndices,
  renderedCardRange,
  sameVirtualWindow,
  type VirtualLayout,
  type VirtualRow,
  type VirtualWindow,
} from '../lib/virtualization.ts';
import {
  hashRowSignature,
  layoutRowHeightSignature,
  loadStoredRowHeights,
  rememberRowHeight,
  rowHeightStorageKey,
  saveStoredRowHeights,
  slideRowSignature,
  storedRowHeight,
  virtualRowContentSignature,
  type StoredRowHeightMap,
} from '../lib/row-heights.ts';
import {
  CONTENT_TYPE_LABELS,
  SLIDE_CONTENT_TYPES,
  type ClassificationOverrideUpdate,
  type ClassifierSettings,
} from '../lib/classify.ts';
import { sourceContextOf } from '../lib/source.ts';
import { findDuplicateClusters } from '../lib/duplicates.ts';
import {
  coverageHints,
  moreLikeThis,
  selectionWarnings,
  type SlideReviewSuggestions,
} from '../lib/assistant.ts';
import type { ToolId } from '../lib/toolbar.ts';
import { extractTopics } from '../lib/topics.ts';
import {
  clearActiveTopics,
  filterSearchResultsByTopics,
  resolveActiveTopics,
  toggleActiveTopic,
  topicFilterSignature,
} from '../lib/topicFilter.ts';
import { SlideCard } from './SlideCard.tsx';
import { TagPicker } from './TagPicker.tsx';
import { SelectionAssistant } from './SelectionAssistant.tsx';
import { SelectionOrderPanel } from './SelectionOrderPanel.tsx';
import { splitReturnInfo, type VersionAnnotationUpdate } from '../lib/versions.ts';
import { SlideLightbox } from './SlidePreviewOverlay.tsx';
import { MenuSelect } from './MenuSelect.tsx';
import { ToolsDrawer } from './ToolsDrawer.tsx';
import { TopicsPanel } from './TopicsPanel.tsx';
import { BulkClassificationPicker } from './BulkClassificationPicker.tsx';
import { useIsNarrow } from './Drawer.tsx';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  GridIcon,
  ImportIcon,
  ListIcon,
  SettingsIcon,
  TrashIcon,
} from './icons.tsx';

interface VirtualRowBoxProps {
  rowKey: string;
  className: string;
  style: CSSProperties;
  onMeasure: (key: string, height: number) => void;
  children: ReactNode;
}

/**
 * One virtual row. Reports its content height (excluding margin) through a
 * layout effect and ResizeObserver so later windows can reuse the measurement.
 */
function VirtualRowBox({
  rowKey,
  className,
  style,
  onMeasure,
  children,
}: VirtualRowBoxProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let lastHeight = 0;
    const report = () => {
      const height = element.getBoundingClientRect().height;
      if (!Number.isFinite(height) || height <= 0) return;
      if (Math.abs(height - lastHeight) < 0.5) return;
      lastHeight = height;
      onMeasure(rowKey, height);
    };
    report();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', report);
      return () => window.removeEventListener('resize', report);
    }
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [rowKey, onMeasure]);
  return (
    <div ref={ref} className={className} style={style} data-virtual-row={rowKey}>
      {children}
    </div>
  );
}

const EMPTY_VIRTUAL_WINDOW: VirtualWindow = {
  startIndex: 0,
  endIndex: 0,
  topSpacer: 0,
  bottomSpacer: 0,
};

export type SelectionFilter = 'all' | 'selected';

const NEEDS_REVIEW_FILTER = '__needs_review__';

interface SlidePickerProps {
  repository: SlideRepository;
  /** Scope-filtered results, already ordered by rank when a query is active. */
  results: readonly SlideSearchResult[];
  selected: ReadonlySet<string>;
  filter: SelectionFilter;
  /** Active search text, so the empty state and ranking display can adapt. */
  query: string;
  onFilterChange: (filter: SelectionFilter) => void;
  onToggle: (id: string) => void;
  /** Selects every listed slide, or clears them when all are selected. */
  onToggleSlides: (ids: readonly string[]) => void;
  onClearSelection: () => void;
  onClearQuery: () => void;
  onImport: () => void;
  onManageTags: () => void;
  onAddTag: (slideIds: readonly string[], tagId: string) => void;
  onRemoveTag: (slideIds: readonly string[], tagId: string) => void;
  onCreateAndAddTag: (slideIds: readonly string[], title: string) => void;
  onAcceptSuggestions: (
    slideIds: readonly string[],
    tagId: string,
    label: string | undefined,
  ) => void;
  onDismissSuggestions: (slideIds: readonly string[], tagId: string) => void;
  /** Library-wide pending tag suggestions for the Assistant review section. */
  suggestionSlides: readonly SlideReviewSuggestions[];
  onSetClassification: (
    slideId: string,
    update: ClassificationOverrideUpdate,
  ) => void;
  onBulkClassify: (
    slideIds: readonly string[],
    update: ClassificationOverrideUpdate,
  ) => void;
  onDeleteSlide: (slideId: string) => void;
  onBulkDelete: (slideIds: readonly string[]) => void;
  onSetVersionAnnotation: (
    slideId: string,
    versionNumber: number,
    update: VersionAnnotationUpdate,
  ) => void;
  onDeleteVersion: (slideId: string, versionNumber: number) => void;
  onRestoreVersion: (slideId: string, versionNumber: number) => void;
  onSplitVersion: (slideId: string, versionNumber: number) => void;
  onReturnSplit: (slideId: string, versionNumber: number) => void;
  onMergeSlides: (targetId: string, sourceIds: readonly string[]) => void;
  onKeepSlidesSeparate: (slideIds: readonly string[]) => void;
  selectionOrder: readonly string[];
  onMoveSelectionItem: (id: string, direction: 'up' | 'down') => void;
  onReorderSelection: (id: string, toIndex: number) => void;
  onAddToSelection: (ids: readonly string[]) => void;
  onDeselectSlides: (ids: readonly string[]) => void;
  onExportSelection: () => void;
  activeTool: ToolId | null;
  onActiveToolChange: (tool: ToolId | null) => void;
  onAssistantBadgeChange: (count: number, warning: boolean) => void;
  classifierSettings: ClassifierSettings;
  /** An Export/Workspace/Tags drawer is open, so close the tools panel. */
  drawerOpen: boolean;
}

export function SlidePicker({
  repository,
  results,
  selected,
  filter,
  query,
  onFilterChange,
  onToggle,
  onToggleSlides,
  onClearSelection,
  onClearQuery,
  onImport,
  onManageTags,
  onAddTag,
  onRemoveTag,
  onCreateAndAddTag,
  onAcceptSuggestions,
  onDismissSuggestions,
  suggestionSlides,
  onSetClassification,
  onBulkClassify,
  onDeleteSlide,
  onBulkDelete,
  onSetVersionAnnotation,
  onDeleteVersion,
  onRestoreVersion,
  onSplitVersion,
  onReturnSplit,
  onMergeSlides,
  onKeepSlidesSeparate,
  selectionOrder,
  onMoveSelectionItem,
  onReorderSelection,
  onAddToSelection,
  onDeselectSlides,
  onExportSelection,
  activeTool,
  onActiveToolChange,
  onAssistantBadgeChange,
  classifierSettings,
  drawerOpen,
}: SlidePickerProps) {
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [tagFilters, setTagFilters] = useState<readonly string[]>([]);
  const [typeFilters, setTypeFilters] = useState<readonly SlideContentType[]>([]);
  const [deckFilters, setDeckFilters] = useState<readonly string[]>([]);
  const [sectionFilters, setSectionFilters] = useState<readonly string[]>([]);
  const [hideBoilerplate, setHideBoilerplate] = useState(false);
  const [activeTopicIds, setActiveTopicIds] = useState<readonly string[]>(() => []);
  const [grouped, setGrouped] = useState(true);
  const [previewSlideId, setPreviewSlideId] = useState<string | null>(null);
  const [previewStartCompare, setPreviewStartCompare] = useState(false);
  const narrow = useIsNarrow();
  // Docked panel headings own the close button on wide screens; the modal
  // sheet keeps its close button in the tab strip instead.
  const panelClose = narrow ? undefined : () => onActiveToolChange(null);

  const searching = query.trim() !== '';

  // A stable signature of everything that changes which cards are listed or
  // how they are laid out. Paging resets to the first page only when this key
  // changes (or the repository itself changes); card selection, shortlist and
  // tool-panel state deliberately stay out of it so they never yank the user
  // back to the first page.
  const filterKey = [
    repository.id,
    repository.slides.length,
    filter,
    query,
    [...tagFilters].sort().join(','),
    [...typeFilters].sort().join(','),
    [...deckFilters].sort().join(','),
    [...sectionFilters].sort().join(','),
    hideBoilerplate ? '1' : '0',
    topicFilterSignature(activeTopicIds),
    grouped ? 'grouped' : 'flat',
    layout,
  ].join('\u0000');
  const [paging, setPaging] = useState(() => ({
    key: filterKey,
    repository,
    limit: DEFAULT_PAGE_SIZE,
  }));
  const pagingCurrent =
    paging.key === filterKey && paging.repository === repository;
  const renderLimit = pagingCurrent ? paging.limit : DEFAULT_PAGE_SIZE;
  const [isPending, startTransition] = useTransition();
  const loadMore = useCallback(() => {
    startTransition(() => {
      setPaging((previous) => {
        const base =
          previous.key === filterKey && previous.repository === repository
            ? previous.limit
            : DEFAULT_PAGE_SIZE;
        return {
          key: filterKey,
          repository,
          limit: base + DEFAULT_PAGE_SIZE,
        };
      });
    });
  }, [filterKey, repository, startTransition]);

  const [canVirtualize] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof IntersectionObserver !== 'undefined' &&
      typeof ResizeObserver !== 'undefined',
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  interface ViewportMetrics {
    width: number;
    viewportWidth: number;
    viewportHeight: number;
  }
  const viewportMetricsRef = useRef<ViewportMetrics>({
    width: 0,
    viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1024,
    viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 900,
  });
  const [viewportState, setViewportState] = useState<ViewportMetrics>(
    viewportMetricsRef.current,
  );
  const [virtualWindow, setVirtualWindow] =
    useState<VirtualWindow>(EMPTY_VIRTUAL_WINDOW);
  const committedWindowRef = useRef<VirtualWindow>(EMPTY_VIRTUAL_WINDOW);
  const layoutRef = useRef<VirtualLayout>({ rows: [], totalHeight: 0 });
  // `scrollTop` and the container's document offset are kept in refs: scroll
  // frames only commit React state when the mounted row window changes.
  const scrollTopRef = useRef(0);
  const containerTopRef = useRef(0);
  const syncVirtualWindow = useCallback(() => {
    const next = computeVirtualWindow(
      layoutRef.current,
      scrollTopRef.current,
      viewportMetricsRef.current.viewportHeight,
      adaptiveOverscan(viewportMetricsRef.current.viewportHeight),
    );
    if (sameVirtualWindow(committedWindowRef.current, next)) return;
    committedWindowRef.current = next;
    setVirtualWindow(next);
  }, []);
  const measureViewport = useCallback(() => {
    const element = containerRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const top = rect.top + window.scrollY;
    containerTopRef.current = top;
    scrollTopRef.current = window.scrollY - top;
    const next = {
      width: element.clientWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
    const previous = viewportMetricsRef.current;
    if (
      previous.width !== next.width ||
      previous.viewportWidth !== next.viewportWidth ||
      previous.viewportHeight !== next.viewportHeight
    ) {
      viewportMetricsRef.current = next;
      setViewportState(next);
    }
    syncVirtualWindow();
  }, [syncVirtualWindow]);
  useLayoutEffect(() => {
    if (!canVirtualize) return;
    measureViewport();
  }, [canVirtualize, filterKey, grouped, layout, measureViewport]);
  useEffect(() => {
    if (!canVirtualize) return;
    let frame = 0;
    let needsMeasure = false;
    const schedule = (measure: boolean) => {
      if (measure) needsMeasure = true;
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (needsMeasure) {
          needsMeasure = false;
          measureViewport();
          return;
        }
        scrollTopRef.current = window.scrollY - containerTopRef.current;
        syncVirtualWindow();
      });
    };
    const onScroll = () => schedule(false);
    const onResize = () => schedule(true);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    const observed = [containerRef.current, barRef.current].filter(
      (element): element is HTMLDivElement => element !== null,
    );
    const observer =
      observed.length > 0 && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => schedule(true))
        : null;
    if (observer) {
      for (const element of observed) observer.observe(element);
    }
    schedule(true);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [canVirtualize, measureViewport, syncVirtualWindow]);

  const topicsOpen = activeTool === 'topics';
  const topicsComputed = topicsOpen || activeTopicIds.length > 0;
  const topics = useMemo(
    () => (topicsComputed ? extractTopics(repository.slides) : []),
    [topicsComputed, repository.slides, classifierSettings],
  );
  const activeTopics = useMemo(
    () => resolveActiveTopics(topics, activeTopicIds),
    [topics, activeTopicIds],
  );
  useEffect(() => {
    if (!topicsComputed) return;
    setActiveTopicIds((previous) => {
      const valid = new Set(topics.map((topic) => topic.id));
      const next = previous.filter((id) => valid.has(id));
      return next.length === previous.length ? previous : next;
    });
  }, [topics, topicsComputed]);
  const handleToggleTopic = useCallback((topicId: string) => {
    setActiveTopicIds((previous) => toggleActiveTopic(previous, topicId));
  }, []);
  const handleClearTopics = useCallback(() => {
    setActiveTopicIds(clearActiveTopics());
  }, []);

  const assistantOpen = activeTool === 'assistant';
  // More-like-this and coverage ideas are only visible while the assistant
  // tool is open; skip their library-wide work when the panel is closed.
  const likeCandidates = useMemo(
    () => (assistantOpen ? moreLikeThis(repository, selected) : []),
    [assistantOpen, repository, selected, classifierSettings],
  );
  const warnings = useMemo(
    () => selectionWarnings(repository, selected),
    [repository, selected, classifierSettings],
  );
  const hints = useMemo(
    () => (assistantOpen ? coverageHints(repository, selected) : []),
    [assistantOpen, repository, selected, classifierSettings],
  );

  // Export, Workspace and tag manager drawers own the right edge while open.
  useEffect(() => {
    if (drawerOpen) onActiveToolChange(null);
  }, [drawerOpen, onActiveToolChange]);
  // The duplicate badge can lag one deferred render after a repository edit
  // while cards stay immediate; small libraries resolve on the same frame.
  const deferredRepository = useDeferredValue(repository);
  const duplicateClusters = useMemo(
    () => findDuplicateClusters(deferredRepository),
    [deferredRepository, classifierSettings],
  );
  const selectedDuplicateClusters = useMemo(
    () =>
      selected.size === 0
        ? duplicateClusters
        : duplicateClusters.filter((cluster) =>
            cluster.slideIds.some((id) => selected.has(id)),
          ),
    [duplicateClusters, selected],
  );
  const duplicateWarningIds = useMemo(
    () =>
      new Set(
        warnings
          .filter((warning) => warning.kind === 'duplicate')
          .flatMap((warning) => warning.slideIds),
      ),
    [warnings],
  );
  const uncoveredDuplicateCount =
    selected.size === 0
      ? duplicateClusters.length
      : selectedDuplicateClusters.filter(
          (cluster) => !cluster.slideIds.some((id) => duplicateWarningIds.has(id)),
        ).length;
  const assistantBadgeCount = warnings.length + uncoveredDuplicateCount;
  useEffect(() => {
    onAssistantBadgeChange(assistantBadgeCount, warnings.length > 0);
  }, [assistantBadgeCount, warnings.length, onAssistantBadgeChange]);
  const slidesById = useMemo(
    () => new Map(repository.slides.map((slide) => [slide.id, slide])),
    [repository.slides],
  );

  const tagFilterOptions = useMemo(
    () => [
      {
        value: NEEDS_REVIEW_FILTER,
        label: `Needs review (${repository.slides.filter(needsReview).length})`,
      },
      ...repository.tags.map((tag) => ({ value: tag.id, label: tag.title })),
    ],
    [repository.slides, repository.tags],
  );
  const typeFilterOptions = useMemo(
    () =>
      SLIDE_CONTENT_TYPES.map((value) => ({
        value,
        label: CONTENT_TYPE_LABELS[value],
      })),
    [],
  );

  const deckOptions = useMemo(
    () =>
      [
        ...new Set(
          repository.slides
            .map((slide) => sourceContextOf(slide)?.deckName)
            .filter((value): value is string => value !== undefined),
        ),
      ].toSorted((a, b) => a.localeCompare(b)),
    [repository.slides],
  );
  const sectionOptions = useMemo(
    () =>
      [
        ...new Set(
          repository.slides
            .map((slide) => sourceContextOf(slide)?.section)
            .filter((value): value is string => value !== undefined),
        ),
      ].toSorted((a, b) => a.localeCompare(b)),
    [repository.slides],
  );

  useEffect(() => {
    setTagFilters((previous) =>
      previous.every(
        (value) =>
          value === NEEDS_REVIEW_FILTER ||
          repository.tags.some((candidate) => candidate.id === value),
      )
        ? previous
        : previous.filter(
            (value) =>
              value === NEEDS_REVIEW_FILTER ||
              repository.tags.some((candidate) => candidate.id === value),
          ),
    );
  }, [repository.tags]);

  useEffect(() => {
    setDeckFilters((previous) => {
      const next = previous.filter((value) => deckOptions.includes(value));
      return next.length === previous.length ? previous : next;
    });
  }, [deckOptions]);

  useEffect(() => {
    setSectionFilters((previous) => {
      const next = previous.filter((value) => sectionOptions.includes(value));
      return next.length === previous.length ? previous : next;
    });
  }, [sectionOptions]);

  const visible = useMemo(() => {
    const filteredResults = filterSearchResults(results, {
      contentTypes: typeFilters.length > 0 ? typeFilters : undefined,
      deckNames: deckFilters.length > 0 ? deckFilters : undefined,
      sections: sectionFilters.length > 0 ? sectionFilters : undefined,
      hideBoilerplate,
    });
    let tagFiltered = filteredResults;
    if (tagFilters.length > 0) {
      const wantsReview = tagFilters.includes(NEEDS_REVIEW_FILTER);
      const selectedTagIds = tagFilters.filter((value) => value !== NEEDS_REVIEW_FILTER);
      tagFiltered = filteredResults.filter(
        (result) =>
          (wantsReview && needsReview(result.slide)) ||
          selectedTagIds.some((tagId) => result.slide.tagIds.includes(tagId)),
      );
    }
    return filterSearchResultsByTopics(tagFiltered, activeTopics);
  }, [
    results,
    tagFilters,
    typeFilters,
    deckFilters,
    sectionFilters,
    hideBoilerplate,
    classifierSettings,
    activeTopics,
  ]);

  const virtualActive = canVirtualize && visible.length > DEFAULT_PAGE_SIZE;
  const visibleSlides = useMemo(() => visible.map((result) => result.slide), [visible]);
  const visibleSlideIds = useMemo(
    () => visibleSlides.map((slide) => slide.id),
    [visibleSlides],
  );
  const groups = useMemo(
    () => groupByTag(repository, visibleSlides),
    [repository, visibleSlides],
  );
  const visibleIds = useMemo(
    () => new Set(visibleSlides.map((slide) => slide.id)),
    [visibleSlides],
  );
  const resultById = useMemo(
    () => new Map(visible.map((result) => [result.slide.id, result])),
    [visible],
  );
  const resultsByGroup = useMemo(() => {
    const map = new Map<string, SlideSearchResult[]>();
    for (const group of groups) {
      const entries: SlideSearchResult[] = [];
      for (const slide of group.slides) {
        const result = resultById.get(slide.id);
        if (result) entries.push(result);
      }
      map.set(group.id, entries);
    }
    return map;
  }, [groups, resultById]);
  const groupSelectableIds = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const group of groups) {
      map.set(
        group.id,
        group.id === NEEDS_REVIEW
          ? group.slides.map((slide) => slide.id)
          : repository.slides
              .filter(
                (slide) => visibleIds.has(slide.id) && slide.tagIds.includes(group.id),
              )
              .map((slide) => slide.id),
      );
    }
    return map;
  }, [groups, repository.slides, visibleIds]);
  const previewSlides = useMemo(
    () =>
      searching || !grouped
        ? visibleSlides
        : groups.flatMap((group) => group.slides),
    [searching, grouped, visibleSlides, groups],
  );
  const previewIndex = previewSlideId
    ? previewSlides.findIndex((slide) => slide.id === previewSlideId)
    : -1;
  const previewSlide =
    previewIndex >= 0
      ? previewSlides[previewIndex]
      : previewSlideId
        ? repository.slides.find((slide) => slide.id === previewSlideId)
        : undefined;
  const resolveSplitReturn = useCallback(
    (slideId: string, versionNumber: number) =>
      splitReturnInfo(repository, slideId, versionNumber),
    [repository],
  );
  const openPreview = useCallback((slideId: string) => {
    setPreviewStartCompare(false);
    setPreviewSlideId(slideId);
  }, []);
  const openCompare = useCallback((slideId: string) => {
    setPreviewStartCompare(true);
    setPreviewSlideId(slideId);
  }, []);
  const openSlideInPreview = useCallback((slideId: string) => {
    setPreviewStartCompare(false);
    setPreviewSlideId(slideId);
  }, []);
  const closePreview = useCallback(() => {
    setPreviewSlideId(null);
    setPreviewStartCompare(false);
  }, []);
  const previewPrevious = useMemo(
    () =>
      previewIndex > 0
        ? () => setPreviewSlideId(previewSlides[previewIndex - 1]!.id)
        : undefined,
    [previewIndex, previewSlides],
  );
  const previewNext = useMemo(
    () =>
      previewIndex >= 0 && previewIndex < previewSlides.length - 1
        ? () => setPreviewSlideId(previewSlides[previewIndex + 1]!.id)
        : undefined,
    [previewIndex, previewSlides],
  );
  useEffect(() => {
    if (previewSlideId !== null && previewSlide === undefined) setPreviewSlideId(null);
  }, [previewSlideId, previewSlide]);

  const flatMode = searching || !grouped;
  const flatPage = useMemo(
    () => paginateFlat(visible, renderLimit),
    [visible, renderLimit],
  );
  const groupedPage = useMemo(
    () => paginateGroups(groups, renderLimit, collapsed),
    [groups, renderLimit, collapsed],
  );
  const loadedCount = flatMode ? flatPage.loaded : groupedPage.loaded;
  const totalCount = flatMode ? flatPage.total : groupedPage.total;
  const hasMore = flatMode ? flatPage.hasMore : groupedPage.hasMore;

  const resultGroups = useMemo(
    () =>
      groups.map((group) => ({
        id: group.id,
        slides: resultsByGroup.get(group.id) ?? [],
      })),
    [groups, resultsByGroup],
  );
  const gridMetrics = useMemo(
    () =>
      computeGridMetrics(
        layout,
        viewportState.width,
        viewportState.viewportWidth,
      ),
    [layout, viewportState.width, viewportState.viewportWidth],
  );
  const storedHeightsRef = useRef<StoredRowHeightMap | null>(null);
  if (storedHeightsRef.current === null) {
    storedHeightsRef.current = loadStoredRowHeights();
  }
  const persistTimerRef = useRef<number | null>(null);
  const schedulePersistHeights = useCallback(() => {
    if (persistTimerRef.current !== null) return;
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      if (storedHeightsRef.current) saveStoredRowHeights(storedHeightsRef.current);
    }, 250);
  }, []);
  useEffect(() => {
    const flush = () => {
      if (storedHeightsRef.current) saveStoredRowHeights(storedHeightsRef.current);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
      }
      flush();
    };
  }, []);
  const [measureVersion, setMeasureVersion] = useState(0);
  const flushScheduledRef = useRef(false);
  const scheduleMeasureFlush = useCallback(() => {
    if (flushScheduledRef.current) return;
    flushScheduledRef.current = true;
    queueMicrotask(() => {
      flushScheduledRef.current = false;
      setMeasureVersion((version) => version + 1);
    });
  }, []);
  const virtualRows = useMemo<VirtualRow<SlideSearchResult>[]>(() => {
    if (!virtualActive) return [];
    return flatMode
      ? buildFlatRows(visible, gridMetrics, layout)
      : buildGroupedRows(resultGroups, collapsed, gridMetrics, layout);
  }, [virtualActive, collapsed, flatMode, gridMetrics, layout, resultGroups, visible]);
  const vocabularySignature = useMemo(
    () =>
      hashRowSignature(
        repository.tags.map((candidate) => `${candidate.id}:${candidate.title}`).join('\u001d'),
      ),
    [repository.tags],
  );
  const layoutSignature = useMemo(
    () => layoutRowHeightSignature(layout, gridMetrics, viewportState.width),
    [gridMetrics, layout, viewportState.width],
  );
  const rowKeys = useMemo(() => {
    const keys = new Map<string, string>();
    const slideSignatures = new WeakMap<object, string>();
    const itemSignature = (item: SlideSearchResult): string => {
      let base = slideSignatures.get(item.slide);
      if (base === undefined) {
        base = slideRowSignature(item.slide);
        slideSignatures.set(item.slide, base);
      }
      return item.snippet === '' ? base : hashRowSignature(`${base}\u001d${item.snippet}`);
    };
    for (const row of virtualRows) {
      const group = row.kind === 'header' ? groups[row.groupIndex] : undefined;
      const extra =
        row.kind === 'header'
          ? `${vocabularySignature}|${group?.title ?? ''}|${group?.slides.length ?? 0}`
          : vocabularySignature;
      const signature = virtualRowContentSignature(row, itemSignature, extra);
      keys.set(row.key, rowHeightStorageKey(layoutSignature, signature));
    }
    return keys;
  }, [groups, layoutSignature, virtualRows, vocabularySignature]);
  const rowKeysRef = useRef(rowKeys);
  rowKeysRef.current = rowKeys;
  const recordRowHeight = useCallback(
    (rowKey: string, height: number) => {
      // Before the first container measurement the width/layout key is not
      // meaningful yet; skip persisting until the real geometry is known.
      if (viewportMetricsRef.current.width <= 0) return;
      const persistedKey = rowKeysRef.current.get(rowKey);
      const store = storedHeightsRef.current;
      if (!persistedKey || !store) return;
      if (!rememberRowHeight(store, persistedKey, height)) return;
      scheduleMeasureFlush();
      schedulePersistHeights();
    },
    [scheduleMeasureFlush, schedulePersistHeights],
  );
  const measuredHeights = useMemo(() => {
    const map = new Map<string, number>();
    const store = storedHeightsRef.current;
    if (!store) return map;
    for (const row of virtualRows) {
      const persistedKey = rowKeys.get(row.key);
      if (!persistedKey) continue;
      const height = storedRowHeight(store, persistedKey);
      if (height !== undefined) map.set(row.key, height);
    }
    return map;
    // measureVersion intentionally invalidates the in-place LRU map snapshot.
  }, [measureVersion, rowKeys, virtualRows]);
  const virtualLayout = useMemo(
    () => layoutVirtualRows(virtualRows, measuredHeights),
    [measuredHeights, virtualRows],
  );
  layoutRef.current = virtualLayout;
  useLayoutEffect(() => {
    syncVirtualWindow();
  }, [syncVirtualWindow, viewportState.viewportHeight, virtualLayout]);
  const rowIndexBySlideId = useMemo(() => {
    const map = new Map<string, number>();
    virtualRows.forEach((row, index) => {
      for (const item of row.items) map.set(item.slide.id, index);
    });
    return map;
  }, [virtualRows]);
  const [pinnedSlideIds, setPinnedSlideIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const updatePinnedSlide = useCallback((id: string | null) => {
    setPinnedSlideIds((previous) => {
      if (id === null) return previous.size === 0 ? previous : new Set();
      if (previous.size === 1 && previous.has(id)) return previous;
      return new Set([id]);
    });
  }, []);
  const handleFocusIn = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      if (!(event.target instanceof Element)) return;
      const card = event.target.closest('.card[data-slide-id]');
      updatePinnedSlide(card?.getAttribute('data-slide-id') ?? null);
    },
    [updatePinnedSlide],
  );
  const handleFocusOut = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      const related = event.relatedTarget;
      if (related instanceof Element) {
        const card = related.closest('.card[data-slide-id]');
        updatePinnedSlide(card?.getAttribute('data-slide-id') ?? null);
        return;
      }
      updatePinnedSlide(null);
    },
    [updatePinnedSlide],
  );
  const pinnedRowIndices = useMemo(() => {
    const indices: number[] = [];
    for (const id of pinnedSlideIds) {
      const index = rowIndexBySlideId.get(id);
      if (index !== undefined) indices.push(index);
    }
    return indices;
  }, [pinnedSlideIds, rowIndexBySlideId]);
  const renderedRowIndices = useMemo(
    () =>
      mergeRenderedRowIndices(
        virtualWindow,
        pinnedRowIndices,
        virtualRows.length,
      ),
    [pinnedRowIndices, virtualRows.length, virtualWindow],
  );
  const mountedCardRange = useMemo(() => {
    const windowIndices: number[] = [];
    for (
      let index = virtualWindow.startIndex;
      index < virtualWindow.endIndex;
      index += 1
    ) {
      windowIndices.push(index);
    }
    return renderedCardRange(virtualRows, windowIndices);
  }, [virtualRows, virtualWindow.endIndex, virtualWindow.startIndex]);

  const fallbackHasMore = !canVirtualize && hasMore;
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef(loadMore);
  useEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);
  useEffect(() => {
    if (!fallbackHasMore) return;
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
      },
      { rootMargin: '720px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [fallbackHasMore, filterKey]);

  const selectedSlides = useMemo(
    () => repository.slides.filter((slide) => selected.has(slide.id)),
    [repository.slides, selected],
  );
  const versionCount = useMemo(
    () => repository.slides.reduce((sum, slide) => sum + slide.versions.length, 0),
    [repository.slides],
  );
  const filtered =
    tagFilters.length > 0 ||
    typeFilters.length > 0 ||
    deckFilters.length > 0 ||
    sectionFilters.length > 0 ||
    hideBoilerplate ||
    activeTopics.length > 0 ||
    searching;

  const toggleCollapsed = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    setTagFilters([]);
    setTypeFilters([]);
    setDeckFilters([]);
    setSectionFilters([]);
    setHideBoilerplate(false);
    setActiveTopicIds(clearActiveTopics());
    onFilterChange('all');
    onClearQuery();
  };

  // Stable one-card adapters keep memoised SlideCards from re-rendering when
  // selection, shortlist or tool state changes elsewhere in the picker.
  const addTagToSlide = useCallback(
    (slideId: string, tagId: string) => onAddTag([slideId], tagId),
    [onAddTag],
  );
  const removeTagFromSlide = useCallback(
    (slideId: string, tagId: string) => onRemoveTag([slideId], tagId),
    [onRemoveTag],
  );
  const createAndAddTagToSlide = useCallback(
    (slideId: string, title: string) => onCreateAndAddTag([slideId], title),
    [onCreateAndAddTag],
  );
  const filterByTag = useCallback((tagId: string) => setTagFilters([tagId]), []);

  const renderCards = (items: readonly SlideSearchResult[]) =>
    items.map(({ slide, titleRanges, snippet, snippetRanges }) => (
      <SlideCard
        key={slide.id}
        slide={slide}
        vocabulary={repository.tags}
        selected={selected.has(slide.id)}
        onToggle={onToggle}
        onAddTag={addTagToSlide}
        onRemoveTag={removeTagFromSlide}
        onCreateAndAddTag={createAndAddTagToSlide}
        onAcceptSuggestions={onAcceptSuggestions}
        onDismissSuggestions={onDismissSuggestions}
        onFilterTag={filterByTag}
        onPreview={openPreview}
        onCompareVersions={openCompare}
        onDeleteSlide={onDeleteSlide}
        classifierSettings={classifierSettings}
        onSetClassification={onSetClassification}
        onSetVersionAnnotation={onSetVersionAnnotation}
        match={searching ? { titleRanges, snippet, snippetRanges } : undefined}
      />
    ));

  const renderGrid = (items: readonly SlideSearchResult[]) => (
    <div className={layout === 'grid' ? 'grid' : 'grid grid--list'}>
      {renderCards(items)}
    </div>
  );

  const renderVirtualCardRow = (items: readonly SlideSearchResult[]) => (
    <div
      className={layout === 'grid' ? 'grid' : 'grid grid--list'}
      style={{
        gridTemplateColumns: `repeat(${gridMetrics.columns}, minmax(0, 1fr))`,
        columnGap: gridMetrics.columnGap,
      }}
    >
      {renderCards(items)}
    </div>
  );

  const renderGroupHead = (group: SlideGroup, isCollapsed: boolean) => {
    const selectableIds = groupSelectableIds.get(group.id) ?? [];
    const allSelected =
      selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
    const groupSlideIds = group.slides.map((slide) => slide.id);
    return (
      <div className="group__head">
        <button
          type="button"
          className="group__disclosure"
          aria-expanded={!isCollapsed}
          onClick={() => toggleCollapsed(group.id)}
        >
          {isCollapsed ? (
            <ChevronRightIcon size={15} />
          ) : (
            <ChevronDownIcon size={15} />
          )}
          <span className="group__title">{group.title}</span>
          <span className="group__count">{group.slides.length}</span>
        </button>
        <span className="group__rule" aria-hidden />
        <div className="group__actions">
          <TagPicker
            tags={repository.tags}
            targets={group.slides}
            triggerLabel="Tag group"
            triggerAriaLabel={`Tag ${group.title} group`}
            triggerClassName="group__toggle"
            onAddTag={(tagId) => onAddTag(groupSlideIds, tagId)}
            onRemoveTag={(tagId) => onRemoveTag(groupSlideIds, tagId)}
            onCreateTag={(title) => onCreateAndAddTag(groupSlideIds, title)}
            onAcceptSuggestion={(slideIds, tagId, label) =>
              onAcceptSuggestions(slideIds, tagId, label)
            }
            onDismissSuggestion={(slideIds, tagId) =>
              onDismissSuggestions(slideIds, tagId)
            }
            onReviewSuggestions={onManageTags}
          />
          <button
            type="button"
            className="group__toggle"
            onClick={() => onToggleSlides(selectableIds)}
          >
            {allSelected ? 'Clear' : 'Select all'}
          </button>
        </div>
      </div>
    );
  };

  const renderVirtualRow = (index: number) => {
    const row = virtualRows[index];
    const position = virtualLayout.rows[index];
    if (!row || !position) return null;
    const outsideWindow =
      index < virtualWindow.startIndex || index >= virtualWindow.endIndex;
    const style: CSSProperties = outsideWindow
      ? {
          position: 'absolute',
          top: position.top,
          left: 0,
          right: 0,
        }
      : { marginBottom: row.gapAfter };
    const group = row.kind === 'header' ? groups[row.groupIndex] : undefined;
    return (
      <VirtualRowBox
        key={row.key}
        rowKey={row.key}
        className={`virtual-row${outsideWindow ? ' virtual-row--pinned' : ''}${row.kind === 'header' ? ' virtual-row--header' : ''}`}
        style={style}
        onMeasure={recordRowHeight}
      >
        {row.kind === 'header'
          ? group
            ? renderGroupHead(group, collapsed.has(group.id))
            : null
          : renderVirtualCardRow(row.items)}
      </VirtualRowBox>
    );
  };

  const virtualGroupSegments = useMemo(() => {
    if (!virtualActive || flatMode || renderedRowIndices.length === 0) return [];
    const byGroup = new Map<number, number[]>();
    for (const index of renderedRowIndices) {
      const row = virtualRows[index];
      if (!row) continue;
      const indices = byGroup.get(row.groupIndex);
      if (indices) indices.push(index);
      else byGroup.set(row.groupIndex, [index]);
    }
    return [...byGroup.entries()]
      .toSorted((a, b) => a[0] - b[0])
      .map(([groupIndex, indices]) => ({
        group: groups[groupIndex],
        indices,
      }))
      .filter(
        (segment): segment is { group: SlideGroup; indices: number[] } =>
          segment.group !== undefined,
      );
  }, [virtualActive, flatMode, groups, renderedRowIndices, virtualRows]);

  return (
    <section className="library" aria-labelledby="picker-title">
      <div className="library-bar" ref={barRef}>
        <div className="library-bar__heading">
          <h1 className="page-title" id="picker-title">
            Slide library
          </h1>
          <p className="library-meta">
            <span>
              <strong>{visible.length}</strong>
              {filtered ? ` of ${repository.slides.length}` : ''}{' '}
              slide{repository.slides.length === 1 ? '' : 's'}
            </span>
            <span className="library-meta__sep library-meta__extra" aria-hidden>
              ·
            </span>
            <span className="library-meta__extra">{repository.tags.length} tags</span>
            <span className="library-meta__sep library-meta__extra" aria-hidden>
              ·
            </span>
            <span className="library-meta__extra">{versionCount} versions</span>
          </p>
        </div>

        {repository.slides.length > 0 ? (
          <div className="toolbar" role="toolbar" aria-label="Library controls">
            {selectedSlides.length > 0 ? (
              <div className="toolbar__actions" role="group" aria-label="Selection actions">
                <span className="toolbar__selection-count">
                  {selectedSlides.length} selected
                </span>
                <TagPicker
                  tags={repository.tags}
                  targets={selectedSlides}
                  triggerLabel="Tag selected"
                  triggerAriaLabel={`Tag ${selectedSlides.length} selected slide${
                    selectedSlides.length === 1 ? '' : 's'
                  }`}
                  triggerClassName="toolbar__bulk-tag"
                  onAddTag={(tagId) => onAddTag(selectedSlides.map((slide) => slide.id), tagId)}
                  onRemoveTag={(tagId) =>
                    onRemoveTag(selectedSlides.map((slide) => slide.id), tagId)
                  }
                  onCreateTag={(title) =>
                    onCreateAndAddTag(selectedSlides.map((slide) => slide.id), title)
                  }
                  onAcceptSuggestion={(slideIds, tagId, label) =>
                    onAcceptSuggestions(slideIds, tagId, label)
                  }
                  onDismissSuggestion={(slideIds, tagId) =>
                    onDismissSuggestions(slideIds, tagId)
                  }
                  onReviewSuggestions={onManageTags}
                />
                <BulkClassificationPicker
                  selectedCount={selectedSlides.length}
                  onApply={(update) =>
                    onBulkClassify(
                      selectedSlides.map((slide) => slide.id),
                      update,
                    )
                  }
                />
                <button
                  type="button"
                  className="toolbar__bulk-trash"
                  aria-label={`Move ${selectedSlides.length} selected slide${
                    selectedSlides.length === 1 ? '' : 's'
                  } to Trash`}
                  title="Move selected slides to Trash"
                  onClick={() =>
                    onBulkDelete(selectedSlides.map((slide) => slide.id))
                  }
                >
                  <TrashIcon size={13} />
                  <span>Trash</span>
                </button>
                <button
                  type="button"
                  className="text-btn toolbar__clear-selection"
                  onClick={onClearSelection}
                >
                  Clear
                </button>
              </div>
            ) : null}

            <div className="toolbar__cluster toolbar__scope" role="group" aria-label="Scope">
              <div className="scope-switch">
                <button
                  type="button"
                  className="scope-switch__btn"
                  aria-pressed={filter === 'all'}
                  data-scope="all"
                  onClick={() => onFilterChange('all')}
                >
                  All slides{' '}
                  <span className="scope-switch__count">{repository.slides.length}</span>
                </button>
                <button
                  type="button"
                  className="scope-switch__btn"
                  aria-pressed={filter === 'selected'}
                  data-scope="selected"
                  onClick={() => onFilterChange('selected')}
                >
                  Selected <span className="scope-switch__count">{selected.size}</span>
                </button>
              </div>

            </div>

            <span className="toolbar__divider" aria-hidden />

            <div
              className="toolbar__filters toolbar__filter-group"
              role="group"
              aria-label="Filters"
            >
              <MenuSelect
                label="Filter by tag"
                filterId="tag"
                className="filter--tag"
                values={tagFilters}
                options={tagFilterOptions}
                allLabel="All tags"
                summaryLabel={(count) => `${count} tags`}
                onChange={setTagFilters}
              />
              <button
                type="button"
                className="toolbar__tags-btn toolbar__tags-btn--icon"
                aria-label="Tags"
                title="Manage tags and review suggestions"
                onClick={onManageTags}
              >
                <SettingsIcon size={14} />
              </button>
              <MenuSelect
                label="Filter by type"
                filterId="type"
                className="filter--type"
                values={typeFilters}
                options={typeFilterOptions}
                allLabel="All types"
                summaryLabel={(count) => `${count} types`}
                onChange={(values) => setTypeFilters(values as SlideContentType[])}
              />
              <MenuSelect
                label="Filter by deck"
                filterId="deck"
                className="filter--deck"
                values={deckFilters}
                options={deckOptions.map((name) => ({ value: name, label: name }))}
                allLabel="All decks"
                summaryLabel={(count) => `${count} decks`}
                onChange={setDeckFilters}
              />
              <MenuSelect
                label="Filter by section"
                filterId="section"
                className="filter--section"
                values={sectionFilters}
                options={sectionOptions.map((name) => ({ value: name, label: name }))}
                allLabel="All sections"
                summaryLabel={(count) => `${count} sections`}
                onChange={setSectionFilters}
              />
              <button
                type="button"
                className="toolbar__hide-boilerplate"
                aria-pressed={hideBoilerplate}
                aria-label="Hide boilerplate"
                title="Hide slides classified as title, agenda, divider, closing or legal"
                onClick={() => setHideBoilerplate((previous) => !previous)}
              >
                <span className="toolbar__hide-check" aria-hidden>
                  {hideBoilerplate ? <CheckIcon size={10} strokeWidth={2.8} /> : null}
                </span>
                <span className="toolbar__hide-label">Hide boilerplate</span>
              </button>
            </div>

            {filtered ? (
              <button
                type="button"
                className="text-btn toolbar__clear-filters"
                onClick={resetFilters}
              >
                Clear filters
              </button>
            ) : null}

            <span className="toolbar__divider" aria-hidden />

            <div className="toolbar__cluster toolbar__view" role="group" aria-label="View">
              <button
                type="button"
                className="toolbar__toggle"
                aria-pressed={!grouped}
                title={
                  searching
                    ? 'Search results are shown in ranked order'
                    : grouped
                      ? 'Show one flat list instead of tag groups'
                      : 'Group slides by tag'
                }
                onClick={() => setGrouped((prev) => !prev)}
              >
                {grouped ? 'Grouped' : 'Ungrouped'}
              </button>

              <div className="segmented" role="group" aria-label="Layout">
                <button
                  type="button"
                  aria-pressed={layout === 'grid'}
                  aria-label="Grid layout"
                  onClick={() => setLayout('grid')}
                >
                  <GridIcon size={16} />
                </button>
                <button
                  type="button"
                  aria-pressed={layout === 'list'}
                  aria-label="List layout"
                  onClick={() => setLayout('list')}
                >
                  <ListIcon size={16} />
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {activeTopics.length > 0 ? (
        <div className="topics-active" role="region" aria-label="Active topic filters">
          <span className="topics-active__label">Topics</span>
          <ul className="topics-active__list">
            {activeTopics.map((topic) => (
              <li key={topic.id}>
                <button
                  type="button"
                  className="topic-chip topic-chip--active"
                  data-topic-id={topic.id}
                  aria-label={`Remove topic ${topic.phrase}`}
                  onClick={() => handleToggleTopic(topic.id)}
                >
                  <span className="topic-chip__phrase">{topic.phrase}</span>
                  <CloseIcon size={12} />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="text-btn topics-active__clear"
            aria-label="Clear all active topic filters"
            onClick={handleClearTopics}
          >
            Clear all
          </button>
        </div>
      ) : null}

      <div
        className={`library-body${activeTool ? ' library-body--tools' : ''}`}
        data-tools-open={activeTool ? 'true' : 'false'}
      >
        <div
          ref={containerRef}
          className={`groups${virtualActive ? ' groups--virtual' : ''}`}
          onFocusCapture={virtualActive ? handleFocusIn : undefined}
          onBlurCapture={virtualActive ? handleFocusOut : undefined}
        >
        {repository.slides.length === 0 ? (
          <div className="empty">
            <span className="empty__mark">
              <ImportIcon size={22} />
            </span>
            <h2 className="empty__title">Your library is empty</h2>
            <p className="empty__text">
              Import a .pptx deck and Tessera files each slide into the pool. Every slide keeps its
              own version history, so re-importing a deck updates slides instead of duplicating
              them.
            </p>
            <button type="button" className="btn btn--primary" onClick={onImport}>
              <ImportIcon size={16} />
              Import slides
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="empty empty--filtered">
            <h2 className="empty__title">No slides match</h2>
            <p className="empty__text">
              {searching
                ? `Nothing in this library matches “${query.trim()}”. Search covers titles, body text and tags; every term must match.`
                : 'No slides match the current filters. Clear a filter or turn off Hide boilerplate.'}
            </p>
            <button type="button" className="btn btn--ghost" onClick={resetFilters}>
              Clear filters
            </button>
          </div>
        ) : virtualActive ? (
          <>
            <div
              className="virtual-spacer virtual-spacer--top"
              style={{ height: virtualWindow.topSpacer }}
              aria-hidden
            />
            {flatMode
              ? renderedRowIndices.map(renderVirtualRow)
              : virtualGroupSegments.map(({ group, indices }) => (
                  <div className="group" key={group.id}>
                    {indices.map(renderVirtualRow)}
                  </div>
                ))}
            <div
              className="virtual-spacer virtual-spacer--bottom"
              style={{ height: virtualWindow.bottomSpacer }}
              aria-hidden
            />
          </>
        ) : flatMode ? (
          // A ranked list is the result itself, so skip tag grouping while a
          // query is active; tags and type filters still narrow the results.
          renderGrid(flatPage.items)
        ) : (
          groupedPage.groups.map(({ group, slides, collapsed: isCollapsed }) => {
            const loadedGroupResults = (resultsByGroup.get(group.id) ?? []).slice(
              0,
              slides.length,
            );
            return (
              <div className="group" key={group.id}>
                {renderGroupHead(group, isCollapsed)}
                {isCollapsed || loadedGroupResults.length === 0
                  ? null
                  : renderGrid(loadedGroupResults)}
              </div>
            );
          })
        )}
        {visible.length > 0 ? (
          <div
            className="library-paging"
            data-has-more={virtualActive ? 'false' : hasMore ? 'true' : 'false'}
            data-virtualized={virtualActive ? 'true' : 'false'}
          >
            {virtualActive ? (
              <p
                className="library-paging__status"
                role="status"
                aria-live="polite"
              >
                Showing{' '}
                {mountedCardRange
                  ? `${mountedCardRange.start + 1}–${mountedCardRange.end + 1}`
                  : '0'}{' '}
                of {visible.length} slides
              </p>
            ) : hasMore ? (
              <>
                <p
                  className="library-paging__status"
                  role="status"
                  aria-live="polite"
                >
                  Showing {loadedCount} of {totalCount} slides
                </p>
                <button
                  type="button"
                  className="btn btn--ghost library-paging__more"
                  aria-busy={isPending ? true : undefined}
                  onClick={loadMore}
                >
                  Load more slides
                  <span className="sr-only">
                    {' '}
                    — showing {loadedCount} of {totalCount}
                  </span>
                </button>
              </>
            ) : null}
            <div
              id="library-sentinel"
              ref={sentinelRef}
              className="library-sentinel"
              aria-hidden="true"
            />
          </div>
        ) : null}
        </div>

        {activeTool ? (
          <ToolsDrawer
            activeTool={activeTool}
            counts={{
              topics: topics.length,
              assistantWarnings: warnings.length,
              shortlist: selected.size,
            }}
            onSelect={(tool) => onActiveToolChange(tool)}
            onClose={() => onActiveToolChange(null)}
          >
            {activeTool === 'topics' ? (
              <TopicsPanel
                topics={topics}
                activeTopicIds={activeTopicIds}
                onToggleTopic={handleToggleTopic}
                onClearTopics={handleClearTopics}
                visibleIds={visibleSlideIds}
                selected={selected}
                onSelectVisible={onAddToSelection}
                onDeselectVisible={onDeselectSlides}
                onClose={panelClose}
              />
            ) : null}
            {activeTool === 'assistant' ? (
              <SelectionAssistant
                selectedCount={selected.size}
                candidates={likeCandidates}
                warnings={warnings}
                hints={hints}
                suggestionSlides={suggestionSlides}
                onAddToSelection={onAddToSelection}
                onDeselectSlides={onDeselectSlides}
                onAcceptSuggestions={onAcceptSuggestions}
                onDismissSuggestions={onDismissSuggestions}
                duplicateClusters={selectedDuplicateClusters}
                totalDuplicateClusters={duplicateClusters.length}
                slidesById={slidesById}
                onMergeDuplicates={onMergeSlides}
                onKeepSlidesSeparate={onKeepSlidesSeparate}
                onClose={panelClose}
              />
            ) : null}
            {activeTool === 'shortlist' ? (
              <SelectionOrderPanel
                selectionOrder={selectionOrder}
                slidesById={slidesById}
                onRemove={(id) => onDeselectSlides([id])}
                onMove={onMoveSelectionItem}
                onReorder={onReorderSelection}
                onClear={() => {
                  onClearSelection();
                  onActiveToolChange(null);
                }}
                onExport={onExportSelection}
                onClose={panelClose}
              />
            ) : null}
          </ToolsDrawer>
        ) : null}
      </div>
      {previewSlide ? (
        <SlideLightbox
          slide={previewSlide}
          onClose={closePreview}
          onPrevious={previewPrevious}
          onNext={previewNext}
          initialCompare={previewStartCompare}
          onRestoreVersion={(versionNumber) =>
            onRestoreVersion(previewSlide.id, versionNumber)
          }
          onSplitVersion={(versionNumber) =>
            onSplitVersion(previewSlide.id, versionNumber)
          }
          onReturnSplit={onReturnSplit}
          onOpenSlide={openSlideInPreview}
          onDeleteVersion={(versionNumber) =>
            onDeleteVersion(previewSlide.id, versionNumber)
          }
          onSetVersionAnnotation={(versionNumber, update) =>
            onSetVersionAnnotation(previewSlide.id, versionNumber, update)
          }
          resolveSplitReturn={resolveSplitReturn}
          positionLabel={
            previewIndex >= 0 ? `${previewIndex + 1} / ${previewSlides.length}` : undefined
          }
        />
      ) : null}
    </section>
  );
}


