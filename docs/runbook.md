# Runbook — working on the project & deploying to the server

Everything an agent (or a future you) needs to work in this repo without
re-learning the hard way. For the search stack's design decisions see
`docs/search-db.md`.

## 1. Environment map

| Piece | Value |
|---|---|
| Server | see **`deploy.env`** (gitignored; `deploy.env.example` is the tracked template) — OMV NAS over Tailscale |
| Server app dir | see `deploy.env` (`APP_DIR`) — the git checkout the deployer converges (`git merge --ff-only origin/main`). It still accepts pushes (`receive.denyCurrentBranch=updateInstead`), but nothing in the deploy path pushes to it any more |
| Public URL | see `deploy.env` (`HEALTH_URL`) — login-gated talk side (`VIEWER_USERS_FILE` preferred, or legacy `VIEWER_PASSWORD`, in the server's `.env`; blog endpoints + `/api/blog` are public, message endpoints answer 401 to curl) |
| Local test | `http://127.0.0.1:8080` (docker, container `sakamichi-archiver-viewer-1`) |
| Server API tests | `http://172.17.0.1:$VIEWER_PORT` via ssh (docker bridge gateway; the viewer port is not exposed publicly) |
| Remotes | `origin` = GitHub (`raffchen/sakamichi-archiver`) — the source of truth: CI builds there and the server pulls from it. `omv` (the appdata dir as a git remote) is legacy, kept only for emergency pushes |
| Archive data | `media/` — bind-mounted into containers; **never in git, never in an image**. The full archive exists **only on the server** — the local `media/` is a partial mirror, so anything that must see every entry (surveys, grep sweeps, counts) runs on the server: see §6 |
| Machine secrets | `ssh-creds.txt`, `deploy.env` — gitignored, this machine only |

Server-host facts: **no node** on the OMV host — pipe JSON through local node
(`ssh … curl … | node -e …`). Docker on the server is rootless-ish? No — run
docker via the ssh user directly; the compose project name is
`sakamichiarchive` (different from local `sakamichi-archiver`).

### Reader accounts

`VIEWER_USERS_FILE` points at a **path inside the viewer container**. The
compose file mounts the gitignored `./secrets/` directory at `/data/users`
read-only, so the normal server layout is:

```
<APP_DIR>/secrets/viewer-users.json    # mode 600, owner uid 1000, never committed
VIEWER_USERS_FILE=/data/users/viewer-users.json   # in the server .env
```

The container runs as uid 1000 (`node`), so the file/dir must be readable by
that uid (`chown 1000:1000`, mode 600/700). Generate an entry with the helper
(password on stdin, never argv):
`read -rsp 'Password: ' PW; echo; printf '%s' "$PW" | node viewer/scripts/hash-password.mjs <user> "<Display Name>"; unset PW`.
The helper writes argon2id hashes on Node 24.8+ (the viewer image pins
`node:26.14-slim`) and scrypt with a note on older runtimes, e.g. the WSL host
if it is still on Node 22 — either format verifies, so mixing hosts is fine.
Set `VIEWER_AUTH_SECRET` (e.g. `openssl rand -hex 32`) and
`VIEWER_OWNER=raff`; changing the auth secret logs everyone out, changing one
account's password does not. The legacy `VIEWER_PASSWORD` still works and is
ignored once `VIEWER_USERS_FILE` is set. Preferred names are changed from the
Talk home's gear menu (`POST /api/profile`) and stored in
`reader-profiles.json` on the db volume; `display_name` in the credentials
file is only the initial fallback.

### Test reader account (agent)

A long-lived test login exists for the assistant's live-site checks:

| | |
|---|---|
| Username | `test-reader` |
| Display name | `Test Reader` |
| Public URL | `HEALTH_URL` from `deploy.env` |
| Password | `~/.sakamichi/test-reader.txt` (mode 600, outside the repo) |

The credentials file on the server has this account alongside `raff`. It has
its own reader-state and preferred-name profile, so using it for blog reads,
talk seen markers and name changes does not touch the owner's progress. The
plaintext credential file is deliberately outside the repo; never copy it into
the tree or commit it. Recreate the account with the normal hashed-credentials
procedure if the local file is lost.

## 2. Daily loop (local)

```bash
cd viewer
npm run index            # rebuilds public/index.json + thumbs + index.sqlite
npm run index            # run twice: 2nd run must print "index unchanged —
                         # skipped write + db sync" (content-hash no-op check)
npm run check            # svelte-check, expect 0 errors
npm test                 # vitest (format/display/store/actions)
npm run test:a11y        # playwright/axe suite — 48 specs, builds + serves static
npm run build            # vite production build
cd ..
docker compose build viewer && docker compose up -d viewer
# then test the BUILT app at http://127.0.0.1:8080 (see §5 for why not localhost)
```

`npm test` and `npm run test:a11y` are different suites and both matter: the
playwright specs under `viewer/test/a11y/` assert real rendered text (the
translation label name, for instance), so a UI copy change breaks *them*, not
vitest — running only `npm test` will look green and still land a red suite. The **container has its own DB copy** in the `viewer-db` named
volume, built by the image's own code at boot — a local `npm run index` does
NOT update the container. Testing a scripts/ fix in Docker always needs
`docker compose build viewer` first.

## 3. Deploying

Code ships as a **CI-built image**, never as an on-box build:

```
git push origin main                      (or ./deploy.sh)
   │
   ├─ GitHub Actions: check + vitest + playwright, and only if all passed
   │  build + push
   │     ghcr.io/raffchen/sakamichi-archiver-{viewer,syncer}:<sha> (+ :latest)

   └─ the deployer container on the server (deployer-compose.yml, polls 10 min)
      ff-merge origin/main → pull :<sha> → up -d → health poll → rollback
```

The gate is structural: **the `:<sha>` tags only exist if every test job
passed**, so the deployer's "do the images exist" check *is* the CI verdict —
no status API, no token, nothing to drift.

### 3.1 The deployer

`deployer-compose.yml` + `deploy/server/{loop,once}.sh`, in its own compose
project (`sakamichi-deployer`) so the app's own `up -d` can never recreate the
process that is running the deploy. `once.sh`, in order:

1. `git fetch origin main`; if `origin/main` is the recorded deployed sha, stop.
2. Docs/markdown/CI-only commit → ff-merge and stop. No restart at all (the
   old deploy rebuilt everything for a README tweak).
3. **Pull `:<sha>` for syncer, then viewer.** A missing tag means CI is still
   running (or red) → stop, retry next poll. Both tags are required, and a
   failed image job can only leave the earlier of the two behind, so a red run
   never satisfies it.
4. ff-merge, sync OMV's compose copies, `IMAGE_TAG=<sha> docker compose up -d
   --no-build`.
5. Poll `172.17.0.1:$VIEWER_PORT/api/health` for 6 min. Success records the
   sha; failure rolls the images back to the previous sha and marks the commit
   `failed` so the loop doesn't rebuild it every 10 min.

Knobs (server `.env`): `IMAGE_TAG` (pins what runs; the rollback lever),
`POLL_SECONDS` (600), `KEEP_IMAGES` (3 — older sha tags are pruned; a viewer
image is ~0.7 GB), `KUMA_PUSH` (heartbeat on success/failure),
`APP_DIR`/`APP_PROJECT`/`DOCKER_GID` (written by the install step). `APP_DIR`
must be bind-mounted at the **same absolute path** inside the deployer: the app
compose file's relative binds (`./secrets`, `./translations`,
`${MEDIA_HOST_DIR:-media}`) are resolved by the host daemon, not by the client.

Operating it (`--install-deployer` sets all of this up):

```bash
docker logs -f sakamichi-deployer                 # the poll loop's log
docker exec sakamichi-deployer /deploy/once.sh    # converge now
# state lives on the deploy-state volume (docker volume inspect sakamichi-deployer_deploy-state):
#   hold    — pause auto-deploys while it exists
#   failed  — the sha that broke here; delete it to retry that commit
#   deployed/history — what is live / the last KEEP_IMAGES tags kept on disk
```

The GHCR packages must be **public** (one-time: package settings → visibility)
for the box to pull without credentials — the images contain source only, which
is already public. If they stay private, `docker login ghcr.io` has to happen
*inside* the deployer too (its `HOME` is the state volume).

### 3.2 Deploying from the dev machine

```bash
./deploy.sh                     # push origin → wait for the :<sha> images → converge
./deploy.sh --no-push           # converge to origin/main now (waits for that commit's images)
./deploy.sh --install-deployer  # install/refresh the deployer (idempotent)
./deploy.sh --local-build       # EMERGENCY: build on the server, bypassing CI + GHCR
```

`./deploy.sh` finishes by fetching the **public** `HEALTH_URL`, not just the
container on the docker bridge — a Caddy/TLS/DNS breakage counts as a failed
deploy. While waiting for the `:<sha>` images it watches the commit's CI run
with `gh` and fails immediately when the run completes red/cancelled (printing
the run URL and the `gh run view <id> --log-failed` hint) instead of waiting
out the 10-minute image poll; if `gh` is missing or unauthenticated it warns
and falls back to the image poll. With no argument the script is just a fast
path for the poll: the timer does the same thing on its own within 10 min.

Rollback: `IMAGE_TAG=<previous sha> docker compose up -d --no-build` in
`APP_DIR` (the last `KEEP_IMAGES` shas are still on disk). A broken *compose*
change needs `git checkout <sha> -- docker-compose.yml` first, then the same
command.

`--local-build` leaves the tree, `IMAGE_TAG` and the running image out of step
with each other — re-run a normal deploy as soon as GitHub/GHCR is healthy.

Local images still build normally (`docker compose build viewer`); composing
`image:` + `build:` in the same service is what lets the dev machine build and
the server pull.

### 3.3 What a deploy does to the running stack

Deploy behavior you can rely on:

- **One-off grab containers survive** (`sakamichiarchive-syncer-run-*` —
  created by `docker compose run`, not `up`). A long blog backfill is NOT
  killed by a deploy.
- The syncer daemon (`-syncer-1`) restarts cleanly; grab-media rounds are
  incremental, nothing is lost.
- Runtime `%%%` expansion: build-index now leaves the placeholder in
  `index.json`, so the first boot after that change updates affected message
  rows (and their embeddings) once. Local partial archive: 32 messages;
  the server's full corpus will be larger but still message-only.
- Reader-state migration: the old single `blog-read-state.json` is copied to
  `reader-state/<owner>.json` once and the old file is kept as
  `blog-read-state.pre-multiuser.json`. Restore that backup by hand only for
  a rollback before the first per-user save; after that the per-user files are
  authoritative.
- Viewer restart: boot re-syncs its SQLite DB from media. When code changes
  strip/derive differently (e.g. body md5 changes), rows update and affected
  embedding vectors re-embed lazily — minutes, not hours. A genuinely fresh
  volume, or a **model/schema switch** (`EMBED_MODEL`, `SCHEMA_VERSION`), is
  the slow path: the full blog+message corpus re-embeds. On the server (granite
  q8, 768d) that is ~3.7k blog vectors + messages — watch `docker logs -f` for
  `embedded N post chunks + M messages` (stay calm, `docker top`).

Volumes on the server (survive image rebuilds): `media` (bind),
`viewer-db` (SQLite index **plus the per-reader `reader-state/*.json` and
`reader-profiles.json` sidecars**), `viewer-model` (embedding model; granite ~279 MB,
downloads once from HF on first boot), `viewer-thumbs` (ffmpeg thumbs — chat
grid + blog card crops; write-once per source file, so a deploy only encodes
new posts instead of the whole archive, which was ~10 min of ffmpeg per boot).
That write-once behavior cuts both ways: changing the thumb recipe in
build-index.mjs does NOT retroactively fix existing crops — purge the affected
outputs (`find /app/public/thumbs/blog -name _single.jpg -o -name _talk.jpg | xargs
rm -f` inside the viewer container, then restart it; the boot build re-encodes
just those) before expecting a new look to show up.

### 3.4 The viewer runs as uid 1000 (`node`) — one-time volume chown (D4)

Since 2026-12 the viewer image runs as non-root (`USER node`, uid 1000).
The image chowns its OWN state dirs (`/data`, `/app/public`) at build
time, and a **fresh** named volume inherits that ownership on first mount
— so a new install needs nothing. Volumes that already existed from the
root era keep their old ownership and need a ONE-TIME fix before (or
right after) the upgrade:

```bash
for V in viewer-db viewer-model viewer-thumbs secrets; do
  docker run --rm -v sakamichiarchive_$V:/v alpine chown -R 1000:1000 /v
done
# media: bind-mounted from the host (MEDIA_HOST_DIR) — it must be
# readable (and for fresh installs writable) by uid 1000; if the share is
# already owned by a uid-1000 user (the deploy user), nothing to do there.
```

Symptom of skipping this: the boot build dies writing index.json or the
DB (`EACCES`/`EPERM` in `docker logs`), the container stays up but
health 404s `/api/version` ("no index yet").

### 3.5 Releases (on demand, bookkeeping only)

Deploys are continuous; releases are deliberate. A release is a label on a
commit that is already shipped, and it exists to name a **checkpoint**, not to
count commits — one per push would mean ~20 tags a day and a number that
measures nothing. So nothing cuts a release automatically:

```bash
task release              # dispatch the Release workflow, follow it
task release:major        # the viewer app itself was overhauled
task release:dry          # local preview of the version + notes, writes nothing
```

`task release` runs `.github/workflows/release.yaml` in CI, which calls
`deploy/release.sh`: it computes the version from the commits since the last
`v*` tag, re-points the images at that tag (same digest, no layers move),
creates the annotated tag and publishes the GitHub Release. It runs in CI
because the image tags are pushed with the workflow token — releasing from a
laptop would need a `docker login ghcr.io` with `write:packages`.

Version rule: `minor` for any `feat`; `patch` otherwise. A `!:` subject, a
`BREAKING CHANGE:` footer line, a `SCHEMA_VERSION` bump and a changed default
`EMBED_MODEL` are **minor** as well — they surface in the notes instead (see
below). A major is only ever `-f major=true` / `task release:major`, because
it means the app was reworked, not that a diff touched a schema.

The notes are the commit subjects **and bodies** (the why survives), preceded
by a **Deploy cost** section when the range touches the schema constant, the
model default, a Dockerfile/.dockerignore/package file, or
`docker-compose.yml` — the changes whose cost is invisible from the subject
line. That is where "this one re-embeds the corpus" belongs, not in the
version number.

`./deploy.sh` prints how many commits are unreleased, so a forgotten tag is
visible at the next deploy instead of only in hindsight.

What a release is **not**:

- **not a deploy gate** — the deployer asks whether `:<sha>` exists, so a
  missing or failed release never holds back a fix;
- **not a deploy trigger** — deliberately no `release: [published]` workflow.
  The tag names a commit the deployer already shipped, so the tag means "went
  out", while `IMAGE_TAG` + the deployer's `deployed` state mean "is live now";
- **not a version file** — `viewer/package.json` stays `private`, nothing
  consumes a version string, and a bump commit would mean a restart for a
  number.

Releasing a commit whose image was never built fails before anything is
written (the version tags are created first, from the `:<sha>` image), so a
tag can only ever name something that was built and tested.

## 4. Architecture quick facts

- **Search index** (`viewer/scripts/db.mjs`, schema v7): `posts` + `messages`
  mirrored from media files, FTS5 trigram index, kuromoji `reading` columns,
  embeddings in sqlite-vec (`vec_posts`: a cleaned-title vector `idx=-1` +
  ~280-char body chunks per post, `vec_messages` whole-message). Model is
  granite-embedding-278m (768d) by default — see `viewer/scripts/embed.mjs`.
  v7 adds the routed EN index (`post_trans` + `post_chunks_en` +
  `vec_posts_en`, 384d bge-small-en) fed by `./translations/en.jsonl`
  (gitignored; the off-box Gemma backfill) mounted at `/data/translations` —
  a missing/empty file leaves the EN tables empty and search stays JA-only;
  a new or changed file triggers the EN sync on the next build (`trans_sig`
  gate). Posts the file doesn't cover (new posts, edited fugumt rows) are
  translated in-build by the FuguMT filler (server-only: docker-compose sets
  `EN_FILLER=1`; local builds never translate; capped at 200 posts/build).
  The filler has no prompt, so before translating it substitutes the known
  member names with their canonical romaji (`viewer/scripts/names.mjs`, from
  `archive.config.json`) — without that, `愛季` came back as "season" and
  `谷口愛季` as "taniguchi aki".
  See `docs/search-db.md` §1/§5.7/§7.
  Everything derivable; delete the DB and it rebuilds.
- **Search API** `/api/search?q=&limit=&type=message|blog`: `exact` (FTS5,
  bm25, `<mark>` snippets) + `related` (cosine groups — blog cap 12 / message
  cap 8 unscoped, full 20 scoped; array order blog-group then messages;
  deduped vs exact). `SEMANTIC_LOG=1` logs score distributions.
- **Vector index**: `vec_posts`/`vec_posts_en` carry a vec0 **partition key**
  on `site` (schema v14), so a site-scoped KNN scans one site's vectors — 424 ms
  → 115 ms for `nogizaka46` on prod (search-db.md E27). The migration rewrites
  the tables in place (rowids preserved, no re-embed) and takes ~2–4 min once
  per DB; readers stay on the old WAL snapshot until it commits.
- **Search threads**: the search itself runs in `scripts/search-worker.mjs`
  (one worker, `SEARCH_WORKERS=1`), so the HTTP thread only awaits a message and
  readers never wait for a search — `/api/health` stays ~1 ms during a
  4-searcher burst. Do **not** raise `SEARCH_WORKERS` without also capping
  onnxruntime's intra-op threads: two workers measured 2–3× *slower* on
  concurrent English searches because one rerank already uses every core
  (search-db.md E28). `SEARCH_TIMEOUT_MS` (120 s) kills a hung worker
  (SEARCH_WORKER_LOST → `available:false`), and the pool respawns on demand.
- **Search gate**: one search computes at a time, identical queries share the
  running computation, answers are cached for 10 min, and a full queue is
  refused with `429` + `Retry-After` (the client shows "search is busy").
  Knobs: `SEARCH_CONCURRENCY` (1), `SEARCH_QUEUE` (4 — worst wait ≈ queue ×
  ~1.2 s), `SEARCH_CACHE_MS` (600000; 0 disables), `SEARCH_CACHE_MAX` (200),
  `RERANK_BATCH` (1 — one pair at a time is both faster and deterministic
  here, see search-db.md E26). A search is 0.5 s (CJK) to 1.5 s (EN-routed) of
  blocked event loop, so unbounded concurrency was a self-inflicted outage.
- **Shared AI digests / member cards / group Digest happenings** (schema v16,
  `viewer/scripts/{digest-llm,digests,cards,notables-llm,notables-generate,notables,digest-api}.mjs`):
  monthly per-member digests (`member_digests`, prompt `md-v5`; notables use
  the same five domain kinds and quiet-month empty-array rubric as the Editor
  Pass; legacy `md-v1` rows still render their old kind labels), recency-
  weighted member cards (`member_cards`, prompt `card-v2`), verbatim fan-wiki
  career facts (`member_facts`, mirrored from the syncer's v2
  `logs/wiki-members-*.json` behind `wiki_sig`), and month-grouped group Digest
  happenings (`notable_months`, keyed `(site, month)`, prompt `notable-pass-v6`).
  The Editor Pass (`generate-notables.mjs`) turns each site/month's non-`other`
  member-digest notables into **storylines** with five domain kinds
  (`release`/`live`/`roster`/`solo`/`milestone`), a `significance` why-chosen
  phrase, 1-3 `key_posts`, all supporting `post_ids`, and a `post_angles` map
  (short non-empty angle for every related non-key post, ≤160 chars; old rows
  without it still serve with blank related angles); each month receives
  the previous two months' stored storylines so late posts attach across
  months (`attachments`), and the read model folds those attachments in. The
  v16 migration drops the old ISO-week `notable_weeks` table. All monthly
  digest/card generation is offline and capped: `DIGESTS=1` enables the build
  hook (`DIGEST_MAX=4` pending buckets/cards per build, translator probe-gated,
  failures stay pending); the build hook's notable work is deterministic prune
  only (`syncNotableMonths` — stale months stay servable until regenerated).
  The CLI `generate-digests.mjs` takes the same hashes/tier rules and
  `--limit`, with `--kind digest|card|notable|all` (`--kind notable` only prunes
  orphan months; `generate-notables.mjs` builds Editor Pass rows).
  `input_hash` gates: digest = sorted post `(id, at, trimmed title, body_md5)`,
  card = digest hashes + stats + facts hash + `as_of` (corpus newest month),
  notable month = candidates + prior-month open-storyline references; tier
  order `gemma4 > e4b > e2b > fugumt` and prompt-id bumps refill weaker/stale
  rows. Public APIs: `GET /api/digests/member/<key>` (member card + facts +
  months), `GET /api/digests/notable[?month=YYYY-MM&site=<site>]` (month/
  storyline payload with posts enriched from `posts` + canonical romanized
  member names) — both public like the blog archive. Historical backfill runs
  **off-box** on the 3090/26B as file tier (`src=gemma4`) via the digest trio
  (`export-digests.mjs` -> `generate-digests-offbox.mjs` -> `import-digests.mjs`)
  and the notable trio (`export-notables.mjs` -> `generate-notables-offbox.mjs`
  -> `import-notables.mjs`; off-box chaining keeps per-site prior-month state,
  import revalidates hash/prompt/citations/name guards/src tier and processes
  months ascending); no automatic boot mirror. Server sidecar handles the
  incremental recent window only. Never run a second model copy beside the NAS
  sidecar (one-model RAM budget). See the off-box recipes in §6.
  Gotchas: digest `input_hash` uses post ids/at/trimmed title/`body_md5`,
  **not** the EN translation text — after fixing a translation you must
  regenerate affected digests with `--force` (the automatic gate won't see
  it). The translation name roster merges `archive.config.json`, archived
  message members, and archived blog member keys, with the wiki-sourced
  `public/blog-generations.json` names canonical (blog-only members otherwise
  have no glossary and guessed names like `Aio Sato`); western order puts the
  surname last, including multi-word given names (e.g. `Ayano Christie
  Yoshida`). The digest/card guard also uses the canonical roster and skips
  `relay: true` collective accounts. Citation links preserve the current
  month/page context (`?month=…&post=…`), and career facts render
  independently of the LLM card.
- **Canonical song titles** (`viewer/public/song-titles.json`, generated by
  `python3 tools/fetch-wiki-songs.py` from the fan-wiki
  `Category:{Nogizaka46,Sakurazaka46,Hinatazaka46,Keyakizaka46} Songs`
  categories; Keyakizaka songs map to `sakurazaka46`). Canon is the wiki
  **page title** with the trailing ` (Song)` disambiguator stripped — e.g.
  `Henshuu` (not "Editing"), `Ichido Suki ni Natta Hito` (not the English
  translation); `jp` carries the Japanese infobox/lead aliases for source
  matching. The post/message translators (both `translate-llm.mjs` and
  `tools/gemma-translate.py`) detect song titles **contextually** in Japanese
  source (quotes or a song-specific adjacency; everyday words like 編集/日常/
  きっかけ do not trigger), add `Japanese = CanonicalTitle` to the prompt, and
  retry with only those contextual source spans pre-romanized if the model
  translates one differently. Digest/notes/reduce/card prompts get a dynamic
  "keep these canonical song titles" hint for canonical titles present in
  their input; leftover Japanese aliases are cleaned before storing. Refresh
  the JSON manually after the wiki adds songs, then commit it (like
  `blog-generations.json`; no runtime network). Existing translations that
  predate the canonical list are audited with
  `export-song-repair.mjs` (inside the viewer on the server) and re-translated
  off-box via `tools/gemma-translate.py --songs …`; append those rows to the
  translation file tier, then regenerate the affected digests/cards (the
  digest hash ignores EN text, so `--force` is required) and regenerate the
  affected Editor Pass months with `generate-notables.mjs` (changed digest
  notables/storyline hash makes those months pending).
  `translate-llm`/`gemma-translate` base `INSTR_POST`/`INSTR_MSG` constants
  remain byte-identical; the song glossary is input-specific like the member
  name glossary. Existing digest/card prose can be patched in-place without a
  full regeneration: after the repaired translations are mirrored into the DB,
  run `node /app/scripts/repair-digest-songs.mjs --db /data/db/index.sqlite
  --url "$TRANSLATE_URL" --concurrency 4 --state /tmp/digest-song-repair.done`
  inside the viewer (it asks for the old phrase per source song and substitutes
  the canonical title, prunes orphaned notable months, and logs failures for a
  full `generate-digests.mjs --kind digest/card --force`); affected notable
  months regenerate via `generate-notables.mjs`. For a much
  faster local-GPU pass, use the export/import pair:
  `repair-digest-songs.mjs --export jobs.jsonl` on the server → run
  `node viewer/scripts/repair-digest-local.mjs jobs.jsonl fixed.jsonl
  [http://127.0.0.1:8099/v1/chat/completions] [4]` locally (same schema, writes
  only changed rows + `.fail.jsonl`) → `repair-digest-songs.mjs --import
  fixed.jsonl` on the server (updates digests/cards, prunes orphaned notable
  months; regenerate affected months via `generate-notables.mjs`).
- **`/api/index`** serves a slim index (texts truncated except the 5 newest
  messages per member); threads/gallery fetch `/api/member/<slug>` on demand.
  Dev mode (`vite`) serves the raw file — full texts + client-scan fallback.
- **`/api/translations/<slug>`** serves one member's stored message
  translations (`{translations: {"<msg id>": {en, src}}}`) for the thread's
  per-bubble 文A toggle; `src` names the model (`gemma4` / `fugumt`).
  Auth-gated like the messages themselves, read-only over `message_trans`,
  and stale rows (edited after translating) are withheld.
- **`/status`** (public) shows when each site's Talk and Blog tabs last
  synced plus the next Talk/Blog pass, then the translation coverage. Last
  runs come from `logs/<site>-session-status.json` (grab-media) and
  `logs/<site>-blog-status.json` (grab-blog); the schedule comes from
  `logs/sync-state.json`, written by `tools/sync-state.py` after every syncer
  round. `/api/translation-status` returns the same payload as JSON. The HTML
  timestamps are emitted as UTC but a small inline script rewrites them to the
  reader's browser timezone (the exact UTC stamp stays in the title).
- **`/api/blog`** feed reads the DB (indexed) with the file scan as fallback.
  Post detail serves the archived HTML from `posts.content_html` (one indexed
  row), guarded by `src_mtime`; a stale/NULL copy falls back to parsing the
  member's `_blogs.json`. Blog list rows are cached per file (mtime+size).
- **Reverse proxy**: Caddy on the host, config at `<appdata>/caddy/Caddyfile`
  (**not in this repo** — OMV manages that compose project). It terminates
  TLS, does a MaxMind GeoIP deny for some regions, 404s `/api/secrets*`, and
  proxies to `host.docker.internal:$VIEWER_PORT` with `flush_interval -1`.
  `sakamichi-archive`'s site block turns on **`encode zstd gzip`**: the JSON
  API is large and `no-store` (`/api/index` 94 KB, feed 44 KB, member list
  19 KB per visit), and gzip takes those to 22-32 % — measured 186 KB →
  54 KB of wire per visit, which is what decides how many concurrent readers
  the home uplink can serve. Images are unaffected.
  Re-apply it if that compose project is ever rebuilt from scratch.
- **Uplink health** (2026-12): the house uplink collapsed to **5.3 Mbps up**
  while download stayed at 340-430 Mbps and the router's own UI answered in
  11 ms — the OMV's NIC showed zero errors. The discriminator was **LAN
  throughput**, which had also fallen (97 Mbps between two LAN hosts, 458 Mbps
  after) even though it never touches the ISP. A router restart restored
  everything: upload 5.3 → 81-110 Mbps, LAN 97 → 458/547 Mbps, and TCP
  retransmits during an upload fell from 0.64 % to 0.03 %. So: **measure both
  directions and both paths** before blaming the ISP or the box — a degraded
  AP/flow-offload state throttles everything through it. Quick probe (run on
  the host, ~2 s):

  ```sh
  head -c 20000000 /dev/urandom > /tmp/u.bin
  curl -s -o /dev/null -X POST --data-binary @/tmp/u.bin \
    -w '%{speed_upload} B/s\n' https://speed.cloudflare.com/__up
  ```

  Under ~20 Mbps is the failure signature; run the same command on a laptop on
  the same network to tell "the link" from "this box". Also compare LAN
  throughput (`iperf3 -c <peer>` both ways) — if LAN is slow too, it is the
  switch/AP, not the ISP.

  **Topology matters here**: the OMV is a Proxmox guest (NIC OUI bc:24:11)
  whose host is wired into a **TP-Link Deco satellite** (gateway OUI 78:20:51)
  whose backhaul is **wireless** — so every request the site serves crosses
  that shared radio hop, LAN or WAN. Healthy state, measured after the
  restart: RTT to the gateway 2.5 ms min / 4.4 ms avg with peaks of 10-17 ms
  and 0 % loss, LAN 458-547 Mbps, upload 95-110 Mbps. The degraded state
  (5 Mbps up, 97 Mbps LAN, 20x retransmits) points at the satellite's backhaul
  rather than the ISP or this box. If it recurs, check in the Deco app: that
  satellite's backhaul type/band/rate, whether Ethernet backhaul is possible
  (best fix — takes the radio out of the site's path), and any HomeShield/QoS
  device limit. This is also the strongest argument for edge-caching
  `/thumbs` and `/media`: it keeps the 9.6 MB-per-cold-visit image traffic off
  a hop that can degrade.
- **Syncer**: each `SYNC_INTERVAL` (30 min) runs, per site in `SYNC_SITES`,
  `grab-media.py --site <site> --subscribed` (messages; refreshes the API
  token). Blogs ride on their own schedule (`SYNC_BLOG_INTERVAL`, default
  1h — blogs are far rarer than messages): the phase piggybacks on the next
  due round and covers all sites in that pass, running
  `grab-blog.py --all --site <site>`. The blog grab's generation-map filter
  reduces the roster to **current members** — graduated members are skipped
  (their blogs are erased upstream; images 404), unranked accounts
  (運営スタッフ, 研究生) too, and the 期生リレー relays only ever see a
  one-off `--relays` backfill (they run just a gen's first year upstream and
  then stop; the finished archive is left alone). `SYNC_BLOG=0` disables the
  blog phase; its failure is loud but doesn't flip the Kuma heartbeat (media is
  the paging signal). Up-to-date members cost one API page each (~1–2 min
  per site).
- **Chip face mirror**: every blog sync also mirrors each member's official
  portrait under `media/<site>/blogs/<key>/single/` — the whole member list
  (graduated included; the sources are the official sites' public member
  listings, no talk token), so the filter sheet's chips have a face for
  members the messages tree never carries. Same-name dedup keeps a
  steady-state pass at two GETs per site. `--singles-only` runs just the
  mirror pass (backfill), skipping blog grabs.
  Official sources don't cover everyone (saku's artist-page regex misses
  graduated entries, hinata's JSONP has no image_src for graduates, three
  nogi graduates' img fields fail, ~38 archived members predate the current
  roster) — the fan wiki (akb48.fandom.com MediaWiki API) fills the gaps
  for all three sites: roster-page crawl → each member page's infobox
  `jpname` maps romaji back to the kanji names, then the portrait comes
  from the member page's Profile Images gallery (its group-header section,
  newest-first — the first entry is the LAST profile from their time in
  the group; the infobox lead image can't be trusted for graduates, it
  often shows them at their post-group agency), fetched full-res via
  `prop=imageinfo&iiprop=url` + `format=original` (defeats the webp
  negotiation). One crawl per site, cached to
  `logs/wiki-members-<site>.json`; portraits already sourced from the wiki
  refresh automatically when the gallery image differs from the infobox
  one. The only members left on their post thumb are the
  期生リレー/運営/研究生 group accounts (no portrait exists anywhere).
  Facts/portraits refresh **manually** (no TTL): run
  `docker compose run --rm syncer python grab-blog.py --all --singles-only --refresh-wiki`
  after graduations, senbatsu announcements or roster changes; the viewer
  mirrors the new v2 caches behind `wiki_sig` on the next build.
- One-off manual grabs: `docker compose run --rm syncer python grab-blog.py …`
  on the server (`--all`, optionally `--site`; entries are incremental per
  member). Use `--full` only to force a refetch.

## 5. Gotchas — read before debugging anything

1. **`localhost` vs `127.0.0.1` from Windows Chrome.** The Windows-side
   `localhost:8080` has served a *stale* bundle while `127.0.0.1:8080` hit the
   real container. Always test against **`http://127.0.0.1:8080`** in CDP
   scripts. Symptom if you forget: your new code "doesn't run" (listeners
   missing, old overlay present) with zero console errors — check the loaded
   asset filename (`performance.getEntriesByType('resource')`) before
   debugging the code.
2. **Never kill all Chrome processes** — only the specific PIDs your script
   spawned. The user runs a real browser.
3. **CDP screenshots**: spawn `/mnt/c/Program Files/Google/Chrome/Application/chrome.exe`
   with `--headless=new --remote-debugging-port=<unique> --user-data-dir=<unique>`
   (unique per run — persistent profiles serve cached bundles). The profile path
   must be one Windows Chrome can actually open: a WSL path (`/tmp/cdp-x`) is
   invisible to it, and a backslashed `C:\…` arrives mangled through WSL spawn —
   either way Chrome quietly falls back to ONE shared profile, and the "fresh"
   run starts from the previous run's `localStorage` plus a cached bundle. Use a
   forward-slash Windows path: `C:/Users/<you>/AppData/Local/Temp/cdp-x-<ts>`.
   Same rule for the harvest login (`docs/downloading.md` §1): from **Git Bash**
   `$PWD` is already a Windows-style path, so `--user-data-dir="$PWD/chrome-profile"`
   just works; from **WSL** convert with `wslpath -w` — a raw `/mnt/c/…` value
   silently falls back to the default profile and just opens a tab in the
   already-running Chrome instead of a debuggable one.
   Then confirm the build you're testing: read `location.hash`-adjacent resource
   names from the page (`performance.getEntriesByType('resource')`) and compare
   the `index-*.js` with `curl -s http://127.0.0.1:8080/ | grep -o 'index-[A-Za-z0-9_-]*\.js'`.
   Disable cache (`Network.setCacheDisabled`) for good measure, and wait for
   `http://127.0.0.1:<port>/json/list`. Raw WebSocket CDP (no npm deps) —
   see `viewer/scripts/shot.mjs` and /tmp test scripts for the pattern. To clear
   `localStorage`, evaluate `localStorage.clear()` while ON the app's origin
   (about:blank has its own), then do a full reload.
4. **Programmatic focus in CDP needs a synthetic `FocusEvent` dispatch** —
   real `.focus()` doesn't land in headless runs.
5. **`/tmp` writes occasionally don't persist** (WSL/9p weirdness) — after
   writing a script, `stat`/`head` it before running; after a confusing
   failure, verify the file you ran is the file you wrote.
6. **`node:sqlite` printed ExperimentalWarning on Node 22** — the viewer image
   is now `node:26.14-slim`, which no longer warns, so `--no-warnings` is
   optional (harmless; the in-container `docker exec … node -e "…"` recipes
   keep it). Hosts on Node 22 still need it.
7. **SQL inside JS strings in db.mjs uses `--` comments**, not `//` (JS comment
   syntax inside SQL strings breaks the query).
8. **server.mjs is plain JS** — no TS syntax (`null as string | null` crashes
   the container at boot). Use JSDoc casts.
9. **sqlite-vec vec0 quirk**: no explicit-rowid inserts (use autoassigned
   rowids + a mapping column `vec_rowid`); bind float32 arrays as
   `Buffer.from(f32.buffer)`.
10. **Docker COPY layers on /mnt/c** are checksum-based and reliable, but the
    *container DB volume* isn't — see §2. When a "fix didn't work", first
    check which bundle the page actually loaded (§5.1), then whether the
    container was rebuilt.
11. **Commit style**: `type(scope): subject` with detail in the body — see
    AGENTS.md for the full convention (types, scopes, subjects under 100
    chars, no em-dash detail clause). Deploy runs `git push` — never leave the
    tree dirty when deploying.
12. **`docs/search-db.md` is committed** (tracked since 2026-11) — it's the
    search stack's design/tracker doc with §7 checkboxes. Keep machine-specific
    values (paths, cache state) out of it.
13. **Blog bodies in the search DB are HTML-stripped** (`stripHtml` in
    `build-index.mjs`) — including `<style>`/`<script>` *content* (official
    blogs embed mail-app CSS; before the fix, "margin" matched every post).
    If you touch stripHtml, expect md5 churn → row updates + chunk re-embeds.
14. **Slim index**: `textsTruncated` flags gate the client-scan fallback.
    Tests that rely on full texts should run against dev (vite) or
    `/api/member/<slug>`.
15. **Blog image filenames carry the entry id** (`<eid>_<basename>` in
    `blog/files/`). The official CDNs don't use unique basenames — old
    nogizaka posts serve `0000.jpeg`, `0001.jpeg`, … from per-post
    directories — so caching by bare basename made colliding posts display
    whichever post's image was grabbed first. Historical damage (564 entries
    / 13 members, mostly 2020–2022) was repaired with
    `tools/repair-blog-images.py` (refetches affected entries from the
    public diary API, which still serves original content); it is
    idempotent and safe to rerun.
16. **Headless Chrome reports `prefers-reduced-motion: reduce`.** A CDP check
    of anything animated (the view transitions, the sheets, the lightbox
    slide) sees the reduced-motion path unless it emulates a normal user
    first: `Emulation.setEmulatedMedia` with
    `{name: 'prefers-reduced-motion', value: 'no-preference'}`. Symptom if
    you forget: the animation "doesn't run" and the code looks fine — it is
    fine, it obeyed the preference. Also **use a high, random CDP port**:
    the 94xx range is taken by other CDP tooling on this machine, and a
    collision silently attaches to that browser's page instead of yours
    (verify the loaded `index-*.css` against `curl` of the container).

## 6. Verification recipes

- **Search API**: `curl -s 'http://127.0.0.1:8080/api/search?q=…&type=blog'`
  piped to a `node -e` summarizer (exact/related counts, type mix, dup
  checks, took_ms). On the server, wrap the same in `ssh … "curl -s http://172.17.0.1:$VIEWER_PORT/…"`
  and parse locally (no node on the host).
- **Song-title audit / repair**: in the viewer container run
  `node --no-warnings /app/scripts/export-song-repair.mjs --dry-run` (prints
  top affected songs; `--kind post|message|all`, `--member`, `--site`,
  `--limit`). Drop `--dry-run` and pass an output path to write
  `gemma-translate.py`-compatible JSONL (messages include neighbour context
  rows marked `target:false`), translate it off-box, append the `{k, en}` rows
  to the server's `translations/en.jsonl` (or `messages.jsonl`), restart the
  viewer so the boot sync mirrors/embeds them, then `generate-digests.mjs
  --kind digest --force ...` for the affected buckets and regenerate affected
  Editor Pass months with `generate-notables.mjs`.
  Faster targeted repair for existing translations: add `--enriched` to
  `export-song-repair.mjs` (current EN + source refs), run
  `node viewer/scripts/repair-song-variants.mjs <enriched.jsonl> <out.jsonl>`
  against the local llama.cpp server — it asks only for the old English phrase
  for each missing song and substitutes the canonical title in place instead
  of re-translating the post; preserve each row's `src` (`--retries 2`); rows
  it logs to `<out>.fail.jsonl` go through the full `gemma-translate.py`
  retranslation path.
  `node --no-warnings /app/scripts/export-song-repair.mjs --db /data/db/index.sqlite`
  runs against the full archive; local `public/index.sqlite` is only a
  partial mirror. Refresh the canonical list with
  `python3 tools/fetch-wiki-songs.py` (writes `viewer/public/song-titles.json`;
  tests: `python3 tools/test_fetch_wiki_songs.py`).
- **DB inspection in-container**:
  `docker exec <viewer> node --no-warnings -e "const {DatabaseSync}=require('node:sqlite'); …"`
  against `/data/db/index.sqlite` (readOnly).
- **Full-archive queries** (the full `media/` exists only on the server —
  the local copy is a partial mirror, so surveys/counts/greps must run
  there): ssh in and `docker exec` against the viewer container, which sees
  everything under `/data/media`. Only the server has every entry, so a
  result from the local mirror is a *lower bound*, never the answer.
  Gotchas learned the hard way:
  - The blog trees are tens of GB, but almost all of it is photos — the
    JSON is ~130 files / ~120 MB. A bare `grep -r /data/media/*/blogs`
    reads every image byte and will look hung; always target the JSON:
    `find /data/media -path "*blogs*" -name "*.json" | xargs grep …`.
  - Quoting through `ssh` → `docker exec sh -c` is brittle. For anything
    non-trivial, write the script locally and pipe it in:
    `ssh <target> 'docker exec -i <viewer> sh -c "cat > /tmp/x.mjs"' < x.mjs`
    then run it (avoid `node /dev/stdin` — it eats the stdin pipe).
  - Long jobs: run detached (`docker exec -d … "… > /tmp/out.txt 2>&1;
    echo done > /tmp/job-done"`) and poll — pipelines only write output at
    the end, and an aborted ssh kills the job mid-flight.
- **UI checks**: CDP screenshot scripts in /tmp (pattern in §5.3) — click
  through the real UI, capture PNG, then read the image. Verify state via
  `location.hash` and DOM queries, not screenshots alone.
- **A CSS/engine check in Firefox**: Playwright only drives its own Firefox
  build, so the installed one is useful only via headless `--screenshot`.
  Write a throwaway page that paints `getComputedStyle()` results into the
  DOM, then
  `"/mnt/c/Program Files/Mozilla Firefox/firefox.exe" -headless -no-remote --profile <dir> --window-size=1400,700 --screenshot <winpath> file:///<winpath>`
  and read the PNG. Gotchas: the `--profile` dir must exist beforehand and
  is **required** — without it, a running desktop Firefox makes the run
  exit 0 while silently writing no PNG; use Windows paths for both files.
- **Translation sidecar** (`translate`, docs/search-db.md §3.2/§7.1): the
  viewer's build translates new posts/messages with a Gemma 4 **E4B QAT 4-bit**
  GGUF (`gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf`, 4.0 GB) served by llama.cpp when
  `TRANSLATE_URL` is set, and falls back to FuguMT when it is not. It needs the
  weights at `<APP_DIR>/models/` (gitignored; the E2B file is kept there too, so
  the swap is an `.env` edit) and
  the `translate` compose profile — `COMPOSE_PROFILES=translate` plus
  `TRANSLATE_URL=http://translate:8080/v1/chat/completions` in the server
  `.env`. Checks:
  `docker ps --filter name=translate` (healthy),
  `docker compose logs translate | tail` (model + Vulkan device line),
  `docker compose exec viewer env | grep TRANSLATE`, and after a build
  `docker compose logs viewer | grep -E "en filler|msg filler"` — expect
  `en filler: e4b (…) — N posts, M messages to translate`, then
  `src='e4b'` rows via §6's in-container DB recipe
  (`select src, count(*) from post_trans group by src`). The sidecar sleeps
  after `TRANSLATE_SLEEP` s idle: its GTT allocation drops to ~18 MB
  (`cat /sys/class/drm/card1/device/mem_info_gtt_used`) and the first request
  of the next build pays ~3 s to wake — do **not** read that as "translation
  stopped". E4B is ~4 tok/s per slot, so `TRANSLATE_TIMEOUT_MS=900000` is set
  (the 240 s default fails long relay posts) and a build that translates can
  push the box into swap for a few minutes — available RAM ~0.9 GB is normal
  there, not a crash (E39). **Never load a second copy of the model on this
  box**: a benchmark container running the same 4.9 GB GGUF alongside the
  production sidecar pushed the machine into a hang/reboot (2026-12-11, ~19 GB
  of RAM with Immich/MariaDB/Affine resident). Benchmark off-box, or
  `docker compose stop translate` first and watch
  `/sys/class/drm/card1/device/mem_info_gtt_used` — E4B alone is 5 GB of it. If a translation reads like an analysis ("The user wants me to
  translate…", "Analysis:", "Drafting the translation"), the client let the
  model think: gemma-4's template turns thinking on under `--jinja` and
  `--reasoning-budget 0` does not switch it off — every request must carry
  `chat_template_kwargs: {enable_thinking: false}` (both clients do, and both
  reject a trace that still comes back). For a step-by-step off-box 3090
  backlog run (blog posts or messages), see the next bullet. GPU-less machines:
  drop the compose `devices`/`group_add` lines and set
  `TRANSLATE_IMAGE=ghcr.io/ggml-org/llama.cpp:server` + `TRANSLATE_NGL=0`
  (57 instead of 67 src chars/s, both fine for ~10 posts a day).
- **Off-box 3090 backfill (blog posts / messages)** — use when the NAS sidecar
  shouldn't do the backlog, or to replace `e4b` filler rows with 26B A4B. Run
  from the repo root and `source deploy.env` first (provides `SSH_TARGET`,
  `APP_DIR`).
  1. Export targets on the server (the viewer container sees the full DB).
     `export-posts.mjs` defaults to posts with no `post_trans` row, a
     non-`gemma4` filler row, or a stale `body_md5`, and prints the breakdown:
     ```bash
     source deploy.env
     ssh "$SSH_TARGET" 'docker exec sakamichiarchive-viewer-1 node --no-warnings /app/scripts/export-posts.mjs /tmp/posts-export.jsonl'
     ssh "$SSH_TARGET" 'docker exec sakamichiarchive-viewer-1 cat /tmp/posts-export.jsonl' > /tmp/posts-export.jsonl
     ```
     Options: `--src e4b` selects only rows currently tagged `e4b`; `--all`
     exports the entire post corpus (~37 k posts, ~20 h on the 3090); `--limit 5`
     smoke-tests; `--db PATH` overrides the DB path. For messages use the
     sibling exporter (`export-messages.mjs`; same invocation, output
     `messages-export.jsonl`) — it exports every row of each conversation so the
     client can build ±N windows, and skips non-targets itself.
  2. Serve the 26B A4B model on the 3090, then run the client against it:
     ```bash
     ~/llama.cpp/llama-b11552/llama-server \
       -m ~/models/gguf-26b/gemma-4-26B-A4B-it-UD-IQ4_XS.gguf \
       -ngl 99 -c 131072 -fa on -np 8 --jinja --reasoning-budget 0 \
       --port 8099 --host 127.0.0.1
     ```
     (If VRAM is tight use fewer slots/smaller context matched to workers, e.g.
     `-c 24576 -np 4` with `--workers 4`; wait for `/health` before translating.)
  3. Translate into a fresh output file (resumable; `--context` only affects
     messages, posts are independent):
     ```bash
     python3 tools/gemma-translate.py /tmp/posts-export.jsonl /tmp/posts-en.jsonl \
       --endpoint http://127.0.0.1:8099/v1/chat/completions --workers 8
     ```
     Watch for `FAIL`, `DONE`, and `0 name(s) repaired`; the client retries
     thinks/echoes/leaks/missing names itself. Stop the spawned llama-server
     afterwards.
  4. Tag the output as the 26B file tier (`src: gemma4`), back up the server
     translation file, and append (posts → `en.jsonl`; messages →
     `messages.jsonl`):
     ```bash
     python3 -c 'import json; [print(json.dumps({**json.loads(l), "src": "gemma4"}, ensure_ascii=False)) for l in open("/tmp/posts-en.jsonl") if l.strip()]' > /tmp/posts-en-src.jsonl
     ssh "$SSH_TARGET" "cd '$APP_DIR/translations' && cp -p en.jsonl en.jsonl.bak-\$(date -u +%Y%m%dT%H%M%SZ) && cat >> en.jsonl" < /tmp/posts-en-src.jsonl
     ```
     `loadTranslations` keeps the last row per key, so appending overrides old
     filler rows safely; the file tier wins and the sidecar won't re-translate
     them.
  5. Restart the viewer so the boot build mirrors and embeds the file, then
     check the log lines and DB counts:
     ```bash
     ssh "$SSH_TARGET" 'docker restart sakamichiarchive-viewer-1'
     ssh "$SSH_TARGET" 'docker logs sakamichiarchive-viewer-1 --tail 80' | grep -E 'translations mirrored|chunks embedded|vectors embedded|filler'
     ```
     Expect `db: EN translations mirrored (+N/~M …)` then `db: EN chunks
     embedded …` for posts (`msg EN translations mirrored` / `msg EN vectors
     embedded` for messages), and verify `post_trans` / `message_trans` by
     `src` with §6's in-container DB recipe.
- **Hosted-model translation backfill (no 3090 / same file tier)** — same
  export → translate → append flow as above, but the client speaks a hosted
  OpenAI-compatible chat-completions API (bearer key + optional extra headers +
  `model` in the body) instead of a local llama.cpp server. It reuses the
  production prompts/guards in `viewer/scripts/translate-llm.mjs` and writes
  pipeline-ready `{k, en, src}` rows directly. Use this for a backlog when the
  3090 is offline, for a cheaper/faster model, or to fill the few rows a local
  model repeatedly fails.
  1. Export targets exactly as in the previous bullet (`export-posts.mjs` /
     `export-messages.mjs`). For a small targeted fill, filter the JSONL to the
     desired `k` rows before translating.
  2. Run the hosted client:
     ```bash
     node viewer/scripts/translate-hosted.mjs /tmp/posts-export.jsonl /tmp/posts-hosted.jsonl \
       --endpoint https://opencode.ai/inference/go/openai/v1/chat/completions \
       --model glm-5.3-flash \
       --api-key "$HOSTED_API_KEY" \
       --header "x-opencode-session: translate-backfill-$(date +%s)" \
       --src glm-5.3-flash --concurrency 4
     ```
     For messages, pass the `messages-export.jsonl` file and write
     `messages-hosted.jsonl`; `--context N` sets the ±N neighbour window
     (default 2; `--context 0` disables it). Useful flags: `--dry-run` counts
     targets, `--limit N` smoke-tests, reruns resume by skipping keys already in
     the output file, and failures are not written. `--no-temperature` omits the
     temperature field for APIs that reject it with reasoning; `--extra-body
     '{"reasoning_effort":"low"}'` passes provider-specific fields through.
     `--api-key` defaults to `$HOSTED_TRANSLATE_API_KEY` (or `$OPENAI_API_KEY`);
     `--model`/`--src` default to `$HOSTED_TRANSLATE_MODEL`/the model id. For
     OpenCode Go the key lives in `~/.pi/agent/auth.json` under
     `opencode-go.key`, and every request needs an `x-opencode-session` header;
     keep keys out of git (`deploy.env`/shell env only).
  3. Append the output directly to the server translation file — the rows
     already carry `{k, en, src}`, so no separate tagging step is needed:
     ```bash
     ssh "$SSH_TARGET" "cd '$APP_DIR/translations' && cp -p en.jsonl en.jsonl.bak-\$(date -u +%Y%m%dT%H%M%SZ) && cat >> en.jsonl" < /tmp/posts-hosted.jsonl
     ```
     Use `messages.jsonl` for message rows. Restart the viewer and verify the
     mirror/embed log lines and DB `src` counts as in the previous bullet's
     step 5.
  4. `--src` must be a model-specific label, not a server filler
     (`fugumt`/`e2b`/`e4b`). File-tier labels (anything else) are preserved in
     `post_trans`/`message_trans`, never downgraded or stale-retargeted by the
     server filler, and skipped by `export-posts.mjs` while current. Add a
     friendly UI label in `viewer/src/lib/translationSource.ts` for a new model
     (unknown labels fall back to the raw `src`).
- **Off-box 3090/26B digest backfill (Phase 5 file tier)**: export pending
  buckets from the server, generate rows off-box, import validated rows back
  (run from repo root after `source deploy.env`; full-history run is ~8–12 h
  on the 3090 at ~1.8k src chars/s for 26B, resumable):
  ```bash
  ssh "$SSH_TARGET" 'docker exec sakamichiarchive-viewer-1 node --no-warnings /app/scripts/export-digests.mjs - --src gemma4 --db /data/db/index.sqlite' > /tmp/digests-export.jsonl
  # start llama-server as in the translation backfill bullet (26B, 4 slots, port 8099)
  node viewer/scripts/generate-digests-offbox.mjs --input /tmp/digests-export.jsonl --output /tmp/digests-out.jsonl --url http://127.0.0.1:8099/v1/chat/completions --src gemma4 --concurrency 4
  # import incrementally (stdin supported) or once at the end; stale/weak rows skipped
  ssh "$SSH_TARGET" 'docker exec -i sakamichiarchive-viewer-1 node --no-warnings /app/scripts/import-digests.mjs - --db /data/db/index.sqlite' < /tmp/digests-out.jsonl
  ```
  `import-digests.mjs` revalidates every row against the current bucket hash,
  prompt id and citations, never downgrades a stronger `src`, and prunes
  orphaned notable months (stale Editor Pass months regenerate separately);
  progress = `generate-digests-offbox` log + DB
  `member_digests` counts. The generator is resumable: rerunning skips keys
  already in the output with the same `input_hash`; failed buckets stay
  unwritten for the next run. `export-digests.mjs --dry-run` shows pending
  count; `--src e4b` can hand pending rows to the server sidecar CLI instead.
  Local `DIGESTS=0` keeps tests/dev from generating; server-side incremental
  operation uses `DIGESTS=1 DIGEST_MAX=4` with the sidecar probe gate. Full
  history backfill is intentionally explicit-import, not an append-only boot
  mirror, so a stale export cannot overwrite newer rows.
- **Off-box 3090/26B group Digest Editor Pass backfill (`notable_months`)**:
  export pending site/month jobs, run the chained off-box generator, then
  import validated rows ascending (resumable; prior-month open-storyline state
  is maintained per site and import revalidates hash/prompt/citations/name
  guards/src tier):
  ```bash
  ssh "$SSH_TARGET" 'docker exec sakamichiarchive-viewer-1 node --no-warnings /app/scripts/export-notables.mjs - --src gemma4 --db /data/db/index.sqlite' > /tmp/notables-jobs.jsonl
  node viewer/scripts/generate-notables-offbox.mjs --input /tmp/notables-jobs.jsonl --output /tmp/notables-out.jsonl --url http://127.0.0.1:8099/v1/chat/completions --src gemma4 --concurrency 4
  ssh "$SSH_TARGET" 'docker exec -i sakamichiarchive-viewer-1 node --no-warnings /app/scripts/import-notables.mjs - --db /data/db/index.sqlite' < /tmp/notables-out.jsonl
  ```
  On the server sidecar the same pass runs directly with
  `generate-notables.mjs --db /data/db/index.sqlite` (processes months
  ascending; `--dry-run`, `--site`, `--month`, `--from/--to`, `--limit`,
  `--force` available). The boot build hook only prunes orphan months
  deterministically and never calls the model. Give the off-box llama-server
  enough per-slot context for large months (`-c 65536 -np 4` ⇒ 16k tokens per
  slot; 8k slots overflow on big relay months and truncate JSON). If a few
  months still fail validation repeatedly, run the same job file through the
  hosted fallback (it reuses all validation/import guards and writes a
  model-specific file-tier `--src`):
  ```bash
  node viewer/scripts/generate-notables-hosted.mjs \
    --input /tmp/notables-jobs.jsonl --output /tmp/notables-out.jsonl \
    --endpoint https://opencode.ai/inference/go/openai/v1/chat/completions \
    --model glm-5.3-flash --api-key "$HOSTED_API_KEY" \
    --header "x-opencode-session: notables-mopup" \
    --extra-body '{"reasoning_effort":"low"}' \
    --src glm-5.3-flash --concurrency 4
  ```
  Import the merged output with `import-notables.mjs` exactly as above.
- **Sync health**: `ssh … docker logs sakamichiarchive-syncer-1 --tail 20`
  (per-site rounds every 30 min); one-off backfills log to their
  `sakamichiarchive-syncer-run-*` container — `docker logs -f` it.
- **Viewer health**: `curl -fsS http://172.17.0.1:$VIEWER_PORT/api/health` from the
  server; `GET /api/version` for the index build stamp.
- **Firefox for Android gestures** (touch gestures, pull-to-refresh,
  vibration): desktop Chrome/CDP cannot reproduce GeckoView's async pan/zoom
  behavior — desktop Firefox rides the same event pipeline but has no APZ/PTR,
  so Android-level verdicts need the emulator. Full setup and usage guide:
  **§8**.

## 7. Open items at time of writing

- `IMAGE_TAG` in the server `.env` pins what runs; the deployer rewrites it
  after every successful deploy, so a manual `docker compose up -d --no-build`
  keeps the current release instead of falling back to `:latest`. Rollback is
  the same lever in reverse (runbook §3.2).
- `--local-build` and a hand-rolled `git push omv main` are the two paths that
  bypass the image gate; both are emergency-only.
- Graduated members' blog posts are absent from the archive (erased
  upstream); they stay listed in the directory pending a re-source.

## 8. Guide: Firefox-for-Android emulator testing

Mobile-Firefox-specific behavior (pull-to-refresh, GeckoView's async
pan/zoom layer, vibration) cannot be verified from desktop browsers:
CDP synthetic touch on Chrome headless scrolls natively and ignores
`preventDefault`, and desktop Firefox has no APZ and no PTR at all.
The emulator runs the real Fenix app, so its verdicts transfer to the
phone. Two environments cover this — the WSL harness below (§8.1–8.4,
geckodriver scenarios) and the Windows interactive session (§8.5, raw
sendevent + screencap), which is what the blog-gesture fixes of 2026-12
were verified with.

### 8.1 What the harness consists of

- **Android SDK + emulator** — cmdline-tools, platform-tools, emulator, and
  a `system-images;android-34;google_apis;x86_64` image, with an AVD
  (`fxtest`, Pixel 5 profile) carrying a **Fenix x86_64** APK. §8.2 builds
  all of it from scratch; if your machine already has a working API-34 AVD
  with Firefox installed, skip to §8.3.
- **Gesture harnesses** — small geckodriver/CDP scripts kept wherever you
  keep local tooling. They are ad-hoc and **not tracked in the repo**; their
  load-bearing behaviors are documented here so they can be recreated:
  - `android-test.js brush|ptr http://<ip>:8080` — drives the REAL Fenix app
    through geckodriver (`androidPackage: org.mozilla.firefox`); W3C touch
    actions via Marionette land in GeckoView's actual gesture pipeline.
    `brush` asserts long-press + drag-select + no pointercancel + no
    navigation; `ptr` asserts a top-of-list pull-down does NOT reload the
    page (a PTR reload wipes `window.__ev`, which is the detector).
  - `gesture-test.js` — desktop Firefox + geckodriver with
    `dom.w3c_touch_events.enabled=1`: same event flow, no APZ/PTR — good for
    quick event-level checks, never for PTR verdicts.
  - `chrome-test.mjs` — Chrome CDP mouse equivalent (brush, autoscroll,
    clean teardown); runs with any Node.
- **`tools/measure-fling.mjs`** (tracked in the repo) — the fling tuner,
  see the end of §8.5.

### 8.2 Setup from scratch (new machine)

```sh
# 0. KVM access (Linux hosts): the emulator needs /dev/kvm
sudo usermod -aG kvm $USER        # takes effect in a fresh session

# 1. cmdline-tools — from https://developer.android.com/studio#command-line-tools-only
export ANDROID_HOME=$HOME/android-sdk   # any location; keep it exported
export ANDROID_SDK_ROOT=$ANDROID_HOME
mkdir -p "$ANDROID_HOME/cmdline-tools"
unzip commandlinetools-*.zip -d "$ANDROID_HOME/cmdline-tools"
mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"

# 2. SDK pieces
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  --sdk_root="$ANDROID_HOME" \
  "platform-tools" "emulator" "system-images;android-34;google_apis;x86_64"
# note: sdkmanager sometimes leaves the emulator/platform-tools binaries
# non-executable — chmod +x them if the boot step below fails on permissions

# 3. the AVD (avdmanager wants ANDROID_HOME, NOT --sdk_root — newer versions
#    reject it in both positions)
"$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n fxtest \
  -k "system-images;android-34;google_apis;x86_64" --force
# check ~/.android/avd/fxtest.avd/config.ini: image.sysdir.1 must be
# system-images/android-34/google_apis/x86_64/ — a stray sdk/ prefix
# there makes the emulator die with "Broken AVD system path"

# 4. Fenix — x86_64 APK from
#    https://ftp.mozilla.org/pub/fenix/releases/<ver>/android/fenix-<ver>-android-x86_64/
adb install fenix-<ver>-android-x86_64.apk
```

Fenix first-run onboarding needs walking past once per AVD wipe:
`adb shell uiautomator dump` + `input tap` (Continue → Cancel on the
default-browser prompt → Not now).

### 8.3 Daily loop

```sh
# 1. boot (headless) and wait for Android
export ANDROID_HOME=$HOME/android-sdk ANDROID_SDK_ROOT=$HOME/android-sdk
export PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
nohup emulator -avd fxtest -no-window -no-audio -gpu swiftshader_indirect \
  -no-boot-anim -no-snapshot > /tmp/emu.log 2>&1 &
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 5; done

# 2. viewer address — the host's LAN-facing IP, NOT 10.0.2.2 (docker
#    publishes on the host's interfaces; the emulator's host loopback is
#    not the host's loopback — on WSL that's the eth0 IP)
IP=$(ip -4 -o addr show eth0 | awk '{print $4}' | cut -d/ -f1)

# 3. make sure the local container is serving (fresh restart needs ~15s
#    for the index build; a too-early visit lands on the 404 fatal screen)
curl -fsS http://127.0.0.1:8080/api/version > /dev/null

# 4. run the scenarios — from wherever the harness scripts live
cd <harness-dir>
node android-test.js brush "http://$IP:8080"
node android-test.js ptr   "http://$IP:8080"

# 5. teardown when done
adb emu kill
```

Tip: keep the emulator booted across a work session — boot takes ~30–60s
(KVM), the scenarios themselves take seconds. `adb emu kill` at the end;
re-running the boot command after a crash is safe (`-no-snapshot`).

### 8.4 Gotchas learned here

- Style mutations (`touch-action`, `overscroll-behavior`) made during
  `pointerdown` dispatch break GeckoView gestures entirely — gesture
  blocking rides touch events only (§6 blog-gesture history). The 2026-12
  brush fixes went further: a non-passive **touchmove** blocker alone
  loses the gesture to GeckoView's native long-press (the touch stream
  dies silently after contextmenu) — the fix preventDefaults **touchstart**
  on rows (Gecko-gated; it also takes the native pan, compensated by the
  manual pan). Chrome tolerates what Firefox does not: verify
  cross-engine before shipping gesture code.
