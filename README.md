# Tessera — slide intelligence

**A local-first PowerPoint slide library with version history, tags, duplicate
detection and lossless export.**

Stop rebuilding decks from scratch. Import `.pptx` files once, and every slide
becomes a versioned, tagged, reusable piece. Search, compare versions, merge
duplicates, then compose only the slides you need into a fresh deck.

[**Open Tessera**](https://someniak.github.io/tessera/) ·
[Download the latest release](https://github.com/Someniak/tessera/releases/latest) ·
[Run locally](#run-locally) · [Architecture docs](docs/architecture.md)

![Tessera slide library](docs/screenshots/workspace.png)

## Fully local, no network

Tessera runs entirely in your browser. There is no account, backend, upload,
telemetry or network request.

- **Your files stay on your machine.** Libraries and original `.pptx` bytes
  live in your browser's IndexedDB.
- **The shipped page cannot phone home.** Production builds include a strict
  Content-Security-Policy with `connect-src 'none'`; `npm run check:bundle`
  fails if the bundle contains network APIs or external references.
- **Verified offline.** CI runs the full browser suite inside a loopback-only
  network namespace while `tcpdump` asserts zero non-loopback packets.
- **Optional sharing stays file-based.** Export or import a workspace `.zip`,
  or connect a local sync folder (for example inside OneDrive, Drive or
  Dropbox). Tessera writes files to that folder; the storage client handles
  transport.

## What it does

- **Import once, keep every slide** — drop `.pptx`/`.pptm` files or scan a
  folder; preview new, changed and unchanged slides before filing.
- **Automatic versioning** — re-importing a changed slide appends a version
  instead of duplicating it.
- **Compare and restore** — inspect before/after changes, highlight changed
  shapes, restore any version, or split one version into a new slide.
- **Tags, topics and suggestions** — organize a durable vocabulary; PowerPoint
  sections become tags, while topics, duplicates and classifier signals stay
  reviewable suggestions.
- **Find and clean up** — full-text search, filters, duplicate merge clusters,
  boilerplate detection, and bulk classification or trash.
- **Compose and export** — select slides in order and build a `.pptx`; imported
  slide XML is copied losslessly, not regenerated.
- **History with undo** — every action is recorded in a per-library changelog
  with Trash, Revert and Forward.
- **Multi-library workspaces** — keep separate libraries with their own slides,
  tags and history.

| Compare versions | Import review |
|---|---|
| ![Compare versions](docs/screenshots/versions.png) | ![Import review](docs/screenshots/import.png) |

## Run locally

Download and unzip the [latest release](https://github.com/Someniak/tessera/releases/latest),
then open `index.html` — it is a single self-contained file and works from disk.
If you prefer serving it, use any static file server.

For development (Node 20+):

```sh
npm install
npm run dev        # http://localhost:5173
```

Build the single-file production bundle:

```sh
npm run build      # writes dist/index.html
npm run preview    # serves the bundle on port 4173
```

## Project docs

- [Architecture & implementation reference](docs/architecture.md) — data model,
  storage, import/export internals, sync protocol, features and browser checks.
- [Sync folder format](docs/sync-format.md) — append-only CRDT layer format.
- [Changelog](CHANGELOG.md) — release notes.
- [Contributing](CONTRIBUTING.md) — conventions and pre-PR checks.
- [Third-party notices](THIRD_PARTY_NOTICES.md).

## Verification

```sh
npm test                 # unit tests
npm run typecheck        # TypeScript
npm run check:bundle     # production bundle makes no network calls
npm run verify:ui        # Playwright browser checks
npm run verify:offline   # same checks in a loopback-only namespace
```

Previews are browser-rendered approximations; **export is lossless** because
the original slide XML and its dependencies are copied into the exported
package.
