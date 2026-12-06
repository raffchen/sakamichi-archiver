# Downloading content into the archive

How the archivers work, how to run them, and what lands on disk. The full
reverse-engineered Message API reference (auth, endpoints, schemas,
pagination) is **`docs/api.md`**; this doc is about *using the tools*.

Two archivers feed `media/`. Re-running either is always safe — existing
files are skipped, new content is added, metadata files are regenerated.

## 1. Messages (needs a subscription)

The Message app's API is backed by a long-lived **session cookie** (set on
login; the app itself never receives a refresh token). Harvest it once from a
desktop Chrome login, after which every renewal is a plain API call — no
browser needed:

```bash
# 1. start Chrome with remote debugging and log in (both sites, once).
#    --user-data-dir must be a path *this OS's Chrome* can open; keep the
#    profile dedicated so you get a debuggable instance, not a tab in your
#    everyday browser
chrome --remote-debugging-port=9222 \
    --user-data-dir="$PWD/chrome-profile" \
    --no-first-run "https://message.nogizaka46.com/" &

# 2. harvest the browser-wide cookie jar via the DevTools Storage domain
python tools/harvest-session.py
#    → logs/<site>-session-cookie.txt   (Chrome can be closed afterwards)

# 3. sync (incremental; tokens renew via POST /v2/update_token + cookie)
python tools/keep-alive.py             # optional between syncs: keep sessions warm
python tools/grab-media.py --member-id 47
python tools/grab-media.py --site sakurazaka46 --member-id 82 --full-history
```

> **Windows Chrome from a POSIX-ish shell:** `--user-data-dir` must be a
> Windows-style path. From Git Bash, `$PWD` already is one; from WSL, convert
> with `wslpath -w` — a raw `/mnt/c/…` value silently falls back to the default
> profile and just opens a tab in the already-running Chrome. Details in the
> runbook's CDP gotchas (`docs/runbook.md` §5.3).

### Token resolution

`grab-media.py` resolves its access token in this order: stored token → API
refresh with the stored cookie (rotating it automatically) → watching
desktop Chrome over CDP. If both fail: re-login and re-run
`harvest-session.py`.

Access tokens are ~1 h JWTs; the session cookie rotates on every renewal
and the tools persist each rotation. Only one owner may renew a session at a
time — two refreshing clients keep invalidating each other's cookie. Media
URLs are CloudFront-signed with ~10 min TTL, so pages are downloaded
immediately after fetch; on 403 the tool re-syncs with a fresh token and
retries. Details in `docs/api.md`.

### Flags

| Flag | Meaning |
|---|---|
| `--site <name>` | `nogizaka46` (default) or `sakurazaka46` — different domains, app IDs, tokens |
| `--member-id <n>` / `--member <substr>` | select member(s) |
| `--full-history` | walk the entire timeline via the `updated_from` cursor (needed when history > 200 msgs) |
| `--from <ISO date>` | start date for the full-history walk (default `2024-01-01T00:00:00Z`) |

### What lands per member

Under `media/<site>/messages/<member>/` (site is `nogizaka46` or
`sakurazaka46` — group-first layout):

| File | Contents |
|---|---|
| `picture/`, `video/`, `voice/` | media files, named `<message-id>_<published-at>.<ext>` |
| `single/` | the "current single" uniform artwork shown on the home/Talk page — date-stamped filenames accumulate per release |
| `profile/` | the member's chosen profile picture (+ `phone_image` variant) |
| `_manifest.json` | media-only message metadata |
| `_messages.json` | **all** messages (text + media), chronological, full API metadata |
| `_transcript.md` | readable transcript; `%%%` in messages is replaced with the display name from `archive.config.json` |

Message `type` values: `text`, `picture`, `video`, `voice` (audio messages are
typed `voice` — not `audio` — on this platform).

## 2. Blogs (public, no subscription needed)

The Blog tab mirrors the members' **official-site diaries**, exposed by a
plain JSON API — no session, no token:

```bash
python tools/grab-blog.py                 # the members in archive.config.json
python tools/grab-blog.py --all           # EVERY blog member, both sites
python tools/grab-blog.py --member 山川_宇衣
python tools/grab-blog.py --full          # refetch everything, ignore skip
```

Per member this fetches diary pages (50 entries per page, newest first, stops
at already-archived ids) and downloads thumbnails + inline images:

