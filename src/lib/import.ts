import type {
  ImportedSlide,
  Slide,
  SlideRepository,
  SlideVersion,
  Tag,
} from './types.ts';
import { generatedId, numericSuffix } from './ids.ts';
import { recordSnapshot } from './history.ts';
import { activeLibrary, updateActive, type LibraryCollection } from './libraries.ts';
import {
  computeAutoTags,
  dividerTitlesForDeck,
  ensureSectionTag,
  shouldAutoCreateSectionTag,
} from './autotag.ts';
import { applyTagCandidates } from './tags.ts';
import { applyTopicTagsToSlides } from './topicTags.ts';
import { classifyImportedSlide } from './classify.ts';
import { resolveCurrentVersion } from './selection.ts';
import { versionsHaveEquivalentContent } from './hash.ts';
import { buildSourceContext } from './source.ts';
import {
  bodySimilarity,
  compareSlideProfiles,
  isPairExcluded,
  normalizeTitle,
  prepareSimilarityProfile,
  similarityProfileOfVersion,
} from './duplicates.ts';
import type { DuplicatePair } from './types.ts';

export { bodySimilarity, normalizeTitle };

export interface ImportRequest {
  slides: ImportedSlide[];
  fileName: string;
  /** Original package bytes, kept for lossless export. */
  bytes?: ArrayBuffer | undefined;
  /** Deck store id, assigned by the caller before filing. */
  deckId?: string | undefined;
}

/**
 * Auto-version matching rules.
 *
 * The duplicate engine (`duplicates.ts`) scores normalised title and body
 * overlap together. Ingest auto-versions only high-confidence matches:
 *
 * - the legacy exact-title rule still applies: matching normalised titles
 *   with body Dice >= MIN_BODY_SIMILARITY (0.5) are eligible;
 * - reworded titles qualify through the same matcher when its combined score
 *   clears both the deck-aware near-duplicate threshold and
 *   HIGH_CONFIDENCE_THRESHOLD (0.72);
 * - medium-confidence matches are never auto-merged; they stay as separate
 *   slides for the duplicate panel review;
 * - if the best two eligible candidates are closer than AMBIGUITY_MARGIN
 *   (0.15), or are marked keep-separate, the match is ambiguous and the import
 *   is filed as a new slide.
 *
 * Identical empty bodies count as fully similar, but only merge when the title
 * identifies a single slide. Generic same-title slides with different bodies
 * therefore stay separate instead of silently merging.
 */
export const MIN_BODY_SIMILARITY = 0.5;
export const AMBIGUITY_MARGIN = 0.15;

export interface ImportBatchSummary {
  filesImported: number;
  slidesAdded: number;
  versionsAppended: number;
}

export interface ImportBatchResult {
  repository: SlideRepository;
  summary: ImportBatchSummary;
  /** Slides created or versioned in this batch, in first-touch order. */
  touchedSlideIds: string[];
}

export interface ImportBatchApplication {
  /** Exact collection before the import, used by Undo. */
  previous: LibraryCollection;
  collection: LibraryCollection;
  summary: ImportBatchSummary;
}

let counter = 0;

export function createSlideId(): string {
  counter += 1;
  return generatedId('imported', counter);
}

/** Keeps new slide ids ahead of ids restored from local storage. */
export function adoptSlideIds(slides: readonly Pick<Slide, 'id'>[]): void {
  for (const slide of slides) counter = Math.max(counter, numericSuffix(slide.id, 'imported-'));
}

/** Re-numbers the pool so `number` stays a stable, gap-free identity. */
function renumber(slides: Slide[]): Slide[] {
  return slides.map((slide, index) => ({ ...slide, number: index + 1 }));
}

function currentVersion(slide: Slide): SlideVersion | undefined {
  return resolveCurrentVersion(slide);
}

function nextVersionNumber(slide: Slide): number {
  return Math.max(0, ...slide.versions.map((v) => v.version)) + 1;
}

interface Candidate {
  index: number;
  similarity: number;
  number: number;
  id: string;
}

export interface FindMatchingOptions {
  /** Existing keep-separate pairs; an excluded candidate pair is ambiguous. */
  exclusions?: readonly DuplicatePair[] | undefined;
  /** Incoming deck id/name for cross-deck vs same-deck thresholds. */
  deckId?: string | undefined;
  deckName?: string | undefined;
}

/**
 * Finds the slide a newly imported slide should version, or -1 when it should
 * become a new slide. Matching is deterministic and conservative: existing
 * exact-title/body matches keep working, reworded titles need high confidence,
 * and a near-tie or keep-separate pair between candidates is ambiguous.
 */
