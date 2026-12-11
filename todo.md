# Todo

## Now

- [x] Persist libraries and imported decks across reloads.
  - IndexedDB database `tessera`: `state/collection` holds the active
    `LibraryCollection`, `decks` holds the original `.pptx` bytes.
  - Library snapshots are not persisted yet: no UI reads them and they
    duplicate preview image data.
  - `?fresh=1` disables persistence so browser tests start empty.
  - Follow-ups: storage quota/error UX, multi-tab last-writer handling, an
    explicit "reset local data" control, and persist snapshots if a library
    history UI returns.

## Potential performance work

Ordered by likely impact. Measured with `test_data/aptia.pptx` (389 KB,
9 slides): slide JSON ≈ 128 KB, of which preview JSON ≈ 125 KB and base64
images ≈ 111 KB.

- [ ] Stop deep-cloning library snapshots on every import
  (`src/lib/history.ts`). `JSON.parse(JSON.stringify(slides))` copies every
  preview and base64 image, and no UI reads the snapshots. Use structural
  sharing (updates are already immutable) or drop `preview` and rebuild it
  from the deck on restore.
- [ ] Stop recording unused library snapshots, or gate them behind a history
  UI. This also keeps the persisted collection small.
- [ ] Evict parsed presentations from the `presentations` cache in
  `src/lib/render.ts` with an LRU, and drop decks that no slide references.
- [ ] Unmount off-screen thumbnails or virtualise the grid. `RenderedSlide`
  flips `visible` once and stays mounted after first intersection.
- [ ] Move `.pptx` parsing and export zipping (`readPptx`, `buildDeck`) to a
  Web Worker so large decks do not block the UI thread. The workspace export and
  auto-backup zip build runs on the main thread too.
- [ ] Downscale preview images to thumbnail size instead of storing
  full-resolution base64.
- [ ] Benchmark import and snapshot cost with a large, image-heavy deck, then
  re-measure after the changes above.
