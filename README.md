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
| `npm run build` | Type-check, then bundle to `dist/` |
| `npm run preview` | Serve the production bundle on port 4173 |
| `npm test` | Unit tests (Vitest) |
| `npm run verify:ui` | End-to-end checks against `npm run preview` (Playwright) |
| `npm run verify:versions` | End-to-end checks for the Versions view |

## Features

**Browse & select** — the pool grouped by topic tag (or flattened with
Grouped/Ungrouped), tag select all/clear, All/Selected filters, tag and type
filters, search, and grid or list layout.

**Export** — composes the selected slides into a genuine `.pptx` package (OOXML
parts built in `src/lib/pptx/write.ts`, zipped with JSZip). Two modes:

- *Latest only* — one slide per selected slide.
- *All versions* — every saved version of each selected slide, oldest first.

The file name is editable and downloads straight to the browser.

**Versions** — every save of a slide is kept. The Versions view lists each slide
that has more than one version, shows them newest-first with a line diff against
the version before, and offers **Restore** on any older one. Restoring *appends*
the old content as a new version rather than deleting the versions in between,
so history stays append-only and a restore is itself undoable.

**Import** — reads a `.pptx` via drag-and-drop or file picker, resolves slide
order through `presentation.xml` relationships, and extracts title and body
text. Two versioning modes:

- *Create new versions* — an imported slide whose title matches an existing
  slide appends a version to that slide.
- *Add as new slides* — always files new slides.

New slides are filed under a chosen tag (or left Untagged), optionally after an
existing slide. Versioning into a slide keeps its existing tags and adds the new
one rather than re-filing it away from its other topics.

## Layout

```
src/
  App.tsx                    shell: repository state, header, rail, wiring
  components/                SlidePicker, SlideCard, SlideThumb, ExportPanel,
                             ImportDialog, VersionsView, icons
  data/demoRepository.ts     seed pool (9 slides, 4 topic tags, history)
  lib/
    types.ts                 Slide, SlideVersion, SlideRepository
    selection.ts             selection, tag toggling, deck composition
    grouping.ts              grouping the pool by primary tag
    versions.ts              restore (append-only) and line diffing
    import.ts                filing imported slides into the repository
    download.ts              pptx blob + browser download
    format.ts                date formatting
    pptx/write.ts            OOXML parts for a .pptx
    pptx/read.ts             .pptx parsing
```

`lib/repository.test.ts` pins the pool model: slides outlive any deck, each is
listed once, and exporting never mutates the repository.

The pool is seeded in memory from `src/data/demoRepository.ts`; there is no
persistence layer, so a reload resets it.

## Screenshots

| | |
|---|---|
| ![Import](docs/screenshots/import.png) | ![Versions](docs/screenshots/versions.png) |

## Notes

`scripts/verify.mjs` and `scripts/verify-versions.mjs` need the preview server
running and a Playwright Chromium install (`npx playwright install chromium`).

Contributions and known gaps: see [CONTRIBUTING.md](CONTRIBUTING.md).
