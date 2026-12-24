import { useEffect, useState } from 'react';
import {
  DEFAULT_CLASSIFIER_SETTINGS,
  ROLE_LABELS,
  SLIDE_ROLES,
  classifierSettingsEqual,
  type ClassifierSettings,
} from '../lib/classify.ts';
import {
  DEFAULT_AUTO_TAG_SETTINGS,
  autoTagSettingsEqual,
  normalizeIgnoredSectionNames,
  type AutoTagSettings,
} from '../lib/autotag.ts';
import type { SlideRole } from '../lib/types.ts';
import { SettingsIcon } from './icons.tsx';

interface SettingsPanelProps {
  settings: ClassifierSettings;
  onChange: (next: ClassifierSettings) => void;
  autoTagSettings: AutoTagSettings;
  onAutoTagChange: (next: AutoTagSettings) => void;
}

function splitIgnoredInput(value: string): string[] {
  return value.split(/[\n,]+/);
}

const ROLE_DETAILS: Record<SlideRole, string> = {
  title: 'Cover or opening title slide',
  agenda: 'Agenda, contents or outline slide',
  divider: 'Short body-less section divider',
  content: 'Ordinary substantive slide',
  closing: 'Thank you, Q&A or contact slide',
  legal: 'Disclaimer, confidential, terms or copyright slide',
  team: 'Team, about or speaker slide',
};

/**
 * Configurator for the automatic slide classifier. The per-slide role and
 * content-type overrides remain available from each card's Details button;
 * this panel controls how the classifier-derived boilerplate flag behaves.
 */
export function SettingsPanel({
  settings,
  onChange,
  autoTagSettings,
  onAutoTagChange,
}: SettingsPanelProps) {
  const selected = new Set(settings.boilerplateRoles);
  const isDefault = classifierSettingsEqual(settings, DEFAULT_CLASSIFIER_SETTINGS);
  const isAutoTagDefault = autoTagSettingsEqual(autoTagSettings, DEFAULT_AUTO_TAG_SETTINGS);
  const [ignoredText, setIgnoredText] = useState(() =>
    autoTagSettings.ignoredSectionNames.join(', '),
  );

  useEffect(() => {
    const parsed = normalizeIgnoredSectionNames(splitIgnoredInput(ignoredText));
    const current = autoTagSettings.ignoredSectionNames;
    const matches =
      parsed.length === current.length &&
      parsed.every((name, index) => name.toLowerCase() === current[index]?.toLowerCase());
    if (!matches) setIgnoredText(current.join(', '));
  }, [autoTagSettings.ignoredSectionNames, ignoredText]);

  const handleIgnoredChange = (value: string) => {
    setIgnoredText(value);
    onAutoTagChange({
      ...autoTagSettings,
      ignoredSectionNames: normalizeIgnoredSectionNames(splitIgnoredInput(value)),
    });
  };

  const toggleRole = (role: SlideRole) => {
    const nextSelected = new Set(selected);
    if (nextSelected.has(role)) nextSelected.delete(role);
    else nextSelected.add(role);
    onChange({
      boilerplateRoles: SLIDE_ROLES.filter((candidate) => nextSelected.has(candidate)),
    });
  };

  return (
    <div className="settings-panel">
      <section className="settings-card" aria-labelledby="settings-classifier-title">
        <div className="settings-card__head">
          <span className="settings-card__icon" aria-hidden>
            <SettingsIcon size={16} />
          </span>
          <div>
            <h3 className="settings-card__title" id="settings-classifier-title">
              Auto classifier
            </h3>
            <p className="settings-card__hint">
              Slides are classified automatically on import from layout, position, text and
              content cues. Per-slide role and content-type overrides stay available from
              each card’s Details button.
            </p>
          </div>
        </div>

        <fieldset className="settings-roles">
          <legend className="settings-roles__legend">Boilerplate roles</legend>
          <p className="settings-roles__hint">
            Roles treated as boilerplate by Hide boilerplate, duplicate review exclusions,
            topic extraction and selection warnings.
          </p>
          <div className="settings-roles__list">
            {SLIDE_ROLES.map((role) => (
              <label className="settings-role" key={role}>
                <input
                  type="checkbox"
                  checked={selected.has(role)}
                  onChange={() => toggleRole(role)}
                />
                <span className="settings-role__text">
                  <strong>{ROLE_LABELS[role]}</strong>
                  <span>{ROLE_DETAILS[role]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="settings-card__foot">
          <span className="settings-card__summary">
            {settings.boilerplateRoles.length} of {SLIDE_ROLES.length} roles marked
            boilerplate
          </span>
          <button
            type="button"
            className="text-btn"
            disabled={isDefault}
            onClick={() => onChange({ ...DEFAULT_CLASSIFIER_SETTINGS })}
          >
            Reset defaults
          </button>
        </div>
      </section>

      <section className="settings-card" aria-labelledby="settings-autotag-title">
        <div className="settings-card__head">
          <span className="settings-card__icon" aria-hidden>
            <SettingsIcon size={16} />
          </span>
          <div>
            <h3 className="settings-card__title" id="settings-autotag-title">
              Section auto-tagging
            </h3>
            <p className="settings-card__hint">
              PowerPoint section names can create library tags on import. Manual tags and
              dismissed suggestions always take precedence.
            </p>
          </div>
        </div>

        <fieldset className="settings-roles">
          <legend className="settings-roles__legend">Import behaviour</legend>
          <label className="settings-role">
            <input
              type="checkbox"
              checked={autoTagSettings.sectionAutoTag}
              onChange={(event) =>
                onAutoTagChange({
                  ...autoTagSettings,
                  sectionAutoTag: event.target.checked,
                })
              }
            />
            <span className="settings-role__text">
              <strong>Auto-tag from PowerPoint sections</strong>
              <span>
                When off, meaningful section names stay suggestions instead of creating or
                applying tags.
              </span>
            </span>
          </label>
        </fieldset>

        <label className="settings-field">
          <span className="settings-roles__legend">Ignored section names</span>
          <span className="settings-roles__hint">
            Comma or newline separated. Matching names are skipped entirely — no tag and no
            suggestion. Numbered placeholders such as Section 1 or Slide 1 are always ignored.
          </span>
          <textarea
            className="settings-field__input"
            aria-label="Ignored section names"
            rows={3}
            value={ignoredText}
            onChange={(event) => handleIgnoredChange(event.target.value)}
          />
        </label>

        <div className="settings-card__foot">
          <span className="settings-card__summary">
            {autoTagSettings.sectionAutoTag ? 'Section auto-tagging on' : 'Suggestions only'}
            {' · '}
            {autoTagSettings.ignoredSectionNames.length} ignored
          </span>
          <button
            type="button"
            className="text-btn"
            disabled={isAutoTagDefault}
            onClick={() => {
              setIgnoredText(DEFAULT_AUTO_TAG_SETTINGS.ignoredSectionNames.join(', '));
              onAutoTagChange({
                ...DEFAULT_AUTO_TAG_SETTINGS,
                ignoredSectionNames: [...DEFAULT_AUTO_TAG_SETTINGS.ignoredSectionNames],
              });
            }}
          >
            Reset defaults
          </button>
        </div>
      </section>
    </div>
  );
}
