# Sakamichi Archiver

A private, self-hosted archive of the **Message (Sony Music) fan apps** and
the members' **official blogs**: Python tools download everything (messages,
photos, videos, voice notes, full blog diaries) into plain files on disk, and
a **Svelte 5 web viewer** renders it like the real apps. Everything runs
locally or on your own server; nothing is uploaded anywhere.

```
              ┌─ tools/grab-media.py ──►  media/<site>/messages/    messages,
 desktop      │   (session cookie → API)      <member>/…            media, voice
 Chrome ──────┤                                                     (subscription)
 (login once) │
              └─ tools/grab-blog.py ───►  media/<site>/blogs/       official-site
                  (public JSON API)         <member>/…               diaries (free)
                                          │
                              ┌───────────┴────────────┐
                              │  viewer  (Svelte + Vite)│  ← you are here
                              │  npm run dev  or        │
                              │  docker compose up -d   │
                              └────────────────────────┘
```

## The viewer

The viewer renders `media/` directly — no database to fill, nothing copied or
uploaded. Hash routing throughout (Back / reload / pasting a link all work),
per-site theming matching the official apps, a bottom nav styled after the
real Message apps on phones and a responsive desktop shell (full-bleed header,
left navigation rail and, on wide views, a right context rail). Deep dive:
**`viewer/README.md`**.

- **Talk list** — per-site switcher with inactive-site unread badges, "Online/Offline"
  grouping relative to the newest archived message, romanized names under
  the Japanese ones, and a live "last synced" footer. On phones/tablets the
  persistent Talk tab adds site-colour dots for other sites with unread
  messages so cross-site unread stays visible even inside threads.
- **Thread** — day separators, a `New` divider, inline video with poster,
  voice bubbles with a scrub bar, per-message copy-link menu, a
  **per-message 文A translation toggle** (the stored English translation
  appears under the original), and a jump-to-newest chip.
- **Lightbox** — every photo/video/voice has a shareable deep link
  (`#/media/<member>/<id>`). Steps are a two-layer slide/crossfade with
  neighbours pre-decoded; keyboard, chevrons, drag and swipe all step it.
  Playback volume persists across reloads.
- **Blog** — a directory of every blog member grouped by generation → per-
  member post list → post detail rendering the archived HTML (sanitized).
  On wide screens a context rail shows the member profile, reading progress
  and a compact calendar month picker whose selection previews the month and
  links to the member's month-filtered post list. **Read tracking**: posts
  auto-read at 95% scroll depth with resume
  positions, unread badges everywhere, first-unread jumps, batch mark-all
  with undo, and a selection engine (long-press / hover checkbox,
  range-select). Progress is per reader (browser-local, synced between that
  account's devices; a guest's progress is adopted on first login); public
  visitors never see or disturb it. The full view state —
  sort, page, filters, even which listing a post was opened from — lives in
  the shareable URL.
- **Gallery** — per-member photos/videos as a month-grouped grid, plus a
  voice list with a bottom player bar.
- **Search** — four scopes (all messages, blog posts, one member's blog, one
  member's messages), each with two sections: **Exact** (FTS5,
  reading-aware — ひかり finds 光) and **Related** (local ONNX semantic
  ranking, so English queries surface Japanese content). Fully local; no
  API, content never leaves the box.
- **Info sheet** — per-member counts and date ranges.
- **Login gate** (optional) — the Talk side can require a reader account
  (hashed credentials file; the legacy single password still works) while
  the Blog tab stays publicly browsable. Each reader can set a preferred
  name, kept separate from the username and used for the app's `%%%`
  placeholder at render time.
- **Accessibility** — keyboard-complete navigation, screen-reader
  announcements, reduced-motion and dark-mode support, and an axe +
  Playwright test suite in CI. The statement and known limitations are in
  **`docs/accessibility.md`**.

## The pipeline

Plain-file archivers; re-running anything is safe (existing files are
skipped, metadata regenerated). Usage, flags and on-disk layouts:
**`docs/downloading.md`**.

- **`tools/grab-media.py`** — incremental message sync via the Message API
  using a long-lived session cookie harvested once from a desktop Chrome
  login; handles token renewal and cookie rotation itself, and can walk
  full history via the API's cursor.
