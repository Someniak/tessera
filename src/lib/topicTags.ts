import type { Slide, SlideRepository, Tag } from './types.ts';
import {
  AUTO_APPLY_THRESHOLD,
  SUGGESTION_THRESHOLD,
  computeAutoTags,
  prepareAutoTagSimilarityCorpus,
} from './autotag.ts';
import { isBoilerplateRole, resolvedRole } from './classify.ts';
import { sourceContextOf } from './source.ts';
import { resolveCurrentVersion } from './selection.ts';
import {
  applyTagCandidates,
  findTagByName,
  normalizeTagTitle,
  signalPriority,
  tagIdFromTitle,
  tagStateSignature,
  tagSuggestionsOf,
  type TagCandidate,
} from './tags.ts';
import {
  extractTopics,
  TOPIC_TINY_CORPUS_MAX_SLIDES as EXTRACTOR_TINY_CORPUS_MAX_SLIDES,
  type Topic,
} from './topics.ts';

/**
 * Topic extraction as an automatic suggestion signal.
 *
 * Salient phrases from `topics.ts` become tag suggestions only. Topic phrases
 * never create or apply tags automatically:
 *
 * - A topic must appear on at least `TOPIC_SUGGESTION_MIN_SLIDE_COUNT` slides
 *   (or one slide for a multi-word phrase in a tiny corpus) and reach
 *   `TOPIC_SUGGESTION_MIN_SCORE`.
 * - Existing tags use their stable id with no label; new labels use the
 *   deterministic `tagIdFromTitle` helper and carry the display phrase.
 * - At most `TOPIC_MAX_SUGGESTIONS_PER_SLIDE` suggestions are emitted per
 *   slide, sorted by score then tag id. Existing stored suggestions from other
 *   signals are preserved when the candidates are applied.
 * - Manual tags and dismissals always win: manual tags are never removed or
 *   replaced, dismissed ids are never suggested, and re-running the same pass
 *   is idempotent.
 */

export const TOPIC_AUTO_MIN_SLIDE_COUNT = 3;
export const TOPIC_AUTO_MIN_COVERAGE = 0.25;
export const TOPIC_AUTO_MIN_SCORE = 1;
export const TOPIC_MAX_AUTO_PROMOTED_TAGS = 5;
export const TOPIC_AUTO_BASE_SCORE = 0.68;
export const TOPIC_AUTO_COVERAGE_BONUS = 0.25;

export const TOPIC_SUGGESTION_MIN_SLIDE_COUNT = 2;
export const TOPIC_SUGGESTION_TINY_MIN_SLIDE_COUNT = 1;
export const TOPIC_SUGGESTION_MIN_SCORE = 0.25;
export const TOPIC_SUGGESTION_BASE_SCORE = 0.35;
export const TOPIC_SUGGESTION_COVERAGE_BONUS = 0.2;
export const TOPIC_SUGGESTION_MAX_SCORE = 0.55;
export const TOPIC_MAX_SUGGESTIONS_PER_SLIDE = 3;

export interface TopicTagPlan {
  /** Existing tags followed by any tags auto-promoted in this pass. */
  tags: Tag[];
  /** New tags this plan would apply (at least one target slide needs each). */
  createdTags: Tag[];
  /** Topic candidates keyed by target slide id, already capped and ordered. */
  candidatesBySlide: Map<string, TagCandidate[]>;
  contentSlideCount: number;
  topics: Topic[];
}

export interface TopicTagApplication {
  repository: SlideRepository;
  createdTags: Tag[];
  /** Target slides that gained at least one applied tag. */
  taggedSlides: number;
  /** Target slides whose stored suggestions changed. */
  suggestedSlides: number;
  /** Target slides whose tag state changed in any way. */
  changedSlides: number;
  changed: boolean;
}

export interface AutoTagUntaggedResult {
  repository: SlideRepository;
  /** Number of slides with no applied tags before the pass. */
  untaggedCount: number;
  /** Previously untagged slides that now carry at least one applied tag. */
  taggedSlides: number;
  /** Previously untagged slides whose stored suggestions changed. */
  suggestedSlides: number;
  /** Total previously untagged slides whose tag state changed. */
  changedSlides: number;
  createdTags: Tag[];
  changed: boolean;
}

