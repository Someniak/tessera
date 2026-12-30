# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The release workflow reads the newest `## vX.Y.Z` heading below, tags it, and
publishes a GitHub Release from that section's body. Add a new section at the
top when cutting a release — do not edit a released section.

## v0.3.0 — 2026-12-30

### Features

- Add an **Import review** dry-run drawer before applying picked, dropped or
  folder-scanned decks. It shows new/changed/unchanged counts, side-by-side
  existing/incoming previews for changed slides, tags that will be added
  (marking new vocabulary tags), and skipped files; users can confirm or cancel,
  and **Skip unchanged slides** is checked by default so unchanged matches leave
  versions and explicit version pointers untouched. The dry run reuses the
  shared import matching/equivalence pipeline without mutating the library or
  consuming slide IDs, and cancellation leaves no deck bytes or changelog entry.

- Add per-slide include/exclude checkboxes to **Import review** and click-to-
  enlarge comparison previews; the confirm action reflects only included
  slides while preserving original deck indexing/context for the imported
  subset.
- Add bulk selection actions beside bulk tagging: **Classify** edits role and
  content-type overrides for all selected slides (Keep / Auto / explicit
  values), and **Trash** moves the whole selection to Trash as one undoable
  changelog action. Both persist and sync through the shared override/delete
  ops.
- Parse PowerPoint speaker notes (`notesSlide`) onto each imported version,
  include them in full-text search with weighted indexing, and display them
  read-only in the card **Details** popover and the slide lightbox.
- Add version pins and short annotations in the lightbox version strip and
  toolbar: pinned versions show a star on version chips and cards, notes appear
  in tooltips/details, and edits are recorded in the Changelog. Pin/note
  metadata syncs via a `slide.version.annotate` CRDT op without creating or
  mutating version content.

### Bug Fixes

- Replace the native Tag/Type dropdowns with a custom accessible multi-select
  `MenuSelect` listbox menu (checkbox marks, stays open while toggling options,
  hover/focus states, Arrow/Home/End/Escape keyboard navigation and mobile
  bottom-sheet layout). Tag and Type facets support multiple values (OR within
  a facet, AND across facets), with a visible **Clear filters** button that
  resets all active filters/search/topics.
- Flatten the Filters popover into the toolbar: Hide boilerplate is a direct
  toggle beside the Tag and Type menus in one compact filter group, while Deck
  and Section are removed as filter facets and stay provenance-only. Keep the
  Clear filters control in a permanent slot inside the filter group (disabled
  when no filters are active) so activating filters never shifts the bar.
- Remove the source deck filename from card meta lines, keeping section and
  slide position with deck names reserved for provenance/version history.
- Merge tag management into the header **Tags & Topics** tool as **Topics**,
  **Tags** and **Suggestions** tabs, removing the tag-manager gear button from
  the filter bar and the standalone Tags drawer. Tag-popover review links open
  the Suggestions tab directly.
- Reorganize the library toolbar into a left **selection actions** group
  (`N selected`, Tag, Classify, Trash, Clear) that only appears when slides are
  selected, and a right-aligned **filters & view** side (scope, compact
  tag/type filter group and view controls), with a clear divider and
  wrapping action row on narrower screens.
- Add a permanent card star button for the current version that pins or unpins
  it directly from the card while preserving its version note. Cards also expose
  the compare icon button permanently: multi-version cards open compare mode
  directly, while single-version cards open the slide preview.
- Render **Import review** previews from the real slide package (stored deck
  bytes for existing versions, pending import bytes for incoming slides) instead
  of the simplified geometry fallback, so themes, backgrounds, images, charts
  and tables match the library thumbnails. Pending preview presentations live
  in a separate in-memory cache and are discarded when the review closes.

### Chores

- Ignore `test_data/` in Git.

## v0.2.0 — 2026-12-24

### Features

- Add a compact **Sync now** action to the Workspace panel's Sync folder section
  in connected, syncing and error states. It runs through the existing
  serialized sync queue, flushes pending local edits (`syncLocal`) before
  polling remote layers with a forced collection merge, updates the last-sync
  time and error state, and preserves no-feedback-loop behavior without racing
  polling.
- Show a friendly per-profile device label (for example `Blue Fox 42`)
  generated and stored in localStorage only, never used as identity, in the
  Changelog **Upstream** badge tooltip. Activity entries now sync the label
  alongside the stable `originDeviceId` so other windows see
  `Created in another window or device (Blue Fox 42)`; legacy entries with
  only an id fall back gracefully to a short id, and schema normalization,
  workspace bundle round-trips, sync metadata validation and unit tests cover
  the new field.
