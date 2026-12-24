import { BRAND } from '../../brand.ts';
import type { LibraryCollection } from '../libraries.ts';
import {
  classifierSettingsEqual,
  normalizeClassificationOverrides,
  normalizeClassifierSettings,
} from '../classify.ts';
import {
  autoTagSettingsEqual,
  normalizeAutoTagSettings,
} from '../autotag.ts';
import { normalizeDuplicateExclusions } from '../duplicates.ts';
import { normalizeTagAliases, tagLinksOf, tagSuggestionsOf, dismissedTagIdsOf, normalizeTag, tagAliasesOf } from '../tags.ts';
import type {
  ClassificationOverrides,
  DuplicatePair,
  Slide,
  SlideRepository,
  SlideVersion,
  TagLink,
  TagSuggestion,
  TagSignal,
} from '../types.ts';
import { normalizeSpeakerNotes, normalizeVersionNote } from '../versionMeta.ts';
import { canonicalJson, cloneJson } from './canonical.ts';
import { activityValueOf, sameActivityValue } from './activity.ts';
import { mergeSyncedActivity } from '../trash.ts';
import {
  isSlideLive,
  liveEntries,
  type SlideCrdtState,
  type SyncState,
  type TagLinkValue,
  type VersionValue,
} from './state.ts';
import type { SyncOpInput, VersionInput } from './ops.ts';
import { projectCollection, projectStateSlide } from './project.ts';

export type DeckHashMap = ReadonlyMap<string, string>;

export interface SyncMergeHint {
  kind: 'merge';
  libraryId: string;
  targetId: string;
  sourceIds: string[];
}

export interface DiffCollectionOptions {
  /** Local deck id -> content hash, used to canonicalize source pointers. */
  deckHashes?: DeckHashMap | undefined;
  /** When false, remote libraries/tags/slides absent locally are kept. */
  allowDeletes?: boolean | undefined;
  hint?: SyncMergeHint | undefined;
}

type VersionLike = Partial<SlideVersion> & {
  updatedAt: string;
  title: string;
  body: string[];
};

export function canonicalVersion(
  version: VersionLike,
  deckHashes?: DeckHashMap,
): VersionInput {
  const source = version.source ? { ...version.source } : undefined;
  let sourceBlobHash = version.sourceBlobHash;
  if (source && deckHashes) {
    const hash = deckHashes.get(source.deckId);
    if (hash) sourceBlobHash = hash;
  }
  const canonicalSource =
    source === undefined
      ? undefined
      : sourceBlobHash
        ? { deckId: `blob-${sourceBlobHash}`, index: source.index }
        : { ...source };
  const out: VersionInput = {
    updatedAt: version.updatedAt,
    title: version.title,
    body: [...version.body],
  };
  if (version.preview !== undefined) out.preview = cloneJson(version.preview);
  if (canonicalSource !== undefined) out.source = canonicalSource;
  if (version.classification !== undefined) {
    out.classification = cloneJson(version.classification);
  }
  if (version.sourceContext !== undefined) {
    out.sourceContext = cloneJson(version.sourceContext);
  }
  if (version.contentHash !== undefined) out.contentHash = version.contentHash;
  if (sourceBlobHash !== undefined) out.sourceBlobHash = sourceBlobHash;
  const notes = normalizeSpeakerNotes(version.notes);
  if (notes) out.notes = notes;
  if (version.pinned === true) out.pinned = true;
  const note = normalizeVersionNote(version.note);
  if (note) out.note = note;
  return out;
}

/** Canonical content identity excluding display-only version annotations. */
export function canonicalVersionContent(
  version: VersionLike,
  deckHashes?: DeckHashMap,
): VersionInput {
  const { pinned: _pinned, note: _note, ...content } = canonicalVersion(
    version,
    deckHashes,
  );
  return content;
}

export function versionContentKey(
  version: VersionLike,
  deckHashes?: DeckHashMap,
): string {
  return canonicalJson(canonicalVersionContent(version, deckHashes));
}

function looseVersionKey(version: VersionLike): string {
  const { source, sourceBlobHash: _blob, ...rest } = canonicalVersionContent(version);
  return canonicalJson({
    ...rest,
    ...(source ? { sourceIndex: source.index } : {}),
  });
}

function sameLink(a: TagLink | undefined, b: TagLink | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.tagId !== b.tagId || a.source !== b.source) return false;
  if (a.source === 'manual') return true;
  return a.signal === b.signal && a.score === b.score;
}

function sameSuggestion(a: TagSuggestion | undefined, b: TagSuggestion | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.tagId === b.tagId &&
    a.signal === b.signal &&
    a.score === b.score &&
    (a.label ?? undefined) === (b.label ?? undefined)
  );
}