function currentVersion(slide: Pick<Slide, 'versions' | 'currentVersionNumber'>) {
  return resolveCurrentVersion(slide);
}

function isContentSlide(slide: Slide): boolean {
  return currentVersion(slide) !== undefined && !isBoilerplateRole(resolvedRole(slide));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function coverageOf(topic: Pick<Topic, 'slideCount'>, contentSlideCount: number): number {
  if (contentSlideCount <= 0) return 0;
  return Math.min(1, topic.slideCount / contentSlideCount);
}

/** Deterministic applied-tag confidence for a topic (always >= apply threshold). */
export function topicApplyScore(
  topic: Pick<Topic, 'slideCount'>,
  contentSlideCount: number,
): number {
  const coverage = coverageOf(topic, contentSlideCount);
  const value = TOPIC_AUTO_BASE_SCORE + TOPIC_AUTO_COVERAGE_BONUS * coverage;
  return round4(Math.min(0.95, Math.max(AUTO_APPLY_THRESHOLD, value)));
}

/** Deterministic suggestion confidence for a topic (always below apply threshold). */
export function topicSuggestionScore(
  topic: Pick<Topic, 'slideCount'>,
  contentSlideCount: number,
): number {
  const coverage = coverageOf(topic, contentSlideCount);
  const value = TOPIC_SUGGESTION_BASE_SCORE + TOPIC_SUGGESTION_COVERAGE_BONUS * coverage;
  return round4(
    Math.min(
      TOPIC_SUGGESTION_MAX_SCORE,
      Math.max(SUGGESTION_THRESHOLD, value),
    ),
  );
}

function preferCandidate(a: TagCandidate, b: TagCandidate): TagCandidate {
  if (a.score !== b.score) return b.score > a.score ? b : a;
  if (a.decision !== b.decision) return a.decision === 'apply' ? a : b;
  const aPriority = signalPriority(a.signal);
  const bPriority = signalPriority(b.signal);
  if (aPriority !== bPriority) return bPriority < aPriority ? b : a;
  const aLabel = a.label ?? '';
  const bLabel = b.label ?? '';
  if (aLabel !== bLabel) {
    if (aLabel === '') return b;
    if (bLabel === '') return a;
    return bLabel < aLabel ? b : a;
  }
  return a;
}

/**
 * Plans topic-derived tag candidates for the given target slides. Topics are
 * always extracted from the whole library so salience is corpus-wide, while
 * candidates are emitted only for target slides.
 */
export function planTopicTagCandidates(
  repository: Pick<SlideRepository, 'tags' | 'slides'>,
  targetSlideIds?: Iterable<string>,
): TopicTagPlan {
  // Runs synchronously as part of the deterministic import/auto-tag mutation so
  // Snapshot/Undo stays atomic; topics.ts caches per-version field tokenization
  // and assistant coverage hints cache the corpus while the repository is stable.
  const contentSlideCount = repository.slides.filter(isContentSlide).length;
  const targets =
    targetSlideIds === undefined
      ? new Set(repository.slides.map((slide) => slide.id))
      : new Set(targetSlideIds);
  const emptyPlan = (topics: Topic[] = []): TopicTagPlan => ({
    tags: [...repository.tags],
    createdTags: [],
    candidatesBySlide: new Map(),
    contentSlideCount,
    topics,
  });
  if (contentSlideCount === 0 || targets.size === 0) return emptyPlan();

  const topics = extractTopics(repository.slides);
  if (topics.length === 0) return emptyPlan(topics);

  const tags: Tag[] = [...repository.tags];
  const candidateMaps = new Map<string, Map<string, TagCandidate>>();

  const addCandidate = (slideId: string, candidate: TagCandidate) => {
    let byTag = candidateMaps.get(slideId);
    if (!byTag) {
      byTag = new Map();
      candidateMaps.set(slideId, byTag);
    }
    const existing = byTag.get(candidate.tagId);
    byTag.set(
      candidate.tagId,
      existing ? preferCandidate(existing, candidate) : candidate,
    );
  };

  for (const topic of topics) {
    const matchingTargets = topic.slideIds.filter((id) => targets.has(id));
    if (matchingTargets.length === 0) continue;

    const phraseLength = topic.terms.length;
    // Single generic words are too noisy to surface as tag suggestions. Keep
    // topic extraction to readable multi-word phrases; vocabulary matching
    // still handles existing single-word tags.
    if (phraseLength < 2) continue;
    const displayTitle =
      normalizeTagTitle(topic.phrase) || normalizeTagTitle(topic.id.replace(/-/g, ' '));
    if (displayTitle === '') continue;
    const existing = findTagByName(tags, displayTitle);

    const tinyCorpus = contentSlideCount <= EXTRACTOR_TINY_CORPUS_MAX_SLIDES;
    const minSlides = tinyCorpus
      ? TOPIC_SUGGESTION_TINY_MIN_SLIDE_COUNT
      : TOPIC_SUGGESTION_MIN_SLIDE_COUNT;
    if (topic.slideCount < minSlides || topic.score < TOPIC_SUGGESTION_MIN_SCORE) {
      continue;
    }

    const tagId = existing ? existing.id : tagIdFromTitle(displayTitle, tags);
    const label = existing ? undefined : displayTitle;
    const score = topicSuggestionScore(topic, contentSlideCount);
    const candidate: TagCandidate = {
      tagId,
      signal: 'topic',
      score,
      decision: 'suggest',
      ...(label !== undefined ? { label } : {}),
    };
    for (const slideId of matchingTargets) {
      addCandidate(slideId, candidate);
    }
  }

  const candidatesBySlide = new Map<string, TagCandidate[]>();
  for (const [slideId, byTag] of candidateMaps) {
    const values = [...byTag.values()].toSorted(
      (a, b) =>
        b.score - a.score ||
        signalPriority(a.signal) - signalPriority(b.signal) ||
        a.tagId.localeCompare(b.tagId),
    );
    if (values.length > 0) {
      candidatesBySlide.set(slideId, values.slice(0, TOPIC_MAX_SUGGESTIONS_PER_SLIDE));
    }
  }

  return {
    tags,
    createdTags: [],
    candidatesBySlide,
    contentSlideCount,
    topics,
  };
}

/**
 * Applies topic-derived suggestions to the target slides. Pre-existing
 * suggestions from section/divider/vocabulary/similarity are preserved and
 * merged; manual tags and dismissals always win, and no tags are created.
 */
export function applyTopicTagsToSlides(
  repository: SlideRepository,
  targetSlideIds?: readonly string[],
  now: Date = new Date(),
): TopicTagApplication {
  const plan = planTopicTagCandidates(repository, targetSlideIds);
  if (plan.candidatesBySlide.size === 0) {
    return {
      repository,
      createdTags: [],
      taggedSlides: 0,
      suggestedSlides: 0,
      changedSlides: 0,
      changed: false,
    };
  }

  let taggedSlides = 0;
  let suggestedSlides = 0;
  let changedSlides = 0;
  const slides = repository.slides.map((slide) => {
    const candidates = plan.candidatesBySlide.get(slide.id);
    if (!candidates || candidates.length === 0) return slide;
    const beforeSignature = tagStateSignature(slide);
    const next = applyTagCandidates(slide, candidates, {
      preserveExistingSuggestions: true,
    });
    if (tagStateSignature(next) === beforeSignature) return slide;
    changedSlides += 1;
    const beforeTagIds = new Set(slide.tagIds);
    if (next.tagIds.some((id) => !beforeTagIds.has(id))) taggedSlides += 1;
    if (
      JSON.stringify(tagSuggestionsOf(next)) !==
      JSON.stringify(tagSuggestionsOf(slide))
    ) {
      suggestedSlides += 1;
    }
    return next;
  });

  if (changedSlides === 0) {
    return {
      repository,
      createdTags: [],
      taggedSlides: 0,
      suggestedSlides: 0,
      changedSlides: 0,
      changed: false,
    };
  }

  const usedTagIds = new Set(slides.flatMap((slide) => slide.tagIds));
  const createdTags = plan.createdTags.filter((tag) => usedTagIds.has(tag.id));
  const tags =
    createdTags.length > 0 ? [...repository.tags, ...createdTags] : repository.tags;

  return {
    repository: {
      ...repository,
      ...(createdTags.length > 0 ? { tags } : {}),
      slides,
      updatedAt: now.toISOString(),
    },
    createdTags,
    taggedSlides,
    suggestedSlides,
    changedSlides,
    changed: true,
  };
}

/**
 * On-demand suggestions for slides with no applied tags: runs the existing
 * vocabulary/section/similarity signals first, then the topic suggestion pass,
 * preserving stored suggestions throughout. Existing matching tags can still
 * apply; new labels stay suggestions until accepted.
 */
export function autoTagUntaggedSlides(
  repository: SlideRepository,
  now: Date = new Date(),
): AutoTagUntaggedResult {
  const targetSlides = repository.slides.filter((slide) => slide.tagIds.length === 0);
  const targetIds = targetSlides.map((slide) => slide.id);
  const targetSet = new Set(targetIds);
  if (targetIds.length === 0) {
    return {
      repository,
      untaggedCount: 0,
      taggedSlides: 0,
      suggestedSlides: 0,
      changedSlides: 0,
      createdTags: [],
      changed: false,
    };
  }

  // All targets are untagged, so the tagged similarity corpus is stable for
  // the whole batch: precompute TF-IDF vectors once instead of per target.
  const similarityCorpus = prepareAutoTagSimilarityCorpus(
    repository.tags,
    repository.slides,
  );
  let autoChanged = false;
  const slidesAfterAuto = repository.slides.map((slide) => {
    if (!targetSet.has(slide.id)) return slide;
    const version = currentVersion(slide);
    if (!version) return slide;
    const context = sourceContextOf(slide);
    const candidates = computeAutoTags(
      { title: version.title, body: version.body },
      {
        tags: repository.tags,
        slides: repository.slides,
        slideId: slide.id,
        similarityCorpus,
        ...(context?.section ? { section: context.section } : {}),
        ...(context?.index !== undefined ? { index: context.index } : {}),
      },
    );
    if (candidates.length === 0) return slide;
    const beforeSignature = tagStateSignature(slide);
    const next = applyTagCandidates(slide, candidates, {
      preserveExistingSuggestions: true,
    });
    if (tagStateSignature(next) === beforeSignature) return slide;
    autoChanged = true;
    return next;
  });

  const working: SlideRepository = autoChanged
    ? { ...repository, slides: slidesAfterAuto, updatedAt: now.toISOString() }
    : repository;
  const topicResult = applyTopicTagsToSlides(working, targetIds, now);
  const nextRepository = topicResult.changed ? topicResult.repository : working;

  const originalById = new Map(repository.slides.map((slide) => [slide.id, slide]));
  const nextById = new Map(nextRepository.slides.map((slide) => [slide.id, slide]));
  let taggedSlides = 0;
  let suggestedSlides = 0;
  let changedSlides = 0;
  for (const id of targetIds) {
    const original = originalById.get(id);
    const next = nextById.get(id);
    if (!original || !next) continue;
    const beforeSignature = tagStateSignature(original);
    const afterSignature = tagStateSignature(next);
    if (afterSignature === beforeSignature) continue;
    changedSlides += 1;
    if (next.tagIds.length > 0) taggedSlides += 1;
    if (
      JSON.stringify(tagSuggestionsOf(next)) !==
      JSON.stringify(tagSuggestionsOf(original))
    ) {
      suggestedSlides += 1;
    }
  }

  return {
    repository: changedSlides > 0 ? nextRepository : repository,
    untaggedCount: targetIds.length,
    taggedSlides,
    suggestedSlides,
    changedSlides,
    createdTags: topicResult.createdTags,
    changed: changedSlides > 0,
  };
}