export function findMatchingSlide(
  slides: readonly Slide[],
  imported: Pick<ImportedSlide, 'title' | 'body'>,
  options: FindMatchingOptions = {},
): number {
  const importedInput = {
    title: imported.title,
    body: imported.body,
    ...(options.deckId !== undefined && options.deckId.trim() !== ''
      ? { deckId: options.deckId }
      : {}),
    ...(options.deckName !== undefined && options.deckName.trim() !== ''
      ? { deckName: options.deckName }
      : {}),
  };
  const importedProfile = prepareSimilarityProfile(importedInput);
  const titleKey = importedProfile.normalizedTitle;
  if (titleKey === '') return -1;
  const exclusions = options.exclusions ?? [];
  const candidates: Candidate[] = [];

  slides.forEach((slide, index) => {
    const version = currentVersion(slide);
    if (!version) return;
    const profile = similarityProfileOfVersion(version);
    const match = compareSlideProfiles(importedProfile, profile);
    const legacyEligible =
      profile.normalizedTitle === titleKey &&
      match.bodySimilarity >= MIN_BODY_SIMILARITY;
    const rewordedEligible = match.nearDuplicate && match.highConfidence;
    if (!legacyEligible && !rewordedEligible) return;
    candidates.push({
      index,
      similarity: match.similarity,
      number: slide.number,
      id: slide.id,
    });
  });

  if (candidates.length === 0) return -1;
  candidates.sort(
    (a, b) =>
      b.similarity - a.similarity ||
      a.number - b.number ||
      a.id.localeCompare(b.id),
  );
  const best = candidates[0]!;
  const runnerUp = candidates[1];
  if (runnerUp && best.similarity - runnerUp.similarity < AMBIGUITY_MARGIN) {
    return -1;
  }
  if (
    candidates
      .slice(1)
      .some((candidate) => isPairExcluded(exclusions, best.id, candidate.id))
  ) {
    return -1;
  }
  return best.index;
}

function applyRequest(
  repo: SlideRepository,
  request: ImportRequest,
  at: string,
): ImportBatchResult {
  const slides: Slide[] = [...repo.slides];
  // Matching keeps the original semantics: slides created earlier in this
  // deck are not candidates until the next deck, while similarity tagging can
  // still see them as newly tagged context.
  const matchingSlides: Slide[] = [...repo.slides];
  let tags: Tag[] = [...repo.tags];
  const dividerTitles = dividerTitlesForDeck(request.slides);
  let slidesAdded = 0;
  let versionsAppended = 0;
  const touchedSlideIds: string[] = [];
  const touch = (slideId: string) => {
    if (!touchedSlideIds.includes(slideId)) touchedSlideIds.push(slideId);
  };

  for (const [index, imported] of request.slides.entries()) {
    const source = request.deckId ? { deckId: request.deckId, index } : undefined;
    const sourceContext = buildSourceContext(request.slides, index, request.fileName);
    const classified = classifyImportedSlide(imported, {
      index,
      total: request.slides.length,
      fileName: request.fileName,
      ...(imported.section ? { section: imported.section } : {}),
    });
    const matchIndex = findMatchingSlide(matchingSlides, imported, {
      ...(repo.duplicateExclusions !== undefined
        ? { exclusions: repo.duplicateExclusions }
        : {}),
      ...(request.deckId ? { deckId: request.deckId } : {}),
      deckName: request.fileName,
    });
    let targetIndex: number;
    let targetSlide: Slide;

    if (matchIndex !== -1) {
      const match = slides[matchIndex];
      if (!match) continue;
      const candidateVersion: SlideVersion = {
        version: nextVersionNumber(match),
        updatedAt: at,
        title: imported.title,
        body: [...imported.body],
        classification: classified.version,
        sourceContext,
        ...(imported.preview ? { preview: imported.preview } : {}),
        ...(source ? { source } : {}),
        ...(imported.contentHash ? { contentHash: imported.contentHash } : {}),
      };
      const equivalent = match.versions.find((existing) =>
        versionsHaveEquivalentContent(existing, candidateVersion),
      );
      if (equivalent) {
        // Same content already exists in this slide's history. Do not add a
        // duplicate version; if the current pointer was on another version
        // (for example after a restore), point it at this existing match.
        if (resolveCurrentVersion(match)?.version !== equivalent.version) {
          targetSlide = { ...match, currentVersionNumber: equivalent.version };
          slides[matchIndex] = targetSlide;
          const matchingMatch = matchingSlides[matchIndex];
          if (matchingMatch) {
            matchingSlides[matchIndex] = {
              ...matchingMatch,
              currentVersionNumber: equivalent.version,
            };
          }
          touch(targetSlide.id);
        }
        continue;
      }
      const version = candidateVersion;
      // Manual overrides stay on the slide; only the auto metadata rolls forward.
      // A new imported version is always current: drop any older pointer so the
      // default resolves to the freshly appended newest version.
      const { currentVersionNumber: _previousCurrent, ...matchWithoutPointer } = match;
      targetSlide = {
        ...matchWithoutPointer,
        visual: classified.visual,
        versions: [...match.versions, version],
      };
      slides[matchIndex] = targetSlide;
      const matchingMatch = matchingSlides[matchIndex];
      if (matchingMatch) {
        const { currentVersionNumber: _matchingCurrent, ...matchingWithoutPointer } =
          matchingMatch;
        matchingSlides[matchIndex] = {
          ...matchingWithoutPointer,
          visual: classified.visual,
          versions: [...matchingMatch.versions, version],
        };
      }
      targetIndex = matchIndex;
      versionsAppended += 1;
      touch(targetSlide.id);
    } else {
      targetSlide = {
        id: createSlideId(),
        number: 0,
        tagIds: [],
        visual: classified.visual,
        versions: [
          {
            version: 1,
            updatedAt: at,
            title: imported.title,
            body: [...imported.body],
            classification: classified.version,
            sourceContext,
            ...(imported.preview ? { preview: imported.preview } : {}),
            ...(source ? { source } : {}),
            ...(imported.contentHash ? { contentHash: imported.contentHash } : {}),
          },
        ],
      };
      slides.push(targetSlide);
      targetIndex = slides.length - 1;
      slidesAdded += 1;
      touch(targetSlide.id);
    }

    // Meaningful PowerPoint section names are the author's own taxonomy:
    // normalise them into the library vocabulary (deduplicated against
    // existing titles and aliases) before evaluating signals, so the section
    // signal applies to every slide in the section at full confidence. When
    // section auto-tagging is disabled or the name is ignored, no tag is
    // created; ignored names are also dropped from the signal pass.
    if (imported.section && shouldAutoCreateSectionTag(imported.section)) {
      const ensured = ensureSectionTag(tags, imported.section);
      tags = ensured.tags;
    }
    const dividerTitle = dividerTitles[index];
    const candidates = computeAutoTags(
      { title: imported.title, body: imported.body },
      {
        tags,
        slides,
        slideId: targetSlide.id,
        fileName: request.fileName,
        index,
        ...(imported.section ? { section: imported.section } : {}),
        ...(dividerTitle ? { dividerTitle } : {}),
      },
    );
    slides[targetIndex] = applyTagCandidates(slides[targetIndex]!, candidates);
  }

  return {
    repository: {
      ...repo,
      updatedAt: at,
      tags,
      slides: renumber(slides),
    },
    summary: { filesImported: 1, slidesAdded, versionsAppended },
    touchedSlideIds,
  };
}

