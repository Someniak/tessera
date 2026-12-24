import type {
  ImportedSlide,
  Slide,
  SlideSourceContext,
  SlideSourceNeighbor,
} from './types.ts';
import { resolveCurrentVersion } from './selection.ts';

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed === '' ? undefined : trimmed;
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function normalizeNeighbor(value: unknown): SlideSourceNeighbor | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const index = nonNegativeInteger(raw.index);
  const title = typeof raw.title === 'string' ? raw.title.trim() : undefined;
  if (index === undefined || title === undefined) return undefined;
  return { index, title };
}

/** Normalizes source context, dropping malformed fields and empty records. */
export function normalizeSourceContext(value: unknown): SlideSourceContext | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const deckName = nonEmptyString(raw.deckName);
  const section = nonEmptyString(raw.section);
  const index = nonNegativeInteger(raw.index);
  const total = positiveInteger(raw.total);
  const previous = normalizeNeighbor(raw.previous);
  const next = normalizeNeighbor(raw.next);
  const context: SlideSourceContext = {
    ...(deckName !== undefined ? { deckName } : {}),
    ...(section !== undefined ? { section } : {}),
    ...(index !== undefined ? { index } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(previous !== undefined ? { previous } : {}),
    ...(next !== undefined ? { next } : {}),
  };
  return Object.keys(context).length > 0 ? context : undefined;
}

/**
 * Builds per-version source context from the imported deck: file name,
 * PowerPoint section, zero-based original index, deck length and adjacent
 * slide titles/indices where available.
 */
export function buildSourceContext(
  slides: readonly Pick<ImportedSlide, 'title' | 'section' | 'cues'>[],
  position: number,
  deckName: string,
): SlideSourceContext {
  const current = slides[position];
  const sourceIndex = current?.cues?.slideIndex ?? position;
  const total = current?.cues?.slideCount ?? slides.length;
  const previousSlide = position > 0 ? slides[position - 1] : undefined;
  const nextSlide = position + 1 < slides.length ? slides[position + 1] : undefined;
  const name = nonEmptyString(deckName);
  const section = nonEmptyString(current?.section);
  return {
    ...(name !== undefined ? { deckName: name } : {}),
    ...(section !== undefined ? { section } : {}),
    index: sourceIndex,
    ...(total > 0 ? { total } : {}),
    ...(previousSlide
      ? {
          previous: {
            index: previousSlide.cues?.slideIndex ?? position - 1,
            title: previousSlide.title,
          },
        }
      : {}),
    ...(nextSlide
      ? {
          next: {
            index: nextSlide.cues?.slideIndex ?? position + 1,
            title: nextSlide.title,
          },
        }
      : {}),
  };
}

/** Current version's normalized source context, or undefined for legacy slides. */
export function sourceContextOf(
  slide: Pick<Slide, 'versions' | 'currentVersionNumber'>,
): SlideSourceContext | undefined {
  const version = resolveCurrentVersion(slide);
  return normalizeSourceContext(version?.sourceContext);
}

/** Compact meta line: `deck.pptx · Section · Slide 2 of 10`. */
export function sourceContextLabel(context: SlideSourceContext): string {
  const parts: string[] = [];
  if (context.deckName) parts.push(context.deckName);
  if (context.section) parts.push(context.section);
  if (context.index !== undefined) {
    const slideNumber = context.index + 1;
    parts.push(
      context.total !== undefined
        ? `Slide ${slideNumber} of ${context.total}`
        : `Slide ${slideNumber}`,
    );
  }
  return parts.join(' · ');
}

/** Tooltip text including adjacent slide titles and indices. */
export function sourceContextTooltip(context: SlideSourceContext): string {
  const lines: string[] = [];
  const label = sourceContextLabel(context);
  if (label !== '') lines.push(label);
  if (context.previous) {
    lines.push(`Previous slide ${context.previous.index + 1}: ${context.previous.title}`);
  }
  if (context.next) {
    lines.push(`Next slide ${context.next.index + 1}: ${context.next.title}`);
  }
  return lines.join('\n');
}

export interface SlideDeckVersionCount {
  name: string;
  versions: number;
}

export interface SlideProvenance {
  /** Number of versions in this slide's history. */
  versions: number;
  /** Distinct source decks seen across all versions (at least 1 when known). */
  decks: number;
  /** Distinct readable source deck names, when available. */
  deckNames: string[];
  /** Version counts per named source deck. */
  deckVersions: SlideDeckVersionCount[];
}

function versionDeckIdentity(version: Slide['versions'][number]): {
  key: string;
  name?: string;
} | undefined {
  const deckId = version.source?.deckId?.trim();
  const context = normalizeSourceContext(version.sourceContext);
  const name = context?.deckName?.trim();
  // Deck ids are per upload instance; a deck's filename is its stable
  // identity, so uploading the same file again advances versions of one deck
  // instead of appearing as a second deck.
  if (name !== undefined && name !== '') {
    return { key: `name:${name.toLowerCase()}`, name };
  }
  if (deckId !== undefined && deckId !== '') {
    return { key: `id:${deckId}` };
  }
  return undefined;
}

/**
 * Multi-deck / multi-version provenance for a slide across its full history,
 * used by the subtle card badge and duplicate panel.
 */
export function slideProvenance(slide: Pick<Slide, 'versions'>): SlideProvenance {
  const keys = new Set<string>();
  const names = new Set<string>();
  const versionCounts = new Map<string, number>();
  for (const version of slide.versions) {
    const identity = versionDeckIdentity(version);
    if (!identity) continue;
    keys.add(identity.key);
    if (identity.name) {
      names.add(identity.name);
      versionCounts.set(identity.name, (versionCounts.get(identity.name) ?? 0) + 1);
    }
  }
  return {
    versions: slide.versions.length,
    decks: keys.size > 0 ? keys.size : slide.versions.length > 0 ? 1 : 0,
    deckNames: [...names].sort((a, b) => a.localeCompare(b)),
    deckVersions: [...versionCounts.entries()]
      .map(([name, versions]) => ({ name, versions }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
