import type { Slide, SlideSource, SlideVersion } from './types.ts';

export function currentVersion(slide: Slide): SlideVersion {
  const latest = slide.versions[slide.versions.length - 1];
  if (!latest) throw new Error(`Slide ${slide.id} has no versions`);
  return latest;
}

export function toggleId(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function hasTag(slide: Slide, tagId: string): boolean {
  return slide.tagIds.includes(tagId);
}

/** Selects every slide carrying the tag, or clears them when all are selected. */
export function toggleTag(
  selected: ReadonlySet<string>,
  slides: readonly Slide[],
  tagId: string,
): Set<string> {
  const ids = slides.filter((s) => hasTag(s, tagId)).map((s) => s.id);
  const allSelected = ids.every((id) => selected.has(id));
  const next = new Set(selected);
  for (const id of ids) {
    if (allSelected) next.delete(id);
    else next.add(id);
  }
  return next;
}

export type VersionMode = 'latest' | 'withHistory';

export interface ExportSlide {
  title: string;
  body: string[];
  /** Original part to copy verbatim; absent for synthesised slides. */
  source?: SlideSource | undefined;
}

export interface ExportPlan {
  slides: ExportSlide[];
  /** Slides actually written (versions expand this in `withHistory` mode). */
  slideCount: number;
  /** Distinct pool slides that contributed. */
  sourceCount: number;
  fileName: string;
}

/**
 * Composes a deck from the pool: the selected slides, in pool order, resolved
 * to one or all of their versions. Decks exist only as this output, so nothing
 * here mutates repository state.
 */
export function planExport(
  slides: readonly Slide[],
  selected: ReadonlySet<string>,
  mode: VersionMode,
  suggestedName: string,
): ExportPlan {
  const chosen = slides
    .filter((s) => selected.has(s.id))
    .toSorted((a, b) => a.number - b.number);

  const out: ExportSlide[] = [];
  for (const slide of chosen) {
    const versions = mode === 'withHistory' ? slide.versions : slide.versions.slice(-1);
    for (const v of versions) {
      out.push({
        title: v.title,
        body: [...v.body],
        ...(v.source ? { source: v.source } : {}),
      });
    }
  }

  return {
    slides: out,
    slideCount: out.length,
    sourceCount: chosen.length,
    fileName: exportFileName(suggestedName, chosen.length, mode),
  };
}

export function exportFileName(sourceName: string, count: number, mode: VersionMode): string {
  const base = sourceName.replace(/\.pptx$/i, '') || 'Presentation';
  const suffix = mode === 'withHistory' ? 'selected+versions' : 'selected';
  return count === 0 ? `${base}.pptx` : `${base} (${suffix}).pptx`;
}
