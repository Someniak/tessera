import { describe, expect, it } from 'vitest';
import { popoverFilterCount, toggleTool } from '../../lib/toolbar.ts';

describe('toolbar tool state', () => {
  it('opens a tool from closed and switches between tools', () => {
    expect(toggleTool(null, 'topics')).toBe('topics');
    expect(toggleTool(null, 'assistant')).toBe('assistant');
    expect(toggleTool('topics', 'assistant')).toBe('assistant');
    expect(toggleTool('assistant', 'shortlist')).toBe('shortlist');
    expect(toggleTool('shortlist', 'topics')).toBe('topics');
    expect(toggleTool('shortlist', 'assistant')).toBe('assistant');
  });

  it('closes the active tool when its toolbar button is clicked again', () => {
    expect(toggleTool('topics', 'topics')).toBeNull();
    expect(toggleTool('assistant', 'assistant')).toBeNull();
    expect(toggleTool('shortlist', 'shortlist')).toBeNull();
  });
});

describe('popoverFilterCount', () => {
  it('is zero when the popover filters are at defaults', () => {
    expect(
      popoverFilterCount({ deck: 'all', section: 'all', hideBoilerplate: false }),
    ).toBe(0);
  });

  it('counts each active deck, section and hide-boilerplate control', () => {
    expect(popoverFilterCount({ deck: 'planning.pptx', section: 'all', hideBoilerplate: false })).toBe(1);
    expect(popoverFilterCount({ deck: 'all', section: 'Results', hideBoilerplate: true })).toBe(2);
    expect(
      popoverFilterCount({ deck: 'planning.pptx', section: 'Results', hideBoilerplate: true }),
    ).toBe(3);
  });
});
