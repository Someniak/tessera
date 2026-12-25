import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { ToolId } from '../lib/toolbar.ts';
import { useIsNarrow } from './Drawer.tsx';
import { CloseIcon } from './icons.tsx';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ToolCounts {
  topics: number;
  assistantWarnings: number;
  shortlist: number;
}

interface ToolsDrawerProps {
  activeTool: ToolId;
  counts: ToolCounts;
  onSelect: (tool: ToolId) => void;
  onClose: () => void;
  children: ReactNode;
}

const TOOL_LABELS: Record<ToolId, string> = {
  topics: 'Tags & Topics',
  assistant: 'Assistant',
  shortlist: 'Export',
};

function toolOrder(): readonly ToolId[] {
  return ['topics', 'assistant', 'shortlist'];
}

function countFor(tool: ToolId, counts: ToolCounts): number {
  switch (tool) {
    case 'topics':
      return counts.topics;
    case 'assistant':
      return counts.assistantWarnings;
    case 'shortlist':
      return counts.shortlist;
  }
}

function ariaFor(tool: ToolId, counts: ToolCounts): string {
  if (tool === 'assistant') {
    return counts.assistantWarnings > 0
      ? `Assistant, ${counts.assistantWarnings} warning${counts.assistantWarnings === 1 ? '' : 's'}`
      : 'Assistant';
  }
  return `${TOOL_LABELS[tool]} (${countFor(tool, counts)})`;
}

function panelIdFor(tool: ToolId): string {
  switch (tool) {
    case 'topics':
      return 'topics-panel';
    case 'assistant':
      return 'selection-assistant';
    case 'shortlist':
      return 'selection-order';
  }
}

/**
 * Single right-hand tools panel hosting whichever tool is active. On narrow
 * screens it becomes a fixed overlay sheet with a backdrop; on wide screens it
 * docks beside the grid. One tab strip replaces the old stacked panels.
 */
export function ToolsDrawer({
  activeTool,
  counts,
  onSelect,
  onClose,
  children,
}: ToolsDrawerProps) {
  const modal = useIsNarrow();
  const panelRef = useRef<HTMLElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => {
      restoreRef.current?.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!modal) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [modal]);

  const onTrapKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!modal || event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.tabIndex >= 0 && element.offsetParent !== null,
    );
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <div className="tools-backdrop" onClick={onClose} aria-hidden />
      <aside
        ref={panelRef}
        className="tools-panel"
        id="tools-panel"
        role={modal ? 'dialog' : 'complementary'}
        aria-modal={modal ? true : undefined}
        aria-label="Tools"
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
      >
        {modal ? (
          <header className="tools-panel__head">
            <div className="tools-panel__tabs" role="tablist" aria-label="Tools">
              {toolOrder().map((tool) => {
                const count = countFor(tool, counts);
                const isWarning = tool === 'assistant' && count > 0;
                const showCount = tool !== 'assistant' || count > 0;
                const active = activeTool === tool;
                return (
                  <button
                    key={tool}
                    type="button"
                    role="tab"
                    className={`tools-tab${active ? ' is-active' : ''}`}
                    aria-selected={active}
                    aria-controls={panelIdFor(tool)}
                    aria-label={ariaFor(tool, counts)}
                    data-tool-tab={tool}
                    onClick={() => onSelect(tool)}
                  >
                    <span>{TOOL_LABELS[tool]}</span>
                    {showCount ? (
                      <span
                        className={`tools-tab__count${isWarning ? ' tools-tab__count--warn' : ''}`}
                        aria-hidden
                      >
                        {count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="icon-btn icon-btn--sm tools-panel__close"
              aria-label="Close tools"
              onClick={onClose}
            >
              <CloseIcon size={16} />
            </button>
          </header>
        ) : null}
        <div className="tools-panel__body">{children}</div>
      </aside>
    </>
  );
}
