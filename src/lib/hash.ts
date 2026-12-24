import type {
  DuplicatePair,
  PreviewParagraph,
  PreviewRun,
  PreviewShape,
  Slide,
  SlidePreview,
  SlideVersion,
} from './types.ts';
import {
  dismissedTagIdsOf,
  tagLinksOf,
  tagSuggestionsOf,
} from './tags.ts';
import {
  normalizeClassificationOverrides,
  normalizeVersionClassification,
} from './classify.ts';
import { normalizeSourceContext } from './source.ts';
import { normalizeDuplicateExclusions } from './duplicates.ts';
import { normalizeSpeakerNotes } from './versionMeta.ts';

/**
 * Content-addressed fingerprinting for library states, in the spirit of a git
 * commit hash. We serialise only the parts that define library content — slide
 * identity, order, tags and version bodies — in a stable order, then hash it.
 *
 * The hash is a pure, synchronous FNV-1a variant (two independently seeded
 * passes for 16 hex chars) so it works identically in the browser, in Node and
 * in tests, with no crypto provider or async API.
 */
function serialise(
  slides: readonly Slide[],
  exclusions: readonly DuplicatePair[],
): string {
  const base = JSON.stringify(
    [...slides]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((slide) => ({
        id: slide.id,
        number: slide.number,
        tagIds: [...slide.tagIds],
        tagLinks: tagLinksOf(slide).map((link) => ({
          tagId: link.tagId,
          source: link.source,
          ...(link.signal !== undefined ? { signal: link.signal } : {}),
          ...(link.score !== undefined ? { score: link.score } : {}),
        })),
        tagSuggestions: tagSuggestionsOf(slide)
          .map((suggestion) => ({
            tagId: suggestion.tagId,
            signal: suggestion.signal,
            score: suggestion.score,
            ...(suggestion.label !== undefined ? { label: suggestion.label } : {}),
          }))
          .toSorted((a, b) => a.tagId.localeCompare(b.tagId)),
        dismissedTagIds: dismissedTagIdsOf(slide).toSorted(),
        visual: slide.visual,
        ...(normalizeClassificationOverrides(slide.classificationOverrides)
          ? {
              classificationOverrides: normalizeClassificationOverrides(
                slide.classificationOverrides,
              ),
            }
          : {}),
        versions: slide.versions.map((version) => {
          const classification = normalizeVersionClassification(version.classification);
          const sourceContext = normalizeSourceContext(version.sourceContext);
          return {
            version: version.version,
            title: version.title,
            body: [...version.body],
            ...(version.notes ? { notes: [...version.notes] } : {}),
            ...(version.pinned ? { pinned: true } : {}),
            ...(version.note ? { note: version.note } : {}),
            ...(classification ? { classification } : {}),
            ...(sourceContext ? { sourceContext } : {}),
          };
        }),
      })),
  );
  const normalizedExclusions = normalizeDuplicateExclusions(exclusions);
  // Keep the legacy fingerprint unchanged when there are no keep-separate
  // decisions, and include canonical decisions otherwise.
  return normalizedExclusions.length === 0
    ? base
    : `${base}\u0000duplicateExclusions:${JSON.stringify(normalizedExclusions)}`;
}

function fnv1a(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Full 16-hex-character content hash for a set of slides and decisions. */
export function hashSlides(
  slides: readonly Slide[],
  exclusions: readonly DuplicatePair[] = [],
): string {
  const data = serialise(slides, exclusions);
  return fnv1a(data, 0x811c9dc5) + fnv1a(data, 0x7fed2f19);
}

/** Git-style short hash for display. */
export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}