function linkMap(links: readonly TagLink[]): Map<string, TagLink> {
  return new Map(links.map((link) => [link.tagId, link]));
}

function suggestionMap(suggestions: readonly TagSuggestion[]): Map<string, TagSuggestion> {
  return new Map(suggestions.map((suggestion) => [suggestion.tagId, suggestion]));
}

function aliasesEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return canonicalJson(normalizeTagAliases(a ?? [])) === canonicalJson(normalizeTagAliases(b ?? []));
}

function importSlideInput(
  slide: Slide,
  version: VersionLike,
  deckHashes?: DeckHashMap,
): Extract<SyncOpInput, { kind: 'slides.import' }>['payload']['slides'][number] {
  const links = tagLinksOf(slide);
  const suggestions = tagSuggestionsOf(slide);
  const dismissed = dismissedTagIdsOf(slide);
  const overrides = normalizeClassificationOverrides(slide.classificationOverrides);
  const input: Extract<SyncOpInput, { kind: 'slides.import' }>['payload']['slides'][number] = {
    id: slide.id,
    visual: slide.visual,
    version: canonicalVersion(version, deckHashes),
    ...(slide.imageLabel !== undefined ? { imageLabel: slide.imageLabel } : {}),
    ...(overrides ? { classificationOverrides: overrides } : {}),
    ...(slide.tagIds.length > 0 ? { tagIds: [...slide.tagIds] } : {}),
    ...(links.length > 0 ? { tagLinks: links } : {}),
    ...(suggestions.length > 0 ? { tagSuggestions: suggestions } : {}),
    ...(dismissed.length > 0 ? { dismissedTagIds: dismissed } : {}),
  };
  return input;
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

/**
 * Computes the minimal set of sync ops that transforms folded state `state`
 * into the app collection `next`. Local-only fields (trash, changelog,
 * snapshots, current version pointer, split markers, active library, settings)
 * are ignored. The output is deterministic and uses observed-remove ids from
 * the CRDT state for removals.
 */
export function diffCollectionToOps(
  state: SyncState,
  next: LibraryCollection,
  options: DiffCollectionOptions = {},
): SyncOpInput[] {
  const deckHashes = options.deckHashes;
  const allowDeletes = options.allowDeletes !== false;
  const hint = options.hint;
  const projected = projectCollection(state, { activeId: next.activeId });
  const projectedById = new Map(projected.libraries.map((library) => [library.id, library]));
  const ops: SyncOpInput[] = [];
  let mergeHintEmitted = false;

  for (const library of next.libraries) {
    const stateLibrary = state.libraries[library.id];
    if (stateLibrary?.deleted) continue;
    const projectedLibrary = projectedById.get(library.id);
    const projectedTags = new Map(
      (projectedLibrary?.tags ?? []).map((tag) => [tag.id, tag]),
    );
    const projectedSlides = new Map(
      (projectedLibrary?.slides ?? []).map((slide) => [slide.id, slide]),
    );
    const localTags = new Map(library.tags.map((tag) => [tag.id, normalizeTag(tag)]));

    if (!projectedLibrary) {
      ops.push({
        kind: 'library.create',
        payload: { libraryId: library.id, name: library.name },
      });
    } else if (projectedLibrary.name !== library.name) {
      ops.push({
        kind: 'library.rename',
        payload: { libraryId: library.id, name: library.name },
      });
    }

    // Tags
    if (!projectedLibrary) {
      for (const tag of localTags.values()) {
        const aliases = tagAliasesOf(tag);
        ops.push({
          kind: 'tag.create',
          payload: {
            libraryId: library.id,
            tagId: tag.id,
            title: tag.title,
            ...(aliases.length > 0 ? { aliases } : {}),
          },
        });
      }
    } else {
      for (const tag of localTags.values()) {
        const existing = projectedTags.get(tag.id);
        if (!existing) {
          const aliases = tagAliasesOf(tag);
          ops.push({
            kind: 'tag.create',
            payload: {
              libraryId: library.id,
              tagId: tag.id,
              title: tag.title,
              ...(aliases.length > 0 ? { aliases } : {}),
            },
          });
          continue;
        }
        if (existing.title.trim() !== tag.title.trim()) {
          ops.push({
            kind: 'tag.rename',
            payload: { libraryId: library.id, tagId: tag.id, title: tag.title },
          });
        }
        if (!aliasesEqual(existing.aliases, tag.aliases)) {
          ops.push({
            kind: 'tag.aliases.set',
            payload: {
              libraryId: library.id,
              tagId: tag.id,
              aliases: tagAliasesOf(tag),
            },
          });
        }
      }
      if (allowDeletes) {
        for (const tagId of projectedTags.keys()) {
          if (!localTags.has(tagId)) {
            ops.push({
              kind: 'tag.delete',
              payload: { libraryId: library.id, tagId },
            });
          }
        }
      }
    }

    // Slides
    for (const slide of library.slides) {
      const stateSlide = stateLibrary?.slides[slide.id];
      const localCurrent =
        slide.currentVersionNumber !== undefined
          ? slide.versions.find((version) => version.version === slide.currentVersionNumber)
          : undefined;
      const localCurrentKey = localCurrent
        ? versionContentKey(localCurrent, deckHashes)
        : null;
      const localMovedOff: Record<string, NonNullable<SlideVersion['movedOffTo']>> = {};
      for (const version of slide.versions) {
        if (version.movedOffTo) {
          localMovedOff[versionContentKey(version, deckHashes)] = {
            ...version.movedOffTo,
          };
        }
      }
      const localMarkers = {
        splitFrom: slide.splitFrom ? { ...slide.splitFrom } : null,
        movedOffTo: localMovedOff,
      };
      const stateMarkers = stateSlide?.splitMarkers?.value ?? {
        splitFrom: null,
        movedOffTo: {},
      };
      let projectedSlide = projectedSlides.get(slide.id);
      if (stateSlide && !isSlideLive(stateSlide)) {
        // Local Undo/Trash restore explicitly revives a tombstoned slide; the
        // CRDT kept its old data, and the normal field diff below reconciles
        // any edits made locally before the delete (e.g. offline imports).
        ops.push({
          kind: 'slide.restore',
          payload: { libraryId: library.id, slideId: slide.id },
        });
        projectedSlide = stateLibrary
          ? projectStateSlide(stateLibrary, slide.id)
          : undefined;
      }
      if (!projectedSlide) {
        const versions = slide.versions;
        if (versions.length === 0) continue;
        ops.push({
          kind: 'slides.import',
          payload: {
            libraryId: library.id,
            slides: [importSlideInput(slide, versions[0]!, deckHashes)],
          },
        });
        for (const version of versions.slice(1)) {
          ops.push({
            kind: 'slide.version.append',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              version: canonicalVersion(version, deckHashes),
            },
          });
        }
        if (localCurrentKey !== null) {
          ops.push({
            kind: 'slide.currentVersion.set',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              versionKey: localCurrentKey,
            },
          });
        }
        if (
          localMarkers.splitFrom !== null ||
          Object.keys(localMarkers.movedOffTo).length > 0
        ) {
          ops.push({
            kind: 'slide.splitMarkers.set',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              splitFrom: localMarkers.splitFrom,
              movedOffTo: localMarkers.movedOffTo,
            },
          });
        }
        continue;
      }

      // Visual / image label / classification overrides
      if (projectedSlide.visual !== slide.visual) {
        ops.push({
          kind: 'slide.visual.set',
          payload: { libraryId: library.id, slideId: slide.id, visual: slide.visual },
        });
      }
      const projectedLabel = projectedSlide.imageLabel ?? null;
      const localLabel = slide.imageLabel ?? null;
      if (projectedLabel !== localLabel) {
        ops.push({
          kind: 'slide.imageLabel.set',
          payload: { libraryId: library.id, slideId: slide.id, imageLabel: localLabel },
        });
      }
      const stateCurrentKey = stateSlide?.currentVersionKey?.value ?? null;
      if (localCurrentKey !== stateCurrentKey) {
        ops.push({
          kind: 'slide.currentVersion.set',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            versionKey: localCurrentKey,
          },
        });
      }
      if (canonicalJson(localMarkers) !== canonicalJson(stateMarkers)) {
        ops.push({
          kind: 'slide.splitMarkers.set',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            splitFrom: localMarkers.splitFrom,
            movedOffTo: localMarkers.movedOffTo,
          },
        });
      }
      const projectedOverrides = normalizeClassificationOverrides(
        projectedSlide.classificationOverrides,
      );
      const localOverrides = normalizeClassificationOverrides(slide.classificationOverrides);
      if ((projectedOverrides?.role ?? undefined) !== (localOverrides?.role ?? undefined)) {
        ops.push({
          kind: 'slide.classification.override',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            role: localOverrides?.role ?? null,
          },
        });
      }
      if (
        (projectedOverrides?.contentType ?? undefined) !==
        (localOverrides?.contentType ?? undefined)
      ) {
        ops.push({
          kind: 'slide.classification.override',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            contentType: localOverrides?.contentType ?? null,
          },
        });
      }

      // Versions (semantic content match; local version numbers are derived)
      const localVersionKeys = slide.versions.map((version) =>
        versionContentKey(version, deckHashes),
      );
      const remainingStateVersions = new Map<string, { addId: string; version: VersionValue }[]>();
      if (stateSlide) {
        for (const entry of liveEntries(stateSlide.versions)) {
          const key = versionContentKey(entry.value, deckHashes);
          const list = remainingStateVersions.get(key) ?? [];
          list.push({ addId: entry.addId, version: entry.value });
          remainingStateVersions.set(key, list);
        }
      }
      const versionsToAppend: SlideVersion[] = [];
      for (let index = 0; index < slide.versions.length; index += 1) {
        const key = localVersionKeys[index]!;
        const available = remainingStateVersions.get(key);
        if (available && available.length > 0) {
          const matched = available.shift()!;
          if (available.length === 0) remainingStateVersions.delete(key);
          const local = slide.versions[index]!;
          const localPinned = local.pinned === true;
          const statePinned = matched.version.pinned === true;
          const localNote = normalizeVersionNote(local.note) ?? '';
          const stateNote = normalizeVersionNote(matched.version.note) ?? '';
          if (localPinned !== statePinned || localNote !== stateNote) {
            ops.push({
              kind: 'slide.version.annotate',
              payload: {
                libraryId: library.id,
                slideId: slide.id,
                versionKey: key,
                pinned: localPinned,
                note: localNote === '' ? null : localNote,
              },
            });
          }
        } else {
          versionsToAppend.push(slide.versions[index]!);
        }
      }
      const versionRemovals: string[] = [];
      for (const entries of remainingStateVersions.values()) {
        for (const entry of entries) versionRemovals.push(entry.addId);
      }
      if (versionRemovals.length > 0) {
        ops.push({
          kind: 'slide.version.remove',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            observedAddIds: versionRemovals,
          },
        });
      }
      for (const version of versionsToAppend) {
        ops.push({
          kind: 'slide.version.append',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            version: canonicalVersion(version, deckHashes),
          },
        });
      }

      const stateLinks = stateSlide ? liveEntries(stateSlide.tagLinks) : [];
      const observedLinksForTag = (tagId: string, source?: 'manual' | 'auto'): string[] =>
        stateLinks
          .filter(
            (entry) =>
              entry.value.tagId === tagId &&
              (source === undefined || entry.value.source === source),
          )
          .map((entry) => entry.addId);
      const stateDismissals = stateSlide ? liveEntries(stateSlide.dismissals) : [];
      const observedDismissalsForTag = (tagId: string): string[] =>
        stateDismissals
          .filter((entry) => entry.value.tagId === tagId)
          .map((entry) => entry.addId);
      const stateSuggestions = stateSlide ? liveEntries(stateSlide.suggestions) : [];
      const observedSuggestionsForTag = (tagId: string): string[] =>
        stateSuggestions
          .filter((entry) => entry.value.tagId === tagId)
          .map((entry) => entry.addId);

      // Tag links (manual precedence and observed-remove)
      const localLinkMap = linkMap(tagLinksOf(slide));
      const projectedLinkMap = linkMap(tagLinksOf(projectedSlide));
      const linkTagIds = new Set<string>([
        ...localLinkMap.keys(),
        ...projectedLinkMap.keys(),
      ]);
      for (const tagId of linkTagIds) {
        const localLink = localLinkMap.get(tagId);
        const projectedLink = projectedLinkMap.get(tagId);
        if (sameLink(localLink, projectedLink)) continue;
        if (!localLink) {
          const observed = observedLinksForTag(tagId);
          if (observed.length > 0) {
            ops.push({
              kind: 'slide.tag.remove',
              payload: {
                libraryId: library.id,
                slideId: slide.id,
                tagId,
                observedAddIds: observed,
              },
            });
          }
          continue;
        }
        if (localLink.source === 'manual' && projectedLink?.source === 'manual') continue;
        if (localLink.source === 'manual') {
          ops.push({
            kind: 'slide.tag.add',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              tagId,
              source: 'manual',
              observedDismissalAddIds: observedDismissalsForTag(tagId),
            },
          });
          continue;
        }
        // Auto link: replace any differing/multiple dots for this tag with the
        // desired authoritative auto provenance.
        const observed = observedLinksForTag(tagId);
        if (observed.length > 0) {
          ops.push({
            kind: 'slide.tag.remove',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              tagId,
              observedAddIds: observed,
            },
          });
        }
        ops.push({
          kind: 'slide.tag.add',
          payload: {
            libraryId: library.id,
            slideId: slide.id,
            tagId,
            source: 'auto',
            ...(localLink.signal !== undefined ? { signal: localLink.signal } : {}),
            ...(localLink.score !== undefined ? { score: localLink.score } : {}),
            observedDismissalAddIds: observedDismissalsForTag(tagId),
          },
        });
      }

      // Dismissals
      const localApplied = new Set(localLinkMap.keys());
      const localDismissed = new Set(
        dismissedTagIdsOf(slide).filter((tagId) => {
          const link = localLinkMap.get(tagId);
          return !(link && link.source === 'manual');
        }),
      );
      const projectedDismissed = new Set(projectedSlide.dismissedTagIds ?? []);
      const dismissalTagIds = new Set<string>([
        ...localDismissed,
        ...projectedDismissed,
      ]);
      for (const tagId of dismissalTagIds) {
        const localHas = localDismissed.has(tagId);
        const projectedHas = projectedDismissed.has(tagId);
        if (localHas === projectedHas) continue;
        if (localHas) {
          const observedSuggestionAddIds = observedSuggestionsForTag(tagId);
          const observedLinkAddIds = localApplied.has(tagId)
            ? []
            : observedLinksForTag(tagId, 'auto');
          ops.push({
            kind: 'slide.tag.dismiss',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              tagId,
              ...(observedLinkAddIds.length > 0 ? { observedLinkAddIds } : {}),
              ...(observedSuggestionAddIds.length > 0
                ? { observedSuggestionAddIds }
                : {}),
            },
          });
        } else {
          const observedDismissalAddIds = observedDismissalsForTag(tagId);
          ops.push({
            kind: 'slide.tag.undismiss',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              tagId,
              observedDismissalAddIds,
            },
          });
        }
      }

      // Suggestions
      const localSuggestionMap = suggestionMap(tagSuggestionsOf(slide));
      const projectedSuggestionMap = suggestionMap(tagSuggestionsOf(projectedSlide));
      const suggestionTagIds = new Set<string>([
        ...localSuggestionMap.keys(),
        ...projectedSuggestionMap.keys(),
      ]);
      for (const tagId of suggestionTagIds) {
        const localSuggestion = localSuggestionMap.get(tagId);
        const projectedSuggestion = projectedSuggestionMap.get(tagId);
        if (sameSuggestion(localSuggestion, projectedSuggestion)) continue;
        const entryList = stateSuggestions.filter((entry) => entry.value.tagId === tagId);
        if (!localSuggestion) {
          const observedAddIds = entryList.map((entry) => entry.addId);
          if (observedAddIds.length > 0) {
            ops.push({
              kind: 'slide.tag.suggestion.remove',
              payload: {
                libraryId: library.id,
                slideId: slide.id,
                tagId,
                observedAddIds,
              },
            });
          }
          continue;
        }
        const matching = entryList.find((entry) =>
          sameSuggestion(
            {
              tagId: entry.value.tagId,
              signal: entry.value.signal,
              score: entry.value.score,
              ...(entry.value.label !== undefined ? { label: entry.value.label } : {}),
            },
            localSuggestion,
          ),
        );
        const toRemove = entryList
          .filter((entry) => !matching || entry.addId !== matching.addId)
          .map((entry) => entry.addId);
        if (toRemove.length > 0) {
          ops.push({
            kind: 'slide.tag.suggestion.remove',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              tagId,
              observedAddIds: toRemove,
            },
          });
        }
        if (!matching) {
          ops.push({
            kind: 'slide.tag.suggestion.add',
            payload: {
              libraryId: library.id,
              slideId: slide.id,
              tagId,
              signal: localSuggestion.signal as TagSignal,
              score: localSuggestion.score,
              ...(localSuggestion.label !== undefined
                ? { label: localSuggestion.label }
                : {}),
            },
          });
        }
      }
    }

    // Duplicate exclusions
    const localExclusions = normalizeDuplicateExclusions(library.duplicateExclusions);
    const projectedExclusions = normalizeDuplicateExclusions(
      projectedLibrary?.duplicateExclusions,
    );
    const localPairKeys = new Set(localExclusions.map((pair) => pairKey(pair.a, pair.b)));
    const projectedPairKeys = new Set(
      projectedExclusions.map((pair) => pairKey(pair.a, pair.b)),
    );
    for (const pair of localExclusions) {
      if (!projectedPairKeys.has(pairKey(pair.a, pair.b))) {
        ops.push({
          kind: 'duplicate.exclude.add',
          payload: { libraryId: library.id, a: pair.a, b: pair.b },
        });
      }
    }
    if (allowDeletes) {
      for (const pair of projectedExclusions) {
        if (localPairKeys.has(pairKey(pair.a, pair.b))) continue;
        const observedAddIds = stateLibrary
          ? liveEntries(stateLibrary.exclusions)
              .filter(
                (entry) =>
                  pairKey(entry.value.a, entry.value.b) === pairKey(pair.a, pair.b),
              )
              .map((entry) => entry.addId)
          : [];
        ops.push({
          kind: 'duplicate.exclude.remove',
          payload: {
            libraryId: library.id,
            a: pair.a,
            b: pair.b,
            observedAddIds,
          },
        });
      }
    }

    // Trash payloads and changelog cursor (shared state).
    const localTrash = library.trash ?? [];
    const projectedTrash = projectedLibrary?.trash ?? [];
    const localTrashById = new Map(localTrash.map((entry) => [entry.id, entry]));
    for (const entry of localTrash) {
      const stateRegister = stateLibrary?.trash?.[entry.id];
      if (
        !stateRegister ||
        stateRegister.value === null ||
        canonicalJson(stateRegister.value) !== canonicalJson(entry)
      ) {
        ops.push({
          kind: 'trash.upsert',
          payload: { libraryId: library.id, entry },
        });
      }
    }
    if (allowDeletes) {
      for (const entry of projectedTrash) {
        if (localTrashById.has(entry.id)) continue;
        ops.push({
          kind: 'trash.remove',
          payload: { libraryId: library.id, entryId: entry.id },
        });
      }
    }
    const localCursor = library.historyCursor ?? null;
    const stateCursor = stateLibrary?.historyCursor?.value ?? null;
    if (localCursor !== stateCursor) {
      ops.push({
        kind: 'library.historyCursor.set',
        payload: { libraryId: library.id, cursor: localCursor },
      });
    }

    // Activity/changelog metadata (shared; local history snapshots stay local).
    const localActivity = library.activity ?? [];
    const projectedActivity = projectedLibrary?.activity ?? [];
    const localActivityById = new Map(localActivity.map((entry) => [entry.id, entry]));
    for (const entry of localActivity) {
      const stateRegister = stateLibrary?.activity?.[entry.id];
      if (
        !stateRegister ||
        stateRegister.value === null ||
        !sameActivityValue(stateRegister.value, entry)
      ) {
        ops.push({
          kind: 'activity.append',
          payload: { libraryId: library.id, entry: activityValueOf(entry) },
        });
      }
    }
    if (allowDeletes) {
      for (const entry of projectedActivity) {
        if (localActivityById.has(entry.id)) continue;
        ops.push({
          kind: 'activity.remove',
          payload: { libraryId: library.id, entryId: entry.id },
        });
      }
    }

    // Merge hint: tombstone merged-away source slides atomically.
    if (
      hint &&
      hint.libraryId === library.id &&
      !mergeHintEmitted
    ) {
      ops.push({
        kind: 'slides.merge',
        payload: {
          libraryId: library.id,
          targetId: hint.targetId,
          sourceIds: [...hint.sourceIds],
        },
      });
      mergeHintEmitted = true;
    }

    if (allowDeletes) {
      for (const slide of projectedLibrary?.slides ?? []) {
        if (library.slides.some((entry) => entry.id === slide.id)) continue;
        if (
          hint &&
          hint.libraryId === library.id &&
          hint.sourceIds.includes(slide.id)
        ) {
          continue;
        }
        const stateSlide = stateLibrary?.slides[slide.id];
        if (stateSlide && !isSlideLive(stateSlide)) continue;
        ops.push({
          kind: 'slide.delete',
          payload: { libraryId: library.id, slideId: slide.id },
        });
      }
    }
  }

  if (allowDeletes) {
    for (const projectedLibrary of projected.libraries) {
      if (next.libraries.some((library) => library.id === projectedLibrary.id)) continue;
      if (state.libraries[projectedLibrary.id]?.deleted) continue;
      ops.push({
        kind: 'library.delete',
        payload: { libraryId: projectedLibrary.id },
      });
    }
  }

  if (next.classifierSettings !== undefined) {
    const local = normalizeClassifierSettings(next.classifierSettings);
    const existing = state.settings?.classifier?.value;
    if (
      !existing ||
      !classifierSettingsEqual(normalizeClassifierSettings(existing), local)
    ) {
      ops.push({ kind: 'settings.classifier.set', payload: { settings: local } });
    }
  }
  if (next.autoTagSettings !== undefined) {
    const local = normalizeAutoTagSettings(next.autoTagSettings);
    const existing = state.settings?.autoTag?.value;
    if (!existing || !autoTagSettingsEqual(normalizeAutoTagSettings(existing), local)) {
      ops.push({ kind: 'settings.autoTag.set', payload: { settings: local } });
    }
  }

  return ops;
}

