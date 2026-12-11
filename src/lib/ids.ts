/**
 * Generated ids use a prefix plus a module counter (`deck-1`, `imported-2`).
 * Counters reset on reload, so restored state has to push them past whatever
 * is already stored or a new record would reuse an existing id.
 */
export function numericSuffix(id: string, prefix: string): number {
  if (!id.startsWith(prefix)) return 0;
  const value = Number(id.slice(prefix.length));
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
