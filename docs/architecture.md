# Tessera architecture and reference

Detailed implementation notes for the slide pool, storage, sync protocol,
import/export pipeline and browser verification. For the overview, start with
[the README](../README.md).

A flat **slide pool** with composable export. Slides are the owned, versioned
artifacts; a deck is just a one-off composition you assemble when exporting.
React + TypeScript + Vite, no backend.

## Model

```
SlideRepository ──owns──► Slide ──history──► SlideVersion
                              │
                              └── tags (durable vocabulary)

selected Slide ids ──planExport()──► deck ──► .pptx
```

- **Slide** is the unit of ownership. It has an id, one or more tags, a
  visual type, and an append-only version history. A slide exists whether or not
  it has ever been exported.
- **SlideRepository** is the flat pool and the source of truth. Imported slides
  are *filed* here, not into a deck.
- **Tag** is a durable vocabulary label for browsing, grouping and search. It
  implies no order — slides are not chapters of a narrative, they are reusable
  pieces. Deck filename metadata stays internal provenance rather than a
  top-level filter or card label, while meaningful PowerPoint section names
  are normalized into tags on import because they are the author's own
  taxonomy.
- **Suggestion** is a proposed tag awaiting a decision. Divider titles,
  vocabulary, similarity, topic phrases and (when section auto-tagging is off)
  section names can suggest labels, but otherwise new tags are only created by
  the user or by accepting a suggestion.
- **Deck** is derived, never stored. `planExport()` resolves a selection into an
  ordered set of slides, and that is the only place a deck exists.

Each slide is listed once, under its primary (first manual, otherwise strongest
auto) tag, so the pool reads as distinct slides rather than duplicates. A
slide's other tags stay visible on the card and still match the tag filter.
Slides with no applied tag (including slides that only carry pending
suggestions) appear first under **Needs review**, which is also available from
the tag filter. The **Grouped / Ungrouped** toggle flattens the pool entirely
when you would rather scan it as one list.

Consequences worth knowing: exporting a subset never removes or rewrites the
slides left out; the same slide can appear in any number of exported decks; and
re-importing a slide whose title already exists appends a version instead of
duplicating the slide.

### Workspace layout

The dark header stays for library switching, search, file actions, and the
**Workspace**, **History**, **Import**, **Tags & Topics**, **Assistant**, **Settings**
and **Export** buttons (Assistant and Export carry count/warning badges;
History shows the trash count). Below it, a sticky library bar groups
controls into a left **selection actions** group (`N selected`, Tag selected,
Classify, Trash, Clear) that only appears when a selection exists, and a
right-aligned **filters & view** side — **scope** (All slides / Selected), a
single compact **filter group** (multi-select custom Tag and Type menus,
a Hide boilerplate toggle and a fixed-slot **Clear filters** button enabled
only when filters are active), and **view** (Grouped/Ungrouped and grid/list).
Only filters live in the filter bar; tag management and topic exploration share
the header **Tags & Topics** tool. Only one
right-hand tools panel is mounted at a time and it starts closed, so the grid
stays at the top of the page. On wide screens it is a fixed side sheet anchored
directly beneath the dark header that slides over the right edge (including the
library bar on that side) without reflowing or shrinking the card grid; its
close button sits in the panel heading so tabs are not repeated. On narrow
screens the panel becomes a modal overlay sheet with its own tab strip.
Card action icons (Tag, Details, Compare versions when multi-version, Move to
trash) stay compact in a subtle action group and are always visible on
touch/narrow layouts. There is no separate shortlist:
the checkbox selection is the ordered export composition. Export and Workspace
drawers also slide over the right edge directly beneath the
fixed dark header (covering the library bar on that side), so the header buttons
never move or reflow; they close the tools panel so two right-hand surfaces
never fight for the same edge.

![The slide library](screenshots/workspace.png)

## Run

```sh
npm install
npm run dev        # http://localhost:5173
```

Requires Node 20+. No backend and no config. Data stays in the browser.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Type-check, then bundle to `dist/` as a single `index.html` |
| `npm run preview` | Serve the production bundle on port 4173 |
| `npm test` | Unit tests (Vitest) |
| `npm run check:bundle` | Fail if `dist/index.html` can reach the network |
| `npm run verify:ui` | End-to-end checks against `npm run preview` (Playwright) |
| `npm run verify:offline` | Full browser suite inside a loopback-only network namespace |
| `npm run benchmark` | Browser benchmark for a generated 10-slide image-heavy deck (parse/import time and stored size) |

`verify:ui` accepts `PREVIEW_URL` to target a different port.

## No network access

The shipped page makes zero network requests, and CI proves it two ways:

- **Static guard** — `npm run check:bundle` runs after the build and fails on an
  off-origin `src`/`href`, a `fetch`/`WebSocket`/XHR symbol, an external CSS
  asset, or a CSP that differs from the expected policy.
- **Runtime proof** — `npm run verify:offline` runs the full Playwright suite
  inside a Linux network namespace that has only loopback. tcpdump captures
  every interface for the whole run and the script fails on a single
  non-loopback packet. The proof text and raw `.pcap` land in `tmp/offline/`.

The bundle carries this policy in a `<meta http-equiv="Content-Security-Policy">`:

```
default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
img-src data: blob:; font-src data:; worker-src blob:; connect-src 'none';
form-action 'none'; object-src 'none'; base-uri 'none'
```

