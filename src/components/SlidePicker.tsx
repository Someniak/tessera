import { useState } from 'react';
import type { Slide, SlideRepository, SlideVisual } from '../lib/types.ts';
import { groupByTag } from '../lib/grouping.ts';
import { BRAND } from '../brand.ts';
import { SlideCard } from './SlideCard.tsx';
import { ChevronDownIcon, ChevronRightIcon, GridIcon, ListIcon } from './icons.tsx';

export type SelectionFilter = 'all' | 'selected';

interface SlidePickerProps {
  repository: SlideRepository;
  slides: Slide[];
  selected: ReadonlySet<string>;
  filter: SelectionFilter;
  onFilterChange: (filter: SelectionFilter) => void;
  onToggle: (id: string) => void;
  /** Selects every slide carrying the tag, or clears them when all are selected. */
  onToggleTag: (tagId: string) => void;
}

export function SlidePicker({
  repository,
  slides,
  selected,
  filter,
  onFilterChange,
  onToggle,
  onToggleTag,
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

  const toggleCollapsed = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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
    <section className="panel" aria-labelledby="picker-title">
      <header className="panel__head">
        <div>
          <h1 className="panel__title" id="picker-title">
            Slide library
          </h1>
          <p className="panel__subtitle">{BRAND.blurb}</p>
        </div>
      </header>

      <div className="toolbar">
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

        <div className="toolbar__spacer" />

        <button
          type="button"
          className="pill"
          aria-pressed={!grouped}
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

      <div className="toolbar" style={{ paddingTop: 0 }}>
        <select
          className="select"
          aria-label="Filter by tag"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
        >
          <option value="all">Tag: All</option>
          {repository.tags.map((t) => (
            <option key={t.id} value={t.id}>
              Tag: {t.title}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Filter by type"
          value={visual}
          onChange={(e) => setVisual(e.target.value)}
        >
          <option value="all">Type: All</option>
          {SLIDE_VISUALS.map((v) => (
            <option key={v} value={v}>
              Type: {v}
            </option>
          ))}
        </select>
      </div>

      <div className="groups">
        {repository.slides.length === 0 ? (
          <p className="empty">
            The library is empty. Import a .pptx deck to add slides.
          </p>
        ) : visible.length === 0 ? (
          <p className="panel__subtitle">No slides match these filters.</p>
        ) : grouped ? (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.id);
            const allSelected = group.slides.every((s) => selected.has(s.id));
            const isTag = group.id !== 'untagged';
            return (
              <div key={group.id}>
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

const SLIDE_VISUALS = [
  'title',
  'agenda',
  'image',
  'chart',
  'donut',
  'warning',
  'leaf',
  'gantt',
  'checklist',
  'text',
] as const satisfies readonly SlideVisual[];