/* --------------------------------------------------------------------------
 * Projection -> app collection merging (preserve local-only state)
 * ------------------------------------------------------------------------ */

export function isPristineEmptyCollection(collection: LibraryCollection): boolean {
  if (collection.libraries.length !== 1) return false;
  const library = collection.libraries[0]!;
  if (library.name !== BRAND.libraryName) return false;
  if (library.slides.length > 0) return false;
  if ((library.trash?.length ?? 0) > 0) return false;
  if ((library.activity?.length ?? 0) > 0) return false;
  if (library.historyBase !== undefined) return false;
  if (library.snapshots.length > 0) return false;
  return library.tags.length === 0;
}

function findMatchingLocalVersion(
  expected: VersionLike,
  localVersions: readonly SlideVersion[],
): SlideVersion | undefined {
  const key = looseVersionKey(expected);
  return localVersions.find((version) => looseVersionKey(version) === key);
}

function mergeSlideLocalOnly(
  remote: Slide,
  local: Slide | undefined,
  stateSlide?: SlideCrdtState,
): Slide {
  if (!local) return remote;
  const hasSyncedSplit = stateSlide?.splitMarkers !== undefined && stateSlide.splitMarkers !== null;
  const hasSyncedCurrent =
    stateSlide?.currentVersionKey !== undefined && stateSlide.currentVersionKey !== null;
  const mergedVersions = remote.versions.map((version) => {
    if (hasSyncedSplit) return version;
    const match = findMatchingLocalVersion(version, local.versions);
    if (!match || match.movedOffTo === undefined) return version;
    return { ...version, movedOffTo: { ...match.movedOffTo } };
  });
  const {
    currentVersionNumber: remoteCurrent,
    splitFrom: remoteSplitFrom,
    ...remoteRest
  } = remote;
  let currentVersionNumber: number | undefined;
  if (hasSyncedCurrent) {
    currentVersionNumber = remoteCurrent;
  } else if (local.currentVersionNumber !== undefined) {
    const localCurrent = local.versions.find(
      (version) => version.version === local.currentVersionNumber,
    );
    if (localCurrent) {
      const match = remote.versions.find(
        (version) =>
          looseVersionKey(version) === looseVersionKey(localCurrent),
      );
      if (match) currentVersionNumber = match.version;
    }
  } else {
    currentVersionNumber = remoteCurrent;
  }
  const splitFrom = hasSyncedSplit
    ? remoteSplitFrom
    : (local.splitFrom ?? remoteSplitFrom);
  return {
    ...remoteRest,
    versions: mergedVersions,
    ...(splitFrom !== undefined ? { splitFrom: { ...splitFrom } } : {}),
    ...(currentVersionNumber !== undefined ? { currentVersionNumber } : {}),
  };
}

