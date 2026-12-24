import type { Slide, SlideSource, SlideVersion } from './types.ts';

/** Current/default version: explicit pointer when set, otherwise newest version. */
export function resolveCurrentVersion(
  slide: Pick<Slide, 'versions' | 'currentVersionNumber'>,
): SlideVersion | undefined {
  const versions = slide.versions;
  if (versions.length === 0) return undefined;
  if (slide.currentVersionNumber !== undefined) {
    const selected = versions.find((version) => version.version === slide.currentVersionNumber);
    if (selected && !selected.movedOffTo) return selected;
  }
  // A moved-off version can be inspected in history, but never becomes the
  // slide's current/default version while any active version remains.
  for (let index = versions.length - 1; index >= 0; index -= 1) {
    const version = versions[index]!;
    if (!version.movedOffTo) return version;
  }
  return versions[versions.length - 1];
}

export function currentVersion(slide: Slide): SlideVersion {
  const version = resolveCurrentVersion(slide);
  if (!version) throw new Error(`Slide ${slide.id} has no versions`);
  return version;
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

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function poolOrder(a: Slide, b: Slide): number {
  return a.number - b.number || compareStrings(a.id, b.id);
}

function orderedSlides(
  slides: readonly Slide[],
  orderedIds: readonly string[],
): Slide[] {
  const byId = new Map(slides.map((slide) => [slide.id, slide]));
  const seen = new Set<string>();
  const out: Slide[] = [];
  for (const id of orderedIds) {
    if (seen.has(id)) continue;
    const slide = byId.get(id);
    if (!slide) continue;
    seen.add(id);
    out.push(slide);
  }
  return out;
}

function buildExportPlan(
  chosen: readonly Slide[],
  mode: VersionMode,
  suggestedName: string,
): ExportPlan {
  const out: ExportSlide[] = [];
  for (const slide of chosen) {
    const current = resolveCurrentVersion(slide);
    const versions =
      mode === 'withHistory' ? slide.versions : current ? [current] : [];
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

/**
 * Composes a deck from the pool: the selected slides, in pool order, resolved
 * to one or all of their versions. Decks exist only as this output, so nothing
 * here mutates repository state.
 *
 * When `order` is supplied, selected slides listed in it export in that order
 * first; any remaining selected slides follow in pool order. Without `order`
 * the existing pool-order behaviour is unchanged.
 */
export function planExport(
  slides: readonly Slide[],
  selected: ReadonlySet<string>,
  mode: VersionMode,
  suggestedName: string,
  order?: readonly string[],
): ExportPlan {
  let chosen: Slide[];
  if (order && order.length > 0) {
    const listed = orderedSlides(slides, order).filter((s) => selected.has(s.id));
    const listedIds = new Set(listed.map((s) => s.id));
    const remainder = slides
      .filter((s) => selected.has(s.id) && !listedIds.has(s.id))
      .toSorted(poolOrder);
    chosen = [...listed, ...remainder];
  } else {
    chosen = slides.filter((s) => selected.has(s.id)).toSorted(poolOrder);
  }
  return buildExportPlan(chosen, mode, suggestedName);
}

/**
 * Composes a deck from an explicit ordered slide-id list (for example the
 * ephemeral shortlist tray). Unknown and duplicate ids are ignored. With
 * `withHistory`, each slide expands to all of its versions, oldest first.
 * Pool numbering and order are never mutated.
 */
export function planExportOrdered(
  slides: readonly Slide[],
  orderedIds: readonly string[],
  mode: VersionMode,
  suggestedName: string,
): ExportPlan {
  return buildExportPlan(orderedSlides(slides, orderedIds), mode, suggestedName);
}

export function exportFileName(sourceName: string, count: number, mode: VersionMode): string {
  const base = sourceName.replace(/\.pptx$/i, '') || 'Presentation';
  const suffix = mode === 'withHistory' ? 'selected+versions' : 'selected';
  return count === 0 ? `${base}.pptx` : `${base} (${suffix}).pptx`;
}
