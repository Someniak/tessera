import type {
  Classification,
  ClassificationOverrides,
  ClassificationSignal,
  ImportedSlide,
  Slide,
  SlideContentType,
  SlideRepository,
  SlideRole,
  SlideVersion,
  SlideVisual,
  VersionClassification,
} from './types.ts';
import { tokenize } from './text.ts';
import { resolveCurrentVersion } from './selection.ts';

/**
 * Offline, deterministic slide structure classification.
 *
 * Roles:
 * - `title`   cover / opening title slide (first position, title layout/placeholder).
 * - `agenda`  agenda, contents, outline or a short numbered list.
 * - `divider` section divider: short body-less title in the middle of a deck.
 * - `content` ordinary substantive slide (fallback when no other role wins).
 * - `closing` thank-you, questions, Q&A, contact or closing slide.
 * - `legal`   legal, disclaimer, confidential, terms, copyright or privacy.
 * - `team`    team, about, people, leadership or speaker slide.
 *
 * Content types:
 * - `text`  ordinary text slide (fallback).
 * - `chart` OOXML chart, including doughnut/pie charts (visual maps to `donut`).
 * - `table` OOXML table or a table shape occupying the slide.
 * - `image` picture shape occupying a meaningful part of the slide.
 * - `kpi`   number/percent/currency-dense slide.
 * - `quote` single quoted paragraph (or a short fully quoted slide).
 *
 * Evidence is collected from OOXML cues (layout, placeholders, charts, tables,
 * pictures), preview geometry (area ratios), position in the deck and text.
 * Weights add per rule; the highest score wins. Ties use the declared enum
 * order. Confidence is a deterministic function of strength and margin:
 *
 *   strength = top / (top + 1.5)
 *   margin   = (top - second) / top
 *   confidence = clamp(0.2 + 0.55 * strength + 0.24 * margin, 0.05, 0.99)
 *
 * Every slide always receives a classification (no threshold drops it);
 * low-confidence values are still visible with their confidence and signals.
 * Manual overrides live on `Slide.classificationOverrides` and take precedence.
 */

export const SLIDE_ROLES: readonly SlideRole[] = [
  'title',
  'agenda',
  'divider',
  'content',
  'closing',
  'legal',
  'team',
];

export const SLIDE_CONTENT_TYPES: readonly SlideContentType[] = [
  'text',
  'chart',
  'table',
  'image',
  'kpi',
  'quote',
];

/**
 * Roles hidden by "Hide boilerplate". `team` is deliberately left out: team /
 * about slides often carry substantive people or contact content.
 */
export const BOILERPLATE_ROLES: readonly SlideRole[] = [
  'title',
  'agenda',
  'divider',
  'closing',
  'legal',
];

export interface ClassifierSettings {
  /** Roles treated as boilerplate by filters, review and auto-tagging. */
  boilerplateRoles: SlideRole[];
}

export const DEFAULT_CLASSIFIER_SETTINGS: ClassifierSettings = {
  boilerplateRoles: [...BOILERPLATE_ROLES],
};

let activeBoilerplateRoles: ReadonlySet<SlideRole> = new Set(BOILERPLATE_ROLES);

/** Normalizes optional settings from persistence/workspace data. */
export function normalizeClassifierSettings(value: unknown): ClassifierSettings {
  if (typeof value !== 'object' || value === null) {
    return { boilerplateRoles: [...BOILERPLATE_ROLES] };
  }
  const raw = (value as Partial<ClassifierSettings>).boilerplateRoles;
  if (!Array.isArray(raw)) {
    return { boilerplateRoles: [...BOILERPLATE_ROLES] };
  }
  const requested = new Set(raw.filter(isSlideRole));
  return {
    boilerplateRoles: SLIDE_ROLES.filter((role) => requested.has(role)),
  };
}

/** Updates the runtime role set used by synchronous classification helpers. */
export function setActiveClassifierSettings(settings: ClassifierSettings): void {
  activeBoilerplateRoles = new Set(settings.boilerplateRoles);
}

export function classifierSettingsEqual(
  a: ClassifierSettings,
  b: ClassifierSettings,
): boolean {
  return (
    a.boilerplateRoles.length === b.boilerplateRoles.length &&
    a.boilerplateRoles.every((role, index) => role === b.boilerplateRoles[index])
  );
}