function mergeLibraryLocalOnly(
  remote: SlideRepository,
  local: SlideRepository | undefined,
  stateLibrary?: SyncState['libraries'][string],
): SlideRepository {
  if (!local) return remote;
  const localSlides = new Map(local.slides.map((slide) => [slide.id, slide]));
  const slides = remote.slides.map((slide) =>
    mergeSlideLocalOnly(slide, localSlides.get(slide.id), stateLibrary?.slides[slide.id]),
  );
  const syncedTrashIds = new Set(Object.keys(stateLibrary?.trash ?? {}));
  const remoteTrash = remote.trash ?? [];
  const remoteTrashIds = new Set(remoteTrash.map((entry) => entry.id));
  const localPendingTrash = (local.trash ?? []).filter(
    (entry) => !syncedTrashIds.has(entry.id) && !remoteTrashIds.has(entry.id),
  );
  const trash = [...remoteTrash, ...localPendingTrash];
  const hasSyncedCursor =
    stateLibrary?.historyCursor !== undefined && stateLibrary.historyCursor !== null;
  const {
    historyCursor: remoteHistoryCursor,
    trash: _remoteTrash,
    ...remoteRest
  } = remote;
  const historyCursor = hasSyncedCursor
    ? remoteHistoryCursor
    : (local.historyCursor ?? remoteHistoryCursor);
  const base: SlideRepository = {
    ...remoteRest,
    slides,
    ...(trash.length > 0 ? { trash } : {}),
    ...(local.historyBase !== undefined ? { historyBase: local.historyBase } : {}),
    ...(historyCursor !== undefined ? { historyCursor } : {}),
    ...(local.snapshots.length > 0 ? { snapshots: local.snapshots } : {}),
  };
  const syncedActivityIds = new Set(Object.keys(stateLibrary?.activity ?? {}));
  return mergeSyncedActivity(
    local,
    base,
    remote.activity ?? [],
    syncedActivityIds,
  );
}