```
media/<site>/blogs/<member>/blog/_blogs.json   entries, oldest first (title,
                                        html content, timestamps, thumbnails)
media/<site>/blogs/<member>/blog/files/*  downloaded images (HTML rewritten
                                        to local `files/...` paths)
```

`blogs/` is a sibling of the message archives, so members without a message
subscription still get blog directories. Incremental and resumable — re-running
only picks up new posts.

Member roster + generations: `--all` uses `GET /v2/blog-members` (cached under
`logs/blog-members-<site>.json`) joined with
`viewer/public/blog-generations.json` — a static map (name, reading,
romanization, generation) built from the official nogizaka member JSONP and
the 櫻坂46 wiki. Relay accounts (e.g. 四期生リレー) are skipped.

## 3. Backfilling graduated members (sakamichi.co)

The official sites **delete a member's blog when they graduate**, so
`grab-blog.py` can't touch them anymore. sakamichi.co keeps a public mirror
of most graduated members' diaries, and `tools/backfill-sakamichi-co.py`
folds that mirror into the standard layout — same `_blogs.json` schema,
same `files/` conventions, so the result is indistinguishable from a
`grab-blog.py` archive:

```bash
# members.json: one [site, slug, uid, name, archived, posts] record per member
python3 tools/backfill-sakamichi-co.py members.json              # → media/unlisted/
python3 tools/backfill-sakamichi-co.py members.json --into media # → media/ directly
```

The mirror is fetched via `api.sakamichi.co` (list endpoint for metadata,
per-post detail endpoint for bodies and images); timestamps are UTC on the
wire and stored as JST. Posts the mirror never archived (its list endpoint
reports more posts than it has bodies for) are kept as metadata-only entries
(title/date/link, empty body).

**Keeping members out of the UI:** by default the script writes under
`media/unlisted/<site>/blogs/<name>/` — a parallel tree that build-index
never scans (it only looks at `<site>/blogs` one level deep), so archived
content stays on disk while the directory, search DB and thumbnails ignore
it. To make a member visible later:

```bash
mv media/unlisted/<site>/blogs/<name> media/<site>/blogs/
# then add them to viewer/public/blog-generations.json so the card gets its
# generation/graduated labels (they deliberately have no entry while hidden)
```

Incremental and resumable per member (atomic `_blogs.json` writes, existing
files skipped, single-instance lock) — safe to kill and re-run.

## 4. The syncer container (production)

`tools/entrypoint.sh` is the syncer container's loop; it does more than run
`grab-media.py` per member. Between full rounds it can run cheap **probe
rounds** (`SYNC_PROBE_INTERVAL`, e.g. `3m`) that fetch only the newest
message per member (~1 KB) and sync just the members whose newest message is
new or edited — so new messages land within minutes instead of waiting for
the full round. It also carries an optional **Uptime Kuma heartbeat**
(`PUSH_URL`), fires **failure notifications** via `NOTIFY_URL`
(ntfy/SMTP/webhook) when e.g. the session cookie expires (with a recovery
notification when a fresh cookie lands), and runs the blog phase.

A fresh cookie can be pushed into a running viewer's `/data/logs` volume
with `tools/session-upload.py` — no shell access needed.

## 5. Other tools in `tools/`

| Tool | Purpose |
|---|---|
| `keep-alive.py` | token renewal via `/v2/update_token` between syncs (`--loop 45m` for daemon mode) |
| `harvest-session.py` | browser-level cookie read after a login (once per login) |
| `cdp.py` | Chrome DevTools Protocol helper used by the grabbers (auto-probes IPv4/IPv6 loopback) |
| `migrate-media-layout.py` | one-shot migration to the group-first `media/<site>/…` layout (dry-run by default) |
| `session-upload.py` | `harvest-session.py` + upload step into the viewer's `logs/` volume |

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| 400 "api_major_version" from API | missing `X-Talk-App-ID` / `X-Talk-App-Platform` headers — grab-media.py sends them |
| HTTP 400 on `update_token` | session cookie expired/revoked — re-login in the Chrome window, then `python tools/harvest-session.py` |
| Blog member greyed out in the directory | their backfill hasn't run yet — `python tools/grab-blog.py --member <name>` |
| Session dies between runs | a second client renewed the cookie elsewhere — only one owner may renew a session at a time |

For the Message API's own quirks (signed-URL failures, inclusive cursors,
group vs member IDs, lying file extensions), see `docs/api.md`.
