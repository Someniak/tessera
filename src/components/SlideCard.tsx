import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Slide, Tag } from '../lib/types.ts';
import type { TextRange } from '../lib/text.ts';
import { currentVersion } from '../lib/selection.ts';
import { formatUpdatedAt } from '../lib/format.ts';
import { collectSlideTagSuggestions, tagLinkOf, tagSignalLabel } from '../lib/tags.ts';
import {
  CONTENT_TYPE_LABELS,
  ROLE_LABELS,
  classificationSignalSummary,
  classificationSourceLabel,
  isBoilerplateRole,
  resolvedContentTypeInfo,
  resolvedRoleInfo,
  type ClassificationOverrideUpdate,
  type ClassifierSettings,
  type ResolvedClassification,
} from '../lib/classify.ts';
import {
  slideProvenance,
  sourceContextLabel,
  sourceContextOf,
  sourceContextTooltip,
} from '../lib/source.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { SlideHoverPreview } from './SlidePreviewOverlay.tsx';
import { TagPicker } from './TagPicker.tsx';
import { SlideDetailsEditor } from './SlideDetailsEditor.tsx';
import { CheckIcon, CloseIcon, TrashIcon, VersionsIcon } from './icons.tsx';

export interface CardMatch {
  titleRanges: readonly TextRange[];
  snippet: string;
  snippetRanges: readonly TextRange[];
}

const CARD_SUGGESTION_LIMIT = 3;

interface SlideCardProps {
  slide: Slide;
  /** Full tag vocabulary for this library, so chips and the picker show names. */
  vocabulary: readonly Tag[];
  selected: boolean;
  onToggle: (id: string) => void;
  onAddTag: (slideId: string, tagId: string) => void;
  onRemoveTag: (slideId: string, tagId: string) => void;
  onCreateAndAddTag: (slideId: string, title: string) => void;
  onAcceptSuggestions: (
    slideIds: readonly string[],
    tagId: string,
    label: string | undefined,
  ) => void;
  onDismissSuggestions: (slideIds: readonly string[], tagId: string) => void;
  onFilterTag?: ((tagId: string) => void) | undefined;
  onPreview: (slideId: string) => void;
  onCompareVersions: (slideId: string) => void;
  onDeleteSlide: (slideId: string) => void;
  classifierSettings: ClassifierSettings;
  onSetClassification: (
    slideId: string,
    update: ClassificationOverrideUpdate,
  ) => void;
  /** Search highlights and snippet when a ranked query is active. */
  match?: CardMatch | undefined;
}

function classificationTooltip(
  role: ResolvedClassification<string>,
  contentType: ResolvedClassification<string>,
): string {
  const line = (
    label: string,
    info: ResolvedClassification<string>,
    names: Readonly<Record<string, string>>,
  ): string => {
    const value = names[info.value] ?? info.value;
    const signals = classificationSignalSummary(info.signals);
    const suffix = signals === '' ? '' : ` — ${signals}`;
    return `${label}: ${value} · ${classificationSourceLabel(info)}${suffix}`;
  };
  return [
    line('Role', role, ROLE_LABELS),
    line('Content', contentType, CONTENT_TYPE_LABELS),
  ].join('\n');
}