/**
 * Applies folded remote state to the live UI while preserving local-only
 * history snapshots, active library choice and transient UI state. Synced
 * content, settings, Trash, Changelog metadata, cursor, current-version and
 * split markers use the folded state; libraries removed by a sync tombstone
 * are dropped while local libraries not yet in CRDT state stay until emitted.
 */
export function mergeProjectedIntoLocal(
  remote: LibraryCollection,
  local: LibraryCollection,
  state?: SyncState,
): LibraryCollection {
  const localById = new Map(local.libraries.map((library) => [library.id, library]));
  const remoteIds = new Set(remote.libraries.map((library) => library.id));
  const libraries = remote.libraries.map((library) =>
    mergeLibraryLocalOnly(library, localById.get(library.id), state?.libraries[library.id]),
  );
  for (const library of local.libraries) {
    if (remoteIds.has(library.id)) continue;
    const stateLibrary = state?.libraries[library.id];
    if (stateLibrary === undefined) {
      // Local-only pending library not yet emitted: keep it for the next diff.
      libraries.push(library);
      continue;
    }
    if (stateLibrary.deleted || stateLibrary.exists?.value === false) continue;
    if (!libraries.some((entry) => entry.id === library.id)) libraries.push(library);
  }
  const ids = new Set(libraries.map((library) => library.id));
  const activeId = ids.has(local.activeId)
    ? local.activeId
    : ids.has(remote.activeId)
      ? remote.activeId
      : libraries[0]?.id ?? '';
  const hasSyncedClassifier = state?.settings?.classifier !== undefined && state.settings.classifier !== null;
  const hasSyncedAutoTag = state?.settings?.autoTag !== undefined && state.settings.autoTag !== null;
  const classifierSettings = hasSyncedClassifier
    ? remote.classifierSettings
    : (local.classifierSettings ?? remote.classifierSettings);
  const autoTagSettings = hasSyncedAutoTag
    ? remote.autoTagSettings
    : (local.autoTagSettings ?? remote.autoTagSettings);
  return {
    libraries,
    activeId,
    ...(classifierSettings !== undefined ? { classifierSettings } : {}),
    ...(autoTagSettings !== undefined ? { autoTagSettings } : {}),
  };
}