- **`tools/grab-blog.py`** — official-site diary archiver against a public
  JSON API (no auth), incremental and resumable, with images rewritten to
  local paths.
- **`tools/backfill-sakamichi-co.py`** — graduated members: the official
  sites delete blogs on graduation, so this folds the sakamichi.co public
  mirror into the standard layout (optionally into an `unlisted/` tree the
  viewer ignores).
- **Syncer container** — runs the message sync on a loop with cheap probe
  rounds so new messages land within minutes, plus heartbeat and failure
  notifications, and a session-cookie upload endpoint for refreshing
  credentials without shell access.
- **Search index** — alongside `public/index.json` the viewer maintains a
  derived SQLite index (FTS5 + kuromoji readings + local ONNX embeddings),
  rebuildable from the files alone; see `docs/search-db.md`.

The reverse-engineered Message API reference (auth, endpoints, schemas,
quirks) is **`docs/api.md`**.

## Run it

```sh
cd viewer
npm install        # once
npm run dev        # → http://localhost:5173 (host:true, so phones on the LAN work)
```

`npm run dev` builds `public/index.json` from `media/` first (and regenerates
thumbnails when the archive changes).

**Production / Docker** — the same stack as two containers: a **viewer**
(serves the archive with HTTP Range support, builds the index at startup and
re-indexes as new files land — if `fs.watch` is unavailable on the volume it
falls back to a 6 h rebuild, so restart the container to force one — plus a
few JSON API routes) and an optional **syncer**:

```sh
cp .env.example .env     # optional: port, sites, sync cadence, login gate…
docker compose up -d     # viewer + syncer; `up -d viewer` for viewer only
# → http://localhost:8080
```

The media server must support HTTP Range for video seeking — use the
shipped server/vite setup, not `python -m http.server`. On a server behind
a reverse proxy, set `VIEWER_BIND_IP=172.17.0.1` so the unauthenticated port
is only reachable through the proxy.

**Deploy to a server** — `./deploy.sh` pushes `origin`; CI runs the tests and,
only if they pass, builds and publishes the images; the server's `deployer`
container pulls the `:<sha>` tag, recreates the containers and health-checks the
viewer (through the public URL as well). The script watches the CI run with
`gh` while waiting for the images, so a failed/cancelled run errors out
immediately instead of waiting for tags that will never appear. Nothing is
built on the server, and a commit whose tests failed can never reach it.
One-time server setup and verification recipes: **`docs/runbook.md`**.

## Documentation map

| Doc | Covers |
|---|---|
| `viewer/README.md` | the viewer deep dive: routes, config, screens, HTTP API, login gate, search internals |
| `docs/downloading.md` | running the archivers: login/cookie harvesting, flags, on-disk layouts, the syncer, troubleshooting |
| `docs/api.md` | the reverse-engineered Message API (auth, endpoints, schemas, quirks) |
| `docs/accessibility.md` | the accessibility statement and known limitations |
| `docs/interaction.md` | the hover/press feedback vocabulary: tokens, families, how to add feedback |
| `docs/search-db.md` | the search stack (FTS5 + semantic) design tracker |
| `docs/runbook.md` | environment (WSL + OMV), deploy flow, verification recipes, gotchas |

## Repository layout

| Path | Purpose |
|---|---|
| `tools/` | the archivers (Python) + syncer entrypoint |
| `viewer/` | the web viewer (Svelte 5 + Vite) |
| `build/` | Dockerfiles (`viewer.Dockerfile`, `syncer.Dockerfile`, `deployer.Dockerfile`) |
| `deploy/server/` | the server-side deployer: `loop.sh`, `once.sh`, `install.sh` |
| `deploy/release.sh` | CI-only: tags a green commit and posts the release notes |
| `deployer-compose.yml` | the deployer's own compose project (see runbook §3.1) |
| `deploy.sh` | push origin → wait for the CI-built images → converge the server |
| `logs/` | tokens, session cookies, blog roster cache (gitignored) |
| `media/` | the archive itself (gitignored) |

The early emulator + mitmproxy setup that discovered the session-cookie
mechanism was removed after the desktop path proved out — see git history.
