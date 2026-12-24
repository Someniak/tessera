# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The release workflow reads the newest `## vX.Y.Z` heading below, tags it, and
publishes a GitHub Release from that section's body. Add a new section at the
top when cutting a release — do not edit a released section.

## Unreleased

### Features

- Add durable per-library Trash and Changelog with slide/version deletion,
  restore, permanent Empty trash, and Revert/Forward navigation that stops at
  permanent-deletion boundaries.
- Add immediate Undo actions for imports, merges, tag suggestions,
  split/return, restores and deletions, so each flow can be rolled back from
  its toast.
- Add a slide lightbox with library paging, a version history strip, deck
  history, compare-versions geometry and text diff highlighting, and restore,
  split, and return-split version actions.
- Add duplicate review and merge inside Assistant with persistent keep-separate
  decisions, plus selection warnings for near-duplicates, boilerplate and mixed
  page sizes, more-like-this suggestions, and tag-coverage ideas.
- Make selection and export composition one ordered working set, with
  drag-and-drop and keyboard reordering, removal, clearing, and session-only
  order separate from pool numbering.
- Add a unified tag manager with Tags and aggregated Suggestions tabs, a shared
  tag popover for cards/groups/bulk selection, tag aliases, bulk tagging, and a
  suggest-tags pass for untagged slides.
- Add offline role/content classification with confidence evidence, manual
  Details overrides, source deck/section context, Deck/Section and
  Hide-boilerplate filters, and a configurable boilerplate-role Settings
  panel.
- Add zero-question Files and Folder import with recursive folder scanning,
  strict content-aware version reuse, and deterministic auto-tagging and topic
  suggestion passes.
- Add lazy full-text BM25 search with ranked snippets.
- Add virtualized card rendering for large libraries with measured row heights,
  a bounded localStorage height cache, and a paged fallback when observers are
  unavailable.
- Add two-tier thumbnails: lazy rendered previews plus a disposable per-device
  IndexedDB raster cache (`tessera-thumbnails`) keyed by source or content and
  raster settings, with bounded memory/object-URL LRUs, eviction, and idle
  pre-warming.
- Persist trash, changelog/revert-forward history, keep-separate decisions,
  classifier settings and tag provenance through local storage and workspace
  bundles, remapping trash, history snapshots and deck references on import.

### Infrastructure

- Add the pure sync folder protocol core for append-only multi-device layers,
  CRDT snapshots, and content-addressed blobs; it is documented and tested but
  not yet wired into the browser UI.

### Refactoring

- Consolidate tool panels into shared responsive side drawers with consistent
  accessible headers, replacing the old import dialog with the header Import
  menu.

### Fixes

- Show the lightbox delete action for single-version slides so deleting the
  only version still moves the slide to Trash.
- Keep small libraries fully mounted by limiting row virtualization to large
  libraries, and tighten the 900px header layout to prevent horizontal
  overflow.

### Tests

- Add unit coverage for history trash/revert, duplicates, classification,
  tagging, search, import, thumbnails, virtualization, row heights, and sync
  CRDT semantics.
- Expand browser verification across lightbox/split, ordered export, import,
  tagging, filtering, duplicates, trash/revert/forward, assistant, workspace,
  virtualization, and persistence flows.

## v0.1.4 — 2026-12-11

### Features

- Lossless export: imported slides keep their original OOXML part, and export
  copies the slide, layout, master, theme, media and related parts into the new
  package. The slide XML is byte-identical to the source, so PowerPoint renders
  the exported slide exactly as imported.
- Render card thumbnails from the original package in the browser with
  `@aiden0z/pptx-renderer` (pure JavaScript, no WebAssembly, no server).
- Map Wingdings/Symbol bullet glyphs to Unicode arrows and checks in previews.
- Flag exports that mix decks with different page sizes.
- Condense the library title, counts, filters and view controls into one sticky
  bar, reclaiming roughly 200px of vertical space above the first card row.
- Persist the library collection and original imported `.pptx` bytes in
  IndexedDB, so libraries, thumbnails and lossless export survive a reload.
- Add portable workspace bundles (`.zip`) with export/import, preserving the
  original `.pptx` bytes for lossless export and previews. Import adds the
  bundle’s libraries without replacing existing work.
- Add optional auto-backup to a local file through the File System Access API,
  suitable for a OneDrive/SharePoint-synced folder; the app stays offline.
- Add library rename and delete in the Workspace panel, with confirmation and a
  guard that keeps at least one library.
- Add `?fresh=1` to start empty and disable persistence; browser tests use it
  so every run is isolated.
- Add `todo.md` with the remaining import and snapshot performance work.

### Fixes

- Importing a deck no longer discards everything except title and body text.
- Never overwrite unreadable saved data. Show a recovery banner with download,
  start-fresh and backup actions, and pause local saving until resolved.
  Browser storage that is unavailable gets the same backup path.
