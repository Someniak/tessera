import type { Slide } from '../lib/types.ts';
import { currentVersion } from '../lib/selection.ts';
import { formatUpdatedAt } from '../lib/format.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { CheckIcon } from './icons.tsx';

interface SlideCardProps {
  slide: Slide;
  /** Human-readable tags for this slide; shown so the pool has no implied order. */
  tags: string[];
  selected: boolean;
  onToggle: (id: string) => void;
}

export function SlideCard({ slide, tags, selected, onToggle }: SlideCardProps) {
  const version = currentVersion(slide);

  return (
    <button
      type="button"
      className="card"
      data-slide-number={slide.number}
      aria-pressed={selected}
      onClick={() => onToggle(slide.id)}
    >
      <span className="card__frame">
        <span className="card__thumb">
          <SlideThumb slide={slide} />
        </span>
      </span>
      <span className="card__meta">
        <span className="card__name">{version.title}</span>
        <span className="card__tags">
          {tags.length === 0 ? (
            <span className="card__tag card__tag--untagged">Untagged</span>
          ) : (
            tags.map((tag) => (
              <span className="card__tag" key={tag}>
                {tag}
              </span>
            ))
          )}
        </span>
        <span className="card__time">
          <span className="card__version">v{version.version}</span>
          <span className="card__time-dot" aria-hidden />
          {formatUpdatedAt(version.updatedAt)}
        </span>
        <span className="card__check" aria-hidden>
          {selected ? <CheckIcon size={13} strokeWidth={3} /> : null}
        </span>
      </span>
      <span className="sr-only">
        {selected ? 'Selected. ' : ''}
        Toggle slide {version.title}
        {tags.length > 0 ? `, tagged ${tags.join(', ')}` : ', untagged'}
        {`, version ${version.version}`}
      </span>
    </button>
  );
}
