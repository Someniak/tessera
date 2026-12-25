export type ToolId = 'topics' | 'assistant' | 'shortlist';

/** Toolbar tools behave as toggles: the active tool closes on a second click. */
export function toggleTool(current: ToolId | null, next: ToolId): ToolId | null {
  return current === next ? null : next;
}
