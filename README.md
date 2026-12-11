# Tessera — slide intelligence

A flat **slide pool** with composable export. Slides are the owned, versioned
artifacts; a deck is just a one-off composition you assemble when exporting.
React + TypeScript + Vite, no backend.

## Model

```
SlideRepository ──owns──► Slide ──history──► SlideVersion
                              │
                              └── tags (topic labels)

selected Slide ids ──planExport()──► deck ──► .pptx
```

- **Slide** is the unit of ownership. It has an id, one or more topic tags, a
  visual type, and an append-only version history. A slide exists whether or not
  it has ever been exported.
- **SlideRepository** is the flat pool and the source of truth. Imported slides
  are *filed* here, not into a deck.
- **Tag** is a topic label for browsing. It implies no order — slides are not
  chapters of a narrative, they are reusable pieces.
- **Deck** is derived, never stored. `planExport()` resolves a selection into an
  ordered set of slides, and that is the only place a deck exists.

Each slide is listed once, under its primary (first) tag, so the pool reads as
distinct slides rather than duplicates. A slide's other tags stay visible on the
card and still match the tag filter. Slides with no tag appear under *Untagged*.
The **Grouped / Ungrouped** toggle flattens the pool entirely when you would
rather scan it as one list.

Consequences worth knowing: exporting a subset never removes or rewrites the
slides left out; the same slide can appear in any number of exported decks; and
re-importing a slide whose title already exists appends a version instead of
duplicating the slide.

![The slide library](docs/screenshots/workspace.png)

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

`worker-src blob:` covers the inline worker that builds workspace zips; it
allows a local blob worker, not a network worker.

The dev server strips the tag (it needs same-origin modules and the HMR socket);
the production build keeps it. `frame-ancestors` and `sandbox` are ignored in a
meta tag, so they are not listed.

This guarantees the *page* cannot fetch anything. It does not control the
browser itself: in normal use the browser may still update or send telemetry on
its own channel. If the requirement is that the *process* cannot reach the
internet, run it on a host or VM with no route out — `verify:offline` shows the
app is fully functional in exactly that environment.

Workspace export/import and auto-backup only touch local files; any OneDrive or
SharePoint sync runs outside the app, so the offline guarantee is unchanged.

## Features

**Browse & select** — the pool grouped by topic tag (or flattened with
Grouped/Ungrouped), tag select all/clear, All/Selected filters, tag and type
filters, search, and grid or list layout.

**Export** — composes the selected slides into a genuine `.pptx` package. An
imported slide keeps its original OOXML part, so export copies that part and
everything it depends on (layout, master, theme, media) into the new package and
rewrites only relationship targets. The slide XML is byte-for-byte the source,
which means PowerPoint opens the exported slide exactly as it was imported.
Two modes:

- *Latest only* — one slide per selected slide.
- *All versions* — every saved version of each selected slide, oldest first.

Mixed page sizes are flagged: PowerPoint uses the first slide's page size for
the whole deck. The file name is editable and downloads straight to the browser.

**Import** — reads a `.pptx` via drag-and-drop or file picker, resolves slide
order through `presentation.xml` relationships, and extracts title and body
text. The original package is stored in IndexedDB and rehydrated on load, so
thumbnails and export both work from the real slide rather than a
reconstruction. Two versioning modes:

- *Create new versions* — an imported slide whose title matches an existing
  slide appends a version to that slide.
- *Add as new slides* — always files new slides.

New slides are filed under a chosen tag (or left Untagged), optionally after an
existing slide. Versioning into a slide keeps its existing tags and adds the new
one rather than re-filing it away from its other topics.

## Fidelity

Two different guarantees, stated plainly:

- **Export is lossless.** The slide part is copied, not regenerated. What
  changes is only the package wiring around it (slide order, relationship
  targets, content types). Nothing is uploaded and no renderer is involved.
