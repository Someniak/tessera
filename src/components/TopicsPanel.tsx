import { useEffect, useState } from 'react';
import type { Topic } from '../lib/topics.ts';
import { HashIcon } from './icons.tsx';
import { SidePanelHeader } from './SidePanelHeader.tsx';

interface TopicsPanelProps {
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
  onClose?: (() => void) | undefined;
}

/**
 * Offline topic explorer: ranked salient phrases with slide counts, hover/focus
 * previews of matching slides and clickable filter chips. Multiple active chips
 * intersect (AND) and compose with the library's other filters.
 */
export function TopicsPanel({
  topics,
  activeTopicIds,
  onToggleTopic,
  onClearTopics,
  visibleIds,
  selected,
  onSelectVisible,
  onDeselectVisible,
  onClose,
}: TopicsPanelProps) {
  const [previewTopicId, setPreviewTopicId] = useState<string | null>(null);
  const activeSet = new Set(activeTopicIds);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  useEffect(() => {
    if (previewTopicId === null) return;
    if (!topics.some((topic) => topic.id === previewTopicId)) setPreviewTopicId(null);
  }, [previewTopicId, topics]);

  return (
    <section className="topics-panel" id="topics-panel" aria-labelledby="topics-title">
      <SidePanelHeader
        id="topics-title"
        title="Topics"
        subtitle="Salient phrases derived from the current slide text. Click to filter; multiple topics intersect."
        icon={<HashIcon size={18} />}
        onClose={onClose}
        closeLabel="Close tools"
        closeClassName="tools-panel__close"
        className="side-panel__head"
      />

      <div className="topics-panel__summary">
        <p className="topics-panel__hint">
          Offline phrase index from titles and body text. Boilerplate roles, stopwords and
          repeated template lines are suppressed; no tags are needed.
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
          No salient topics yet. Import a deck or add more slide text — repeated phrases across
          content slides appear here automatically.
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
                    setPreviewTopicId((current) => (current === topic.id ? null : current))
                  }
                  onFocus={() => setPreviewTopicId(topic.id)}
                  onBlur={() =>
                    setPreviewTopicId((current) => (current === topic.id ? null : current))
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
                      {topic.slideCount} matching slide{topic.slideCount === 1 ? '' : 's'}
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
    </section>
  );
}
