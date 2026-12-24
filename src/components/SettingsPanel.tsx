import {
  DEFAULT_CLASSIFIER_SETTINGS,
  ROLE_LABELS,
  SLIDE_ROLES,
  classifierSettingsEqual,
  type ClassifierSettings,
} from '../lib/classify.ts';
import type { SlideRole } from '../lib/types.ts';
import { SettingsIcon } from './icons.tsx';

interface SettingsPanelProps {
  settings: ClassifierSettings;
  onChange: (next: ClassifierSettings) => void;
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
export function SettingsPanel({ settings, onChange }: SettingsPanelProps) {
  const selected = new Set(settings.boilerplateRoles);
  const isDefault = classifierSettingsEqual(settings, DEFAULT_CLASSIFIER_SETTINGS);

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
    </div>
  );
}