- `navigator.vibrate` is **undefined** on Firefox for Android (measured on
  Fenix 161) — haptics cannot work there, no web fallback exists. Don't
  treat its absence as a regression.
- `driver.executeScript` needs an explicit `return` (Selenium wraps the
  script as a function body) — CDP habits don't transfer.
- Selenium's action sugar has no clean custom-pointer path; the harnesses
  POST the raw W3C actions payload to geckodriver's REST endpoint instead.
- After `docker compose up -d viewer`, wait for `/api/version` to return 200
  before pointing the emulator at it (same rule as CDP testing, §5.1).
- A PTR reload is detected by `window.__ev` vanishing — anything that
  navigates the SPA does NOT clear it (hash routing survives), so the
  detector is reload-specific, as PTR should be.

### 8.5 Windows session (Git Bash + docker viewer + raw sendevent)

The blog-gesture fixes (long-press brush, manual pan) were verified on a
Windows host against the viewer container — no WSL emulator needed. Any
existing API-34 emulator with Firefox installed works; plain HTTP needs
none of the repo's old mitmproxy/cert plumbing (that half of the original
emulator stack was dropped in 34cfbab).

Boot + address (Git Bash, no adb server from WSL running):

```sh
SDK="$LOCALAPPDATA/Android/Sdk"; export PATH="$PATH:$SDK/platform-tools:$SDK/emulator"
nohup "$SDK/emulator/emulator.exe" -avd <your-avd> -gpu swiftshader_indirect \
  -no-snapshot -no-audio -no-boot-anim > logs/emulator.log 2>&1 &
# wait for boot, then everything targets -s emulator-XXXX explicitly:
adb -s emulator-5556 shell getprop sys.boot_completed
```

