# Tessera sync format (core protocol)

This document specifies the layered, append-only sync protocol and its browser
app integration in `src/lib/sync/`. The core fold/writer/formatter modules stay
standalone and pure (no network code); `fsa-directory.ts`, `client.ts`,
`collection-sync.ts`, `store.ts` and `folder-workspace.ts` add the File System
Access adapter, app mutation mapping, folder watcher and local identity state.

## Folder layout

```
tessera-sync/
  workspaces/<workspaceId>/
    manifest.json                      # optional workspace manifest
    ops/<hlc>-<deviceId>-<seq>.json    # immutable delta layer (one or more ops)
    snapshots/<hlc>-<deviceId>-<seq>.json  # optional compacted CRDT base layer
    blobs/<sha256>.pptx                # content-addressed write-once deck bytes
```

The directory abstraction (`SyncDirectory`) receives paths relative to the
parent of `tessera-sync/`. Paths are produced by helpers such as
`workspaceRootPath()`, `opsDirPath()`, `snapshotsDirPath()`, `blobsDirPath()`
and `layerPath()`. No file in `ops/`, `snapshots/` or `blobs/` is ever modified
or deleted by the core.

### File names

Layer and snapshot files use:

```
<wall 15 decimal digits>-<counter 8 lowercase hex>-<deviceId>-<seq 8 decimal digits>.json
```

The name is lexicographically sortable by HLC wall, counter, device id and
per-device sequence. Device ids must be filename-safe (`[A-Za-z0-9._-]+`).
Sequence numbers are strictly increasing per device (starting at 1) and are
shared by ops and snapshots from that device. Op ids are deterministic:
`op:<deviceId>:<seq padded to 8>`.

The directory scanner only considers names matching this strict pattern. Temp,
lock, partial, hidden, `.DS_Store`, `~$`, numbered copy and conflict-copy names
(for example `... (conflict copy).json` or `... (1).json`) are ignored and
left untouched.

## Deterministic serialization and hashing

`canonicalJson()` serializes JSON with object keys sorted lexicographically at
every level and `undefined` object properties omitted. `serializeLayer()`,
`serializeSnapshot()` and `serializeManifest()` use it, so equal values produce
identical bytes. State and collection hashes are SHA-256 over canonical JSON
(`hashSyncState`, `hashCollection`). SHA-256 is implemented synchronously in
`sha256.ts` so it behaves identically in browsers, workers, Node and tests.

## Format versioning and compatibility

Every document carries `format` and `version`:

| Document | `format` | `version` |
|---|---|---|
| Op | `tessera-sync-op` | `1` |
| Layer | `tessera-sync-layer` | `1` |
| Snapshot | `tessera-sync-snapshot` | `1` |
| CRDT state | `tessera-sync-state` | `1` |
| Manifest | `tessera-sync-manifest` | `1` |

- A document with a newer/unknown version or format is **deferred**: the
  scanner ignores it, reports it under `diagnostics.rejectedFiles` as
  `unsupported`, and never modifies or deletes it.
- Malformed JSON, zero-byte files, truncated files and payloads that fail
  validation are rejected as `invalid` and likewise left untouched. A missing
  or read-failed file is skipped so the next scan can converge.
- An op with an unknown future `kind` in an otherwise valid version-1 layer is
  accepted by the parser and ignored by the fold (reported under
  `diagnostics.unknownOpKinds`); known ops in the same layer still apply.
- Additive fields and new op kinds are safe to introduce in version 1 when old
  clients can ignore unknown op kinds. Any incompatible schema or merge-semantic
  change must bump the format version. Never reuse an op kind with different
  semantics.

## Hybrid Logical Clock and ordering

An HLC is `{ wall, counter, deviceId }` with total order: wall ascending, then
counter ascending, then device id lexicographic. `tickHlc` resets the counter
when the physical clock advances and increments it when the clock stalls or
jumps backwards, so a device's HLC is strictly monotonic. `receiveHlc`/`HlcClock.observe`
advance past both local and observed remote clocks. Equal physical timestamps
across devices tie-break deterministically by device id.

