import { useEffect, useState } from 'react';
import type { Topic } from '../lib/topics.ts';
import { HashIcon } from './icons.tsx';
import { SidePanelHeader } from './SidePanelHeader.tsx';
import { TagManager, type TagManagerProps } from './TagManager.tsx';

export type TaxonomyTab = 'topics' | 'tags' | 'suggestions';

interface TagsTopicsPanelProps {
  tab: TaxonomyTab;
  onTabChange: (tab: TaxonomyTab) => void;
  /** Ranked topics from `extractTopics`, computed from current slide text. */
  topics: readonly Topic[];
  activeTopicIds: readonly string[];
  onToggleTopic: (topicId: string) => void;
  onClearTopics: () => void;
  /** Ids of slides currently visible after all active filters. */
  visibleIds: readonly string[];
  selected: ReadonlySet<string>;
  onSelectVisible: (ids: readonly string[]) => void;
  onDeselectVisible: (ids: readonly string[]) => void;
  tagManager: Omit<TagManagerProps, 'tab'>;
  onClose?: (() => void) | undefined;
}

const TAB_LABELS: Record<TaxonomyTab, string> = {
  topics: 'Topics',
  tags: 'Tags',
  suggestions: 'Suggestions',
};

function tabCount(tab: TaxonomyTab, props: TagsTopicsPanelProps): number {
  if (tab === 'topics') return props.topics.length;
  if (tab === 'tags') return props.tagManager.tags.length;
  return props.tagManager.suggestions.length;
}

/**
 * Merged vocabulary panel: the offline topic explorer plus the tag manager's
 * Tags and Suggestions tabs. Only the active tab's body is mounted so tag
 * suggestion tooltips/preview state do not leak across views.
 */
export function TagsTopicsPanel(props: TagsTopicsPanelProps) {
  const {
    tab,
    onTabChange,
    topics,
    activeTopicIds,
    onToggleTopic,
    onClearTopics,
    visibleIds,
    selected,
    onSelectVisible,
    onDeselectVisible,
    tagManager,
    onClose,
  } = props;
  const [previewTopicId, setPreviewTopicId] = useState<string | null>(null);
  const activeSet = new Set(activeTopicIds);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  useEffect(() => {
    if (previewTopicId === null) return;
    if (!topics.some((topic) => topic.id === previewTopicId)) setPreviewTopicId(null);
  }, [previewTopicId, topics]);

  return (
    <section
      className="topics-panel tags-topics-panel"
      id="topics-panel"
      aria-labelledby="tags-topics-title"
    >
      <SidePanelHeader
        id="tags-topics-title"
        title="Tags & Topics"
        subtitle="Manage library tags and suggestions, or explore salient phrases derived from slide text."
        icon={<HashIcon size={18} />}
        onClose={onClose}
        closeLabel="Close tools"
        closeClassName="tools-panel__close"
        className="side-panel__head"
      />

      <div
        className="tag-manager__tabs tags-topics__tabs"
        role="tablist"
        aria-label="Tags and topics"
      >
        {(Object.keys(TAB_LABELS) as TaxonomyTab[]).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tags-topics-tab-${id}`}
            className={`tag-manager__tab${tab === id ? ' is-active' : ''}`}
            aria-selected={tab === id}
            aria-controls={tab === id ? 'tags-topics-panel' : undefined}
            data-taxonomy-tab={id}
            onClick={() => onTabChange(id)}
          >
            {TAB_LABELS[id]}
            <span className="tag-manager__tab-count" aria-hidden>
              {tabCount(id, props)}
            </span>
          </button>
        ))}
      </div>

      <div
        className="tags-topics__body"
        id="tags-topics-panel"
        role="tabpanel"
        aria-labelledby={`tags-topics-tab-${tab}`}
      >
        {tab === 'topics' ? (
          <>
            <div className="topics-panel__summary">
              <p className="topics-panel__hint">
                Salient phrases derived from the current slide text. Click to filter;
                multiple topics intersect. Offline phrase index from titles and body text —
                boilerplate roles, stopwords and repeated template lines are suppressed; no
                tags are needed.
              </p>
              <div className="topics-panel__actions">
                <span className="topics-panel__visible" role="status" aria-live="polite">
                  {visibleIds.length} visible slide{visibleIds.length === 1 ? '' : 's'}
                  {activeTopicIds.length > 0
                    ? ` · ${activeTopicIds.length} active topic${activeTopicIds.length === 1 ? '' : 's'}`
                    : ''}
                </span>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm topics-panel__select"
                  disabled={visibleIds.length === 0}
                  aria-label={
                    allVisibleSelected
                      ? `Clear visible selection (${visibleIds.length})`
                      : `Select all visible (${visibleIds.length})`
                  }
                  onClick={() =>
                    allVisibleSelected
                      ? onDeselectVisible(visibleIds)
                      : onSelectVisible(visibleIds)
                  }
                >
                  {allVisibleSelected ? 'Clear visible selection' : 'Select all visible'}
                  <span className="topics-panel__select-count" aria-hidden>
                    {visibleIds.length}
                  </span>
                </button>
                {activeTopicIds.length > 0 ? (
                  <button
                    type="button"
                    className="text-btn topics-panel__clear"
                    onClick={onClearTopics}
                  >
                    Clear all topics
                  </button>
                ) : null}
              </div>
            </div>

            {topics.length === 0 ? (
              <p className="topics-panel__empty">
                No salient topics yet. Import a deck or add more slide text — repeated phrases
                across content slides appear here automatically.
              </p>
            ) : (
              <ol className="topic-list" aria-label="Ranked topics">
                {topics.map((topic) => {
                  const active = activeSet.has(topic.id);
                  const previewOpen = previewTopicId === topic.id;
                  const previewId = `topic-preview-${topic.id}`;
                  return (
                    <li className="topic-item" key={topic.id}>
                      <button
                        type="button"
                        className={`topic-chip${active ? ' is-active' : ''}`}
                        data-topic-id={topic.id}
                        data-topic-phrase={topic.phrase}
                        aria-pressed={active}
                        aria-label={`${topic.phrase}, ${topic.slideCount} slide${
                          topic.slideCount === 1 ? '' : 's'
                        }${active ? ', active filter' : ''}`}
                        aria-describedby={previewOpen ? previewId : undefined}
                        onMouseEnter={() => setPreviewTopicId(topic.id)}
                        onMouseLeave={() =>
                          setPreviewTopicId((current) =>
                            current === topic.id ? null : current,
                          )
                        }
                        onFocus={() => setPreviewTopicId(topic.id)}
                        onBlur={() =>
                          setPreviewTopicId((current) =>
                            current === topic.id ? null : current,
                          )
                        }
                        onClick={() => onToggleTopic(topic.id)}
                      >
                        <span className="topic-chip__phrase">{topic.phrase}</span>
                        <span className="topic-chip__count" aria-hidden>
                          {topic.slideCount}
                        </span>
                      </button>
                      {previewOpen ? (
                        <div className="topic-preview" id={previewId} role="tooltip">
                          <span className="topic-preview__title">
                            {topic.slideCount} matching slide
                            {topic.slideCount === 1 ? '' : 's'}
                          </span>
                          <ul className="topic-preview__slides">
                            {topic.slides.map((slide) => (
                              <li key={slide.id}>{slide.title}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </>
        ) : (
          <TagManager {...tagManager} tab={tab} />
        )}
      </div>
    </section>
  );
}
