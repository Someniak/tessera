/**
 * Progressive card rendering helpers.
 *
 * A large library keeps every group header and action visible, but only the
 * cards inside the current render budget are mounted in the DOM. The budget is
 * spent in group order, skipping collapsed groups entirely so a collapsed
 * group never hides cards from later groups. Everything here is pure and
 * deterministic: increasing the limit only extends the already-rendered
 * prefix, so cards already on screen never move down.
 */

/** Cards loaded per page/chunk for the library picker. */
export const DEFAULT_PAGE_SIZE = 48;

export interface PagingGroup<T> {
  id: string;
  slides: readonly T[];
}

export interface PagedGroup<T, G extends PagingGroup<T> = PagingGroup<T>> {
  /** Original group object, so headers, counts and actions stay untouched. */
  group: G;
  /** Cards to render for this group (empty when collapsed or out of budget). */
  slides: readonly T[];
  collapsed: boolean;
  /** Unpaged card count for the group. */
  total: number;
}

export interface PaginatedGroups<T, G extends PagingGroup<T> = PagingGroup<T>> {
  /** One slice per input group, in the original group order. */
  groups: readonly PagedGroup<T, G>[];
  /** Cards mounted/rendered inside expanded groups. */
  loaded: number;
  /** Every matching card across all groups, including collapsed groups. */
  total: number;
  /** Expanded-group cards not yet rendered, in deterministic display order. */
  remaining: number;
  /** The unrendered expanded-group cards themselves (same order). */
  remainingSlides: readonly T[];
  /** True only when an expanded group still has unrendered cards. */
  hasMore: boolean;
}

export interface PaginatedFlat<T> {
  items: readonly T[];
  loaded: number;
  total: number;
  remaining: number;
  remainingItems: readonly T[];
  hasMore: boolean;
}

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();

/** Coerces a render limit to a safe non-negative integer. */
export function normalizeLimit(limit: number): number {
  if (Number.isNaN(limit)) return 0;
  if (limit === Number.POSITIVE_INFINITY) return Number.MAX_SAFE_INTEGER;
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.floor(limit);
}

/**
 * Slices expanded groups in order until `limit` cards have been selected.
 * Collapsed groups contribute nothing to `loaded` or `remaining`, so if the
 * only unloaded cards live in collapsed groups `hasMore` is false. `total`
 * still counts all matching cards so headers/counts remain truthful.
 */
export function paginateGroups<T, G extends PagingGroup<T>>(
  groups: readonly G[],
  limit: number,
  collapsed: ReadonlySet<string> = EMPTY_COLLAPSED,
): PaginatedGroups<T, G> {
  const safeLimit = normalizeLimit(limit);
  let budget = safeLimit;
  let loaded = 0;
  let total = 0;
  const pagedGroups: PagedGroup<T, G>[] = [];
  const remainingSlides: T[] = [];

  for (const group of groups) {
    const slides = group.slides;
    total += slides.length;
    if (collapsed.has(group.id)) {
      pagedGroups.push({
        group,
        slides: [],
        collapsed: true,
        total: slides.length,
      });
      continue;
    }

    const take = Math.min(slides.length, budget);
    budget -= take;
    loaded += take;
    pagedGroups.push({
      group,
      slides: slides.slice(0, take),
      collapsed: false,
      total: slides.length,
    });
    if (take < slides.length) {
      for (let index = take; index < slides.length; index += 1) {
        const slide = slides[index];
        if (slide !== undefined) remainingSlides.push(slide);
      }
    }
  }

  const remaining = remainingSlides.length;
  return {
    groups: pagedGroups,
    loaded,
    total,
    remaining,
    remainingSlides,
    hasMore: remaining > 0,
  };
}

/** Flat/search-ranked/un-grouped counterpart of `paginateGroups`. */
export function paginateFlat<T>(
  items: readonly T[],
  limit: number,
): PaginatedFlat<T> {
  const safeLimit = normalizeLimit(limit);
  const loaded = Math.min(items.length, safeLimit);
  const remainingItems = items.slice(loaded);
  return {
    items: items.slice(0, loaded),
    loaded,
    total: items.length,
    remaining: remainingItems.length,
    remainingItems,
    hasMore: remainingItems.length > 0,
  };
}