`SyncEmitter` injects device id, workspace id, clock and sequence start so tests
can simulate clock skew and partitions deterministically. A clock that jumps
forwards or backwards never makes a later local op look older.

## Schemas

### Op envelope

```json
{
  "format": "tessera-sync-op",
  "version": 1,
  "id": "op:device-a:00000001",
  "seq": 1,
  "hlc": { "wall": 1700000000000, "counter": 0, "deviceId": "device-a" },
  "kind": "library.create",
  "payload": { "libraryId": "lib-1", "name": "Library" }
}
```

### Layer envelope

```json
{
  "format": "tessera-sync-layer",
  "version": 1,
  "workspaceId": "ws-1",
  "deviceId": "device-a",
  "seq": 1,
  "hlc": { "wall": 1700000000000, "counter": 0, "deviceId": "device-a" },
  "ops": [ /* one or more SyncOp envelopes */ ]
}
```

A layer is a batch of ops from one mutation/import. Every layer is immutable:
`writeImmutable` accepts a path only once. Writing identical bytes again is
idempotent (`exists`); writing different bytes to an existing path throws
`ImmutableWriteError`.

### Snapshot envelope

```json
{
  "format": "tessera-sync-snapshot",
  "version": 1,
  "workspaceId": "ws-1",
  "snapshotId": "op:snap-device:00000101",
  "deviceId": "snap-device",
  "seq": 101,
  "hlc": { "wall": 1700000005000, "counter": 0, "deviceId": "snap-device" },
  "state": { "format": "tessera-sync-state", "version": 1, "libraries": {} }
}
```

The snapshot `state` is a full serialized CRDT state, not just a projection.
Multiple snapshots are merged with `joinSyncState` (CRDT join).

### Manifest

```json
{
  "format": "tessera-sync-manifest",
  "version": 1,
  "workspaceId": "ws-1",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "app": "Tessera"
}
```

### Operation kinds

| Kind | Payload summary |
|---|---|
| `library.create` | `libraryId`, `name` |
| `library.rename` | `libraryId`, `name` (LWW) |
| `library.delete` | `libraryId` (permanent tombstone) |
| `library.historyCursor.set` | `libraryId`, `cursor` (number or null tip; LWW) |
| `slides.import` | `libraryId`, `slides[]` with id, visual, imageLabel, classificationOverrides, tagIds/tagLinks, tagSuggestions, dismissedTagIds and initial version (title/body/updatedAt/preview/source/classification/sourceContext) |
| `slide.delete` | `libraryId`, `slideId` (tombstone via LWW exists=false) |
| `slide.restore` | `libraryId`, `slideId` (explicit Undo/Trash restore via LWW exists=true) |
| `slide.version.append` | `libraryId`, `slideId`, version metadata (optional `contentHash`, `sourceBlobHash`) |
| `slide.version.remove` | `libraryId`, `slideId`, `observedAddIds[]` (observed-remove version delete) |
| `slide.currentVersion.set` | `libraryId`, `slideId`, `versionKey` (canonical version content key or null; LWW) |
| `slide.splitMarkers.set` | `libraryId`, `slideId`, `splitFrom`, `movedOffTo` (version-keyed; LWW) |
| `settings.classifier.set` | `settings` classifier boilerplate roles (LWW) |
| `settings.autoTag.set` | `settings` section auto-tagging toggle + ignored names (LWW) |
| `activity.append` | `libraryId`, `entry` lightweight Changelog metadata (LWW by entry id) |
| `activity.remove` | `libraryId`, `entryId` (LWW null; used when local Undo removes an entry) |
| `trash.upsert` | `libraryId`, full TrashEntry payload (LWW by entry id) |
| `trash.remove` | `libraryId`, `entryId` (LWW null; restore/empty-trash) |
| `slide.visual.set` | `libraryId`, `slideId`, `visual` (LWW) |
| `slide.imageLabel.set` | `libraryId`, `slideId`, `imageLabel` (string or null, LWW) |
| `slide.classification.override` | `libraryId`, `slideId`, optional `role`/`contentType` (value or null clear, per-field LWW) |
| `tag.create` | `libraryId`, `tagId`, `title`, optional `aliases` |
| `tag.rename` | `libraryId`, `tagId`, `title` (LWW) |
| `tag.aliases.set` | `libraryId`, `tagId`, `aliases[]` (LWW) |
| `tag.delete` | `libraryId`, `tagId` (tombstone with `deletedAt`) |
| `slide.tag.add` | `libraryId`, `slideId`, `tagId`, `source: manual\|auto`, optional `signal`, `score`, `observedDismissalAddIds` |
| `slide.tag.remove` | `libraryId`, `slideId`, `tagId`, `observedAddIds[]` |
| `slide.tag.dismiss` | `libraryId`, `slideId`, `tagId`, optional `observedLinkAddIds[]`, `observedSuggestionAddIds[]` |
| `slide.tag.undismiss` | `libraryId`, `slideId`, `tagId`, `observedDismissalAddIds[]` |
| `slide.tag.suggestion.add` | `libraryId`, `slideId`, `tagId`, `signal`, `score`, optional `label` |
| `slide.tag.suggestion.remove` | `libraryId`, `slideId`, `tagId`, `observedAddIds[]` |
| `slide.tag.suggestion.accept` | `libraryId`, `slideId`, `tagId`, optional `effectiveTagId`, `signal`, `score`, optional observed suggestion/dismissal ids |
| `duplicate.exclude.add` | `libraryId`, `a`, `b` |
| `duplicate.exclude.remove` | `libraryId`, `a`, `b`, `observedAddIds[]` |
| `slides.merge` | `libraryId`, `targetId`, `sourceIds[]`, optional merged versions/tagLinks/tagSuggestions/dismissedTagIds/overrides/imageLabel |