function highlight(text: string, ranges: readonly TextRange[]): ReactNode {
  if (ranges.length === 0) return text;

  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    const start = Math.max(cursor, Math.min(range.start, text.length));
    const end = Math.max(start, Math.min(range.end, text.length));
    if (start > cursor) parts.push(text.slice(cursor, start));
    if (end > start) {
      parts.push(
        <mark className="mark" key={`${index}-${start}`}>
          {text.slice(start, end)}
        </mark>,
      );
    }
    cursor = end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function SlideCardView({
  slide,
  vocabulary,
  selected,
  onToggle,
  onAddTag,
  onRemoveTag,
  onCreateAndAddTag,
  onAcceptSuggestions,
  onDismissSuggestions,
  onFilterTag,
  onPreview,
  onCompareVersions,
  onDeleteSlide,
  onSetClassification,
  match,
}: SlideCardProps) {
  const version = currentVersion(slide);
  const showSnippet =
    match !== undefined && match.snippet !== '' && match.snippet !== version.title;
  const slideTagIds = new Set(slide.tagIds);
  const appliedTags = vocabulary.filter((tag) => slideTagIds.has(tag.id));
  const tagTitles = appliedTags.map((tag) => tag.title);
  const roleInfo = resolvedRoleInfo(slide);
  const contentTypeInfo = resolvedContentTypeInfo(slide);
  const roleLabel = ROLE_LABELS[roleInfo.value];
  const contentTypeLabel = CONTENT_TYPE_LABELS[contentTypeInfo.value];
  const context = sourceContextOf(slide);
  const contextLabel = context ? sourceContextLabel(context) : '';
  const contextTooltip = context ? sourceContextTooltip(context) : '';
  const suggestions = useMemo(
    () => collectSlideTagSuggestions(vocabulary, [slide]),
    [vocabulary, slide],
  );
  const visibleSuggestions = suggestions.slice(0, CARD_SUGGESTION_LIMIT);
  const hiddenSuggestionCount = suggestions.length - visibleSuggestions.length;
  const [hoverAnchor, setHoverAnchor] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!hoverAnchor) return;
    const dismiss = () => setHoverAnchor(null);
    window.addEventListener('scroll', dismiss, { passive: true });
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss);
      window.removeEventListener('resize', dismiss);
    };
  }, [hoverAnchor]);
  const provenance = slideProvenance(slide);
  const showProvenance = provenance.versions > 1 || provenance.decks > 1;
  const provenanceText = `${provenance.versions} version${provenance.versions === 1 ? '' : 's'} · ${provenance.decks} deck${provenance.decks === 1 ? '' : 's'}`;
  const provenanceTooltip =
    provenance.deckVersions.length > 0
      ? `${provenanceText} — ${provenance.deckVersions
          .map((deck) => `${deck.name} (${deck.versions})`)
          .join(', ')}`
      : provenanceText;

  return (
    <article
      className="card"
      data-slide-id={slide.id}
      data-slide-number={slide.number}
      data-selected={selected ? 'true' : 'false'}
      data-role={roleInfo.value}
      data-role-source={roleInfo.source}
      data-content-type={contentTypeInfo.value}
      data-content-type-source={contentTypeInfo.source}
      data-boilerplate={isBoilerplateRole(roleInfo.value) ? 'true' : 'false'}
    >
      <button
        type="button"
        className="card__select"
        aria-pressed={selected}
        onClick={() => onToggle(slide.id)}
      >
        <span
          className="card__frame"
          onMouseEnter={(event) =>
            setHoverAnchor(event.currentTarget.getBoundingClientRect())
          }
          onMouseLeave={() => setHoverAnchor(null)}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setHoverAnchor(null);
            onPreview(slide.id);
          }}
        >
          <span className="card__thumb">
            <SlideThumb slide={slide} />
          </span>
        </span>
        <span className="card__meta">
          <span className="card__name">
            {highlight(version.title, match?.titleRanges ?? [])}
          </span>
          {showSnippet ? (
            <span className="card__snippet">
              {highlight(match.snippet, match.snippetRanges)}
            </span>
          ) : null}
          <span className="card__time">
            <span className="card__version">v{version.version}</span>
            <span className="card__time-dot" aria-hidden />
            {formatUpdatedAt(version.updatedAt)}
          </span>
          {showProvenance ? (
            <span
              className="card__provenance"
              title={provenanceTooltip}
              aria-label={`Provenance: ${provenanceText}`}
            >
              {provenanceText}
            </span>
          ) : (
            <span className="card__provenance-spacer" aria-hidden />
          )}
          <span className="card__meta-line">
            {context ? (
              <span className="card__context" title={contextTooltip}>
                {contextLabel}
              </span>
            ) : null}
            {context ? (
              <span className="card__meta-sep" aria-hidden>
                ·
              </span>
            ) : null}
            <span
              className="card__classification"
              title={classificationTooltip(roleInfo, contentTypeInfo)}
            >
              {roleLabel} · {contentTypeLabel}
            </span>
          </span>
        </span>
        <span className="sr-only">
          {selected ? 'Selected. ' : ''}
          Toggle slide {version.title}
          {tagTitles.length > 0
            ? `, tagged ${tagTitles.join(', ')}`
            : ', needs review'}
          {`, version ${version.version}`}
        </span>
      </button>

      <button
        type="button"
        className="card__check"
        aria-pressed={selected}
        aria-label={selected ? `Deselect ${version.title}` : `Select ${version.title}`}
        data-tooltip={selected ? 'Deselect slide' : 'Select slide'}
        data-tooltip-pos="bottom"
        onClick={(event) => {
          event.stopPropagation();
          onToggle(slide.id);
        }}
      >
        {selected ? <CheckIcon size={13} strokeWidth={3} /> : null}
      </button>

      <div className="card__tags">
        {appliedTags.map((tag) => {
          const link = tagLinkOf(slide, tag.id);
          const isAuto = link?.source === 'auto';
          const provenance = isAuto
            ? tagSignalLabel(link?.signal)
            : 'Tagged manually';
          return (
            <span
              className={isAuto ? 'card__tag card__tag--auto' : 'card__tag'}
              data-tag-source={isAuto ? 'auto' : 'manual'}
              data-tag-signal={isAuto ? (link?.signal ?? 'similarity') : undefined}
              title={provenance}
              key={tag.id}
            >
              {onFilterTag ? (
                <button
                  type="button"
                  className="card__tag-label card__tag-filter"
                  aria-label={`Filter by tag ${tag.title}`}
                  title={`Filter library by ${tag.title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onFilterTag(tag.id);
                  }}
                >
                  {tag.title}
                </button>
              ) : (
                <span className="card__tag-label">{tag.title}</span>
              )}
              <button
                type="button"
                className="card__tag-remove"
                aria-label={`Remove tag ${tag.title}`}
                title={`Remove ${tag.title} — ${provenance.toLowerCase()}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onRemoveTag(slide.id, tag.id);
                }}
              >
                <CloseIcon size={10} strokeWidth={2.2} />
              </button>
            </span>
          );
        })}
        <div className="card__actions">
          <TagPicker
            tags={vocabulary}
            targets={[slide]}
            triggerLabel="Tag"
            triggerAriaLabel={`Edit tags for ${version.title}`}
            triggerClassName="card__tag-add"
            triggerTooltip="Edit tags"
            onAddTag={(tagId) => onAddTag(slide.id, tagId)}
            onRemoveTag={(tagId) => onRemoveTag(slide.id, tagId)}
            onCreateTag={(title) => onCreateAndAddTag(slide.id, title)}
            onAcceptSuggestion={onAcceptSuggestions}
            onDismissSuggestion={onDismissSuggestions}
          />
          {provenance.versions > 1 ? (
            <button
              type="button"
              className="card__tag-add card__compare-trigger"
              aria-label={`Compare versions of ${version.title}`}
              data-tooltip="Compare versions"
              onClick={(event) => {
                event.stopPropagation();
                onCompareVersions(slide.id);
              }}
            >
              <VersionsIcon size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className="card__tag-add card__delete-trigger"
            aria-label={`Delete ${version.title}`}
            data-tooltip="Move to trash"
            onClick={(event) => {
              event.stopPropagation();
              onDeleteSlide(slide.id);
            }}
          >
            <TrashIcon size={14} />
          </button>
          <SlideDetailsEditor
            slide={slide}
            title={version.title}
            onSetClassification={onSetClassification}
          />
        </div>
      </div>
      {visibleSuggestions.length > 0 || hiddenSuggestionCount > 0 ? (
        <div className="card__suggestions" role="group" aria-label="Suggested tags">
          <span className="card__suggestions-label">Suggestions</span>
          {visibleSuggestions.map((group) => {
            const percent = Math.round(group.score * 100);
            const reason = tagSignalLabel(group.signal).replace(
              'Auto-tagged from',
              'Suggested from',
            );
            const action = group.createsTag ? 'Create tag and apply' : 'Apply';
            const tooltip = `${reason} (${percent}%) · ${action}`;
            return (
              <span
                className="suggestion"
                data-tag-id={group.tagId}
                data-tag-signal={group.signal}
                title={tooltip}
                key={group.tagId}
              >
                <button
                  type="button"
                  className="suggestion__accept"
                  aria-label={`Accept suggestion ${group.label}`}
                  title={tooltip}
                  onClick={(event) => {
                    event.stopPropagation();
                    onAcceptSuggestions(
                      group.slideIds,
                      group.tagId,
                      group.createsTag ? group.label : undefined,
                    );
                  }}
                >
                  <CheckIcon size={10} strokeWidth={2.4} />
                  <span className="suggestion__label">{group.label}</span>
                  <span className="suggestion__reason">{reason}</span>
                </button>
                <button
                  type="button"
                  className="suggestion__button suggestion__button--dismiss"
                  aria-label={`Dismiss suggestion ${group.label}`}
                  title={`${tooltip}. Dismiss`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDismissSuggestions(group.slideIds, group.tagId);
                  }}
                >
                  <CloseIcon size={10} strokeWidth={2.2} />
                </button>
              </span>
            );
          })}
          {hiddenSuggestionCount > 0 ? (
            <span className="card__suggestions-more">
              +{hiddenSuggestionCount} more in Tags
            </span>
          ) : null}
        </div>
      ) : null}
      {hoverAnchor ? <SlideHoverPreview slide={slide} anchor={hoverAnchor} /> : null}
    </article>
  );
}

