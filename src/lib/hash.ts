import type { Slide } from './types.ts';

/**
 * Content-addressed fingerprinting for library states, in the spirit of a git
 * commit hash. We serialise only the parts that define library content — slide
 * identity, order, tags and version bodies — in a stable order, then hash it.
 *
 * The hash is a pure, synchronous FNV-1a variant (two independently seeded
 * passes for 16 hex chars) so it works identically in the browser, in Node and
 * in tests, with no crypto provider or async API.
 */
function serialise(slides: readonly Slide[]): string {
  return JSON.stringify(
    [...slides]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((slide) => ({
        id: slide.id,
        number: slide.number,
        tagIds: [...slide.tagIds],
        visual: slide.visual,
        versions: slide.versions.map((version) => ({
          version: version.version,
          title: version.title,
          body: [...version.body],
        })),
      })),
  );
}

function fnv1a(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Full 16-hex-character content hash for a set of slides. */
export function hashSlides(slides: readonly Slide[]): string {
  const data = serialise(slides);
  return fnv1a(data, 0x811c9dc5) + fnv1a(data, 0x7fed2f19);
}

/** Git-style short hash for display. */
export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}