- Extend the two-profile browser sync verification to assert that an explicit
  default-version restore (import revised deck, restore an older version as
  current) propagates to the other open profile, classifier and auto-tag
  settings changes propagate live, **Sync now** updates the last-synced state,
  and the **Upstream** badge tooltip shows the friendly device label.
- Consolidate workspace storage UX around the **Sync folder** as the primary
  live/shared multi-person OneDrive/SharePoint/Google Drive/Dropbox option,
  alongside the manual **Workspace bundle** .zip download/import for archive,
  email, manual transfer and Safari/Firefox fallback. Remove the confusing
  single-file **Auto-backup** UI/feature (a whole-file overwrite snapshot that
  suggested live sharing), its state, file-handle persistence helpers,
  header save-status states and storage-banner wording; the header button is
  labelled **Workspace** and the storage banner points to **Workspace options**.
  No network or CSP changes.
- Wire the layered **sync folder** protocol end to end in the browser: a File
  System Access adapter over the strict
  `tessera-sync/workspaces/<id>/ops|snapshots|blobs` layout with create-only
  writes, deterministic workspace manifests, IndexedDB folder-handle
  persistence with permission re-request, per-profile localStorage device
  identity and monotonic seq/HLC persistence, and an unsupported-browser
  fallback for Safari/Firefox. Local imports, tags, renames, versions, version
  deletes, slide/library/tag deletes, classification edits, merges and
  workspace imports emit small immutable op layers; deck bytes write once to
  content-addressed blobs and are restored locally on other clients for
  preview/export. Polling reads only unseen files while visible and on focus,
  ignores junk/temp/partial/unsupported files with retry, folds
  deterministically and merges remote changes into open UIs without reload or
  feedback loops; app settings, explicit default-version pointers, split/return
  markers, Trash payloads, Revert/Forward cursor and shared Changelog activity
  metadata sync through the same CRDT ops/fold/diff pipeline while history
  snapshots, active library choice and UI state stay local. The Workspace panel shows
  connected/needs-permission/syncing/error/unsupported states with reconnect
  and disconnect. `slide.version.remove`, `slide.currentVersion.set`,
  `slide.splitMarkers.set`, settings and activity ops, and additive
  `sourceBlobHash`/`contentHash` version fields were added format-compatibly,
  with adapter/client/concurrency tests and a two-profile browser convergence
  check behind the verify harness.
- Add the **Topics explorer**: a header Tools panel that ranks salient phrases
  from current slide titles/body text immediately after import with no tags;
  ranked chips show slide counts, hover/focus previews of matching slides,
  pressed/active state and screen-reader labels. Clicking toggles topic filters
  that intersect with AND semantics, appear as individually clearable active
  chips with clear-all, compose with search/tag/type/scope/deck/section/hide-
  boilerplate filters and Reset, and offer **Select all visible** for the
  current result. Extraction/ranking stays offline, deterministic and
  boilerplate-suppressed, while topic-to-tag suggestions remain internal.
- Auto-create normalized, deduplicated library tags from meaningful PowerPoint
  section names on import and apply each section's tag to every slide in that
  section with `section` provenance and score 1; ignored/placeholder names
  (configurable list defaulting to `Untitled`, `Untitled Section`,
  `Default Section`, plus blank, numeric-only and generic `Section 1`/`Slide 1`
  style names) are dropped entirely with no tag or suggestion, repeated or
  re-matched sections reuse one deterministic tag, re-imports stay idempotent,
  manual tags and dismissals still win, and decks without sections fall back to
  the existing signals. Settings adds a section auto-tagging toggle (default
  on; when off section names stay suggestions) and an editable ignored-names
  list, persisted locally and round-tripped through workspace bundles.
- Add a **Needs review** review inbox and a **Review suggestions** section in
  Assistant: slides with no applied tag (including slides carrying only
  low-confidence suggestions) lead under **Needs review** and in the tag filter
  instead of "Untagged", while tagged slides still list once under their primary
  tag. Pending tag suggestions live in Assistant (library-wide, Needs review
  slides first) with slide thumbnails/titles, visible signal reasons and
  one-click Accept/Create and Dismiss actions, keyboard accessible; cards stay
  clean with no inline suggestion chips. Accepting still creates a proposed tag
  when needed, both actions update Assistant and slide groups immediately, and
  snapshots/dismissals persist across re-imports. The tag popover and Tags
  drawer suggestion inbox continue to work as before.
- Start new libraries with an **empty tag vocabulary** instead of four
  hardcoded default tags; vocabulary grows from user actions, accepted
  suggestions and section evolution. Existing libraries keep their stored tags
  and workspace/schema compatibility is unchanged.
