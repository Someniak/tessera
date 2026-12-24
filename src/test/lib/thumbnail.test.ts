import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_RENDERS_PER_FRAME,
  RENDER_FRAME_BUDGET_MS,
  normaliseSymbolBullets,
  scheduleRenderTask,
  setRenderTaskPriority,
} from '../../lib/render.ts';
import { DEFAULT_SLIDE_ASPECT, thumbnailAspect } from '../../lib/thumbnail.ts';
import { DEFAULT_VIEWPORT_MARGIN, viewportMargin } from '../../lib/viewport.ts';

describe('thumbnailAspect', () => {
  it('uses captured preview dimensions when valid', () => {
    expect(thumbnailAspect({ width: 9144000, height: 6858000 })).toBeCloseTo(4 / 3);
    expect(thumbnailAspect({ width: 1920, height: 1080 })).toBeCloseTo(16 / 9);
  });

  it('falls back to 16:9 when preview geometry is missing or invalid', () => {
    expect(thumbnailAspect(undefined)).toBeCloseTo(DEFAULT_SLIDE_ASPECT);
    expect(thumbnailAspect(null)).toBeCloseTo(DEFAULT_SLIDE_ASPECT);
    expect(thumbnailAspect({ width: 0, height: 6858000 })).toBeCloseTo(DEFAULT_SLIDE_ASPECT);
    expect(thumbnailAspect({ width: 12192000, height: -1 })).toBeCloseTo(DEFAULT_SLIDE_ASPECT);
    expect(thumbnailAspect({ width: Number.NaN, height: 1080 })).toBeCloseTo(
      DEFAULT_SLIDE_ASPECT,
    );
  });
});

describe('viewportMargin', () => {
  it('expands the root margin by the configured amount', () => {
    expect(viewportMargin()).toBe(`${DEFAULT_VIEWPORT_MARGIN}px`);
    expect(viewportMargin(600)).toBe('600px');
    expect(viewportMargin(-25)).toBe('0px');
    expect(viewportMargin(Number.NaN)).toBe(`${DEFAULT_VIEWPORT_MARGIN}px`);
  });
});

describe('scheduleRenderTask', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubFrames(): Array<() => void> {
    const frames: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(() => callback(0));
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    return frames;
  }

  it('renders at most MAX_RENDERS_PER_FRAME tasks per animation frame', () => {
    const frames = stubFrames();
    const ran: number[] = [];
    for (let index = 1; index <= 5; index += 1) {
      scheduleRenderTask(() => ran.push(index));
    }

    expect(frames).toHaveLength(1);
    frames.shift()?.();
    expect(ran).toHaveLength(MAX_RENDERS_PER_FRAME);
    expect(ran).toEqual([1, 2]);

    frames.shift()?.();
    expect(ran).toEqual([1, 2, 3, 4]);

    frames.shift()?.();
    expect(ran).toEqual([1, 2, 3, 4, 5]);
    expect(frames).toHaveLength(0);
  });

  it('cancels a queued task before its frame runs', () => {
    const frames = stubFrames();
    const ran: number[] = [];
    scheduleRenderTask(() => ran.push(1));
    const cancel = scheduleRenderTask(() => ran.push(2));
    scheduleRenderTask(() => ran.push(3));

    cancel();
    frames.shift()?.();
    expect(ran).toEqual([1, 3]);
    expect(frames).toHaveLength(0);
  });

  it('keeps draining the queue when one task throws', () => {
    const frames = stubFrames();
    const ran: number[] = [];
    scheduleRenderTask(() => {
      throw new Error('bad slide');
    });
    scheduleRenderTask(() => ran.push(2));
    scheduleRenderTask(() => ran.push(3));

    frames.shift()?.();
    expect(ran).toEqual([2]);
    expect(frames).toHaveLength(1);

    frames.shift()?.();
    expect(ran).toEqual([2, 3]);
    expect(frames).toHaveLength(0);
  });

  it('runs higher-priority visible tasks ahead of earlier deferred ones', () => {
    const frames = stubFrames();
    const ran: string[] = [];
    scheduleRenderTask(() => ran.push('deferred-1'), { priority: 'deferred' });
    scheduleRenderTask(() => ran.push('deferred-2'), { priority: 'deferred' });
    scheduleRenderTask(() => ran.push('near'), { priority: 'near' });
    scheduleRenderTask(() => ran.push('visible-1'), { priority: 'visible' });
    scheduleRenderTask(() => ran.push('visible-2'), { priority: 'visible' });

    frames.shift()?.();
    expect(ran).toEqual(['visible-1', 'visible-2']);
    frames.shift()?.();
    expect(ran).toEqual(['visible-1', 'visible-2', 'near', 'deferred-1']);
    frames.shift()?.();
    expect(ran).toEqual([
      'visible-1',
      'visible-2',
      'near',
      'deferred-1',
      'deferred-2',
    ]);
  });

  it('promotes an already queued task without cancelling its work', () => {
    const frames = stubFrames();
    const ran: string[] = [];
    const promote = scheduleRenderTask(() => ran.push('promoted'), {
      priority: 'deferred',
    });
    scheduleRenderTask(() => ran.push('visible'), { priority: 'visible' });
    setRenderTaskPriority(promote, 'visible');

    frames.shift()?.();
    expect(ran).toEqual(['promoted', 'visible']);
  });

  it('stops starting renders when the frame time budget is spent', () => {
    const frames = stubFrames();
    const ran: number[] = [];
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    scheduleRenderTask(() => {
      ran.push(1);
      clock += RENDER_FRAME_BUDGET_MS + 1;
    });
    scheduleRenderTask(() => {
      ran.push(2);
      clock += RENDER_FRAME_BUDGET_MS + 1;
    });
    scheduleRenderTask(() => ran.push(3));

    frames.shift()?.();
    expect(ran).toEqual([1]);
    expect(frames).toHaveLength(1);

    frames.shift()?.();
    expect(ran).toEqual([1, 2]);
    frames.shift()?.();
    expect(ran).toEqual([1, 2, 3]);
    expect(frames).toHaveLength(0);
  });
});