`slides.merge` is an atomic merge description: the emitter copies the source
versions/links/suggestions/dismissals the user decided to merge into the
payload, the fold tombstones the source slides and appends the copied entries
to the target. Projection prunes duplicate exclusions that reference removed
slides.

## CRDT model and merge semantics

The folded state is a joinable CRDT over all libraries. Every mutation is
designed to commute, so delivery order, duplicates, replays and partitions do
not affect the projected result.

### Registers (LWW)

A register stores `{ hlc, opId, value }`. The winner is the greatest stamp by
`(HLC, opId, canonical value)`. Used for:

- library name/existence, tag existence/title/aliases;
- slide existence/visual/imageLabel and per-field classification overrides
  (role and content type independently; `null` clears an override);
- metadata in tag/library renames and aliases.

A newer HLC wins; identical physical timestamps tie-break by device id, then op
id. This makes concurrent renames deterministic.

### Observed-remove / add-wins sets

An OR-Set stores addition dots (`addId -> { hlc, value }`) and removed tombstone
ids. A dot is live iff it is present in `adds` and absent from `removed`.

- Adds are identified by a unique op id or a deterministic content-addressed
  dot id. Replaying an add is a no-op.
- A remove op lists the exact add ids it observed
  (`observedAddIds`/`observedSuggestionAddIds`/...). Those dots become
  tombstones even if the remove is folded before the add it observed.
- An add that is **not observed** by a remove survives: the remove/add race is
  **add-wins** (observed-remove semantics).
- Re-adding after a remove creates a new dot and is live; the old tombstone
  does not affect it.
- Reasons/state include tag links, suggestions, dismissals, duplicate
  exclusions and slide versions.

State selectors such as `observedTagLinkAddIds()`,
`observedSuggestionAddIds()`, `observedDismissalAddIds()` and
`observedExclusionAddIds()` compute the ids a client should include when
emitting remove/dismiss/accept ops.

### Lifecycle and tombstones

- **Libraries:** `library.delete` is a permanent tombstone. Concurrent or later
  renames, slide/tag edits or even another create for the same id never
  resurrect a deleted library. The deleted library is hidden from projection.