- Add durable per-library **Trash** and **Changelog**: deleting a slide (or its
  only version) moves the full slide into Trash with an immediate Undo toast;
  deleting one version moves the current pointer to the nearest active version;
  restore returns slides to their original position/order, restores versions to
  their original number or a fresh number if reused, and restores orphaned
  versions as new single-version slides. Merged-away duplicates also land in
  Trash. Empty trash permanently removes payloads and records a permanent
  boundary in the changelog.
- Add changelog **Revert** and **Forward** navigation: grouped actions step as
  one operation, rewound entries stay visible as Undone, forward reapplies
  reverted steps, a new action after reverting starts a new branch, and steps
  before an Empty trash boundary stay permanently locked. Trash, changelog and
  revert/forward state persist locally and round-trip through workspace bundles.
- Record every library action in the Changelog: imports, tag create/rename/
  alias/delete/add/remove/accept/dismiss, classification overrides, version
  restores, splits/returns, keep-separate decisions, settings updates and the
  existing trash/merge actions append timestamped kind-tagged entries with
  revertible history; synced clients receive the same actual action entries
  (and activity removals on Undo) through lightweight CRDT activity ops while
  each client attaches its own local history snapshots for revert/forward.
- Add immediate **Undo** actions for imports, duplicate merges, tag-suggest
  passes, split/return, restores and deletions, restoring the exact previous
  collection including any tags created or updated by that action.
- Add the slide **lightbox**: page through the filtered library with arrow keys
  or previous/next controls, browse the version strip and deck history with
  per-deck counts and active-deck highlighting, compare any two versions with
  before/after panes plus matched-shape geometry highlight boxes and a
  line-level text diff fallback, restore any older version as current without
  renumbering or deleting newer versions, split a version into a new
  single-version slide (marking the source moved off in gray and supporting
  return unless changed/merged), and open the lightbox directly in compare
  mode from multi-version cards.
- Add offline **duplicate review and merge** inside Assistant: title-weighted
  body similarity with deck-aware thresholds, complete-link clustering with
  boilerplate exclusions, confidence/similarity/shared-term/deck-version
  provenance and candidate diffs; merge appends duplicate version histories,
  combines tags/suggestions/dismissals/overrides into one slide; keep-separate
  persists symmetric exclusions across reloads and workspace bundles.
- Add the **Selection Assistant**: live toolbar warning badge, more-like-this
  candidates with match reasons and one-click Add, non-blocking warnings for
  selected near-duplicates, boilerplate roles and mixed page sizes with resolve
  hints, missing-tag/salient-phrase coverage ideas with sample Add, deferred
  duplicate computation and work skipped while closed; the Export drawer
  surfaces the same warnings/hints without blocking export.
- Make selection and **export composition** one ordered working set: checking a
  card appends to order, the Export panel lists the ordered selection, supports
  drag-and-drop and keyboard move up/down reordering, remove, clear and
  session-only order without changing pool numbers or slide content.
- Add the unified **tag manager** and tagging workflow: library-owned tags with
  aliases, Tags and aggregated Suggestions tabs, suggestion counts/signals and
  scores, accept/create/dismiss actions, duplicate normalised-name rejection,
  delete confirmation and complete purge from slides/suggestions/dismissals; a
  shared tag popover on cards, group headers and bulk selection supports search,
  partial states, quick create-and-add and up to four suggestions; cards show
  removable chips (manual vs dashed auto provenance with signal tooltip), bulk
  and group actions work across selection/groups including Needs review, and
  Suggest tags for slides needing review runs vocabulary/similarity/topic signals
  with Undo. All tag vocabulary and provenance persists.
- Add deterministic offline **slide classification and source context**:
  version roles (title/agenda/divider/content/closing/legal/team) and content
  types (text/chart/table/image/kpi/quote) with confidence and evidence
  signals from OOXML cues, preview geometry, deck position and text patterns;
  manual Details overrides for role/content type with Reset to Auto; source
  deck, section, index, deck length and neighbour titles; card meta line and
  tooltips; Filters popover for Deck and Section plus Hide-boilerplate;
  Settings configurator for boilerplate roles with Reset defaults. Boilerplate
  stays searchable while hidden; settings and overrides persist and round-trip.
