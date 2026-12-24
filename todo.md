# Todo

## Now

- [x] Persist libraries and imported decks across reloads.
  - IndexedDB database `tessera`: `state/collection` holds the active
    `LibraryCollection`, `decks` holds the original `.pptx` bytes.
  - Library snapshots are no longer recorded and stay `[]` for compatibility;
    changelog activity history plus base/cursor cover revert/forward.
  - `?fresh=1` disables persistence so browser tests start empty.
  - Follow-ups: multi-tab last-writer handling, and revisit library snapshots
    only if a separate history UI returns.

## Potential performance work

Ordered by likely impact. Measured with `test_data/aptia.pptx` (389 KB,
9 slides): slide JSON ≈ 128 KB, of which preview JSON ≈ 125 KB and base64
images ≈ 111 KB.

- [x] Stop deep-cloning library snapshots on every import
  (`src/lib/history.ts`). `JSON.parse(JSON.stringify(slides))` copies every
  preview and base64 image, and no UI reads the snapshots. Snapshots now share
  immutable slide arrays structurally, and changelog/trash history snapshots do
  too.
- [x] Stop recording unused library snapshots, or gate them behind a history
  UI. App mutations and imports no longer append `library.snapshots`;
  changelog `activity[].history` plus `historyBase`/`historyCursor` drive
  revert/forward, and loaded/workspace libraries keep `snapshots: []`. Legacy
  `snapshot`/`recordSnapshot`/`restoreSnapshot` helpers remain exported for
  compatibility and tests only.
- [x] Evict parsed presentations from the `presentations` cache in
  `src/lib/render.ts` with an LRU, and drop decks that no slide references.
  Parsed decks use a 6-entry LRU; unreferenced deck bytes, IndexedDB rows and
  parsed presentations are pruned after state settles.
- [x] Unmount off-screen thumbnails or virtualise the grid. `SlideThumb`
  unmounts preview/renderer layers outside the near window, and large libraries
  virtualise card rows.
- [x] Move `.pptx` parsing and deck export zipping (`readPptx`, `buildDeck`) to
  a Web Worker so large decks do not block the UI thread. Workspace export
  zips already run in an inline worker. Import batches parse in one inline
  worker and export zipping (including lossless splicing) runs in another,
  both with main-thread fallbacks and copied (not transferred) input bytes.
- [x] Downscale preview images to thumbnail size instead of storing
  full-resolution base64. Captured preview media is bounded to a 640px long
  edge (WebP with JPEG/PNG fallback, preserving aspect ratio), with pure
  header dimension parsing, browser-safe `createImageBitmap`/`OffscreenCanvas`
  and DOM canvas fallbacks, and verbatim preservation for small, vector,
  unrecognised or no-canvas contexts. Original `.pptx` bytes stay untouched
  for lossless export and thumbnails; preview JSON, sync blobs/layers and
  persisted collections shrink accordingly.
- [x] Benchmark import and snapshot cost with a large, image-heavy deck, then
  re-measure after the changes above. `npm run benchmark` generates a
  10-slide 1600×900 shared-JPEG deck (618 KB `.pptx`, 620 KB image) and runs
  three browser iterations: preview JSON 8.27 MB → 197 KB (−97.6%), in-memory
  collection JSON 16.55 MB → 201 KB (−98.8%), snapshots 1 → 0; parse median
  145 ms → 371 ms (in-browser canvas downscaling), import after parse ~0.5 ms.
