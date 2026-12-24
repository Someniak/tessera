# Todo

## Now

- [x] Persist libraries and imported decks across reloads.
  - IndexedDB database `tessera`: `state/collection` holds the active
    `LibraryCollection`, `decks` holds the original `.pptx` bytes.
  - Library snapshots are not persisted yet: no UI reads them and they
    duplicate preview image data.
  - `?fresh=1` disables persistence so browser tests start empty.
  - Follow-ups: multi-tab last-writer handling, and persist snapshots if a
    library history UI returns.

## Potential performance work

Ordered by likely impact. Measured with `test_data/aptia.pptx` (389 KB,
9 slides): slide JSON ≈ 128 KB, of which preview JSON ≈ 125 KB and base64
images ≈ 111 KB.

- [x] Stop deep-cloning library snapshots on every import
  (`src/lib/history.ts`). `JSON.parse(JSON.stringify(slides))` copies every
  preview and base64 image, and no UI reads the snapshots. Snapshots now share
  immutable slide arrays structurally, and changelog/trash history snapshots do
  too.
- [ ] Stop recording unused library snapshots, or gate them behind a history
  UI. This also keeps the persisted collection small.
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
- [ ] Downscale preview images to thumbnail size instead of storing
  full-resolution base64.
- [ ] Benchmark import and snapshot cost with a large, image-heavy deck, then
  re-measure after the changes above.
