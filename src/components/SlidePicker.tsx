import { useState } from 'react';
import type { Slide, SlideRepository, SlideVisual } from '../lib/types.ts';
import { groupByTag } from '../lib/grouping.ts';
import { SlideCard } from './SlideCard.tsx';
import { SaveStatusIcon, type SaveTone } from './SaveStatus.tsx';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  GridIcon,
  ImportIcon,
  ListIcon,
} from './icons.tsx';

export type SelectionFilter = 'all' | 'selected';

interface SlidePickerProps {
  repository: SlideRepository;
  slides: Slide[];
  selected: ReadonlySet<string>;
  filter: SelectionFilter;
  /** Active search text, so the empty state can offer the right way out. */
  query: string;
  onFilterChange: (filter: SelectionFilter) => void;
  onToggle: (id: string) => void;
  /** Selects every slide carrying the tag, or clears them when all are selected. */
  onToggleTag: (tagId: string) => void;
  onClearSelection: () => void;
  onClearQuery: () => void;
  onImport: () => void;
  saveLabel: string;
  saveTone: SaveTone;
  onOpenWorkspace: () => void;
}

export function SlidePicker({
  repository,
  slides,
  selected,
  filter,
  query,
  onFilterChange,
  onToggle,
  onToggleTag,
  onClearSelection,
  onClearQuery,
  onImport,
  saveLabel,
  saveTone,
  onOpenWorkspace,
}: SlidePickerProps) {
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [tag, setTag] = useState('all');
  const [visual, setVisual] = useState('all');
  const [grouped, setGrouped] = useState(true);

  const visible = slides.filter((slide) => {
    if (tag !== 'all' && !slide.tagIds.includes(tag)) return false;
    if (visual !== 'all' && slide.visual !== visual) return false;
    return true;
  });

  const groups = groupByTag(repository, visible);
  const versionCount = repository.slides.reduce((sum, slide) => sum + slide.versions.length, 0);
  const filtered = tag !== 'all' || visual !== 'all' || query.trim() !== '';

  const toggleCollapsed = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    setTag('all');
    setVisual('all');
    onFilterChange('all');
    onClearQuery();
  };

  const renderGrid = (groupSlides: Slide[]) => (
    <div className={layout === 'grid' ? 'grid' : 'grid grid--list'}>
      {groupSlides.map((slide) => (
        <SlideCard
          key={slide.id}
          slide={slide}
          tags={repository.tags.filter((t) => slide.tagIds.includes(t.id)).map((t) => t.title)}
          selected={selected.has(slide.id)}
          onToggle={onToggle}
        />
      ))}
    </div>
  );

  return (
    <section className="library" aria-labelledby="picker-title">
      <div className="library-bar">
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
          <button
            type="button"
            className={`save-state save-state--${saveTone}`}
            onClick={onOpenWorkspace}
            title="Open workspace and backup"
          >
            <span className="save-state__badge" aria-hidden>
              <SaveStatusIcon tone={saveTone} size={12} />
            </span>
            <span>{saveLabel}</span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {saveLabel}
          </span>
        </div>

        {repository.slides.length > 0 ? (
          <div className="toolbar" role="toolbar" aria-label="Library controls">
            <button
              type="button"
              className="pill"
              aria-pressed={filter === 'all'}
              onClick={() => onFilterChange('all')}
            >
              All slides <span className="pill__count">{repository.slides.length}</span>
            </button>
            <button
              type="button"
              className="pill"
              aria-pressed={filter === 'selected'}
              onClick={() => onFilterChange('selected')}
            >
              Selected <span className="pill__count">{selected.size}</span>
            </button>

            {selected.size > 0 ? (
              <button type="button" className="text-btn" onClick={onClearSelection}>
                Clear
              </button>
            ) : null}

            <span className="toolbar__divider" aria-hidden />

            <label className="filter">
              <span className="filter__label">Tag</span>
              <select
                className="select"
                aria-label="Filter by tag"
                data-active={tag !== 'all'}
                value={tag}
                onChange={(e) => setTag(e.target.value)}
              >
                <option value="all">All tags</option>
                {repository.tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="filter">
              <span className="filter__label">Type</span>
              <select
                className="select"
                aria-label="Filter by type"
                data-active={visual !== 'all'}
                value={visual}
                onChange={(e) => setVisual(e.target.value)}
              >
                <option value="all">All types</option>
                {SLIDE_VISUALS.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>

            {filtered ? (
              <button type="button" className="text-btn" onClick={resetFilters}>
                Reset
              </button>
            ) : null}

            <div className="toolbar__view">
              <button
                type="button"
                className="pill"
                aria-pressed={!grouped}
                title={grouped ? 'Show one flat list instead of tag groups' : 'Group slides by tag'}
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

      <div className="groups">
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
              {query.trim() !== ''
                ? `Nothing in this library matches “${query.trim()}”.`
                : 'No slides carry the selected tag and type.'}
            </p>
            <button type="button" className="btn btn--ghost" onClick={resetFilters}>
              Clear filters
            </button>
          </div>
        ) : grouped ? (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.id);
            const allSelected = group.slides.every((s) => selected.has(s.id));
            const isTag = group.id !== 'untagged';
            return (
              <div className="group" key={group.id}>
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
                  {isTag ? (
                    <button
                      type="button"
                      className="group__toggle"
                      onClick={() => onToggleTag(group.id)}
                    >
                      {allSelected ? 'Clear' : 'Select all'}
                    </button>
                  ) : null}
                </div>
                {isCollapsed ? null : renderGrid(group.slides)}
              </div>
            );
          })
        ) : (
          renderGrid(visible)
        )}
      </div>
    </section>
  );
}

const SLIDE_VISUALS: readonly { value: SlideVisual; label: string }[] = [
  { value: 'title', label: 'Title' },
  { value: 'agenda', label: 'Agenda' },
  { value: 'image', label: 'Image' },
  { value: 'chart', label: 'Chart' },
  { value: 'donut', label: 'Donut' },
  { value: 'warning', label: 'Warning' },
  { value: 'leaf', label: 'Sustainability' },
  { value: 'gantt', label: 'Timeline' },
  { value: 'checklist', label: 'Checklist' },
  { value: 'text', label: 'Text' },
];
