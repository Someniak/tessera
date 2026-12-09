import type { Slide, SlideRepository, SlideVersion } from './types.ts';

/** Next free version number for a slide. */
export function nextVersionNumber(slide: Slide): number {
  return Math.max(0, ...slide.versions.map((v) => v.version)) + 1;
}

/** The slide's current (newest) version, if it has one. */
export function latestOf(slide: Slide): SlideVersion | undefined {
  return slide.versions[slide.versions.length - 1];
}

export function isCurrentVersion(slide: Slide, versionNumber: number): boolean {
  return latestOf(slide)?.version === versionNumber;
}

export interface RestoreOutcome {
  repository: SlideRepository;
  /** The version that was appended, or null when nothing changed. */
  restored: SlideVersion | null;
}

/**
 * Restores an older version by appending it as a new version.
 *
 * History is append-only: restoring never deletes or rewrites the versions in
 * between, so the trail of what happened stays intact and a restore is itself
 * undoable by restoring the version it superseded.
 */
export function restoreVersion(
  repository: SlideRepository,
  slideId: string,
  versionNumber: number,
  now: Date = new Date(),
): RestoreOutcome {
  const slide = repository.slides.find((s) => s.id === slideId);
  if (!slide) return { repository, restored: null };

  const source = slide.versions.find((v) => v.version === versionNumber);
  if (!source) return { repository, restored: null };
  if (isCurrentVersion(slide, versionNumber)) return { repository, restored: null };

  const at = now.toISOString();
  const restored: SlideVersion = {
    version: nextVersionNumber(slide),
    updatedAt: at,
    title: source.title,
    body: [...source.body],
  };

  return {
    repository: {
      ...repository,
      version: repository.version + 1,
      updatedAt: at,
      slides: repository.slides.map((s) =>
        s.id === slideId ? { ...s, versions: [...s.versions, restored] } : s,
      ),
    },
    restored,
  };
}

export type DiffKind = 'added' | 'removed' | 'unchanged';

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/**
 * Line diff between two slide bodies, via longest common subsequence, so a
 * version shows what it added and removed rather than only its full text.
 */
export function diffLines(before: readonly string[], after: readonly string[]): DiffLine[] {
  const n = before.length;
  const m = after.length;

  // dp[i][j] = length of the LCS of before[i..] and after[j..]
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        before[i] === after[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < n && j < m) {
    if (before[i] === after[j]) {
      out.push({ kind: 'unchanged', text: before[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'removed', text: before[i]! });
      i += 1;
    } else {
      out.push({ kind: 'added', text: after[j]! });
      j += 1;
    }
  }

  while (i < n) {
    out.push({ kind: 'removed', text: before[i]! });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: 'added', text: after[j]! });
    j += 1;
  }

  return out;
}

/** Diff of a version against the one before it. */
export function diffAgainstPrevious(slide: Slide, versionNumber: number): DiffLine[] {
  const index = slide.versions.findIndex((v) => v.version === versionNumber);
  if (index === -1) return [];
  const current = slide.versions[index]!;
  const previous = index === 0 ? [] : slide.versions[index - 1]!.body;
  return diffLines(previous, current.body);
}