/**
 * Files one imported deck into the pool.
 *
 * Matching is automatic: similar slides with the same normalised title get a
 * new version, everything else is appended at the end as an untagged slide.
 * The batch then runs the corpus-wide topic tagging pass on touched slides.
 */
export function fileImportedSlides(repo: SlideRepository, request: ImportRequest): SlideRepository {
  return fileImportedBatch(repo, [request]).repository;
}

/**
 * Files several imported decks as one deterministic batch: files in input
 * order, slides in presentation order within each file. Topic tags run once
 * after all decks are filed, scoped to the union of slides the batch touched.
 *
 * The topic pass intentionally stays synchronous: `applyImportBatch` returns
 * the exact previous collection for atomic Undo and records one deterministic
 * snapshot, so offloading it to a worker would require committing partially or
 * replaying state changes. Instead the synchronous path reuses cached
 * per-version tokenization, weighted counts and prepared similarity vectors.
 */
export function fileImportedBatch(
  repo: SlideRepository,
  requests: readonly ImportRequest[],
): ImportBatchResult {
  const at = new Date().toISOString();
  let current = repo;
  const summary: ImportBatchSummary = {
    filesImported: 0,
    slidesAdded: 0,
    versionsAppended: 0,
  };
  const touched: string[] = [];
  const touch = (slideId: string) => {
    if (!touched.includes(slideId)) touched.push(slideId);
  };

  for (const request of requests) {
    const result = applyRequest(current, request, at);
    current = result.repository;
    summary.filesImported += 1;
    summary.slidesAdded += result.summary.slidesAdded;
    summary.versionsAppended += result.summary.versionsAppended;
    for (const slideId of result.touchedSlideIds) touch(slideId);
  }

  if (touched.length > 0) {
    const topicResult = applyTopicTagsToSlides(current, touched, new Date(at));
    current = topicResult.repository;
  }

  return { repository: current, summary, touchedSlideIds: touched };
}

/**
 * Applies an import batch to the active library, records the import snapshot,
 * and returns the exact previous collection for Undo.
 */
export function applyImportBatch(
  collection: LibraryCollection,
  requests: readonly ImportRequest[],
  message?: string,
): ImportBatchApplication {
  const previous = collection;
  const result = fileImportedBatch(activeLibrary(collection), requests);
  const label =
    message ??
    `Import: ${requests.map((request) => request.fileName).join(', ') || 'presentation'}`;
  const repository = recordSnapshot(result.repository, label);
  return {
    previous,
    collection: updateActive(collection, () => repository),
    summary: result.summary,
  };
}