export const ROLE_LABELS: Record<SlideRole, string> = {
  title: 'Title',
  agenda: 'Agenda',
  divider: 'Divider',
  content: 'Content',
  closing: 'Closing',
  legal: 'Legal',
  team: 'Team',
};

export const CONTENT_TYPE_LABELS: Record<SlideContentType, string> = {
  text: 'Text',
  chart: 'Chart',
  table: 'Table',
  image: 'Image',
  kpi: 'KPI',
  quote: 'Quote',
};

export function isSlideRole(value: unknown): value is SlideRole {
  return typeof value === 'string' && (SLIDE_ROLES as readonly string[]).includes(value);
}

export function isSlideContentType(value: unknown): value is SlideContentType {
  return (
    typeof value === 'string' && (SLIDE_CONTENT_TYPES as readonly string[]).includes(value)
  );
}

export function isBoilerplateRole(role: SlideRole): boolean {
  return activeBoilerplateRoles.has(role);
}

export interface ClassificationContext {
  /** Zero-based position in the deck. */
  index?: number | undefined;
  /** Number of slides in the deck. */
  total?: number | undefined;
  fileName?: string | undefined;
  section?: string | undefined;
}

export interface SlideClassificationResult {
  role: Classification<SlideRole>;
  contentType: Classification<SlideContentType>;
  version: VersionClassification;
  visual: SlideVisual;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function clampConfidence(value: number): number {
  return round4(Math.min(0.99, Math.max(0.05, value)));
}

function confidenceFromScores(top: number, second: number): number {
  if (top <= 0) return 0.2;
  const strength = top / (top + 1.5);
  const margin = Math.max(0, (top - second) / top);
  return clampConfidence(0.2 + 0.55 * strength + 0.24 * margin);
}

interface ScoredCandidate<T extends string> {
  value: T;
  score: number;
  signals: ClassificationSignal[];
}

function emptyScores<T extends string>(values: readonly T[]): Map<T, ScoredCandidate<T>> {
  return new Map(
    values.map((value) => [value, { value, score: 0, signals: [] as ClassificationSignal[] }]),
  );
}

function addEvidence<T extends string>(
  scores: Map<T, ScoredCandidate<T>>,
  value: T,
  id: string,
  weight: number,
  detail?: string,
): void {
  const entry = scores.get(value);
  if (!entry || weight <= 0) return;
  entry.score += weight;
  entry.signals.push({
    id,
    weight: round4(weight),
    ...(detail !== undefined && detail !== '' ? { detail } : {}),
  });
}

function finish<T extends string>(
  scores: Map<T, ScoredCandidate<T>>,
  order: readonly T[],
): Classification<T> {
  const ranked = [...scores.values()].sort(
    (a, b) =>
      b.score - a.score || order.indexOf(a.value) - order.indexOf(b.value),
  );
  const best = ranked[0] ?? { value: order[0]!, score: 0, signals: [] };
  const second = ranked[1];
  const signals = [...best.signals].sort(
    (a, b) => b.weight - a.weight || a.id.localeCompare(b.id),
  );
  return {
    value: best.value,
    confidence: confidenceFromScores(best.score, second?.score ?? 0),
    signals,
  };
}

function normalizedLines(body: readonly string[]): string[] {
  return body.map((line) => line.trim()).filter((line) => line !== '');
}

function keywordMatch(title: string, pattern: RegExp): string | undefined {
  const match = pattern.exec(title);
  return match ? match[0].trim() : undefined;
}

function isTitleLikeLayout(layoutType: string | undefined, layoutName: string | undefined): boolean {
  if (layoutType === 'title' || layoutType === 'ctrtitle') return true;
  if (!layoutName) return false;
  return (
    /\b(cover|title slide|title only|section title)\b/.test(layoutName) &&
    !/\bcontent\b/.test(layoutName)
  );
}

/**
 * Classifies the narrative role from layout/placeholder cues, deck position and
 * title/body keywords. Other roles must beat the content baseline; boilerplate
 * keyword matches carry the strongest weights.
 */
export function classifyRole(
  imported: Pick<ImportedSlide, 'title' | 'body' | 'cues'>,
  context: ClassificationContext = {},
): Classification<SlideRole> {
  const cues = imported.cues;
  const index = context.index ?? cues?.slideIndex ?? 0;
  const total = context.total ?? cues?.slideCount ?? index + 1;
  const title = imported.title.trim();
  const lines = normalizedLines(imported.body);
  const bodyText = lines.join(' ');
  const layoutType = cues?.layoutType?.toLowerCase();
  const layoutName = cues?.layoutName?.toLowerCase();
  const placeholders = cues?.placeholders ?? [];
  const scores = emptyScores(SLIDE_ROLES);

  // Content is the baseline every other role must beat.
  addEvidence(scores, 'content', 'baseline:content', 0.6);
  if (lines.length > 0) addEvidence(scores, 'content', 'body:text', 1.1);
  if (tokenize(bodyText).length >= 8) addEvidence(scores, 'content', 'body:substantive', 0.6);
  if (cues?.hasChart) addEvidence(scores, 'content', 'content:chart-present', 1.2);
  if (cues?.hasTable) addEvidence(scores, 'content', 'content:table-present', 1.2);
  if (cues?.hasPicture) addEvidence(scores, 'content', 'content:picture-present', 0.8);
  if (lines.length >= 3) {
    const shortLines = lines.filter((line) => tokenize(line).length <= 8).length;
    if (shortLines >= Math.ceil(lines.length * 0.6)) {
      addEvidence(scores, 'content', 'body:bullets', 0.5);
    }
  }

  // Title / cover.
  if (index === 0) {
    addEvidence(scores, 'title', 'position:first', total === 1 ? 2.6 : 2.2);
  }
  if (isTitleLikeLayout(layoutType, layoutName)) {
    addEvidence(
      scores,
      'title',
      layoutType === 'title' || layoutType === 'ctrtitle'
        ? 'layout:title-slide'
        : 'layout:title-name',
      layoutType === 'title' || layoutType === 'ctrtitle' ? 2.4 : 1.8,
      layoutName ?? layoutType,
    );
  }
  if (placeholders.includes('ctrTitle')) {
    addEvidence(scores, 'title', 'placeholder:ctrTitle', 2.2);
  }
  if (index === 0 && cues?.titleFontSize !== undefined && cues.titleFontSize >= 3600) {
    addEvidence(scores, 'title', 'typography:large-title', 0.5);
  }
  if (
    index === 0 &&
    lines.length <= 2 &&
    !cues?.hasChart &&
    !cues?.hasTable &&
    !cues?.hasPicture
  ) {
    addEvidence(scores, 'title', 'body:short-cover', 0.5);
  }

  // Agenda.
  const agendaKeyword = keywordMatch(
    title,
    /\b(agenda|table of contents|contents|outline|what we(?:'ll| will) cover)\b/i,
  );
  if (agendaKeyword) addEvidence(scores, 'agenda', 'title:agenda-keyword', 3.2, agendaKeyword);
  if (layoutName && /\b(agenda|contents|outline)\b/.test(layoutName)) {
    addEvidence(scores, 'agenda', 'layout:agenda', 2.0, layoutName);
  }
  if (lines.length >= 3) {
    const numbered = lines.filter((line) => /^\s*(?:\d+[.)]|[-•*])\s*/.test(line)).length;
    const averageWords =
      lines.reduce((sum, line) => sum + tokenize(line).length, 0) / lines.length;
    if (numbered >= Math.ceil(lines.length * 0.6)) {
      addEvidence(scores, 'agenda', 'body:numbered-list', 1.8, `${numbered}/${lines.length}`);
    } else if (averageWords <= 8) {
      addEvidence(scores, 'agenda', 'body:short-list', 1.0);
    }
  }

  // Section divider.
  if (
    layoutType === 'sechead' ||
    layoutType === 'sectionheader' ||
    (layoutName !== undefined && /\b(section|divider)\b/.test(layoutName))
  ) {
    addEvidence(scores, 'divider', 'layout:section', 2.3, layoutName ?? layoutType);
  }
  const titleShort = title !== '' && title.length <= 80 && tokenize(title).length <= 8;
  if (index > 0 && lines.length === 0 && titleShort) {
    addEvidence(scores, 'divider', 'body:empty-short-title', 2.6);
  }
  const dividerKeyword = keywordMatch(
    title,
    /\b(part \d+|section \d+|chapter \d+|appendix)\b/i,
  );
  if (dividerKeyword) {
    addEvidence(scores, 'divider', 'title:section-keyword', 1.2, dividerKeyword);
  }

  // Closing / thank-you / contact.
  const closingKeyword = keywordMatch(
    title,
    /\b(thank(?:s| you)|questions?|q\s*&\s*a|contact(?: us)?|get in touch|let'?s talk|discussion|feedback|closing|the end)\b/i,
  );
  if (closingKeyword) addEvidence(scores, 'closing', 'title:closing-keyword', 3.2, closingKeyword);
  if (layoutName && /\b(closing|end|thank you|questions)\b/.test(layoutName)) {
    addEvidence(scores, 'closing', 'layout:closing', 2.0, layoutName);
  }
  if (total > 1 && index === total - 1) {
    addEvidence(scores, 'closing', 'position:last', 0.8);
  }
  if (
    lines.length > 0 &&
    /(?:mailto:|[\w.+-]+@[\w-]+\.[\w.-]+|\b(?:www\.|https?:\/\/)|\+?\d[\d ().-]{7,}\d)/i.test(
      bodyText,
    )
  ) {
    addEvidence(scores, 'closing', 'body:contact-info', 1.3);
  }
  if (total > 1 && index === total - 1 && lines.length <= 2 && titleShort) {
    addEvidence(scores, 'closing', 'body:short-last', 0.4);
  }

  // Legal / disclaimer.
  const legalKeyword = keywordMatch(
    title,
    /\b(legal|disclaimer|confidential|terms(?: and conditions)?|conditions|copyright|privacy|compliance|regulatory|important notice|fine print|all rights reserved)\b|©/i,
  );
  if (legalKeyword) addEvidence(scores, 'legal', 'title:legal-keyword', 3.4, legalKeyword);
  const legalPhrase = keywordMatch(
    `${title} ${bodyText}`,
    /\b(confidential|all rights reserved|without (?:the )?(?:prior )?(?:written )?permission|for internal use only|no warranty|liability|terms and conditions|copyright)\b|©/i,
  );
  if (legalPhrase && legalPhrase !== legalKeyword) {
    addEvidence(scores, 'legal', 'text:legal-phrase', 1.8, legalPhrase);
  }
  if (layoutName && /\b(legal|disclaimer|fine print)\b/.test(layoutName)) {
    addEvidence(scores, 'legal', 'layout:legal', 2.0, layoutName);
  }
  const bodySizes = cues?.bodyFontSizes ?? [];
  if (lines.length >= 2 && bodySizes.length > 0 && Math.max(...bodySizes) <= 1400) {
    addEvidence(scores, 'legal', 'typography:small-print', 0.6);
  }

  // Team / about / people.
  const teamKeyword = keywordMatch(
    title,
    /\b(team|our people|who we are|about us|about|meet (?:the|our) team|leadership|speakers?|contributors|organi[sz]ation|people|contact)\b/i,
  );
  if (teamKeyword) addEvidence(scores, 'team', 'title:team-keyword', 3.0, teamKeyword);
  if (layoutName && /\b(team|about|people)\b/.test(layoutName)) {
    addEvidence(scores, 'team', 'layout:team', 2.0, layoutName);
  }
  const peopleLines = lines.filter((line) =>
    /\b(CEO|CTO|CFO|COO|CIO|CMO|VP|Vice President|Director|Manager|Lead|Head of|Founder|Co-?Founder|Partner|Chief|Principal|Engineer|Designer|Analyst|Scientist|Advisor)\b/i.test(
      line,
    ),
  );
  if (peopleLines.length >= 2) {
    addEvidence(scores, 'team', 'body:people-roles', 2.1, `${peopleLines.length} roles`);
  } else if (peopleLines.length === 1) {
    addEvidence(scores, 'team', 'body:people-role', 0.8);
  }
  const emailCount = (bodyText.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? []).length;
  if (emailCount >= 2) {
    addEvidence(scores, 'team', 'body:contact-list', 1.2, `${emailCount} emails`);
  }

  return finish(scores, SLIDE_ROLES);
}

interface GeometryStats {
  imageRatio: number;
  tableRatio: number;
  boxRatio: number;
  imageCount: number;
  tableCount: number;
  previewKnown: boolean;
}

function geometryStats(imported: Pick<ImportedSlide, 'preview'>): GeometryStats {
  const preview = imported.preview;
  if (!preview) {
    return {
      imageRatio: 0,
      tableRatio: 0,
      boxRatio: 0,
      imageCount: 0,
      tableCount: 0,
      previewKnown: false,
    };
  }
  const totalArea = preview.width * preview.height;
  let imageArea = 0;
  let tableArea = 0;
  let boxArea = 0;
  let imageCount = 0;
  let tableCount = 0;
  for (const shape of preview.shapes) {
    const area = Math.max(0, shape.width) * Math.max(0, shape.height);
    if (shape.kind === 'image') {
      imageArea += area;
      imageCount += 1;
    } else if (shape.kind === 'table') {
      tableArea += area;
      tableCount += 1;
    } else if (shape.kind === 'box') {
      boxArea += area;
    }
  }
  const ratio = (area: number): number =>
    totalArea > 0 ? Math.min(1, area / totalArea) : 0;
  return {
    imageRatio: ratio(imageArea),
    tableRatio: ratio(tableArea),
    boxRatio: ratio(boxArea),
    imageCount,
    tableCount,
    previewKnown: preview.shapes.length > 0,
  };
}

function isQuotedLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 2) return false;
  const pairs: readonly [string, string][] = [
    ['"', '"'],
    ['“', '”'],
    ['‘', '’'],
    ["'", "'"],
  ];
  return pairs.some(([open, close]) => trimmed.startsWith(open) && trimmed.endsWith(close));
}

function countNumericValues(text: string): number {
  const matches = text.match(/(?:[$€£¥]\s?)?\d+(?:[.,]\d+)*(?:\s?(?:%|[kKmMbB]n?|x))?/g);
  return matches ? matches.length : 0;
}

/**
 * Classifies what the slide mostly contains from OOXML cues, preview area
 * ratios and text patterns (numeric density, quoted single paragraph).
 */
export function classifyContentType(
  imported: Pick<ImportedSlide, 'title' | 'body' | 'preview' | 'cues'>,
): Classification<SlideContentType> {
  const cues = imported.cues;
  const title = imported.title.trim();
  const lines = normalizedLines(imported.body);
  const bodyText = lines.join(' ');
  const chartTypes = cues?.chartTypes ?? [];
  const geometry = geometryStats(imported);
  const hasTable = cues?.hasTable === true || geometry.tableCount > 0;
  const hasPicture = cues?.hasPicture === true || geometry.imageCount > 0;
  const hasChart = cues?.hasChart === true || chartTypes.length > 0;
  const scores = emptyScores(SLIDE_CONTENT_TYPES);

  // Text baseline.
  addEvidence(scores, 'text', 'baseline:text', 1.0);
  if (lines.length > 0) addEvidence(scores, 'text', 'body:text', 0.8);
  if (title !== '') addEvidence(scores, 'text', 'title:text', 0.2);
  if (geometry.boxRatio >= 0.15) {
    addEvidence(
      scores,
      'text',
      'geometry:box-area',
      0.2,
      `${Math.round(geometry.boxRatio * 100)}%`,
    );
  }

  // Charts (including doughnut/pie variants).
  if (hasChart) {
    addEvidence(
      scores,
      'chart',
      'ooxml:chart',
      6.0,
      chartTypes.length > 0 ? chartTypes.join(',') : undefined,
    );
  }

  // Tables.
  if (hasTable) addEvidence(scores, 'table', 'ooxml:table', 6.0);
  if (geometry.tableRatio >= 0.25) {
    addEvidence(
      scores,
      'table',
      'geometry:table-dominant',
      1.5,
      `${Math.round(geometry.tableRatio * 100)}%`,
    );
  } else if (geometry.tableRatio >= 0.08) {
    addEvidence(
      scores,
      'table',
      'geometry:table-area',
      0.8,
      `${Math.round(geometry.tableRatio * 100)}%`,
    );
  }

  // Images / pictures. Small logos stay weak evidence.
  if (hasPicture) {
    if (!geometry.previewKnown) {
      addEvidence(scores, 'image', 'ooxml:picture', 3.0);
    } else if (geometry.imageRatio < 0.15) {
      addEvidence(
        scores,
        'image',
        'geometry:small-picture',
        0.5,
        `${Math.round(geometry.imageRatio * 100)}%`,
      );
    } else {
      addEvidence(scores, 'image', 'ooxml:picture', 2.2);
    }
  }
  if (geometry.imageCount >= 2) {
    addEvidence(scores, 'image', 'geometry:multiple-images', 0.8, `${geometry.imageCount}`);
  }
  if (geometry.imageRatio >= 0.5) {
    addEvidence(
      scores,
      'image',
      'geometry:image-dominant',
      3.0,
      `${Math.round(geometry.imageRatio * 100)}%`,
    );
  } else if (geometry.imageRatio >= 0.25) {
    addEvidence(
      scores,
      'image',
      'geometry:image-area',
      1.8,
      `${Math.round(geometry.imageRatio * 100)}%`,
    );
  } else if (geometry.imageRatio >= 0.08) {
    addEvidence(
      scores,
      'image',
      'geometry:image-small',
      0.4,
      `${Math.round(geometry.imageRatio * 100)}%`,
    );
  }

  // KPI / number-heavy.
  if (lines.length > 0) {
    const numericLines = lines.filter((line) => /\d/.test(line)).length;
    const lineRatio = numericLines / lines.length;
    const numericValues = countNumericValues(bodyText);
    const currencyOrPercent =
      bodyText.match(/(?:[$€£¥]\s?\d|\d+(?:[.,]\d+)?\s?%)/g)?.length ?? 0;
    if (numericLines >= 2 && lineRatio >= 0.5) {
      addEvidence(
        scores,
        'kpi',
        'text:numeric-lines',
        1.8,
        `${numericLines}/${lines.length}`,
      );
    }
    if (numericValues >= 2 && lineRatio >= 0.34) {
      addEvidence(scores, 'kpi', 'text:number-density', 1.6, `${numericValues} values`);
    }
    if (currencyOrPercent >= 2) {
      addEvidence(
        scores,
        'kpi',
        'text:currency-percent',
        1.4,
        `${currencyOrPercent} values`,
      );
    }
  }
  const kpiKeyword = keywordMatch(
    title,
    /\b(kpis?|key metrics|key figures|by the numbers|scorecard|at a glance|metrics)\b/i,
  );
  if (kpiKeyword) addEvidence(scores, 'kpi', 'title:kpi-keyword', 1.2, kpiKeyword);

  // Quotes.
  if (lines.length === 1 && isQuotedLine(lines[0]!)) {
    addEvidence(
      scores,
      'quote',
      'text:quoted-single-paragraph',
      4.0,
      lines[0]!.slice(0, 48),
    );
  } else if (lines.length > 0 && lines.length <= 3 && lines.every(isQuotedLine)) {
    addEvidence(scores, 'quote', 'text:quoted-lines', 2.5);
  } else if (lines.length === 1 && /["“”]/.test(lines[0]!)) {
    addEvidence(scores, 'quote', 'text:quoted-fragment', 1.2);
  }
  const quoteKeyword = keywordMatch(title, /\b(quote|testimonial)\b/i);
  if (quoteKeyword) addEvidence(scores, 'quote', 'title:quote-keyword', 1.0, quoteKeyword);

  return finish(scores, SLIDE_CONTENT_TYPES);
}

function isDoughnutOrPie(chartTypes: readonly string[] | undefined): boolean {
  if (!chartTypes) return false;
  return chartTypes.some((type) => /doughnut|pie/i.test(type));
}

function visualFor(
  role: SlideRole,
  contentType: SlideContentType,
  chartTypes: readonly string[] | undefined,
  baseVisual: SlideVisual | undefined,
): SlideVisual {
  if (contentType === 'chart') {
    return isDoughnutOrPie(chartTypes) || baseVisual === 'donut' ? 'donut' : 'chart';
  }
  if (contentType === 'text') {
    if (role === 'title') return 'title';
    if (role === 'agenda') return 'agenda';
    return 'text';
  }
  return contentType;
}

/** Runs role and content-type classification for one imported slide. */
export function classifyImportedSlide(
  imported: Pick<ImportedSlide, 'title' | 'body' | 'preview' | 'cues'>,
  context: ClassificationContext = {},
): SlideClassificationResult {
  const role = classifyRole(imported, context);
  const contentType = classifyContentType(imported);
  const version: VersionClassification = { role, contentType };
  return {
    role,
    contentType,
    version,
    visual: visualFor(role.value, contentType.value, imported.cues?.chartTypes, undefined),
  };
}

/* --------------------------------------------------------------------------
 * Normalization, resolution and manual overrides
 * ------------------------------------------------------------------------ */

export function normalizeClassificationSignals(value: unknown): ClassificationSignal[] {
  if (!Array.isArray(value)) return [];
  const out: ClassificationSignal[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    const candidate = raw as Record<string, unknown>;
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    if (id === '') continue;
    const weight = candidate.weight;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) continue;
    const detail = typeof candidate.detail === 'string' ? candidate.detail.trim() : '';
    const signature = `${id}\u0000${detail}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    out.push({
      id,
      weight: round4(weight),
      ...(detail !== '' ? { detail } : {}),
    });
  }
  return out.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
}

function normalizeClassificationValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
): Classification<T> | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.value !== 'string' || !(allowed as readonly string[]).includes(raw.value)) {
    return undefined;
  }
  const confidence = raw.confidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return undefined;
  return {
    value: raw.value as T,
    confidence: round4(Math.min(1, Math.max(0, confidence))),
    signals: normalizeClassificationSignals(raw.signals),
  };
}

export function normalizeVersionClassification(
  value: unknown,
): VersionClassification | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const role = normalizeClassificationValue(raw.role, SLIDE_ROLES);
  const contentType = normalizeClassificationValue(raw.contentType, SLIDE_CONTENT_TYPES);
  if (!role || !contentType) return undefined;
  return { role, contentType };
}

export function normalizeClassificationOverrides(
  value: unknown,
): ClassificationOverrides | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const overrides: ClassificationOverrides = {
    ...(isSlideRole(raw.role) ? { role: raw.role } : {}),
    ...(isSlideContentType(raw.contentType) ? { contentType: raw.contentType } : {}),
  };
  return overrides.role !== undefined || overrides.contentType !== undefined
    ? overrides
    : undefined;
}

export function visualForContentType(contentType: SlideContentType): SlideVisual {
  return contentType === 'text' ? 'text' : contentType;
}

function legacyRoleFromVisual(visual: SlideVisual): SlideRole {
  if (visual === 'title') return 'title';
  if (visual === 'agenda') return 'agenda';
  return 'content';
}

function legacyContentTypeFromVisual(visual: SlideVisual): SlideContentType {
  switch (visual) {
    case 'chart':
    case 'donut':
      return 'chart';
    case 'table':
      return 'table';
    case 'image':
      return 'image';
    case 'kpi':
      return 'kpi';
    case 'quote':
      return 'quote';
    default:
      return 'text';
  }
}

export type ClassificationSource = 'manual' | 'auto' | 'fallback';

export interface ResolvedClassification<T extends string> {
  value: T;
  source: ClassificationSource;
  confidence?: number | undefined;
  signals: ClassificationSignal[];
}

function currentVersion(
  slide: Pick<Slide, 'versions' | 'currentVersionNumber'>,
): SlideVersion | undefined {
  return resolveCurrentVersion(slide);
}

export function resolvedRoleInfo(
  slide: Pick<Slide, 'versions' | 'visual' | 'classificationOverrides'>,
): ResolvedClassification<SlideRole> {
  const override = normalizeClassificationOverrides(slide.classificationOverrides)?.role;
  if (override !== undefined) {
    return { value: override, source: 'manual', signals: [] };
  }
  const classification = normalizeVersionClassification(currentVersion(slide)?.classification);
  if (classification) {
    return {
      value: classification.role.value,
      source: 'auto',
      confidence: classification.role.confidence,
      signals: classification.role.signals,
    };
  }
  return {
    value: legacyRoleFromVisual(slide.visual),
    source: 'fallback',
    signals: [],
  };
}

export function resolvedContentTypeInfo(
  slide: Pick<Slide, 'versions' | 'visual' | 'classificationOverrides'>,
): ResolvedClassification<SlideContentType> {
  const override = normalizeClassificationOverrides(slide.classificationOverrides)?.contentType;
  if (override !== undefined) {
    return { value: override, source: 'manual', signals: [] };
  }
  const classification = normalizeVersionClassification(currentVersion(slide)?.classification);
  if (classification) {
    return {
      value: classification.contentType.value,
      source: 'auto',
      confidence: classification.contentType.confidence,
      signals: classification.contentType.signals,
    };
  }
  return {
    value: legacyContentTypeFromVisual(slide.visual),
    source: 'fallback',
    signals: [],
  };
}

export function resolvedRole(
  slide: Pick<Slide, 'versions' | 'visual' | 'classificationOverrides'>,
): SlideRole {
  return resolvedRoleInfo(slide).value;
}

export function resolvedContentType(
  slide: Pick<Slide, 'versions' | 'visual' | 'classificationOverrides'>,
): SlideContentType {
  return resolvedContentTypeInfo(slide).value;
}

/**
 * The visual used for CSS thumbnail fallbacks: overrides/auto classifications
 * map to the matching content/role visual; legacy slides without either keep
 * their stored `visual` unchanged.
 */
export function resolvedVisual(slide: Slide): SlideVisual {
  const override = normalizeClassificationOverrides(slide.classificationOverrides);
  const classification = normalizeVersionClassification(currentVersion(slide)?.classification);
  if (override === undefined && classification === undefined) return slide.visual;
  const role = resolvedRole(slide);
  const contentType = resolvedContentType(slide);
  return visualFor(
    role,
    contentType,
    classification?.contentType.value === 'chart'
      ? [slide.visual === 'donut' ? 'doughnutChart' : 'chart']
      : undefined,
    slide.visual,
  );
}

export function classificationSourceLabel(info: ResolvedClassification<string>): string {
  if (info.source === 'manual') return 'Manual';
  if (info.source === 'auto') {
    return `Auto ${Math.round((info.confidence ?? 0) * 100)}%`;
  }
  return 'Unclassified';
}

export function classificationSignalSummary(
  signals: readonly ClassificationSignal[],
): string {
  return signals
    .map((signal) => `${signal.id} +${signal.weight}${signal.detail ? ` (${signal.detail})` : ''}`)
    .join('; ');
}

export interface ClassificationOverrideUpdate {
  role?: SlideRole | null | undefined;
  contentType?: SlideContentType | null | undefined;
}

function sameOverrides(
  a: ClassificationOverrides | undefined,
  b: ClassificationOverrides | undefined,
): boolean {
  return a?.role === b?.role && a?.contentType === b?.contentType;
}

/** Sets or clears role/content-type overrides; `null` resets to auto. */
export function applyClassificationOverride(
  slide: Slide,
  update: ClassificationOverrideUpdate,
): Slide {
  const current = normalizeClassificationOverrides(slide.classificationOverrides) ?? {};
  const next: ClassificationOverrides = { ...current };
  if ('role' in update) {
    if (update.role === null || update.role === undefined) delete next.role;
    else next.role = update.role;
  }
  if ('contentType' in update) {
    if (update.contentType === null || update.contentType === undefined) {
      delete next.contentType;
    } else {
      next.contentType = update.contentType;
    }
  }
  const normalizedNext = normalizeClassificationOverrides(next);
  if (sameOverrides(normalizeClassificationOverrides(slide.classificationOverrides), normalizedNext)) {
    return slide;
  }
  const { classificationOverrides: _previous, ...rest } = slide;
  return normalizedNext ? { ...rest, classificationOverrides: normalizedNext } : rest;
}

export function setClassificationOverrideInLibrary(
  repository: SlideRepository,
  slideId: string,
  update: ClassificationOverrideUpdate,
  now: Date = new Date(),
): SlideRepository {
  const slide = repository.slides.find((entry) => entry.id === slideId);
  if (!slide) return repository;
  const next = applyClassificationOverride(slide, update);
  if (next === slide) return repository;
  return {
    ...repository,
    slides: repository.slides.map((entry) => (entry.id === slideId ? next : entry)),
    updatedAt: now.toISOString(),
  };
}

/** Applies one manual override update to several slides in a single action. */
export function setClassificationOverridesInLibrary(
  repository: SlideRepository,
  slideIds: readonly string[],
  update: ClassificationOverrideUpdate,
  now: Date = new Date(),
): SlideRepository {
  const ids = new Set(slideIds.map((id) => id.trim()).filter((id) => id !== ''));
  if (ids.size === 0) return repository;
  let changed = false;
  const slides = repository.slides.map((slide) => {
    if (!ids.has(slide.id)) return slide;
    const next = applyClassificationOverride(slide, update);
    if (next === slide) return slide;
    changed = true;
    return next;
  });
  if (!changed) return repository;
  return { ...repository, slides, updatedAt: now.toISOString() };
}