`worker-src blob:` covers the inline workers that build workspace zips, parse
imported `.pptx` files and build exported decks; it allows a local blob worker,
not a network worker.

The dev server strips the tag (it needs same-origin modules and the HMR socket);
the production build keeps it. `frame-ancestors` and `sandbox` are ignored in a
meta tag, so they are not listed.

This guarantees the *page* cannot fetch anything. It does not control the
browser itself: in normal use the browser may still update or send telemetry on
its own channel. If the requirement is that the *process* cannot reach the
internet, run it on a host or VM with no route out — `verify:offline` shows the
app is fully functional in exactly that environment.

Workspace bundle export/import and the sync folder only touch local files; any
OneDrive, SharePoint, Google Drive or Dropbox sync runs outside the app, so the
offline guarantee is unchanged.

## Features

**Browse & select** — the pool grouped by tag (or flattened with
Grouped/Ungrouped), tag select all/clear, All/Selected scope, multi-select
custom Tag and Type filter menus, a Hide boilerplate toggle and a fixed-slot
**Clear filters** button enabled when any filter is active, the header
**Tags & Topics** tool with **Topics**, **Tags** and **Suggestions** tabs and
intersecting topic filter chips, search, and grid or list layout. Cards keep the
thumbnail, title, version/time, a single muted source-context + classification
meta line (without the source deck filename), and removable tag chips;
hovering a thumbnail shows a larger floating
preview beside the card, and clicking the picture opens a lightbox dialog with
arrow-key and subtle previous/next buttons to page through the current library
order (click the title/meta area or checkbox to select). Slides without applied
tags collect under the leading **Needs review** group, also available from the
tag filter. Large libraries use row-based card
virtualization: only cards in the viewport plus adaptive overscan (70% of
viewport height, clamped to 400–800px) stay mounted (grouped, ungrouped and
ranked search; grid and list rows), with measured row heights keyed by layout,
column count/effective column width and row content signature, persisted in a
bounded 400-entry LRU localStorage cache and reused as initial heights so
reloads avoid spacer jumps while fresh measurements still win. Height-preserving
top/bottom spacers keep scroll position stable. Focused cards and open popovers stay mounted until focus
leaves. A polite status reports "Showing X–Y of Z"; when IntersectionObserver
or ResizeObserver is unavailable the picker falls back to 48-card paging with a
visible "Load more slides" button. Virtualized rows paint and measure normally
(the non-virtual paging fallback still uses `content-visibility: auto` with
remembered intrinsic sizes): row height reports are coalesced into one re-layout
per batch, and the passive rAF-throttled scroll listener tracks scroll offset in
a ref and commits React state only when the mounted row window changes. The
sticky library bar uses an opaque background instead of backdrop blur, and card
hover changes border colour without transform/shadow transitions to keep scroll
frames paint-light; cards also drop the resting box shadow and action/check
transitions for cheaper per-row paint.

Thumbnails use two tiers: captured geometry previews mount in a 480px near
window, while real `pptx-renderer` output only activates within 160px of the
viewport (visible cards get priority over deferred overscan cards in the shared
time-sliced render scheduler). Deck packages parse lazily once per deck and
symbol-bullet normalisation checks inline font families before any computed
style query.

**Version compare** — the slide lightbox (opened by clicking a slide picture)
shows the all-versions strip, a **Decks** history row with per-deck version
counts (active deck highlighted, clickable to jump), and a **Compare versions** mode.
Each version can be starred/pinned and given a short annotation note in the
lightbox; pinned versions carry a star in the strip and cards have a permanent
star button to pin/unpin the current version, notes show in tooltips and card
details, and both sync through the shared annotate op.
with before/after panes, base/compare selectors and a toggleable change
highlight. When both versions carry captured preview geometry, matched shapes
are diffed into normalized highlight boxes (added, changed, moved, removed);
otherwise a line-level text diff is shown. The current/default version is marked
green on its version chip, and symbol buttons offer **restore** (make that
existing version current without deleting or renumbering any newer versions),
**split** (fork the viewed version into a new independent single-version slide,
marking the source version gray as **moved off** with an option to return it
unless the split slide has since gained versions or been matched/merged away)
and **compare** as symbol buttons separated from the view controls in the
toolbar. Cards carry the same compare icon button permanently: multi-version
cards open compare mode directly (so any two versions can be selected), while
single-version cards open the slide preview. Comparisons are read-only,
deterministic and offline.

Rendered thumbnails are also cached as optimized WebP/JPEG raster blobs in a
separate per-device IndexedDB database `tessera-thumbnails` (`thumbnails`
store). Raster width is DPR/card-size aware (clamped to about 384–512px with
DPR capped at 2); encoding prefers `OffscreenCanvas.convertToBlob` off the main
thread and falls back to DOM canvas `toBlob`, WebP→JPEG, then no-cache on
failure. The key embeds the raster width, quality and cache format version plus
either immutable source deck id + slide index or slide/version content and
resolved visual for source-less versions, so tuning dimensions or bumping the
format invalidates old entries. A synchronous memory hot LRU plus in-flight
lookup and capture dedupe serve remounts; cached `<img>` output mounts in the
480px near window using a bounded warm object-URL/decode LRU (URLs are revoked
on LRU eviction, prune or cache clear, not every unmount), without parsing the
deck or calling `pptx-renderer`. Geometry previews stay visible until decode and
any miss/failure falls back to the live renderer. Raster capture runs at idle
priority with bounded concurrency and is cancelled when the card leaves. After
import/library load a conservative idle pre-warm queue renders a bounded batch
of source-backed slides, one at a time, pausing while the tab is hidden or
scrolling recently and skipping cached/visible cards so the first scroll hits
warm thumbnails. The cache is derived data only: it is never included in
library/workspace bundles or sync layers, and is pruned conservatively for
unreferenced versions/decks. Size policy is a bounded LRU of 300 entries or
48 MB (48 hot records and 96 warm object URLs in memory), with all storage
errors/quota failures falling back to memory-only operation.

