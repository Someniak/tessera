# Contribution notes

Short conventions for working in this repo. Read `README.md` first for the model.

## The model is the contract

Slides are owned by the pool; decks are derived. If a change makes a slide
depend on a deck, or lets an export mutate the pool, it is wrong — see
`src/test/lib/repository.test.ts`, which pins this.

Version history is **append-only**. Restoring an older version appends it as a
new version rather than deleting the versions in between
(`src/lib/versions.ts`). Do not introduce a truncating restore.

## Before opening a PR

```sh
npm run build          # typecheck + bundle
npm test               # unit tests
npm run preview &      # for the check below
npm run verify:ui
```

The `verify:ui` script drives a real Chromium against the preview server.
It needs `npx playwright install chromium` once. On a host without the
Chromium system libraries, install Playwright's deps or set
`LD_LIBRARY_PATH`/`FONTCONFIG_FILE` as appropriate.

## Conventions

- **No new dependencies without need.** `pptx` read/write is hand-rolled OOXML
  over `jszip`; keep it that way rather than pulling in a presentation library.
- **Brand strings live in `src/brand.ts`.** Never hardcode the product name.
- **Pure logic goes in `src/lib/`,** React in `src/components/`. Anything in
  `lib/` should be testable without a DOM.
- **Export order is pool order.** A deck is the selected slides sorted by
  `number`; do not silently reorder.
- **Imported slides export as text only.** Shape geometry, colours and images
  are captured for the card thumbnail, but charts, SmartArt and grouped
  transforms are skipped, and export writes a text slide.

## Releases

Tagging is owned by `.github/workflows/release.yml`, which reads the version
from `CHANGELOG.md`. **Never tag by hand and never push to `main` directly** —
add a `## vX.Y.Z — YYYY-MM-DD` section at the top of the changelog in your PR
and the workflow tags and publishes once it merges.

Changelog conventions: group entries under Features / Bug Fixes / Refactoring /
Infrastructure / Documentation / Tests / Chores, write in the present tense
("Add", not "Added"), and keep one line per change. Do not edit a section that
has already been released.

## Known gaps

- Library snapshots are not persisted yet. The collection and original deck
  bytes live in IndexedDB (`src/lib/persistence.ts`); per-slide versions are
  saved, but library snapshots are dropped on write because no UI reads them and
  they duplicate preview data (see `todo.md`). There is no multi-tab sync.
- Library history is hash-based (`src/lib/history.ts`): each state is a snapshot
  with a content fingerprint. There is no branch/merge model, only linear
  append-and-restore.
- The version diff compares body lines only, not titles.
