import type { Slide, SlidePreview, SlideSource, SlideVersion } from '../types.ts';
import { currentVersion } from '../selection.ts';
import { resolvedVisual } from '../classify.ts';
import {
  thumbnailRasterProfile,
  type ThumbnailRasterProfile,
} from './profile.ts';

export { THUMBNAIL_CACHE_FORMAT_VERSION } from './profile.ts';

export const THUMBNAIL_CACHE_KEY_PREFIX = 'thumb';

export interface ThumbnailKeyOptions {
  /** Raster profile embedded in the key; defaults to current device profile. */
  profile?: ThumbnailRasterProfile;
  formatVersion?: number;
  rasterWidth?: number;
  quality?: number;
}

type KeyOptionsArg = ThumbnailKeyOptions | number | undefined;

function normaliseOptions(options: KeyOptionsArg): ThumbnailKeyOptions {
  if (typeof options === 'number') return { formatVersion: options };
  return options ?? {};
}

function fnv1a(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Stable 16-hex content fingerprint for source-less slide versions. */
export function hashThumbnailContent(value: string): string {
  return fnv1a(value, 0x811c9dc5) + fnv1a(value, 0x7fed2f19);
}

function previewFingerprint(preview: SlidePreview | undefined): string {
  if (!preview) return 'no-preview';
  // Preview JSON includes geometry and any captured inline image data, so a
  // changed capture changes the cache key without keeping a second copy.
  return hashThumbnailContent(JSON.stringify(preview));
}

interface ResolvedKeyProfile {
  width: number;
  qualityPercent: number;
  formatVersion: number;
}

function resolveKeyProfile(options: KeyOptionsArg): ResolvedKeyProfile {
  const parsed = normaliseOptions(options);
  const base = parsed.profile ?? thumbnailRasterProfile();
  const formatVersion =
    parsed.formatVersion !== undefined && Number.isFinite(parsed.formatVersion)
      ? Math.max(1, Math.floor(parsed.formatVersion))
      : base.formatVersion;
  const width =
    parsed.rasterWidth !== undefined && Number.isFinite(parsed.rasterWidth)
      ? Math.max(1, Math.round(parsed.rasterWidth))
      : base.width;
  const quality =
    parsed.quality !== undefined && Number.isFinite(parsed.quality)
      ? parsed.quality
      : base.quality;
  const qualityPercent = Math.max(1, Math.min(100, Math.round(quality * 100)));
  return { width, qualityPercent, formatVersion };
}

/**
 * Cache key for a version backed by immutable imported deck bytes. The same
 * deck id, slide index, raster profile and format version always map to the
 * same key, so reloads, virtualized remounts and restored copies hit cache.
 */
export function thumbnailCacheKeyForSource(
  source: SlideSource,
  options: KeyOptionsArg = {},
): string {
  const { width, qualityPercent, formatVersion } = resolveKeyProfile(options);
  const deckId = encodeURIComponent(source.deckId);
  return `${THUMBNAIL_CACHE_KEY_PREFIX}:v${formatVersion}:w${width}:q${qualityPercent}:src:${deckId}:${source.index}`;
}

/**
 * Cache key for one slide version. Source-backed versions depend on immutable
 * deck identity + index + raster profile; source-less versions depend on slide
 * identity, version identity/content, preview hash, resolved visual and image
 * label. Unrelated state (tags, selection, filters, other slides) is excluded.
 */
export function thumbnailCacheKey(
  slide: Slide,
  version: SlideVersion = currentVersion(slide),
  options: KeyOptionsArg = {},
): string {
  const parsed = normaliseOptions(options);
  const source = version.source;
  if (source) return thumbnailCacheKeyForSource(source, parsed);

  const { width, qualityPercent, formatVersion } = resolveKeyProfile(parsed);
  const resolved =
    version === currentVersion(slide)
      ? resolvedVisual(slide)
      : resolvedVisual({ ...slide, versions: [version] });
  const content = JSON.stringify([
    formatVersion,
    width,
    qualityPercent,
    slide.id,
    version.version,
    version.updatedAt,
    version.title,
    version.body,
    previewFingerprint(version.preview),
    resolved,
    slide.imageLabel ?? '',
  ]);
  return `${THUMBNAIL_CACHE_KEY_PREFIX}:v${formatVersion}:w${width}:q${qualityPercent}:slide:${encodeURIComponent(slide.id)}:${hashThumbnailContent(content)}`;
}
