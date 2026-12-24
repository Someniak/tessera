import { useEffect, useRef, useState } from 'react';
import type { Slide, Tag } from '../lib/types.ts';
import { needsReview } from '../lib/grouping.ts';
import {
  tagAliasesOf,
  tagSignalLabel,
  type TagSuggestionGroup,
} from '../lib/tags.ts';
import { TrashIcon } from './icons.tsx';

interface TagManagerProps {
  tags: readonly Tag[];
  slides: readonly Slide[];
  suggestions: readonly TagSuggestionGroup[];
  onCreate: (title: string) => boolean;
  onRename: (tagId: string, title: string) => boolean;
  onSetAliases: (tagId: string, aliases: string) => boolean;
  onDelete: (tagId: string) => void;
  onAcceptSuggestion: (tagId: string, label: string) => void;
  onDismissSuggestion: (tagId: string) => void;
  onSuggestForUntagged: () => void;
}

interface TagRowProps {
  tag: Tag;
  slideCount: number;
  onRename: (tagId: string, title: string) => boolean;
  onSetAliases: (tagId: string, aliases: string) => boolean;
  onDelete: (tagId: string) => void;
}

function TagRow({ tag, slideCount, onRename, onSetAliases, onDelete }: TagRowProps) {
  const aliasText = tagAliasesOf(tag).join(', ');
  const [name, setName] = useState(tag.title);
  const [aliases, setAliases] = useState(aliasText);
  const [confirming, setConfirming] = useState(false);
  const skipNameCommit = useRef(false);
  const skipAliasCommit = useRef(false);

  useEffect(() => {
    setName(tag.title);
  }, [tag.title]);

  useEffect(() => {
    setAliases(aliasText);
  }, [aliasText]);

  const commitName = () => {
    if (skipNameCommit.current) {
      skipNameCommit.current = false;
      setName(tag.title);
      return;
    }
    const next = name.trim().replace(/\s+/g, ' ');
    if (next === '' || next === tag.title) {
      setName(tag.title);
      return;
    }
    if (!onRename(tag.id, next)) setName(tag.title);
  };

  const commitAliases = () => {
    if (skipAliasCommit.current) {
      skipAliasCommit.current = false;
      setAliases(aliasText);
      return;
    }
    if (aliases === aliasText) return;
    if (!onSetAliases(tag.id, aliases)) setAliases(aliasText);
  };

  const handleDelete = () => {
    if (slideCount > 0 && !confirming) {
      setConfirming(true);
      return;
    }
    onDelete(tag.id);
  };

  const countLabel = `${slideCount} slide${slideCount === 1 ? '' : 's'}`;

  return (
    <li className="tag-manager__row" data-tag-id={tag.id}>
      <div className="tag-manager__row-main">
        <input
          className="tag-manager__input tag-manager__input--name"
          type="text"
          aria-label={`Rename tag ${tag.title}`}
          title={`Rename ${tag.title}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              skipNameCommit.current = true;
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
        <input
          className="tag-manager__input tag-manager__input--aliases"
          type="text"
          aria-label={`Aliases for ${tag.title}`}
          title={`Aliases for ${tag.title}`}
          placeholder="Add aliases…"
          value={aliases}
          onChange={(event) => setAliases(event.target.value)}
          onBlur={commitAliases}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              skipAliasCommit.current = true;
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
        <span className="tag-manager__count" title={countLabel}>
          {countLabel}
        </span>
        <button
          type="button"
          className="tag-manager__delete"
          aria-label={`Delete tag ${tag.title}`}
          title={`Delete tag ${tag.title}`}
          onClick={handleDelete}
        >
          <TrashIcon size={14} />
        </button>
      </div>
      {confirming ? (
        <div className="tag-manager__confirm" role="alert">
          <span>
            Delete “{tag.title}” and remove it from {countLabel}?
          </span>
          <span className="tag-manager__confirm-actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm workspace-panel__danger"
              onClick={() => onDelete(tag.id)}
            >
              Delete
            </button>
          </span>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Vocabulary editor: create, rename, edit aliases and delete tags. Renames keep
 * the tag id stable so slide links and suggestions stay attached. Deleting a
 * tag that is in use asks for confirmation before purging every reference.
 * Pending suggestions are aggregated here so a proposed tag can be accepted
 * or dismissed across every matching slide at once, and slides in Needs review
 * can be auto-tagged on demand.
 */
export function TagManager({
  tags,
  slides,
  suggestions,
  onCreate,
  onRename,
  onSetAliases,
  onDelete,
  onAcceptSuggestion,
  onDismissSuggestion,
  onSuggestForUntagged,
}: TagManagerProps) {
  const [newTitle, setNewTitle] = useState('');
  const [tab, setTab] = useState<'tags' | 'suggestions'>('tags');
  const untaggedCount = slides.filter(needsReview).length;

  const slideCountFor = (tagId: string) =>
    slides.filter((slide) => slide.tagIds.includes(tagId)).length;

  return (
    <div className="tag-manager">
      <p className="tag-manager__lede">
        One vocabulary for grouping, filtering and suggestions. Rename tags
        without breaking slide links, add aliases for matching, or delete a tag
        everywhere.
      </p>

      <div className="tag-manager__tabs" role="tablist" aria-label="Tag manager">
        <button
          type="button"
          role="tab"
          className={`tag-manager__tab${tab === 'tags' ? ' is-active' : ''}`}
          aria-selected={tab === 'tags'}
          onClick={() => setTab('tags')}
        >
          Tags
          <span className="tag-manager__tab-count" aria-hidden>
            {tags.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          className={`tag-manager__tab${tab === 'suggestions' ? ' is-active' : ''}`}
          aria-selected={tab === 'suggestions'}
          onClick={() => setTab('suggestions')}
        >
          Suggestions
          <span className="tag-manager__tab-count" aria-hidden>
            {suggestions.length}
          </span>
        </button>
      </div>

      {tab === 'tags' ? (
        <>
          <form
            className="tag-manager__create"
            onSubmit={(event) => {
              event.preventDefault();
              const title = newTitle.trim();
              if (title === '') return;
              if (onCreate(title)) setNewTitle('');
            }}
          >
            <input
              className="tag-manager__input tag-manager__create-input"
              type="text"
              aria-label="New tag name"
              placeholder="New tag name…"
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
            />
            <button
              type="submit"
              className="btn btn--primary btn--sm"
              disabled={newTitle.trim() === ''}
            >
              Create tag
            </button>
          </form>

          {tags.length === 0 ? (
            <p className="tag-manager__empty">No tags yet. Create one above.</p>
          ) : (
            <div className="tag-manager__table">
              <div className="tag-manager__head" aria-hidden="true">
                <span>Name</span>
                <span>Aliases</span>
                <span className="tag-manager__head-count">Slides</span>
                <span />
              </div>
              <ul className="tag-manager__list">
                {tags.map((tag) => (
                  <TagRow
                    key={tag.id}
                    tag={tag}
                    slideCount={slideCountFor(tag.id)}
                    onRename={onRename}
                    onSetAliases={onSetAliases}
                    onDelete={onDelete}
                  />
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <section
          className="tag-manager__suggestions"
          aria-labelledby="tag-manager-suggestions-title"
        >
          <div className="tag-manager__section-head">
            <h3 className="tag-manager__section-title" id="tag-manager-suggestions-title">
              Pending suggestions
            </h3>
            <span className="tag-manager__section-count" aria-hidden>
              {suggestions.length}
            </span>
          </div>
          <div className="tag-manager__auto-row">
            <button
              type="button"
              className="btn btn--ghost btn--sm tag-manager__auto-tag"
              onClick={onSuggestForUntagged}
              disabled={untaggedCount === 0}
              title={
                untaggedCount === 0
                  ? 'Every slide already has a tag'
                  : `Find suggested tags for ${untaggedCount} slide${
                      untaggedCount === 1 ? ' needing review' : 's needing review'
                    }`
              }
            >
              Suggest tags for slides needing review
            </button>
            <span className="tag-manager__auto-count">
              {untaggedCount} in Needs review
            </span>
          </div>
          {suggestions.length === 0 ? (
            <p className="tag-manager__suggestions-empty">
              No suggested tags right now. Suggestions from imported slides and
              tag detection collect here for review.
            </p>
          ) : (
            <ul className="tag-manager__suggestion-list">
              {suggestions.map((group) => {
                const percent = Math.round(group.score * 100);
                const reason = tagSignalLabel(group.signal).replace(
                  'Auto-tagged from',
                  'Suggested from',
                );
                const countLabel = `${group.slideCount} slide${
                  group.slideCount === 1 ? '' : 's'
                }`;
                const tooltip = `${reason} (${percent}%) · ${countLabel}`;
                return (
                  <li
                    className="tag-manager__suggestion"
                    data-tag-id={group.tagId}
                    data-tag-signal={group.signal}
                    key={group.tagId}
                    title={tooltip}
                  >
                    <span className="tag-manager__suggestion-label">{group.label}</span>
                    <span className="tag-manager__count" title={tooltip}>
                      {countLabel}
                    </span>
                    <span className="tag-manager__suggestion-actions">
                      <button
                        type="button"
                        className="tag-manager__suggestion-action tag-manager__suggestion-action--accept"
                        aria-label={`Accept suggestion ${group.label}`}
                        title={`${tooltip}. ${
                          group.createsTag ? 'Create tag and apply' : 'Apply'
                        }`}
                        onClick={() => onAcceptSuggestion(group.tagId, group.label)}
                      >
                        {group.createsTag ? 'Create' : 'Accept'}
                      </button>
                      <button
                        type="button"
                        className="tag-manager__suggestion-action tag-manager__suggestion-action--dismiss"
                        aria-label={`Dismiss suggestion ${group.label}`}
                        title={`${tooltip}. Dismiss`}
                        onClick={() => onDismissSuggestion(group.tagId)}
                      >
                        Dismiss
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