- The viewer on docker (`up -d viewer`, publishes 0.0.0.0:8080) is
  `http://10.0.2.2:8080` from the guest. Dev mode works too: vite on
  5173 → `http://10.0.2.2:5173` — its `/api` proxy to the container (see
  vite.config.ts) exists for exactly this.
- Dev-mode traps: `npm run dev` runs the `predev` index build — the FuguMT
  EN filler no longer runs locally (it is server-only, `EN_FILLER=1` in
  docker-compose), so `predev` is just the normal index build. HMR restarts
  mid-request truncate proxied `/api` responses — reload after edits; the
  fresh-load failures look like JSON.parse or Content-Length errors in the
  page.
- Stale adb entries are common after crashes: a listed device with no
  listener on its port is a phantom — `adb kill-server` + start clears
  it; if boot seems stuck, check `logs/emulator.log` and that only ONE
  `qemu-system-x86_64.exe` is running.

Gesture injection — the session's central lesson: **`input motionevent`
across separate adb invocations does not continue a touch.** The DOWN
lands, but MOVE/UP from later invocations vanish silently (no browser
event, no error) — every "nothing happened" observation before this was
realized. Single-process `input swipe` delivers a full stream but moves
immediately, so it can never hold past the 500ms long-press threshold.
For the real press-hold-then-drag, write the evdev stream directly:

