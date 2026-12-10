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

Requires Node 20+. No backend, no database, no config.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Type-check, then bundle to `dist/` as a single `index.html` |
| `npm run preview` | Serve the production bundle on port 4173 |
| `npm test` | Unit tests (Vitest) |
| `npm run verify:ui` | End-to-end checks against `npm run preview` (Playwright) |

`verify:ui` accepts `PREVIEW_URL` to target a different port.

## Features

**Browse & select** — the pool grouped by topic tag (or flattened with
Grouped/Ungrouped), tag select all/clear, All/Selected filters, tag and type
filters, search, and grid or list layout.

**Export** — composes the selected slides into a genuine `.pptx` package (OOXML
parts built in `src/lib/pptx/write.ts`, zipped with JSZip). Two modes:

- *Latest only* — one slide per selected slide.
- *All versions* — every saved version of each selected slide, oldest first.

The file name is editable and downloads straight to the browser.

**Import** — reads a `.pptx` via drag-and-drop or file picker, resolves slide
order through `presentation.xml` relationships, and extracts title and body
text. Each slide's geometry — shape positions, text runs, fills and embedded
images — is captured at import so its card thumbnail renders like the original
slide rather than a generic placeholder. Charts, SmartArt and grouped
transforms are skipped. Two versioning modes:

- *Create new versions* — an imported slide whose title matches an existing
  slide appends a version to that slide.
- *Add as new slides* — always files new slides.

New slides are filed under a chosen tag (or left Untagged), optionally after an
existing slide. Versioning into a slide keeps its existing tags and adds the new
one rather than re-filing it away from its other topics.

## Layout

```
src/
  App.tsx                    shell: library collection, header, rail, wiring
  components/                SlidePicker, SlideCard, SlideThumb, ExportPanel,
                             ImportDialog, icons
  data/repository.ts         empty library factory + default topic tags
  lib/
    types.ts                 Slide, SlideVersion, LibrarySnapshot, SlideRepository
    libraries.ts             independent library collection (switch, add, update)
    history.ts               hash-based snapshots and library restore
    hash.ts                  content fingerprint for a library state
    selection.ts             selection, tag toggling, deck composition
    grouping.ts              grouping the pool by primary tag
    versions.ts              restore (append-only) and line diffing
    import.ts                filing imported slides into the repository
    download.ts              pptx blob + browser download
    format.ts                date formatting
    pptx/write.ts            OOXML parts for a .pptx
    pptx/read.ts             .pptx parsing
    pptx/preview.ts          slide geometry capture for thumbnails
```

`lib/repository.test.ts` pins the pool model: slides outlive any deck, each is
listed once, and exporting never mutates the repository.

The app can hold several independent libraries. Each one owns its slides, tags
and history, so switching library never leaks content between them. The library
starts empty and is held in memory; slides arrive by import, and there is no
persistence layer, so a reload resets everything.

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
2. **build** — production build, then a guard that fails if the bundle is
   missing its entry point or suspiciously small, so a broken build can never be
   published as a green artifact.
3. **verify** — Chromium installed, preview server started, both Playwright
   suites run. Failure screenshots are uploaded when it breaks.

The **build** job publishes the deployable site as the `tessera-site-<sha>`
artifact: the contents of `dist/` plus a `BUILD-INFO.txt` recording commit,
branch and run. Download it from the Actions run and serve the directory as
static files — that is the whole deployment.

The bundle is deliberately a **single self-contained `index.html`**: JavaScript
and CSS are inlined, so nothing is fetched at runtime. That means the artifact
also works when it is double-clicked from disk (`file://`) instead of served over
HTTP, which a normal multi-file bundle cannot do — browsers block module scripts
and stylesheets loaded over `file://`. `dist/` therefore holds only `index.html`
and `favicon.svg`, with no `dist/assets/` directory. The trade-off is that the
page is one ~300 KB file (JS is not cached separately between deploys) and the
app must not rely on runtime `fetch()` of files shipped next to `index.html`.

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
install (`npx playwright install chromium`).

Contributions and known gaps: see [CONTRIBUTING.md](CONTRIBUTING.md).