- **Preview is browser-rendered.** Cards and thumbnails draw the original
  package with [`@aiden0z/pptx-renderer`](https://github.com/aiden0z/pptx-renderer),
  a pure-JavaScript HTML/SVG renderer. It handles themes, masters, grouped
  shapes, images, tables, charts and SmartArt fallbacks, but text shaping and
  exotic effects can differ from PowerPoint by a few pixels. The preview is an
  honest approximation; the export is the source of truth.

No WebAssembly, no cloud service and no native helper are required. Symbol-font
bullets (Wingdings/Symbol) are mapped to Unicode glyphs in the preview only.


## Layout

```
src/
  App.tsx                    shell: library collection, header, wiring
  components/                SlidePicker, SlideCard, SlideThumb, RenderedSlide,
                             ExportPanel, ImportDialog, WorkspacePanel,
                             StorageBanner, SaveStatus, icons
  data/repository.ts         empty library factory + default topic tags
  lib/
    types.ts                 Slide, SlideVersion, LibrarySnapshot, SlideRepository
    libraries.ts             independent library collection (switch, add, update)
    persistence.ts           IndexedDB store for the collection and deck bytes
    schema.ts                shape checks for stored state and bundles
    workspace.ts             portable .zip bundle export/import
    workspace-format.ts      zip/manifest format shared with the worker
    workspace-worker.ts      off-main-thread workspace zip worker
    file-system.ts           optional auto-backup file helpers
    ids.ts                   id-suffix helper for storage hydration
    decks.ts                 in-memory deck store, hydrated from IndexedDB
    history.ts               hash-based snapshots and library restore
    hash.ts                  content fingerprint for a library state
    selection.ts             selection, tag toggling, deck composition
    grouping.ts              grouping the pool by primary tag
    versions.ts              restore (append-only) and line diffing
    import.ts                filing imported slides into the repository
    render.ts                original-package preview rendering for thumbnails
    download.ts              pptx blob + browser download
    format.ts                date formatting
    pptx/write.ts            generated OOXML parts (fallback only)
    pptx/splice.ts           lossless export by copying original parts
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
  versions, active library).
- `decks` — the original imported `.pptx` bytes, keyed by deck id, so lossless
  export and previews survive a reload.

Writes are debounced, with a best-effort flush when the tab is hidden or
closed. Browser saving is the baseline and stays quiet while it works. The
Workspace button in the header is the single status location: it shows a pill
only when something needs attention — **Save failed**, **Storage needs
attention**, **Storage unavailable**, **Backup needs permission** or **Backup
needs attention** — or when the optional auto-backup is active: **Backup on** or
**Saving…**. At wide widths the pill includes text; below 1100px it collapses to
an icon badge, with the full status in its tooltip and accessible name. Clicking
it opens the Workspace panel. The icon is a check, alert or spinner, so status
is readable without distinguishing red from green. Selection, filters and the
export file name are session-only. Library snapshots are not persisted yet: no
UI reads them and they duplicate preview data (see [todo.md](todo.md)).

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

### Backup and sharing

IndexedDB survives reloads, but not a cleared browser profile, a different
browser, or a new machine. Two local-file options cover that; neither adds a
network call:

- **Workspace bundle** — the Workspace panel downloads one `.zip` containing
  `manifest.json`, `workspace.json` and the original `decks/*.pptx`. Importing
  it adds the bundle’s libraries as new libraries (nothing is replaced), with
  fresh ids and remapped deck pointers. Keep the file in SharePoint/OneDrive,
  email it, or archive it.
- **Auto-backup** — on a desktop Chromium browser (Chrome, Edge or Brave),
  choose a new or dedicated file; it is overwritten after every change. Point
  it at a folder synced by OneDrive and SharePoint keeps the copy: the page
  writes locally, the sync client does the upload. The panel shows **On**,
  **Saving…**, **Needs permission** or **Write failed**, with **Reconnect** and
  **Choose new file…** recovery. Firefox and Safari fall back to manual
  downloads.

The workspace zip is built in an inline worker, so exporting or backing up a
large library does not block the UI thread.

SharePoint is file storage here, not a live database. Concurrent editors can
overwrite each other (OneDrive usually leaves a conflict copy) and there is no
merge, so treat the bundle as a snapshot: export after a working session.

### Library history is content-addressed

There is no visible version counter on a library. Instead, every state is
captured as a **snapshot** carrying a short content hash (like a git commit),
computed from the slides, their ids, order, tags and version bodies. Importing a
deck, restoring a slide version, or restoring a snapshot records a new snapshot.
Restoring a whole library rewinds the pool to an earlier snapshot and appends
that restore as another snapshot, so history is append-only and undoable. Slide
version numbers still drive the per-slide diff in the Versions view.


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

`.github/workflows/release.yml` owns tagging. On a `CHANGELOG.md` change to
`main` it reads the newest `## vX.Y.Z` heading, extracts that section as the
release notes, builds the bundle, and creates the tag and GitHub Release with
the site attached as a zip. It is a no-op if the tag already exists, so bumping
the changelog without changing the version is safe.

To cut a release: add a new `## vX.Y.Z — YYYY-MM-DD` section at the top of
[CHANGELOG.md](CHANGELOG.md), merge it to `main`, and let the workflow publish.
Do not tag by hand.

## Screenshots

| |
|---|
| ![Import](docs/screenshots/import.png) |

## Notes

`scripts/verify.mjs` needs the preview server running and a Playwright Chromium
install (`npx playwright install chromium`). `verify:offline` is Linux-only and
also needs `unshare`, `iproute2` and `tcpdump`; it uses unprivileged user
namespaces when the kernel allows them, otherwise passwordless `sudo`.

Contributions and known gaps: see [CONTRIBUTING.md](CONTRIBUTING.md).