- **Slides:** liveness is a LWW `exists` register. `slide.delete` sets it
  false; concurrent or later version appends/tag links/metadata edits are
  retained in CRDT state but do not change `exists`, so the slide stays hidden.
  An explicit `slide.restore` (local Undo, Trash restore, split/return undo or
  merge undo) sets `exists` true with a new HLC and revives the retained slide
  data deterministically; a newer delete can hide it again. Fold order and
  concurrent delete/restore converge by the standard `(HLC, opId, value)` LWW
  tie-break.
- **Tags:** tag existence is a LWW register with a delete tombstone timestamp
  (`deletedAt`). Deleting a tag hides it and filters all link/suggestion/
  dismissal dots for that tag. A later `tag.create` with a higher HLC can
  recreate the tag with the same id, but dots whose HLC is not newer than
  `deletedAt` stay filtered, so old slide links never resurrect. New links
  added after recreation are visible.

### Tag links, suggestions and dismissals

- **Links:** each dot stores `{ tagId, source: manual|auto, signal?, score? }`.
  Projection groups live dots per tag. Any live manual dot wins (manual
  precedence) and produces `{ tagId, source: 'manual' }`; otherwise the best
  live auto dot wins by score descending, signal priority, then add id.
  Auto links for a dismissed tag are suppressed; manual links are never
  suppressed by dismissal. Removing a tag emits observed dot ids; manual
  provenance can never be overwritten by an auto add.
- **Suggestions:** each dot stores `{ tagId, signal, score, label? }`.
  Projection keeps the best per tag (score descending, signal priority, then
  label/add id), drops suggestions for already-applied tags, live-dismissed
  tags and deleted-tag generations. A dismissal suppresses suggestions for its
  tag while the dismissal dot is live, so replaying an old suggestion or
  receiving an offline suggestion does not resurrect it. Accepting removes the
  observed suggestion and dismissal dots and adds an auto link in one op;
  undismissing removes observed dismissal dots.
- **Dismissals:** OR-Set dots keyed by `tagId`. A manual tag link overrides a
  dismissal in projection (manual precedence). A concurrent unobserved
  dismissal suppresses auto links/suggestions (dismiss wins over auto); a
  manual add still shows. Remove observed dismissal dots via
  `slide.tag.undismiss`, `slide.tag.add` or accept.

### Slide versions

Versions are an OR-Set. Appends add dots and `slide.version.remove` tombstones
the exact observed add ids (deleting a version never touches concurrent appends
that were not observed, add-wins). Each dot stores the full version metadata:
`updatedAt`, `title`, `body`, optional `preview`, `source`, `classification`,
`sourceContext`, `contentHash` and `sourceBlobHash`. The two additive hash
fields preserve content identity and the content-addressed deck blob reference
for cross-client preview/export; older readers ignore them safely in version 1
layers. Concurrent appends on different devices all survive. Projection sorts
live dots by `(HLC, addId)` deterministically and assigns contiguous `version`
numbers 1..n oldest-first. Imported initial versions use content-addressed dot
ids (slide id + canonical version content), so concurrent/replayed imports of
the same slide content dedupe to one version.

### Duplicate exclusions and merge

Keep-separate pairs are an OR-Set of canonical `{ a: min, b: max }` pairs.
Projection prunes pairs whose slides are deleted/missing and sorts/dedupes.
`slides.merge` tombstones source slides, appends merged versions and tag data
to the target, applies overrides/imageLabel via LWW, and leaves the target's
own identity intact. Undoing a merge emits `slide.restore` for each source plus
the necessary version/tag/dismissal/metadata reversals on the target, so both
clients return to the pre-merge content.

### Projection to `LibraryCollection`

`projectCollection(state, { activeId })` produces app-compatible value:

- live libraries sorted by creation HLC then id; live tags normalized
  (trimmed, case-insensitive deduped aliases) sorted by creation order;
- live slides sorted by creation `(HLC, createOpId, batch order, id)` and
  numbered contiguously 1..n;
- `tagIds` derived deterministically from links (manual first, then auto by
  score/priority/tag id), with deduped suggestions/dismissals; apply/delete
  filtering already applied;