**Topics explorer** — the **Topics** tab of the header **Tags & Topics** tool
opens a ranked, clickable index of salient phrases computed offline from the
library's current slide titles and body text, so topics appear immediately
after import without any tags. The extractor builds unigram/bigram/trigram candidates with TF-IDF-style
scoring (title-weighted, with a small phrase-length boost), groups surface
variants by normalized stemmed keys, and suppresses boilerplate-role slides,
repeated template/footer lines (≥60% of slides), stopwords/pure numbers,
near-zero-IDF terms and one-off phrases (tiny corpora allow single-slide
phrases). Single terms whose slide set is identical to a qualifying phrase are
folded into that phrase. Each topic chip shows its slide count, has a
hover/focus preview of matching slide titles, and is keyboard accessible with
pressed state and screen-reader labels. Clicking a chip filters the visible
library to slides whose current version matches that topic; multiple active
chips intersect (AND). Active chips appear in a bar above the grid, with
individual remove/clear-all controls, and compose with search, tag, type,
scope and hide-boilerplate filters (**Clear filters** clears topics too). The
panel also offers **Select all visible** (and clear visible selection) for the
current filtered result. Topic extraction caches
per-version tokenized fields (line keys, segments) across repeated passes.
Topic phrases remain an internal tag-suggestion source as well and never create
or auto-apply tags: qualifying phrases (at least two words, ≥2 slides or a
one-slide phrase in a tiny corpus) become low-confidence suggestions capped
below the auto-apply threshold, with at most 3 topic suggestions per slide.
Existing tags use their stable id; new labels carry their display phrase and
deterministic id. Manual tags and dismissals always win, re-runs are idempotent,
and suggestions from section, divider, vocabulary and similarity signals are
preserved when topic suggestions merge in. The import auto-tag pass stays
synchronous so `applyImportBatch` can return the exact previous collection for
atomic Undo and one deterministic changelog action; to keep that path fast it reuses
per-version weighted text counts, prepared vocabulary-name tokens and a
precomputed TF-IDF similarity corpus, and only re-runs topic extraction when the
slide versions actually change.

**Duplicates** — duplicate review lives inside **Assistant** as part of the
selection flow. With no selection, Assistant shows library-wide duplicate
suggestions and its toolbar badge reports their count; with a selection, it
focuses on duplicate clusters involving the selected slides (with selection
warnings still flagging selected variants).
Similarity combines normalised title
and body overlap (weighted toward title, with cross-deck thresholds preferred
over same-deck ones); per-slide title/body/deck profiles are prepared once and
memoized per immutable version object, and an inverted title-token index prunes
pairs that share no title token (their score is capped at 0.4, below every
threshold) while preserving the exact greedy complete-link clustering result; boilerplate roles (`title`, `agenda`, `divider`, `closing`,
`legal`) are excluded so generic closing/agenda slides do not flood candidates.
Each cluster shows confidence, similarity score, shared terms, "seen in N decks
/ M versions" provenance and candidate thumbnails with source context and a
body/title diff from the reference variant. **Merge into this** picks the main
slide, appends duplicate version histories chronologically with sequential
version numbers, merges tags (manual provenance wins), suggestions, dismissals
and override inheritance, removes the duplicate slides and records an undoable
snapshot. **Keep separate** persists a symmetric pair exclusion that survives
reloads and workspace export/import and is never suggested or auto-merged again.
Cards also show a subtle provenance badge such as `2 versions · 2 decks` when a
slide has history across versions/decks.

**Search** — the full-text BM25 index is built lazily the first time a
searchable query runs (blank or stopword-only queries never build it), reused
while the repository object is unchanged, and driven by a deferred query value
so typing stays responsive; tokenized version/tag text is cached per immutable
object and results still refresh to the exact ranking. The search toolbar badge
is unchanged.