- Add zero-question **import** via one header Import menu with Files and
  recursive Folder scan (`showDirectoryPicker` where available, fallback
  `webkitdirectory` picker), drag-and-drop, sorted path order, skipping hidden
  folders, non-presentations and Office temp files; presentation relationship
  order resolution; content-aware version identity via slide XML part
  fingerprint plus captured-preview equivalence; automatic version append on
  high-confidence title/body similarity with deck-aware thresholds and
  near-tie/exclusion guards; medium-confidence or unmatched slides appended as
  new; deterministic offline auto-tagging from sections, divider propagation,
  vocabulary aliases, TF-IDF similarity and corpus topic suggestions where only
  PowerPoint sections auto-create normalized tags and other signals stay
  suggestions; manual tags win and dismissed suggestions persist; one batch
  summary toast with Undo for the exact pre-import collection.
- Add lazy full-text **search** with a cached BM25 index, stopword-only/blank
  query fast paths, ranked snippets, deferred query input, per-object tokenized
  text caching and highlights.
- Add topic extraction and internal tag-suggestion source: title-weighted
  TF-IDF salient phrases cached per version, boilerplate/repeated-template
  suppression, deterministic idempotent suggestions capped per slide, and
  preservation alongside section/divider/vocabulary/similarity suggestions.

### Storage & performance

- Persist the extended library model in IndexedDB and workspace bundles:
  trash payloads, changelog activity, history base/cursor snapshots,
  keep-separate duplicate pairs, classifier settings, tag aliases/provenance/
  suggestions and version classification/source metadata; workspace import
  remaps slide and deck ids across trash and history snapshots and bundles
  decks referenced only by trashed or historical states.
- Add a disposable per-device raster thumbnail cache in IndexedDB
  `tessera-thumbnails`: DPR/card-size-aware WebP/JPEG encoding via
  OffscreenCanvas with canvas fallbacks, cache keys tied to deck/source or
  slide version content and raster settings, bounded 300-entry/48 MB LRU
  eviction, bounded hot/warm object-URL memory caches, idle pre-warming with
  tab-visibility/scroll pausing, and conservative pruning; derived cache data
  never enters libraries, bundles or sync.
- Add two-tier thumbnail loading: captured geometry near a 480px window and
  live rendered raster only near 160px with time-sliced scheduler priority,
  lazy per-deck package parsing and symbol-bullet normalisation before computed
  style queries.
- Add large-library card virtualization: viewport plus adaptive overscan
  (70% viewport height, clamped 400–800px), row-only mounting in grouped,
  ungrouped, ranked search, grid and list layouts, measured content signatures,
  focus/popover pinning, top/bottom spacers and status announcements; persistent
  bounded 400-entry localStorage row-height LRU avoids reload jumps while fresh
  measurements win; 48-card paged fallback when observers are unavailable.
- Keep small libraries fully mounted (virtualization starts above 48 slides)
  and avoid scroll-heavy paint work via opaque sticky controls, reduced
  shadows/transforms, passive rAF-throttled scroll tracking, coalesced layout
  measurement and batched rendering.
- Structurally share library and trash/changelog history snapshots, bound
  parsed presentation caching with an LRU, and prune unreferenced deck bytes,
  stored deck rows and parsed presentations.
- Move `.pptx` import parsing (`readPptx`) and deck export zipping
  (`buildDeck`, including lossless splicing) into inline Web Workers through a
  shared request/fallback helper: multi-file imports parse in one worker while
  preserving input order, file names, per-file failures and untouched original
  bytes for persistence/export, and export workers keep `BuiltDeck` fields and
  mixed-size lossless behaviour identical. Workers unavailable or failing fall
  back to the same main-thread code path.
- Downscale captured preview media before storing it as base64: preview image
  shapes use a browser-safe `createImageBitmap`/`OffscreenCanvas` path with a
  DOM canvas fallback to bound raster images to a 640px long edge (WebP with
  JPEG/PNG fallback, aspect ratio preserved), skip already-small/vector/
  unsupported images, and fall back verbatim when raster APIs are unavailable.
  Pure header parsing handles PNG/JPEG/GIF/WebP/BMP dimensions without real
  canvas in tests; original `.pptx` bytes stay untouched for lossless export
  and thumbnails, while preview JSON, sync blobs/layers and stored collections
  shrink.
- Stop recording unused in-memory `library.snapshots` on app mutations and
  imports; changelog `activity[].history` plus `historyBase`/`historyCursor`
  already drive persisted/synced revert/forward. Legacy snapshot arrays stay
  `[]` across load, workspace and sync normalization, dead snapshot copying is
  removed, and `snapshot`/`recordSnapshot`/`restoreSnapshot` remain exported
  only for compatibility/tests.
