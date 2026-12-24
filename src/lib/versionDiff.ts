import type { PreviewShape, SlidePreview, SlideVersion } from './types.ts';
import { diffLines, type DiffLine } from './versions.ts';
import { tokenize } from './text.ts';

export type VersionChangeKind = 'added' | 'removed' | 'changed' | 'moved';

export interface VersionDiffBox {
  id: string;
  side: 'before' | 'after';
  change: VersionChangeKind;
  shapeKind: PreviewShape['kind'];
  /** Normalized rectangle in [0,1] slide coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string | undefined;
}

export interface VersionComparison {
  hasGeometry: boolean;
  boxes: VersionDiffBox[];
  changes: Record<VersionChangeKind, number>;
  titleChanged: boolean;
  textDiff: DiffLine[];
}

interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface IndexedShape {
  shape: PreviewShape;
  rect: NormalizedRect;
  text: string;
  normalizedText: string;
}

function normalizedRect(shape: PreviewShape, preview: SlidePreview): NormalizedRect {
  const width = preview.width || 1;
  const height = preview.height || 1;
  return {
    x: Math.max(0, Math.min(1, shape.x / width)),
    y: Math.max(0, Math.min(1, shape.y / height)),
    width: Math.max(0, Math.min(1, shape.width / width)),
    height: Math.max(0, Math.min(1, shape.height / height)),
  };
}

function shapeText(shape: PreviewShape): string {
  if (shape.kind === 'text') {
    return shape.paragraphs
      .map((paragraph) => paragraph.runs.map((run) => run.text).join(''))
      .join('\n');
  }
  if (shape.kind === 'table') {
    return shape.rows.map((row) => row.join(' ')).join('\n');
  }
  if (shape.kind === 'image') return shape.src;
  return '';
}

function normalizeText(text: string): string {
  return tokenize(text).join(' ');
}

function textSimilarity(a: string, b: string): number {
  if (a === b) return a === '' ? 0 : 1;
  if (a === '' || b === '') return 0;
  const setA = new Set(a.split(' '));
  const setB = new Set(b.split(' '));
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared += 1;
  return (2 * shared) / (setA.size + setB.size);
}

function iou(a: NormalizedRect, b: NormalizedRect): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  if (intersection <= 0) return 0;
  const union = a.width * a.height + b.width * b.height - intersection;
  return union <= 0 ? 0 : intersection / union;
}

function indexedShapes(preview: SlidePreview): IndexedShape[] {
  return preview.shapes.map((shape) => {
    const text = shapeText(shape);
    return {
      shape,
      rect: normalizedRect(shape, preview),
      text,
      normalizedText: normalizeText(text),
    };
  });
}

function paddedBox(rect: NormalizedRect): NormalizedRect {
  const pad = 0.006;
  const x = Math.max(0, rect.x - pad);
  const y = Math.max(0, rect.y - pad);
  const width = Math.min(1 - x, rect.width + pad * 2);
  const height = Math.min(1 - y, rect.height + pad * 2);
  return { x, y, width, height };
}

function boxLabel(indexed: IndexedShape): string | undefined {
  const trimmed = indexed.text.trim().replace(/\s+/g, ' ');
  if (trimmed === '') return undefined;
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}…` : trimmed;
}

function changeBox(
  id: string,
  side: 'before' | 'after',
  change: VersionChangeKind,
  indexed: IndexedShape,
): VersionDiffBox {
  const rect = paddedBox(indexed.rect);
  const label = boxLabel(indexed);
  return {
    id,
    side,
    change,
    shapeKind: indexed.shape.kind,
    ...rect,
    ...(label !== undefined ? { label } : {}),
  };
}

/**
 * Compares two versions of the same slide. When both carry captured preview
 * geometry, changed preview shapes become normalized highlight boxes for each
 * side; a body line diff is always included as a readable fallback.
 */
export function compareVersions(
  before: SlideVersion,
  after: SlideVersion,
): VersionComparison {
  const titleChanged = before.title.trim() !== after.title.trim();
  const textDiff = diffLines(before.body, after.body);
  const changes: Record<VersionChangeKind, number> = {
    added: 0,
    removed: 0,
    changed: 0,
    moved: 0,
  };
  const boxes: VersionDiffBox[] = [];
  const beforePreview = before.preview;
  const afterPreview = after.preview;
  if (!beforePreview || !afterPreview) {
    return { hasGeometry: false, boxes, changes, titleChanged, textDiff };
  }

  const oldShapes = indexedShapes(beforePreview);
  const newShapes = indexedShapes(afterPreview);
  const candidates: {
    oldIndex: number;
    newIndex: number;
    score: number;
  }[] = [];

  for (let oldIndex = 0; oldIndex < oldShapes.length; oldIndex += 1) {
    const oldShape = oldShapes[oldIndex]!;
    for (let newIndex = 0; newIndex < newShapes.length; newIndex += 1) {
      const newShape = newShapes[newIndex]!;
      if (oldShape.shape.kind !== newShape.shape.kind) continue;
      const overlap = iou(oldShape.rect, newShape.rect);
      const textScore = textSimilarity(oldShape.normalizedText, newShape.normalizedText);
      const textMatches =
        oldShape.normalizedText !== '' &&
        textScore >= 0.5 &&
        (textScore >= 0.8 || overlap >= 0.25);
      const boxMatches = oldShape.shape.kind === 'box' && overlap >= 0.55;
      if (!textMatches && overlap < 0.55 && !boxMatches) continue;
      const score =
        0.65 * textScore + 0.35 * overlap + (oldShape.normalizedText === newShape.normalizedText ? 0.2 : 0);
      candidates.push({ oldIndex, newIndex, score });
    }
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.oldIndex - b.oldIndex ||
      a.newIndex - b.newIndex,
  );
  const oldToNew = new Map<number, number>();
  const newToOld = new Map<number, number>();
  for (const candidate of candidates) {
    if (oldToNew.has(candidate.oldIndex) || newToOld.has(candidate.newIndex)) continue;
    oldToNew.set(candidate.oldIndex, candidate.newIndex);
    newToOld.set(candidate.newIndex, candidate.oldIndex);
  }

  oldShapes.forEach((oldShape, oldIndex) => {
    const newIndex = oldToNew.get(oldIndex);
    if (newIndex === undefined) {
      changes.removed += 1;
      boxes.push(changeBox(`removed-${oldIndex}`, 'before', 'removed', oldShape));
      return;
    }
    const newShape = newShapes[newIndex]!;
    if (oldShape.text !== newShape.text) {
      changes.changed += 1;
      boxes.push(changeBox(`changed-before-${oldIndex}`, 'before', 'changed', oldShape));
      boxes.push(changeBox(`changed-after-${newIndex}`, 'after', 'changed', newShape));
      return;
    }
    if (iou(oldShape.rect, newShape.rect) < 0.97) {
      changes.moved += 1;
      boxes.push(changeBox(`moved-before-${oldIndex}`, 'before', 'moved', oldShape));
      boxes.push(changeBox(`moved-after-${newIndex}`, 'after', 'moved', newShape));
    }
  });

  newShapes.forEach((newShape, newIndex) => {
    if (newToOld.has(newIndex)) return;
    changes.added += 1;
    boxes.push(changeBox(`added-${newIndex}`, 'after', 'added', newShape));
  });

  return { hasGeometry: true, boxes, changes, titleChanged, textDiff };
}
