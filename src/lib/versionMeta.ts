import type { SlideVersion } from './types.ts';

export const MAX_VERSION_NOTE_LENGTH = 200;

/** Normalizes optional speaker-notes lines from OOXML or imported metadata. */
export function normalizeSpeakerNotes(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const lines: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    for (const part of entry.replace(/\r\n?/g, '\n').split('\n')) {
      const line = part.trim();
      if (line !== '') lines.push(line);
    }
  }
  return lines.length > 0 ? lines : undefined;
}

export function speakerNotesEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const left = normalizeSpeakerNotes(a) ?? [];
  const right = normalizeSpeakerNotes(b) ?? [];
  return (
    left.length === right.length &&
    left.every((line, index) => line === right[index])
  );
}

/** Normalizes a short version annotation note (single trimmed line). */
export function normalizeVersionNote(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (text === '') return undefined;
  if (text.length <= MAX_VERSION_NOTE_LENGTH) return text;
  return text.slice(0, MAX_VERSION_NOTE_LENGTH).trimEnd();
}

export function versionAnnotationFields(
  version: Pick<SlideVersion, 'pinned' | 'note'>,
): { pinned?: true; note?: string } {
  const note = normalizeVersionNote(version.note);
  return {
    ...(version.pinned === true ? { pinned: true as const } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}