- `updatedAt` derived from the greatest HLC wall time affecting the library;
  `snapshots` is always `[]` (library snapshot history is a local concern);
- `activeId` is **not** synced state. Pass a local `activeId` to preserve the
  user's choice; if it no longer exists, projection falls back deterministically
  to the first live library. `withLocalActiveId()` helps app code retain a local
  choice.

Projection is stable and idempotent: repeated folds of the same layer set
yield identical projected collections and hashes.

## Fold and directory scanning

`foldLayerDocuments(layers, snapshots, options)` and
`foldSyncDirectory(directory, workspaceId, options)`:

1. Scan `snapshots/` then `ops/`; ignore junk/unrecognized names and report
   them; parse and validate every matching file.
2. Join all snapshot states in deterministic order.
3. Collect ops from all layers, dedupe by op id. Identical duplicate ops are
   ignored; conflicting duplicate op ids deterministically keep the
   lexicographically smallest canonical op (reported in `conflictingOpIds`).
4. Apply known ops; ignore unknown kinds with diagnostics.
5. Return `{ state, collection, hash, collectionHash, diagnostics }`.

The fold never mutates snapshot inputs, never writes/deletes files, and tolerates
directory mutation mid-scan (vanished files are skipped). A subsequent scan
converges once files are complete.

## Blobs

`blobs.ts` hashes bytes with SHA-256 and stores them at
`tessera-sync/workspaces/<workspaceId>/blobs/<sha256>.pptx`. Writes are
write-once/create-only; writing identical bytes again returns `deduped: true`
without changing the file. Different bytes produce different hashes, so the
same file is never rewritten in place.

## Snapshots, compaction and GC

A snapshot is a compacted CRDT checkpoint (state + tombstones/dots needed for
late operations). Because operation application and state joining are
idempotent and commutative:

- a base snapshot built from any subset of ops, plus remaining and late
  pre-compaction ops, folds to the same state and hash as folding every op from
  empty;
- multiple snapshots from different clients join by CRDT union;
- an offline client can rejoin after compaction with old or new layers and
  converge.

GC policy is deliberately conservative: **no automatic deletion** in the core.
Compaction may add snapshots while keeping all existing layers; deleting an op
layer is only safe after it is fully covered by a durable snapshot and every
participating client has advanced past the retention window. Unknown,
malformed or unsupported-version files must never be garbage collected.

## Directory interface and fault injection

`SyncDirectory` defines `list`, `read`, `writeImmutable`, `readBlob` and
`writeBlob`. `InMemorySyncDirectory` enforces create-only writes and supports
deterministic faults: write failure, crash-after-temp-file, held/batched writes
with reordered flush, read truncation/hiding, list mutation, and raw seeding of
partial/junk/conflict files. `FileSystemSyncDirectory` implements the same
interface over a browser `FileSystemDirectoryHandle`: safe nested directory
creation, create-only writes verified by byte comparison, hidden temp staging
with `FileSystemHandle.move()` (or direct-write fallback), graceful missing
directories/cloud placeholder read failures, and no overwriting or locking of
existing layer files.

## Browser app integration and sync scope

`SyncClient` (`client.ts`) is one profile's session over a `SyncDirectory`:

- **Workspace and identity.** `ensureSyncWorkspace` reuses an existing
  `manifest.json` under `tessera-sync/workspaces/`, or creates a fresh
  workspace with a deterministic id derived from the folder name. The folder
  handle is stored in IndexedDB; permission is queried on reload and re-requested
  through the Workspace panel (**Needs permission**). Browsers without the File
  System Access API show an **unsupported** fallback while manual workspace
  bundles remain available. Device ids and friendly display labels are
  per-profile localStorage values, never synced as identity; sequence, HLC
  watermark and seen filenames persist in localStorage, and the folded CRDT
  cache persists in IndexedDB. Generated
  library/slide/deck ids include the local device namespace so offline clients
  cannot mint colliding ids.