1. `adb root` — the shell uid cannot write `/dev/input/event*` (reverts
   on daemon restart).
2. Touch device: `event2` here (`dumpsys input` → `virtio_input_multi_touch_1`,
   Sources TOUCHSCREEN). Confirm with a probe tap before scripting.
3. Physical coordinates (`wm size`, 1080x2400) scaled to the device
   range: `X_px * 32767/1080`, `Y_px * 32767/2400`.
4. One adb shell invocation for the whole gesture, semicolon-chained:
   down = `ABS_MT_SLOT(47,0) ABS_MT_TRACKING_ID(57,<id>) POSITION_X(53,x)
   POSITION_Y(54,y) TOUCH_MAJOR(48,12) PRESSURE(58,50) BTN_TOUCH(330,1)
   BTN_TOOL_FINGER(325,1) SYN(0,0,0)`; each move = X+Y+SYN (the hold is
   just sleep — the touch persists until BTN_TOUCH release); release =
   `BTN_TOOL_FINGER 0, BTN_TOUCH 0, TRACKING_ID(57,-1), SYN`.
   Omitting PRESSURE or BTN_TOOL_FINGER gets the event misread as a
   mouse pointer and no tap lands.

Watch results with `adb exec-out screencap -p > logs/x.png` mid-gesture
(touch stays down between adb invocations of the sendevent script) and
after. Event-level truth needs an on-screen debug overlay (a fixed div
collecting pointer/touch lines in the component) — the Firefox console
is unreachable without devtools, and screenshots only show outcomes.