**Selection assistant** — the header **Assistant** button opens it on demand in
the shared tools drawer; its header badge flags non-blocking warnings even while closed
(warnings stay live, while more-like-this and coverage/topic work is skipped
until the panel is open, and the duplicate badge computation is deferred one
render after repository edits so cards stay immediate). Opening Assistant with
nothing selected shows compact guidance plus library-wide **Review suggestions**
(pending tag suggestions per slide, Needs review slides first, with one-click
Accept/Create and Dismiss actions and visible signal reasons) and **Duplicates**
rather than empty sections. Review suggestions stay available with a selection
too, so accepting or dismissing immediately updates both the Assistant and the
slide groups (accepting a tag moves a Needs review slide out of that group).
**More like this** ranks unselected candidates
by the best title/body similarity to any selected slide (the same deterministic
Dice comparison used for duplicates, weighted 0.75) combined with Jaccard tag
overlap (0.25), skipping boilerplate-role candidates by default; each candidate
shows its match score, reason, and a one-click **Add** that keeps the existing
selection. **Warnings** flag selected near-duplicate variants, selected
boilerplate roles (`title`, `agenda`, `divider`, `closing`, `legal`) and mixed
page sizes derived from preview dimensions — all non-blocking, with resolve
hints such as **Deselect boilerplate**. **Coverage ideas** suggest missing tags
and salient phrase groups that have unselected slides available, with a
deterministic sample slide and one-click **Add sample**. The same warnings and hints appear in the
Export drawer before export, and never disable the Export button.

**Export composition** — selection and export composition are one ordered
working set. Checking a card appends it to the selection; unchecking removes
it. The header **Export** button opens the Export panel listing the selected
slides in export order, where items can be removed,
reordered by drag-and-drop or keyboard move up/down buttons, exported, or
cleared. From there **Export slides** opens the final options drawer for
versions, file name and download. Reordering changes only this session-only
order: the library, pool numbering and slide content stay untouched, and
clearing leaves the library intact.