- **Local mutation mapping.** `collection-sync.ts` diffs the live collection
  against the last folded state and emits the minimal set of version-1 ops:
  library create/rename/delete, tag create/rename/aliases/delete, slide imports
  (initial version plus appended versions), visual/image-label/classification
  override sets, version append/remove with observed add ids, explicit current
  version and split-marker LWW sets, classification/auto-tag settings,
  observed-remove tag link/suggestion/dismissal operations, duplicate
  exclusions, lightweight activity append/remove ops for every Changelog
  action, Trash upsert/remove ops and history-cursor updates, `slide.restore`
  for local Undo/Trash/split/merge restores, and `slides.merge` tombstones for
  local merges (target metadata/version/tag ops carry the merged payload
  additions). One mutation batch writes one small
  immutable layer file via `SyncEmitter`/writeLayer. Applying remote state is
  guarded so it never feeds back into local ops.
- **Blobs and deck bytes.** Local deck bytes are hashed with SHA-256, written
  once to `blobs/<sha256>.pptx`, and version `source` pointers are canonicalized
  to `blob-<hash>` plus `sourceBlobHash`. Remote clients read missing blobs on
  poll, materialize them as local decks under the same deterministic id, and
  persist them so previews/lossless export work after merge.
- **Polling and fault tolerance.** The app polls every few seconds while visible
  and on window focus/visibilitychange. `SyncClient` lists the ops/snapshots
  directories, reads only filenames not in the local seen index, ignores
  junk/temp/lock/conflict/partial/unsupported files, leaves rejected/partial
  files unseen for retry, tolerates list/read failures and retries next poll,
  observes remote HLCs into the local clock, folds deterministically and merges
  projection into the live UI without reload. Local active-library selection is
  preserved when still valid.
- **Sync now and friendly labels.** The Workspace panel exposes **Sync now**
  for connected/error/syncing states; it runs on the same serialized client
  queue as polling, flushes pending local edits with `syncLocal` when needed,
  polls with forced collection merge, and updates the last-sync/error state
  without creating feedback loops. Each profile also stores a friendly display
  label such as `Blue Fox 42` in localStorage (never used for identity);
  Changelog activity entries carry it beside the stable `originDeviceId` so
  remote window tooltips show a readable origin, while legacy entries without
  a label fall back to a short id.
- **Local-only scope and shared changelog.** The sync model covers libraries,
  tags, slides, slide versions and their full metadata/preview/classification/
  source context, tag provenance/suggestions/dismissals, duplicate exclusions,
  library/tag names/aliases, classifier and auto-tag settings, per-slide
  default-version pointers, split/return markers, and Changelog activity
  metadata (id, timestamp, kind, message, origin device id, optional display
  label and references),
  per-library Trash payloads and the Revert/Forward cursor. Every local library action appends an
  activity entry and diffs into `activity.append`; local Undo restoring a
  previous collection emits `activity.remove`. Trash entries sync as LWW
  upserts/removals and the history cursor as an LWW register, so other windows
  see the same Trash, undo/redo badges and reverted content. History snapshots
  (`activity[].history`, `historyBase`), active library choice, selection/UI
  state and workspace snapshots stay local-only and are preserved during
  remote merges; receiving clients attach their own local history snapshots to
  newly arrived activity entries so revert/forward keeps working. Local
  Undo/Trash restore of a synced slide delete, merge or split return propagates
  via `slide.restore` (and target reversals for merge undo); version
  deletions/restores propagate through `slide.version.remove` and append ops.
  Library deletion remains a permanent tombstone (the UI has no library Undo).
  No automatic compaction/GC currently writes snapshots; old layers are
  retained.

## Architectural constraint

All future sync producers/consumers — UI mutations, imports, duplicate merges,
workspace actions, integrations and any future adapters — must be producers and
consumers of this same append-only layered protocol: immutable op layers,
optional compacted CRDT snapshots and content-addressed blobs. Do not replace
this with whole-state file overwrites, lock files/leader election or direct
cloud-provider APIs. Cloud drive clients may create conflict copies; those are
ignored by the protocol and convergence happens through CRDT union, not file
locking.