export interface SourceBlobRef {
  hash: string;
  name: string;
}

/** Collects deck blob hashes referenced by synced slide versions. */
export function collectSourceBlobRefs(
  collection: LibraryCollection,
): SourceBlobRef[] {
  const refs = new Map<string, string>();
  for (const library of collection.libraries) {
    for (const slide of library.slides) {
      for (const version of slide.versions) {
        if (!version.sourceBlobHash) continue;
        const name =
          version.sourceContext?.deckName ??
          `${version.sourceBlobHash.slice(0, 8)}.pptx`;
        if (!refs.has(version.sourceBlobHash)) refs.set(version.sourceBlobHash, name);
      }
    }
  }
  return [...refs.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([hash, name]) => ({ hash, name }));
}

export interface SyncDeckInfo {
  id: string;
  name: string;
}

/** Deck id used in synced version source pointers. */
export function blobDeckId(hash: string): string {
  return `blob-${hash}`;
}

/** Version payload helper used by tests and callers. */
export function versionForSync(
  version: SlideVersion,
  deckHashes?: DeckHashMap,
): VersionInput {
  return canonicalVersion(version, deckHashes);
}

export type { ClassificationOverrides, DuplicatePair, TagLinkValue };

/**
 * Adopts a remote projection into a fresh/pristine local profile: remote
 * libraries replace the untouched default library while local classifier
 * settings and a still-valid active library choice are preserved.
 */
export function adoptProjectionIntoLocal(
  remote: LibraryCollection,
  local: LibraryCollection,
): LibraryCollection {
  const localById = new Map(local.libraries.map((library) => [library.id, library]));
  const libraries = remote.libraries.map((library) =>
    mergeLibraryLocalOnly(library, localById.get(library.id)),
  );
  const ids = new Set(libraries.map((library) => library.id));
  const activeId = ids.has(local.activeId)
    ? local.activeId
    : ids.has(remote.activeId)
      ? remote.activeId
      : libraries[0]?.id ?? '';
  const classifierSettings = local.classifierSettings ?? remote.classifierSettings;
  const autoTagSettings = local.autoTagSettings ?? remote.autoTagSettings;
  return {
    libraries,
    activeId,
    ...(classifierSettings !== undefined ? { classifierSettings } : {}),
    ...(autoTagSettings !== undefined ? { autoTagSettings } : {}),
  };
}