Deploy from Git Bash fails at the `omv` push (the Windows side has no ssh
key for it) — run `./deploy.sh` from the WSL side that holds the key
(`wsl -e sh -c "cd <repo> && ./deploy.sh"`). A headless emulator left
running in WSL shows up on Windows as a phantom adb device — kill it
inside WSL (`kill <pid>`; the console token won't match Windows'
`~/.emulator_console_auth_token`) or `wsl --shutdown`, which also stops
`docker-desktop` (the viewer's home) — a targeted `wsl -t <distro>` avoids
that.

#### Measuring fling values (tools/measure-fling.mjs + ?flingtrace)

Tuning the manual pan's fling (`FLING_TAU` in BlogMember.svelte) against
Chrome's native scroll is measurable on the emulator:

- **Chrome (the reference)**: Chrome on the emulator exposes CDP at
  `localabstract:chrome_devtools_remote` while running. With Chrome
  foreground on the dev page, run
  `node tools/measure-fling.mjs --serial=emulator-5556 --secs=35` and
  fire `input swipe` during its window — it installs a rAF scrollTop
  sampler in every dev-URL tab (the foreground tab can't be told apart
  from /json/list, and tab stacks grow every `am start`), then reports
  v0 (max velocity over a sliding 90ms window), total distance, and a
  decimated trace from the tab that moved.
- **Firefox (our fling)**: load the page with `?flingtrace=1` (NOTE the
  `&` must be `\&`-escaped through `adb shell am start`) — an overlay
  shows the last fling's v0, distance, duration and drag+fling total.
- **Gesture input for fling runs**: `input swipe x1 y1 x2 y2 150` — a
  single process, actually fast. sendevent frames cost ~100ms each on
  the emulator (process spawn per event), so a "fast" sendevent flick
  is really a 0.2px/ms drag — useless for fling measurement (fine for
  hold-then-drag brush tests, where the slowness doesn't matter).
  Caveat the other way: `input swipe` eases out its stream, so the
  release velocity the browser sees is far lower than the drag —
  cross-browser total-distance comparisons hold, absolute release-
  velocity calibration doesn't; final feel-tuning needs a real phone.
- Release-velocity parity: Firefox must read the stream's PEAK windowed
  velocity (Chrome's tracker does), not the last-90ms span — on
  decelerating releases the tail reads ~40% low and Firefox needed a
  visibly harder flick for the same carry. The peak read matches
  Chrome's carry per input (2726 vs 2760px on the same hard swipe).
- What the session 2026-12 measured: Chrome's native fling fits
  exponential decay whose time constant grows with velocity —
  `τ(v) = 360ms + 75ms·v` (FLING_TAU0/FLING_TAU_V): a 0.5px/ms release
  flings ~190px like Chrome, and a hard flick (v0 ≈ 2.5 as read by the
  90ms window) carries the full first page (~3100px: 25 loaded rows +
  header) to the bottom, stopped by the edge like native.
- Also discovered and fixed by this measurement: the app's touchmove
  blocker during the pending phase made Chrome consume the touch, so
  native flings never fired for flicks starting on a row — the blocker
  is now Gecko-gated (see touchBlock).