function fnvBytes(bytes: Uint8Array, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Stable 16-hex fingerprint for raw bytes or string content. */
export function hashContentBytes(data: Uint8Array | string): string {
  if (typeof data === 'string') {
    return fnv1a(data, 0x2f7e4a11) + fnv1a(data, 0x91c3b5d7);
  }
  return fnvBytes(data, 0x2f7e4a11) + fnvBytes(data, 0x91c3b5d7);
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
    .join(',')}}`;
}

function parsedContentSignature(
  version: Pick<SlideVersion, 'title' | 'body' | 'preview' | 'classification' | 'notes'>,
): string {
  return stableSerialize({
    title: version.title,
    body: [...version.body],
    preview: version.preview ?? null,
    classification: version.classification ?? null,
    notes: version.notes ?? null,
  });
}

const parsedContentCacheMap = new WeakMap<SlideVersion, string>();
const previewSignatureCache = new WeakMap<SlidePreview, string>();

function normalizedColor(color: string | undefined): string | null {
  const clean = color?.trim().toLowerCase();
  return clean ? clean : null;
}

function normalizedRun(run: PreviewRun): {
  key: string;
  value: {
    text: string;
    size: number | null;
    bold: boolean;
    italic: boolean;
    underline: boolean;
    color: string | null;
  };
} {
  const value = {
    text: run.text,
    size: run.size ?? null,
    bold: run.bold === true,
    italic: run.italic === true,
    underline: run.underline === true,
    color: normalizedColor(run.color),
  };
  return {
    key: `${value.size}:${value.bold}:${value.italic}:${value.underline}:${value.color}`,
    value,
  };
}

function normalizedParagraph(paragraph: PreviewParagraph) {
  const runs: { text: string; size: number | null; bold: boolean; italic: boolean; underline: boolean; color: string | null }[] = [];
  let previousKey: string | null = null;
  for (const run of paragraph.runs) {
    if (run.text === '') continue;
    const normalized = normalizedRun(run);
    if (previousKey === normalized.key && runs.length > 0) {
      runs[runs.length - 1]!.text += normalized.value.text;
    } else {
      runs.push({ ...normalized.value });
      previousKey = normalized.key;
    }
  }
  return {
    runs,
    align: paragraph.align ?? 'left',
    level: paragraph.level ?? 0,
    bullet: paragraph.bullet ?? null,
    spaceBefore: paragraph.spaceBefore ?? null,
  };
}

function normalizedShape(shape: PreviewShape) {
  const box = { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
  switch (shape.kind) {
    case 'text':
      return {
        kind: shape.kind,
        ...box,
        paragraphs: shape.paragraphs.map(normalizedParagraph),
        anchor: shape.anchor ?? 'top',
        padding: shape.padding ?? null,
        fill: normalizedColor(shape.fill),
      };
    case 'box':
      return {
        kind: shape.kind,
        ...box,
        fill: normalizedColor(shape.fill),
        lineColor: normalizedColor(shape.lineColor),
        lineWidth: shape.lineWidth ?? null,
        radius: shape.radius ?? null,
        shape: shape.shape ?? 'rect',
      };
    case 'image':
      return { kind: shape.kind, ...box, src: shape.src };
    case 'table':
      return {
        kind: shape.kind,
        ...box,
        columnWidths: [...shape.columnWidths],
        rowHeights: [...shape.rowHeights],
        rows: shape.rows.map((row) => [...row]),
      };
  }
}

function semanticPreviewSignature(preview: SlidePreview): string {
  return stableSerialize({
    width: preview.width,
    height: preview.height,
    background: normalizedColor(preview.background),
    shapes: preview.shapes.map(normalizedShape),
  });
}

function previewSignature(preview: SlidePreview): string {
  const cached = previewSignatureCache.get(preview);
  if (cached !== undefined) return cached;
  // Compare rendered geometry semantically: tools often split/merge text runs
  // or resolve the same colors/defaults differently without changing content.
  const signature = semanticPreviewSignature(preview);
  previewSignatureCache.set(preview, signature);
  return signature;
}

function parsedContentHash(
  version: Pick<SlideVersion, 'title' | 'body' | 'preview' | 'classification'>,
): string {
  const cached = parsedContentCacheMap.get(version as SlideVersion);
  if (cached !== undefined) return cached;
  const hash = hashContentBytes(parsedContentSignature(version));
  parsedContentCacheMap.set(version as SlideVersion, hash);
  return hash;
}

/**
 * Content fingerprint for one slide version. Prefers the raw source fingerprint
 * computed from the slide XML plus its referenced package parts; older
 * versions fall back to parsed title/body/preview/classification.
 */
export function versionContentHash(
  version: Pick<SlideVersion, 'title' | 'body' | 'preview' | 'classification' | 'notes'> & {
    contentHash?: string | undefined;
  },
): string {
  return version.contentHash ?? parsedContentHash(version);
}

/**
 * True when two versions have equivalent content. Uses raw source fingerprints
 * when both exist; otherwise compares parsed content for legacy versions.
 */
export function versionsHaveEquivalentContent(
  a: Pick<SlideVersion, 'title' | 'body' | 'preview' | 'classification' | 'notes'> & {
    contentHash?: string | undefined;
  },
  b: Pick<SlideVersion, 'title' | 'body' | 'preview' | 'classification' | 'notes'> & {
    contentHash?: string | undefined;
  },
): boolean {
  const notesA = normalizeSpeakerNotes(a.notes);
  const notesB = normalizeSpeakerNotes(b.notes);
  if (
    a.title !== b.title ||
    a.body.length !== b.body.length ||
    a.body.some((line, index) => line !== b.body[index]) ||
    (notesA?.length ?? 0) !== (notesB?.length ?? 0) ||
    (notesA ?? []).some((line, index) => line !== (notesB ?? [])[index])
  ) {
    return false;
  }
  // Byte-level XML hashes catch unchanged files cheaply, but PowerPoint and
  // other tools can rewrite relationship ids, timestamps or zip structure
  // without changing the rendered slide. When both versions have captured
  // geometry, equivalent geometry is the semantic source of truth.
  if (a.contentHash && b.contentHash) {
    if (a.contentHash === b.contentHash) return true;
    if (a.preview && b.preview) {
      return previewSignature(a.preview) === previewSignature(b.preview);
    }
    return false;
  }
  if (a.preview && b.preview) {
    return previewSignature(a.preview) === previewSignature(b.preview);
  }
  if (a.preview || b.preview) return false;
  return parsedContentHash(a) === parsedContentHash(b);
}
