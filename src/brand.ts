/**
 * Product identity in one place. Everything user-facing that names or draws the
 * product reads from here, so renaming is a one-line change.
 *
 * `strategist.ts` names the package namespace, which is deliberately separate
 * from the product name: short words are all taken on npm, so the package is
 * namespaced rather than racing for a unique bare name.
 */
export const BRAND = {
  name: 'Tessera',
  /** Short line under the logo / in metadata. */
  tagline: 'Slide intelligence',
  /** Expansion of the metaphor, used on the library screen. */
  blurb:
    'A tile is a slide; the mosaic is the deck. Every slide is versioned, tagged and reusable.',
  /** Repository default display name (this is data, not the product name). */
  libraryName: 'Main library',
} as const;

/** Npm package name. Namespaced so the product name never competes for npm. */
export const PACKAGE_NAME = '@slidetools/tessera';

export type Brand = typeof BRAND;
