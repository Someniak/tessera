import { describe, expect, it } from 'vitest';
import type { SlidePreview, SlideVersion } from '../../lib/types.ts';
import { compareVersions } from '../../lib/versionDiff.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function preview(shapes: SlidePreview['shapes']): SlidePreview {
  return { width: 1000, height: 500, background: '#fff', shapes };
}

function version(
  number: number,
  title: string,
  body: string[],
  slidePreview?: SlidePreview,
): SlideVersion {
  return {
    version: number,
    updatedAt: NOW,
    title,
    body,
    ...(slidePreview ? { preview: slidePreview } : {}),
  };
}

const text = (
  x: number,
  y: number,
  width: number,
  height: number,
  value: string,
) => ({
  kind: 'text' as const,
  x,
  y,
  width,
  height,
  paragraphs: [{ runs: [{ text: value }] }],
});

describe('version comparison', () => {
  it('creates geometry boxes for added, removed, changed and moved shapes', () => {
    const before = version(
      1,
      'Title',
      ['Old'],
      preview([
        text(0, 0, 500, 100, 'Old title'),
        text(0, 200, 300, 100, 'Removed text'),
        { kind: 'box', x: 0, y: 0, width: 100, height: 100 },
        { kind: 'box', x: 0, y: 300, width: 100, height: 100 },
      ]),
    );
    const after = version(
      2,
      'Title',
      ['New'],
      preview([
        text(0, 0, 500, 100, 'New title'),
        text(500, 200, 300, 100, 'Added text'),
        { kind: 'box', x: 500, y: 0, width: 100, height: 100 },
        { kind: 'box', x: 20, y: 300, width: 100, height: 100 },
      ]),
    );
    const result = compareVersions(before, after);
    expect(result.hasGeometry).toBe(true);
    expect(result.changes.changed).toBe(1);
    expect(result.changes.removed).toBe(2);
    expect(result.changes.added).toBe(2);
    expect(result.changes.moved).toBe(1);
    expect(
      result.boxes
        .filter((box) => box.side === 'before')
        .map((box) => box.change)
        .toSorted(),
    ).toEqual(['changed', 'moved', 'removed', 'removed']);
    expect(
      result.boxes
        .filter((box) => box.side === 'after')
        .map((box) => box.change)
        .toSorted(),
    ).toEqual(['added', 'added', 'changed', 'moved']);
    const changedBefore = result.boxes.find(
      (box) => box.side === 'before' && box.change === 'changed',
    );
    expect(changedBefore?.x).toBe(0);
    expect(changedBefore?.y).toBe(0);
    expect(changedBefore?.width).toBeCloseTo(0.512);
    expect(result.textDiff).toContainEqual({ kind: 'removed', text: 'Old' });
    expect(result.textDiff).toContainEqual({ kind: 'added', text: 'New' });
  });

  it('falls back to text diff when preview geometry is missing', () => {
    const before = version(1, 'Questions', ['Old line']);
    const after = version(2, 'Questions updated', ['New line']);
    const result = compareVersions(before, after);
    expect(result.hasGeometry).toBe(false);
    expect(result.boxes).toEqual([]);
    expect(result.titleChanged).toBe(true);
    expect(result.textDiff).toContainEqual({ kind: 'removed', text: 'Old line' });
    expect(result.textDiff).toContainEqual({ kind: 'added', text: 'New line' });
  });
});