describe('normaliseSymbolBullets', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps inline symbol-font bullet text without querying computed styles', () => {
    const root = document.createElement('div');
    const bullet = document.createElement('span');
    bullet.style.fontFamily = '"Wingdings", sans-serif';
    bullet.textContent = 'Ø item';
    const ordinary = document.createElement('span');
    ordinary.style.fontFamily = 'Arial, sans-serif';
    ordinary.textContent = 'n ordinary';
    root.append(bullet, ordinary);
    const computed = vi.spyOn(window, 'getComputedStyle');

    normaliseSymbolBullets(root);

    expect(bullet.textContent).toBe('➢ item');
    expect(bullet.style.fontFamily).toBe('Arial, Helvetica, sans-serif');
    expect(ordinary.textContent).toBe('n ordinary');
    expect(ordinary.style.fontFamily).toContain('Arial');
    expect(computed).not.toHaveBeenCalled();
  });

  it('inherits an inline symbol font from an ancestor span', () => {
    const root = document.createElement('div');
    const paragraph = document.createElement('p');
    paragraph.style.fontFamily = 'Symbol';
    const run = document.createElement('span');
    run.textContent = 'ü checked';
    paragraph.appendChild(run);
    root.appendChild(paragraph);
    const computed = vi.spyOn(window, 'getComputedStyle');

    normaliseSymbolBullets(root);

    expect(run.textContent).toBe('✔ checked');
    expect(run.style.fontFamily).toBe('Arial, Helvetica, sans-serif');
    expect(computed).not.toHaveBeenCalled();
  });

  it('skips ordinary text and falls back to computed style only for symbol-like candidates', () => {
    const root = document.createElement('div');
    const ordinary = document.createElement('span');
    ordinary.textContent = 'hello world';
    const candidate = document.createElement('span');
    candidate.textContent = 'Ø x';
    root.append(ordinary, candidate);
    const computed = vi.spyOn(window, 'getComputedStyle').mockImplementation(
      () => ({ fontFamily: '"Wingdings"' }) as CSSStyleDeclaration,
    );

    normaliseSymbolBullets(root);

    expect(ordinary.textContent).toBe('hello world');
    expect(candidate.textContent).toBe('➢ x');
    expect(computed).toHaveBeenCalledTimes(1);
    expect(computed).toHaveBeenCalledWith(candidate);
  });
});
