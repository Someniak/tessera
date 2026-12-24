export type ToolId = 'topics' | 'assistant' | 'shortlist';

/** Toolbar tools behave like toggles: the active tool closes on a second click. */
export function toggleTool(current: ToolId | null, next: ToolId): ToolId | null {
  return current === next ? null : next;
}

export interface FilterPopoverState {
  deck: string;
  section: string;
  hideBoilerplate: boolean;
}

/** Number of active controls inside the Filters popover (shown as a badge). */
export function popoverFilterCount(state: FilterPopoverState): number {
  let count = 0;
  if (state.deck !== 'all') count += 1;
  if (state.section !== 'all') count += 1;
  if (state.hideBoilerplate) count += 1;
  return count;
}