function sameRanges(a: readonly TextRange[], b: readonly TextRange[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (!left || !right) return false;
    if (left.start !== right.start || left.end !== right.end) return false;
  }
  return true;
}

function sameMatch(a: CardMatch | undefined, b: CardMatch | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.snippet === b.snippet &&
    sameRanges(a.titleRanges, b.titleRanges) &&
    sameRanges(a.snippetRanges, b.snippetRanges)
  );
}

function sameCardProps(previous: SlideCardProps, next: SlideCardProps): boolean {
  return (
    previous.slide === next.slide &&
    previous.vocabulary === next.vocabulary &&
    previous.selected === next.selected &&
    previous.onToggle === next.onToggle &&
    previous.onAddTag === next.onAddTag &&
    previous.onRemoveTag === next.onRemoveTag &&
    previous.onCreateAndAddTag === next.onCreateAndAddTag &&
    previous.onAcceptSuggestions === next.onAcceptSuggestions &&
    previous.onDismissSuggestions === next.onDismissSuggestions &&
    previous.onFilterTag === next.onFilterTag &&
    previous.onPreview === next.onPreview &&
    previous.onCompareVersions === next.onCompareVersions &&
    previous.onDeleteSlide === next.onDeleteSlide &&
    previous.classifierSettings === next.classifierSettings &&
    previous.onSetClassification === next.onSetClassification &&
    sameMatch(previous.match, next.match)
  );
}

export const SlideCard = memo(SlideCardView, sameCardProps);
