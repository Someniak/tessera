import { useState, type DragEvent } from 'react';
import type { Slide } from '../lib/types.ts';
import { currentVersion } from '../lib/selection.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { ExportIcon } from './icons.tsx';
import { SidePanelHeader } from './SidePanelHeader.tsx';

interface SelectionOrderPanelProps {
  selectionOrder: readonly string[];
  slidesById: ReadonlyMap<string, Slide>;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onReorder: (id: string, toIndex: number) => void;
  onClear: () => void;
  onExport: () => void;
  onClose?: (() => void) | undefined;
}

/**
 * Ordered selection editor. Selection and export composition are the same
 * list: reordering changes only the ephemeral order, while clearing leaves the
 * library, pool numbering and slide content untouched.
 */
export function SelectionOrderPanel({
  selectionOrder,
  slidesById,
  onRemove,
  onMove,
  onReorder,
  onClear,
  onExport,
  onClose,
}: SelectionOrderPanelProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const items = selectionOrder
    .map((id) => ({ id, slide: slidesById.get(id) }))
    .filter((entry): entry is { id: string; slide: Slide } => entry.slide !== undefined);

  const handleDragStart = (event: DragEvent<HTMLLIElement>, id: string) => {
    setDraggingId(id);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLLIElement>, id: string) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (dragOverId !== id) setDragOverId(id);
  };

  const handleDrop = (event: DragEvent<HTMLLIElement>, targetId: string) => {
    event.preventDefault();
    const sourceId = event.dataTransfer?.getData('text/plain') || draggingId;
    const targetIndex = selectionOrder.indexOf(targetId);
    if (sourceId && sourceId !== targetId && targetIndex !== -1) {
      onReorder(sourceId, targetIndex);
    }
    setDraggingId(null);
    setDragOverId(null);
  };

  const endDrag = () => {
    setDraggingId(null);
    setDragOverId(null);
  };

  return (
    <section
      className="shortlist-tray"
      id="selection-order"
      aria-labelledby="selection-order-title"
    >
      <SidePanelHeader
        id="selection-order-title"
        title="Export"
        subtitle="Review the ordered selection, reorder it for the exported deck, then export."
        icon={<ExportIcon size={18} />}
        onClose={onClose}
        closeLabel="Close tools"
        closeClassName="tools-panel__close"
        className="side-panel__head"
      />
      <div className="shortlist-tray__actions">
        <span
          className="shortlist-tray__count"
          aria-label={`${items.length} selected slides`}
        >
          {items.length}
        </span>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          disabled={items.length === 0}
          onClick={onExport}
        >
          <ExportIcon size={13} />
          Export slides
        </button>
        <button
          type="button"
          className="text-btn"
          disabled={items.length === 0}
          onClick={onClear}
        >
          Clear selection
        </button>
      </div>

      {items.length === 0 ? (
        <p className="shortlist-tray__empty">
          No slides selected yet. Check a slide in the library to add it to the export order.
        </p>
      ) : (
        <ol className="shortlist-items" aria-label="Selection order">
          {items.map(({ id, slide }, index) => {
            const title = currentVersion(slide).title;
            const isDragging = draggingId === id;
            const isDragOver = dragOverId === id && draggingId !== id;
            return (
              <li
                className={`shortlist-item${isDragging ? ' shortlist-item--dragging' : ''}${
                  isDragOver ? ' shortlist-item--over' : ''
                }`}
                data-slide-id={id}
                data-selection-order={index + 1}
                draggable
                key={id}
                onDragStart={(event) => handleDragStart(event, id)}
                onDragOver={(event) => handleDragOver(event, id)}
                onDrop={(event) => handleDrop(event, id)}
                onDragEnd={endDrag}
              >
                <span className="shortlist-item__order" aria-hidden>
                  {index + 1}
                </span>
                <span className="shortlist-item__thumb">
                  <SlideThumb slide={slide} />
                </span>
                <span className="shortlist-item__body">
                  <span className="shortlist-item__title">{title}</span>
                  <span className="shortlist-item__meta">Slide {slide.number}</span>
                </span>
                <span className="shortlist-item__controls">
                  <button
                    type="button"
                    className="shortlist-item__btn"
                    aria-label={`Move ${title} up`}
                    title="Move up"
                    disabled={index === 0}
                    onClick={() => onMove(id, 'up')}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="shortlist-item__btn"
                    aria-label={`Move ${title} down`}
                    title="Move down"
                    disabled={index === items.length - 1}
                    onClick={() => onMove(id, 'down')}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="shortlist-item__btn shortlist-item__btn--remove"
                    aria-label={`Remove ${title} from selection`}
                    title="Remove from selection"
                    onClick={() => onRemove(id)}
                  >
                    ×
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