**History, trash and changelog** — deleting a slide from its card action
(or deleting a slide's only version from the lightbox) moves the full slide
snapshot to a durable per-library **Trash** with an immediate Undo toast.
Deleting an individual version from the lightbox trashes that version while
moving the current pointer to the nearest active version when needed; the
deleted version can be restored to its original number (or a fresh number if
reused meanwhile) or, if its source slide is gone, as a new single-version
slide. The header **History** panel has **Trash** (restore/empty with
confirmation) and **Changelog** tabs recording deletes, restores, empties and
automatic duplicate merges; merged-away slides also land in Trash. The
Changelog tab has **Revert** and **Forward** controls that step through those
actions (grouped actions move as one step) and show undone entries dimmed.
Reverting past a step whose payload is still in Trash is allowed; **Empty
trash** is a permanent boundary, so earlier steps stay locked and cannot be
reverted or forwarded across. Trash, changelog and revert/forward state persist
locally and round-trip through workspace bundles; workspace exports include
decks referenced only by trashed or historical states.

**Export** — composes the ordered selection into a genuine `.pptx` package. An imported slide keeps its original
OOXML part, so export copies that part and everything it depends on (layout,
master, theme, media) into the new package and rewrites only relationship
targets. The slide XML is byte-for-byte the source, which means PowerPoint opens
the exported slide exactly as it was imported.
Two modes:

- *Latest only* — one slide per selected slide.
- *All versions* — every saved version of each selected slide, oldest first.

Mixed page sizes are flagged before export (from preview geometry, without
building the package): PowerPoint uses the first slide's page size for the whole
deck. The file name is editable and downloads straight to the browser. Deck
assembly (lossless splicing and zip generation) runs in an inline Web Worker,
with a main-thread fallback, so exporting large decks does not block the UI.

**Import** — review-before-filing ingest. The single header **Import** menu
offers **Files** to pick one or several `.pptx`/`.pptm` files and **Folder** to
scan a chosen folder and its subfolders (using `showDirectoryPicker()` where
available, with a `webkitdirectory` picker fallback), or drop files anywhere on
the page. Parsing starts immediately and opens an **Import review** drawer
before anything is filed: it summarises new, changed and unchanged slides, shows
existing/incoming previews side by side for changed slides (rendered from the
real slide package, matching the library thumbnails), lists tags that will be
added, and reports skipped files. Confirm to import or cancel to leave the
library untouched; **Skip unchanged slides** is on by default so unchanged
matches stay completely untouched (including explicit version pointers), and
can be unchecked to include them. Every slide has an include checkbox for
per-slide selection, and clicking any preview opens a larger comparison
lightbox. Each batch is parsed in an inline Web Worker
(one worker for all valid files, preserving input order and isolating per-file
failures), with a main-thread fallback when Workers are unavailable or fail;
original bytes are copied for the worker and kept intact for persistence/export.
Folder scans collect only `.pptx` and `.pptm` files in sorted path order and
skip hidden/system folders, non-presentations and Office temp files such as
`~$deck.pptx`. Slide order is resolved through `presentation.xml`
relationships, and the original package is stored in IndexedDB and rehydrated
on load, so thumbnails and export both work from the real slide rather than a
reconstruction.

Versioning is automatic. The same similarity engine used by duplicate review
scores normalised title and body together (title-weighted, deck-aware). An
imported slide appends a version when it matches an existing slide at high
confidence — including slightly reworded titles — or when its normalised title
matches exactly with body Dice similarity ≥ 0.5, with no near-tie between
candidates and no keep-separate decision in the way. Medium-confidence, ambiguous
or unmatched slides are appended at the end of the pool for review in the
Duplicates panel; existing tags are kept when versioning.

Version identity is content-aware: each imported slide stores a fingerprint of its raw slide XML and referenced package parts, and an equivalent existing version is reused instead of appended. When tools rewrite XML/metadata without changing the rendered slide, identical captured preview geometry is treated as equivalent too. Re-importing only advances a version when the slide really changed.

Import also auto-tags slides offline and deterministically. PowerPoint sections
(`p14:sectionLst`) are the highest-confidence signal when **Auto-tag from
PowerPoint sections** is on (the default): meaningful section names are
trimmed, normalized and deduplicated against existing tag titles and aliases
(creating a deterministic tag id when new), and the resulting tag is applied to
every slide in that section with `section` provenance and score 1. Ignored
section names are dropped entirely — no tag and no suggestion — including blank,
numeric-only and generic numbered placeholders such as `Section 1` or `Slide 1`
plus the editable ignore list (defaults: `Untitled`, `Untitled Section`,
`Default Section`). With section auto-tagging turned off in Settings,
meaningful section names stay non-applied suggestions; manual tags, dismissals
and re-imports keep their usual precedence and idempotency. Decks without
sections fall back to the remaining signals. Conservative body-less
divider slides propagate an existing tag to the slides that follow or suggest
an unmatched title; tag titles and aliases match slide vocabulary; TF-IDF
similarity to already-tagged slides applies a clearly dominant existing tag;
and a corpus-wide topic suggestion pass runs on slides created or versioned by
the batch (all decks in one import share the pass). Outside section names no
signal creates a new tag, so deck filenames and title-only tokens cannot cause
vocabulary explosion: new labels stay as suggestions until accepted. Repeated
sections reuse one tag, re-importing does not duplicate tags or links, and
rejected auto tags stay dismissed across re-imports. Manual tags always win and
are never replaced; auto-tagged chips are visibly distinguished on cards. Old
libraries without provenance treat their existing tags as manual.

Speaker notes from PowerPoint `notesSlide` parts are stored on each imported
version, indexed by the full-text search alongside titles, bodies and tags, and
shown read-only in the card **Details** popover and the slide lightbox.

**Slide structure** — every imported version gets deterministic offline
classification with a confidence and the evidence signals that fired. Roles are
`title`, `agenda`, `divider`, `content`, `closing`, `legal` and `team`; content
types are `text`, `chart`, `table`, `image`, `kpi` and `quote` (doughnut/pie
charts keep the `donut` visual fallback). Cues come from OOXML (layout type/name,
placeholders, chart parts and chart types, tables, pictures, font sizes), slide
preview geometry (image/table/box area ratios), deck position and text patterns
(keywords, numbered lists, number/percent/currency density, quoted single
paragraphs). Manual **Details** overrides on a card take precedence for role or
content type, can be reset to **Auto**, and survive persistence, workspace
round-trips and versioned re-imports; a new version updates auto values only when
no manual override exists. Legacy slides without classification metadata fall
back to their existing visual (`title`/`agenda` roles, `chart`/`donut`/`image`
content types, otherwise `content`/`text`).

Each version also stores source context: source deck file name, PowerPoint
section, zero-based slide index, deck length and adjacent slide titles/indices.
Cards combine the visible source context with the role/content classification
into one muted meta line — section when present plus slide position, while the
source deck filename stays internal provenance for version history, imports
and deduping rather than appearing on every card — with tooltips for neighbours
and classification evidence. Filters stay content-oriented: multi-select Tag
and Type menus plus **Hide boilerplate** (default off), which hides slides
whose resolved role is marked boilerplate (`title`, `agenda`, `divider`,
`closing` or `legal` by default; `team` is off because team/about slides can
carry substantive content). Deck and Section are not filter facets. The header
**Settings** button opens the auto-classifier
configurator where any role list can be marked/unmarked as boilerplate, plus a
compact section auto-tagging card with a toggle and comma/newline-separated
ignored section names; each card has Reset defaults, and all settings persist
in the collection and workspace bundles. Boilerplate stays searchable while the
toggle is off.

**Tagging** — tags are library-owned and editable, and there is one tag editor
everywhere. A new library starts with an empty tag vocabulary; tags grow from
user actions (tag manager, card and bulk editors, accepting suggestions) and
section evolution, while existing libraries keep their stored tags. Cards stay
clean: they show applied tags as chips (click a chip to filter, `×` to remove;
auto tags are dashed and explain their signal) plus a single **+ Tag** button
that carries a badge when suggestions exist, with no always-visible suggestion
chips on the card itself. Pending suggestions are reviewed in **Assistant**
under **Review suggestions** (per slide, with visible signal reasons and
one-click Accept/Create and Dismiss actions) and remain available in the tag
popover and the **Suggestions** tab of **Tags & Topics**. The shared tag
popover on cards, bulk selection and group headers combines applied tags (with
partial states and search), quick create-and-add, and up to four suggested tags
with Accept/Create or Dismiss actions; more suggestions link to the
**Suggestions** tab. The header **Tags & Topics** tool merges taxonomy work
into three tabs: **Topics** for the phrase explorer, **Tags** for create,
rename, aliases and delete (purging slides, suggestions and dismissals), and
**Suggestions** for the aggregated review inbox with slide
counts, signal/score tooltips, Accept/Create and Dismiss. There is no tag
settings button in the filter bar — only filters live there. A **Suggest tags for
slides needing review** action runs vocabulary/similarity plus the topic pass
on slides with no applied tags, records a changelog action and offers Undo; it only
applies existing matching tags and stores everything else as suggestions. Bulk
tag actions work on the current selection and on any group header (including
**Needs review**); the same selection toolbar also offers **Classify** (bulk
role/content-type overrides with Keep/Auto options) and **Trash** (move all
selected slides to Trash in one undoable changelog action). All tag vocabulary,
classification and slide provenance changes persist locally and round-trip
through workspace bundles.

One toast summarizes the batch (files, slides added, versions appended, skipped
files) and offers **Undo**, which restores the exact pre-import collection
including any tags created or updated by auto-tagging.

## Fidelity

Two different guarantees, stated plainly:

- **Export is lossless.** The slide part is copied, not regenerated. What
  changes is only the package wiring around it (slide order, relationship
  targets, content types). Nothing is uploaded and no renderer is involved.
- **Preview is browser-rendered.** Cards and thumbnails draw the original
  package with [`@aiden0z/pptx-renderer`](https://github.com/aiden0z/pptx-renderer),
  a pure-JavaScript HTML/SVG renderer. It handles themes, masters, grouped
  shapes, images, tables, charts and SmartArt fallbacks, but text shaping and
  exotic effects can differ from PowerPoint by a few pixels. Embedded preview
media is downscaled (max 640px long edge) before storage while original deck
bytes stay untouched for lossless export and thumbnails. The preview is an
  honest approximation; the export is the source of truth.

No WebAssembly, no cloud service and no native helper are required. Symbol-font
bullets (Wingdings/Symbol) are mapped to Unicode glyphs in the preview only.


## Layout

```
src/
  App.tsx                    shell: library collection, header, wiring
  components/                SlidePicker, SlideCard, TagPicker, TagManager,
                             ToolsDrawer, ImportMenu, SelectionOrderPanel,
                             DuplicatesPanel, SelectionAssistant, TagsTopicsPanel,
                             SlideDetailsEditor, SlideThumb, RenderedSlide,
                             HistoryPanel, SettingsPanel, SidePanelHeader,
                             ExportPanel, WorkspacePanel, StorageBanner, SaveStatus,
                             icons
  data/repository.ts         empty library factory (empty tag vocabulary)
  lib/
    types.ts                 Slide, SlideVersion, LibrarySnapshot, SlideRepository
    libraries.ts             independent library collection (switch, add, update)
    persistence.ts           IndexedDB store for the collection and deck bytes
    schema.ts                shape checks for stored state and bundles
    workspace.ts             portable .zip bundle export/import
    workspace-format.ts      zip/manifest format shared with the worker
    workspace-worker.ts      off-main-thread workspace zip worker
    worker-task.ts           shared inline-worker request/fallback plumbing
    ingest-worker.ts         off-main-thread .pptx parsing worker
    export-worker.ts         off-main-thread deck zip worker
    ids.ts                   id-suffix helper for storage hydration
    decks.ts                 in-memory deck store, hydrated from IndexedDB
    history.ts               content hashing and legacy snapshot helpers
    trash.ts                 soft delete, trash restore, empty trash, changelog
    hash.ts                  content fingerprint for a library state
    selection.ts             selection, tag toggling, deck composition
    grouping.ts              grouping the pool by primary tag
    pagination.ts            paged fallback when observers are unavailable
    virtualization.ts        pure row layout/window helpers for card virtualizing
    row-heights.ts           bounded LRU persistence + signatures for measured row heights
    toolbar.ts               pure tool-toggle and filter-badge state helpers
    topics.ts                offline deterministic salient-phrase extraction
    topicFilter.ts           pure active-topic toggle/intersection filter helpers
    topicTags.ts             topic-to-tag policy: promotion, suggestions and Needs review action
    duplicates.ts            near-duplicate similarity, clustering, keep-separate
                             pairs and manual merge helpers
    tags.ts                  tag CRUD, aliases, provenance, suggestions, dismissals
                             and aggregated suggestion groups
    autotag.ts               offline section/divider/vocabulary/similarity signals
    versions.ts              current-version restore, split and line diffing
    import.ts                automatic version matching, auto-tagging and batch filing
    ingest.ts                multi-file picking, parsing and summaries
    folder.ts                recursive folder scan and path filtering/sorting
    render.ts                original-package preview rendering for thumbnails
    download.ts              pptx blob + browser download
    format.ts                date formatting
    pptx/write.ts            generated OOXML parts (fallback only)
    pptx/splice.ts           lossless export by copying original parts
    pptx/assemble.ts         .pptx zip assembly shared with the export worker
    pptx/read.ts             .pptx parsing
    pptx/preview.ts          slide geometry capture for thumbnails
  test/
    setup.ts                 deterministic test environment
    fixtures/repository.ts   shared library fixture
    lib/                     unit tests, mirroring src/lib
```

`src/test/lib/repository.test.ts` pins the pool model: slides outlive any deck, each
is listed once, and exporting never mutates the repository.

The app can hold several independent libraries. Each one owns its slides, tags
and history, so switching library never leaks content between them. The library
starts empty; slides arrive by import.

### Local storage

Everything is local — no upload, no backend. Libraries and their slides are
saved in an IndexedDB database named `tessera`:

- `state/collection` — the active `LibraryCollection` (libraries, tags, slides,
  versions, keep-separate duplicate decisions, active library).
- `decks` — the original imported `.pptx` bytes, keyed by deck id, so lossless
  export and previews survive a reload.

When a sync folder is connected, the chosen directory handle is stored in
IndexedDB under `state/syncHandle` and the folded CRDT cache plus seen-file
index are kept under `state/syncState:<workspaceId>`. The per-profile device id,
friendly display label, sequence/HLC watermark and seen filenames live in
localStorage only and are never written to the shared folder as identity.

Derived thumbnail rasters live in a separate IndexedDB database,
`tessera-thumbnails` (`thumbnails` store, keyed by cache key including raster
width/quality/format version, storing `Blob`/mime/dimensions/bytes/timestamps —
never base64). They are per-device disposable cache data, not part of
libraries, workspace bundles or the sync protocol; clearing the database simply
re-renders thumbnails. Unreferenced versions/decks are pruned conservatively,
LRU limits keep the store within 300 entries / 48 MB, the hot object-URL LRU is
bounded to 96 entries, and idle pre-warming is capped to 120 tasks per pass.

Writes are debounced, with a best-effort flush when the tab is hidden or
closed. Browser saving is the baseline and stays quiet while it works. The
Workspace button in the header is the single status location: it shows a pill
only when something needs attention — **Save failed**, **Storage needs
attention** or **Storage unavailable**. At wide widths the pill includes text;
below 1100px it collapses to an icon badge, with the full status in its tooltip
and accessible name. Clicking it opens the Workspace panel, where sync folder
status is shown alongside its connect/reconnect/disconnect controls. The icon
is a check or alert, so status is readable without distinguishing red from
green. Selection, its order,
filters and the export file name are session-only. Library snapshots are no
longer recorded or persisted: changelog activity history plus the history base/
cursor drive revert/forward, and captured preview images are downscaled to a
bounded size before storage (see [todo.md](../todo.md)).

If the stored record cannot be read, the app does **not** overwrite it. It
shows a banner with **Download stored data** and **Start fresh**, and local
saving stays paused until you choose. If IndexedDB is unavailable (private
mode, some `file://` setups), the banner says so and the app stays usable for
the session.

Libraries can be renamed or deleted in the Workspace panel; the last library
cannot be deleted, and deleting one asks for confirmation. A restore into a
fresh app replaces the untouched empty default library rather than leaving an
unused one behind.

Tip: a reload restores your library. To start clean, clear site data for the
origin, or open the page with `?fresh=1`, which disables both loading and
saving. Browser tests use that flag so each run starts empty.

### Sync and backup

IndexedDB survives reloads, but not a cleared browser profile, a different
browser, or a new machine. Two local-file options cover that; none adds a
network call:

- **Sync folder (primary live sharing)** — on a desktop Chromium browser (Chrome,
  Edge or Brave), choose a folder inside OneDrive, SharePoint, Google Drive or
  Dropbox. Tessera writes small immutable layer files and content-addressed deck
  blobs under `tessera-sync/workspaces/<id>/` and polls only unseen files while
  the page is visible and on focus/visibility, merging changes into open windows
  and other people’s open windows without a reload. Concurrent offline edits
  converge by CRDT fold instead of conflict copies; the Workspace panel shows
  **Syncing…**, **Connected** with the last sync time and a **Sync now** action
  that flushes pending local edits and polls remote layers through the same
  serialized queue, **Needs permission** after reload or browser restart, and
  **Sync error** with Reconnect/Sync now/Disconnect.
- **Workspace bundle** — the Workspace panel downloads one `.zip` containing
  `manifest.json`, `workspace.json` and the original `decks/*.pptx`. It is the
  manual archive, email, transfer or fallback option when live sync is
  unavailable (including Firefox and Safari). Importing it adds the bundle’s
  libraries as new libraries (nothing is replaced), with fresh ids and remapped
  deck pointers and keep-separate slide references.

Workspace zips, `.pptx` import parsing and deck export all run in inline
workers with main-thread fallbacks, so heavy operations do not block the UI
thread.

Workspace bundles are whole-file snapshots: concurrent editors can overwrite
each other (OneDrive usually leaves a conflict copy), so download or import
after a working session. The **Sync folder** is the live, mergeable option; it
relies on the external cloud client for transport and never calls a provider
API.

### Library history is content-addressed

There is no visible version counter on a library. Content hashes computed from
the slides, their ids, order, tags, tag provenance/suggestions and version
bodies identify states. Every mutating action (import, delete/restore, version
restore, split/return, merge, tag or settings change) records a changelog entry
whose `history` captures the resulting state, with `historyBase` and
`historyCursor` covering the start of the log and reverted/forward positions;
revert and forward step through those states and the cursor/activity metadata
persist and sync. Slide version numbers still drive the per-slide diff in the
Versions view.

Captured preview media is downscaled before storage to at most 640px on its
long edge (WebP preferred, JPEG/PNG fallback, aspect ratio preserved; small,
vector, unsupported or no-canvas cases stay verbatim). The original `.pptx`
bytes remain untouched for lossless export and thumbnails. Legacy in-memory
`library.snapshots` are no longer recorded, stay `[]` for compatibility, and
the snapshot helpers remain exported only for older callers and tests.

`npm run benchmark` generates a 10-slide deck sharing one 1600×900 JPEG
(618 KB `.pptx`, 620 KB image) and measures three browser runs through the Vite
dev server. Median before the performance pass (`9f7ce88`): parse 145 ms,
import 0.6 ms, preview JSON 8.27 MB, in-memory collection JSON 16.55 MB,
1 recorded snapshot. After it (`63b51d5`): parse 371 ms (in-browser canvas
downscaling of 10 embedded images), import 0.5 ms, preview JSON 197 KB
(−97.6%), collection JSON 201 KB (−98.8%), 0 snapshots.


### Sync folder protocol

`src/lib/sync/` implements the canonical append-only, layered file protocol for
a shared folder (for example a OneDrive/SharePoint-synced directory) without
locks or whole-state overwrites: immutable per-device op layers under
`tessera-sync/workspaces/<id>/ops/`, optional compacted CRDT snapshots under
`snapshots/`, and SHA-256 content-addressed deck blobs under `blobs/`. A
deterministic HLC/OR-Set/LWW fold converges after reordering, duplication,
partitions, clock skew, snapshots and partial/conflicting files. Active library
choice stays local.

The browser app wires this end to end through a File System Access adapter and
sync client: local mutations emit minimal op layers, imports write deck blobs
once, polling reads only unseen files tracked locally, and folded remote state
merges into the live UI. Synced state covers libraries, tags, slides, versions,
default-version pointers, split/return markers, settings, Trash payloads,
Changelog action entries and the Revert/Forward cursor; every library action
appends a changelog entry locally and syncs its metadata through the same
op/fold pipeline, while each client keeps its own history snapshots for
revert/forward. Entries carry their origin device id for matching plus a
friendly per-profile label (for example `Blue Fox 42`) stored locally and
copied into activity metadata; the Changelog marks entries received from
another window/device with an **Upstream** badge whose tooltip shows the
friendly label, falling back to the short device id for legacy entries.
History snapshots, active library choice and transient UI state
remain local-only. Undo/Trash restore of
deleted slides, merge undo and split-return undo propagate through explicit
`slide.restore` ops plus target reversals (including reconciling edits made
before a delete); library deletion remains a permanent tombstone. Per-profile
device identity, friendly display label, sequence and HLC state persist locally
and are never synced as identity.
Safari/Firefox fall back clearly to workspace bundles. See
[sync-format.md](sync-format.md) for the format, op mapping and sync
scope.

## CI and releases

`.github/workflows/ci.yml` runs on every push to `main` and on pull requests:

1. **quality** — `npm ci`, typecheck, unit tests.
2. **build** — production build, then `check:bundle` (no off-origin references,
   no network APIs, exact CSP) plus a guard that fails if the bundle is missing
   its entry point or suspiciously small, so a broken build can never be
   published as a green artifact.
3. **verify** — Chromium installed, preview server started, both Playwright
   suites run. Failure screenshots are uploaded when it breaks.
4. **offline** — the same browser suite inside a loopback-only network namespace
   with tcpdump watching every interface; the proof is uploaded as an artifact.

The **build** job publishes the deployable site as the `tessera-site-<sha>`
artifact: the contents of `dist/` plus a `BUILD-INFO.txt` recording commit,
branch and run. Download it from the Actions run and serve the directory as
static files — that is the whole deployment.

The bundle is deliberately a **single self-contained `index.html`**: JavaScript
and CSS are inlined, so nothing is fetched at runtime. That means the artifact
also works when it is double-clicked from disk (`file://`) instead of served over
HTTP, which a normal multi-file bundle cannot do — browsers block module scripts
and stylesheets loaded over `file://`. `dist/` therefore holds only
`index.html` (the favicon is inlined as a data URI), with no `dist/assets/`
directory. The trade-off is that the page is one ~1.6 MB file (JS is not cached
separately between deploys) and the app must not rely on runtime `fetch()` of
files shipped next to `index.html`.

The site is published to GitHub Pages at
<https://someniak.github.io/tessera/> by
`.github/workflows/pages.yml` on every push to `main`.

`.github/workflows/release.yml` owns tagging. On a `CHANGELOG.md` change to
`main` it reads the newest `## vX.Y.Z` heading, extracts that section as the
release notes, builds the bundle, and creates the tag and GitHub Release with
the site attached as a zip. It is a no-op if the tag already exists, so bumping
the changelog without changing the version is safe.

To cut a release: add a new `## vX.Y.Z — YYYY-MM-DD` section at the top of
[CHANGELOG.md](../CHANGELOG.md), merge it to `main`, and let the workflow publish.
Do not tag by hand.

## Screenshots

The browser test and `scripts/shots.mjs` screenshot set covers the calm default
workspace (`01-workspace`), selected-only scope (`03-selected-filter`),
grid/list and ungrouped views (`04-list-layout`, `05-ungrouped`), the custom
filter menu and active-filter state (`11a-filters-menu`, `11-boilerplate-and-context`),
Assistant with embedded duplicate review (`15-duplicates`,
`16-selection-assistant`), the Tags & Topics panel with aggregated suggested
tags (`13-tag-manager-suggestions`), the unified selection-order panel
(`17-selection-order`), and narrow layout
(`14-narrow`).

| |
|---|
| ![Import](screenshots/import.png) |

## Notes

`scripts/verify.mjs` needs the preview server running and a Playwright Chromium
install (`npx playwright install chromium`). `verify:offline` is Linux-only and
also needs `unshare`, `iproute2` and `tcpdump`; it uses unprivileged user
namespaces when the kernel allows them, otherwise passwordless `sudo`.

Contributions and known gaps: see [CONTRIBUTING.md](../CONTRIBUTING.md).