- Keep save and backup status in one place — the header Workspace button.
  Browser saving stays quiet; auto-backup shows Backup on/Saving plus permission
  and error states. Status is icon-led and does not rely on color.
- Guard workspace imports against concurrent edits, and flush pending local
  changes when the tab is hidden or closed.
- Recover auto-backup when the file moved or permission was lost; warn before
  overwriting an existing file and offer a new-file action.
- Replace an untouched empty default library when restoring a workspace.

### Refactoring

- Make the Workspace panel a modal sheet with a backdrop, focus trap and focus
  restore on narrow screens; add visible focus handling to docked drawers.
- Build workspace zips in an inline worker (`worker-src blob:`) with a
  main-thread fallback.
- Improve panel contrast and live status announcements, and make save/backup
  status icon-led so it is readable without relying on color.

### Tests

- Add lossless-export unit tests and end-to-end checks that exported slide XML
  is byte-identical to the imported slide.
- Move unit tests, fixtures and setup into `src/test/`, mirroring `src/lib`.

### Notes

- Library snapshots are not persisted yet; per-slide version history is.

## v0.1.3 — 2026-12-11

### Infrastructure

- Enforce a strict Content-Security-Policy on the shipped page and inline the
  favicon, so the bundle has no off-origin asset references.
- Add `npm run check:bundle` to fail the build when `dist/index.html` contains
  network APIs, external references, or a weaker policy.
- Add `npm run verify:offline`: the full browser suite runs inside a
  loopback-only network namespace while tcpdump proves zero non-loopback
  packets, and CI uploads the proof.
- Ignore the `.opencode/` runtime directory.

## v0.1.2 — 2026-12-10

### Features

- Render imported slides from captured geometry: shape positions, text runs,
  fills, embedded images and tables now drive the card thumbnail, so the pool
  shows the original slide instead of a generic placeholder.
- Open import and export in docked side panels rather than modal dialogs, so
  the workspace stays visible and every control stays clickable.
- Replace the native library `<select>` with a styled dropdown.

### Fixes

- Prevent horizontal overflow on narrow screens after simplifying the header.

### Refactoring

- Remove the left rail and its Settings entry, move the brand into the header,
  and drop the snapshot hash chip.

## v0.1.1 — 2026-12-09

### Fixes

- The production build is now a single self-contained `index.html` with the
  JavaScript and CSS inlined. Previously the bundle referenced `/assets/*.js`
  and `/assets/*.css` from the filesystem root, so opening `index.html` from
  disk failed with "Not allowed to load local resource" and then with a
  `file://` CORS error, because browsers refuse to load module scripts and
  stylesheets over `file://`. The built artifact now works both served over
  HTTP and opened directly from disk, which is how the downloadable site
  artifact is normally used.

### Infrastructure

- CI's bundle guard now asserts the single-file shape (no `dist/assets/`, an
  inlined module script and style, and no root-absolute asset URLs) instead of
  requiring `dist/assets/*.js` and `*.css`.

## v0.1.0 — 2026-12-09

### Features

- Slide pool with per-slide topic tags. A slide is the owned artifact — it has
  an id, tags, a visual type and its own append-only version history — while a
  deck exists only as export output.
- Grouping by primary tag, with secondary tags shown as chips and still
  matchable by the tag filter. Untagged slides collect in a trailing group.
- Flat "Ungrouped" view for scanning the whole pool as one list.
- Selection: per-tag select all/clear, All/Selected filters, tag and type
  filters, title search, and grid or list layouts.
- Export composes the selection into a real `.pptx`, written as hand-rolled
  OOXML over jszip, in either latest-only or every-version-oldest-first mode,
  with an editable file name.
- Import reads `.pptx` files by drag-and-drop or picker, resolves slide order
  through `presentation.xml` relationships rather than filenames, and extracts
  title and body text.
- Import can file slides under a chosen tag, at a chosen position, and either
  append versions to slides whose title already exists or add them as new
  slides.
- Versions view lists every slide with more than one version, newest first,
  with a line diff against the previous version.
- Restoring an older version appends it as a new version instead of deleting
  the versions in between, so history stays append-only and a restore is
  itself undoable.
- Brand identity centralized in `src/brand.ts`, with a mosaic mark and a
  matching favicon, so renaming is a single edit.

### Infrastructure

- GitHub Actions CI runs typecheck, unit tests, the production build and both
  Playwright verification suites, then publishes the built bundle as a
  downloadable artifact.
- Release workflow derives the tag and GitHub Release from this changelog and
  attaches the same bundle.

### Documentation

- `README.md` describes the pool-to-deck model, features, layout and scripts.
- `CONTRIBUTING.md` pins the invariants (pool ownership, append-only history,
  export order) and lists the known gaps.
- Reference screenshots in `docs/screenshots/`.

---