- Add `npm run benchmark` (`scripts/benchmark.mjs`) and a large image-heavy
  deck baseline: on a generated 10-slide/1600×900 shared-JPEG deck, preview
  JSON fell 8.27 MB → 197 KB (−97.6%), in-memory collection JSON 16.55 MB →
  201 KB (−98.8%), snapshots 1 → 0, with parse time 145 ms → 371 ms from
  in-browser preview downscaling (import after parse ~0.5 ms).

### Infrastructure

- Add the pure sync folder protocol core in `src/lib/sync/`: strict
  append-only `tessera-sync/workspaces/<id>/` layout with immutable op layers,
  compacted CRDT snapshots and SHA-256 content-addressed deck blobs; strict
  filename scanner that ignores hidden/temp/lock/conflict-copy files; canonical
  JSON serialisation and deterministic hashing; HLC clocks, OR-Set/LWW folds,
  partition/reorder/skew/snapshot convergence and format-version compatibility
  diagnostics; documented in `docs/sync-format.md` and tested with CRDT/fold/
  directory/soak suites; wired into the browser app via the sync folder adapter
  and client above.

### Refactoring

- Consolidate tool panels into one shared responsive side drawer with accessible
  headers and modal/narrow-screen behaviour, replacing the old import dialog
  with the header Import menu and moving export composition controls into the
  shared tools surface.
- Extract pure helper modules for pagination, virtualization, row heights,
  toolbar state, topics/topic tags, duplicate detection, tags/auto-tagging,
  classification, text/search, version diffing, thumbnails and sync so UI and
  tests share deterministic offline logic.

### Fixes

- Resolve each slide's theme colours and master colour map through its
  layout → master → theme relationships instead of picking the first theme and
  master in zip entry order. Re-saving or renaming a deck can reorder zip
  entries (as in the `aptia` deck pair), which previously gave unchanged slides
  different resolved colours and appended duplicate versions while slides with
  real text or geometry edits still created versions as expected.
- Treat previews that differ only in text-run splitting or default style/color
  normalization as equivalent when XML hashes differ, so re-importing a
  renamed/resaved deck does not append duplicate versions for unchanged slides
  (real geometry/color/text differences still create versions).
- Fall back to direct sync-folder writes when `FileSystemFileHandle.move()`
  rejects with `NotAllowedError` (seen on some OneDrive/cloud folders) instead
  of surfacing a Sync error; the staged temp file is removed and create-only
  semantics still hold.
- Condense the Settings drawer: boilerplate roles render in a compact
  two-column checkbox grid with descriptions moved to tooltips/screen-reader
  text, shorter hints, tighter card spacing and a smaller ignored-names field,
  keeping settings reachable without scrolling through tall cards.
- Propagate synced Undo actions correctly: slide delete Undo/Trash restore,
  merge undo and split-return undo emit an explicit `slide.restore` op so
  tombstoned slides revive on other clients, with target version/tag/metadata
  reversals for merge undo and deterministic LWW delete/restore convergence;
  restoring a tombstoned slide also reconciles edits made before its delete.
- Sync all remaining app changes through the shared protocol: explicit default
  version selection (content-keyed LWW, safe across concurrent version
  appends), split/return `splitFrom`/`movedOffTo` markers, classifier and
  auto-tag settings, per-library Trash payloads, the Revert/Forward cursor and
  Changelog activity entries. Actions performed in one window appear with their
  real message/kind in other windows' Changelogs marked with an **Upstream**
  badge (tracked by origin device id), and remain revertible/forwardable; local
  Undo removes the synced entry and restores content, Trash and cursor state
  consistently.
- Show the lightbox delete action for single-version slides so deleting the
  only version still moves the slide to Trash.
- Keep small libraries fully mounted by limiting row virtualization to large
  libraries, and tighten the 900px header layout to prevent horizontal
  overflow.

### Tests

- Add unit coverage for history trash/revert/forward, duplicates, classifier
  roles/content types, tags and suggestions, topic extraction, BM25 search,
  import/ingest/folder scanning, version diff/split/restore, thumbnails/cache,
  virtualization/row heights, assistant selection logic, and sync HLC/CRDT/fold/
  directory/soak semantics.
- Expand Playwright verification across lightbox compare/split/return, ordered
  export, file/folder import and Undo, tag manager and suggestions, filters,
  duplicate merge/keep-separate, trash/changelog/revert/forward, assistant
  warnings/coverage, workspace bundle round-trips, the Workspace panel’s sync
  folder + workspace bundle presentation without auto-backup controls,
  responsive overflow, virtualized large library offloading/focus pinning and
  IndexedDB persistence.

### Documentation

- Record proposed next features in `todo.md`: import review/dry-run, bulk
  non-tagging actions, saved views/smart filters, speaker notes and pinned or
  annotated versions.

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
