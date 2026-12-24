import type { ActivityEntry, ActivitySyncValue } from '../types.ts';
import { canonicalJson } from './canonical.ts';

/** Strips local-only history/trash snapshots before syncing changelog metadata. */
export function activityValueOf(entry: ActivityEntry): ActivitySyncValue {
  return {
    id: entry.id,
    at: entry.at,
    kind: entry.kind,
    message: entry.message,
    ...(entry.originDeviceId !== undefined
      ? { originDeviceId: entry.originDeviceId }
      : {}),
    ...(entry.slideId !== undefined ? { slideId: entry.slideId } : {}),
    ...(entry.versionNumber !== undefined
      ? { versionNumber: entry.versionNumber }
      : {}),
    ...(entry.trashEntryId !== undefined
      ? { trashEntryId: entry.trashEntryId }
      : {}),
    ...(entry.groupId !== undefined ? { groupId: entry.groupId } : {}),
    ...(entry.permanent === true ? { permanent: true } : {}),
  };
}

export function sameActivityValue(
  a: ActivitySyncValue | ActivityEntry,
  b: ActivitySyncValue | ActivityEntry,
): boolean {
  return (
    canonicalJson(activityValueOf(a as ActivityEntry)) ===
    canonicalJson(activityValueOf(b as ActivityEntry))
  );
}

export function compareActivityOrder(
  a: Pick<ActivitySyncValue, 'at' | 'id'>,
  b: Pick<ActivitySyncValue, 'at' | 'id'>,
): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}
