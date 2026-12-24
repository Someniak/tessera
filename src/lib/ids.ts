/**
 * Generated ids use a prefix plus a module counter (`deck-1`, `imported-2`).
 * Counters reset on reload, so restored state has to push them past whatever
 * is already stored or a new record would reuse an existing id.
 */
export function numericSuffix(id: string, prefix: string): number {
  if (!id.startsWith(prefix)) return 0;
  const rest = id.slice(prefix.length);
  if (/^\d+$/.test(rest)) {
    const direct = Number(rest);
    return Number.isSafeInteger(direct) && direct > 0 ? direct : 0;
  }
  const tail = /^[A-Za-z0-9._-]+-(\d+)$/.exec(rest);
  if (!tail) return 0;
  const value = Number(tail[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

let idNamespace: string | undefined;
let syncDeviceLabel: string | undefined;

/**
 * Optional per-profile namespace for generated ids. The browser app sets this
 * from its local-only sync device id so two devices editing the same synced
 * workspace never mint the same library, slide or deck id offline. Tests and
 * legacy data keep the original prefix-number shape when no namespace is set.
 */
export function setIdNamespace(namespace: string | undefined): void {
  const trimmed = namespace?.trim();
  idNamespace = trimmed ? trimmed.replace(/[^A-Za-z0-9._-]/g, '') : undefined;
}

export function currentIdNamespace(): string | undefined {
  return idNamespace;
}

/**
 * Friendly label paired with the local id namespace for shared Changelog
 * entries. Display only; never used for identity matching.
 */
export function setSyncDeviceLabel(label: string | undefined): void {
  const trimmed = label?.trim();
  syncDeviceLabel = trimmed ? trimmed : undefined;
}

export function currentSyncDeviceLabel(): string | undefined {
  return syncDeviceLabel;
}

export function generatedId(prefix: string, counter: number): string {
  return idNamespace ? `${prefix}-${idNamespace}-${counter}` : `${prefix}-${counter}`;
}
