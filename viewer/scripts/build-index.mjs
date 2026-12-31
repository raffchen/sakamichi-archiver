#!/usr/bin/env node
/*
 * build-index.mjs — turn media/<member>/ (produced by tools/grab-media.py) into
 * one flat public/index.json for the viewer, plus local proxy thumbnails.
 *
 * The archive layout is the input contract:
 *   media/<slug>/_messages.json          all messages (text + media), chronological
 *   media/<slug>/{picture,video,voice}/<message-id>_<published-at>.<ext>
 *   media/<slug>/profile/                chat avatar  (member's own choice)
 *   media/<slug>/single/                 home-grid art (tracks latest single)
 *
 * Media files are matched to messages by leading <message-id>, never by
 * reconstructing the filename (the extension comes from a signed CDN URL and
 * can vary), so the join stays correct if grab-media.py changes naming.
 *
 * Usage:  node scripts/build-index.mjs [--no-thumbs] [--force-thumbs]
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dbSignature, openDigestStore, openSearchDb, readDbMeta } from './db.mjs'
import { buildTokenizer } from './tokenize.mjs'
import { buildEmbedder, EN_MODEL_ID } from './embed.mjs'
import { buildFuguMTFiller } from './translate-fugumt.mjs'
import { buildLlmFiller, probeTranslator } from './translate-llm.mjs'
import { TRANSLATION_FILLER_RANK } from './translation-src.mjs'
import { buildTranslationRoster } from './names.mjs'
import { buildRoster, createDigestGenerator, selectPendingDigests } from './digests.mjs'
import { createCardGenerator, pendingCardsFromStore } from './cards.mjs'
import { loadWikiFacts, wikiCacheSig } from './wiki-facts.mjs'
import { syncNotableMonths } from './notables.mjs'
import { loadSongRoster } from './songs.mjs'
import { SHOW_TITLES } from './shows.mjs'
import { mapPool } from './pool.mjs'
import { fileURLToPath } from 'node:url'

/* translations source for the routed EN index (search-db.md §5.7/§7.1): a
   JSONL of {k: "<member_key>/<post_id>", en, src?} — the Gemma 4 backfill
   writes it off-box; TRANSLATIONS_EN points at it (empty ⇒ no EN index rows,
   which the server handles by serving the JA index to every query). */
const TRANSLATIONS_EN = process.env.TRANSLATIONS_EN ?? ''
/* same tier for messages (search-db.md §7 item 8): JSONL of
   {k: "<slug>/<msg_id>", en, src?} — the off-box Gemma pass writes it;
   missing ⇒ the FuguMT filler covers messages on its own (file rows win). */
const TRANSLATIONS_MSG = process.env.TRANSLATIONS_MSG ?? ''
/* FuguMT filler (search-db.md §7.1): translate posts the file doesn't cover
   (new posts, edited fugumt rows) right here in the build — the DB's single
   writer. OPT-IN via EN_FILLER=1: local `npm run index`/`predev`/`build`
   never translate (the boot build is minutes of CPU the local index doesn't
   need — the archive DB on the server is already full), while the server
   boot keeps it on via docker-compose's EN_FILLER=1. FILLER_MAX caps one
   build's translation work (~200 posts ≈ 40 min): with no file present the
   corpus is 36k posts and an uncapped filler would hang the boot build for
   days — the cap turns a missing file into a gradual bootstrap instead. */
const EN_FILLER = process.env.EN_FILLER === '1'
/* LLM filler (search-db.md §3.2/§7.1): with TRANSLATE_URL set, new rows are
   translated by the Gemma E-tier sidecar instead of FuguMT — E30 puts that a
   judged two tiers above FuguMT on the same prompt, at ~28 s per average post
   on the NAS and nothing while idle (`--sleep-idle-seconds`). TRANSLATE_SRC is
   the src label written to post_trans/message_trans ('e2b' by default); a
   stronger label (e4b) automatically re-translates the weaker filler's rows,
   which is how swapping the model upgrades history gradually.
   Unset TRANSLATE_URL ⇒ the previous behaviour, FuguMT only. An unreachable
   endpoint does NOT fall back to FuguMT for rows that already have a Gemma
   translation (that would ping-pong every build) — those rows just wait. */
const TRANSLATE_URL = process.env.TRANSLATE_URL ?? ''
const TRANSLATE_SRC = (process.env.TRANSLATE_SRC ?? 'e2b').trim() || 'e2b'
const TRANSLATE_MODEL_NOTE = process.env.TRANSLATE_MODEL ?? ''
const TRANSLATE_TIMEOUT_MS = Number(process.env.TRANSLATE_TIMEOUT_MS ?? 240000)
const TRANSLATE_MAX_TOKENS = Number(process.env.TRANSLATE_MAX_TOKENS ?? 3000)
/* per-request source cap: the sidecar runs -c 32768 -np 4 (8 k tokens/slot),
   so ~5 k Japanese chars + the glossary + the completion fit comfortably;
   longer posts go through in sentence-boundary parts (translate-llm.mjs) */
const TRANSLATE_MAX_CHARS = Number(process.env.TRANSLATE_MAX_CHARS ?? 5000)
/* ±N neighbour messages in a message prompt. Measured for E2B (search-db.md
   E34): ±6 bleeds neighbour facts into the target (fidelity 3.67 vs 3.85 with
   no window, 17 vs 13 bad rows) because the model grafts a neighbour's content
   as a single extra line, which the line-count leak guard cannot see; ±2 is
   level with no window (3.92/4.42 vs 3.85/4.45, 15 wins/15 losses) and keeps
   the referential wins (「果物」 disambiguating a pronoun, 1→5 fidelity).
   TRANSLATE_CONTEXT=0 disables it. */
const TRANSLATE_CONTEXT = Number(process.env.TRANSLATE_CONTEXT ?? 2)
/* in-flight requests. The sidecar serves -np slots, so 1 at a time left most of
   them idle: 4 concurrent requests are ~2x the throughput of 1 on the NAS
   (search-db.md E31/E32, 28.9 -> 57.4 src chars/s CPU, 32.7 -> 66.6 iGPU).
   Defaults to the slot count; FuguMT stays sequential (one onnxruntime session,
   concurrency just queues inside it). */
const TRANSLATE_SLOTS = Math.max(1, Number(process.env.TRANSLATE_SLOTS ?? 4))
const TRANSLATE_CONCURRENCY = Math.max(
  1,
  Math.min(TRANSLATE_SLOTS, Number(process.env.TRANSLATE_CONCURRENCY ?? TRANSLATE_SLOTS)),
)
const FILLER_CONCURRENCY = TRANSLATE_URL ? TRANSLATE_CONCURRENCY : 1
const TRANSLATE_CONTEXT_CHARS = Number(process.env.TRANSLATE_CONTEXT_CHARS ?? 2500)
/* filler ranking: a filler may upgrade rows from lower-ranked fillers, never
   from a higher one (file-tier rows — gemma4, hosted models — are never
   filler targets; see translation-src.mjs) */
const FILLER_RANK = TRANSLATION_FILLER_RANK
const FILLER_SRC = TRANSLATE_URL ? TRANSLATE_SRC : 'fugumt'
const UPGRADE_FROM = Object.keys(FILLER_RANK).filter(
  (s) => (FILLER_RANK[s] ?? 0) < (FILLER_RANK[FILLER_SRC] ?? 0),
)
const FILLER_MAX = 200
/* Shared AI digests (docs/digests.md): opt-in via DIGESTS=1, reusing the same
   translate sidecar/TRANSLATE_SRC as the translation filler. DIGEST_MAX caps
   the buckets generated per build (each bucket is one direct call or a
   map-reduce calls; E4B is ~4 tok/s per slot, so keep this small). */
const DIGESTS = process.env.DIGESTS === '1'
/* 4 default: the Phase 1 server sample measured ~5 min for 8 small buckets
   (and up to ~12 min when a 10-chunk relay month lands in the batch); a cap
   of 4 keeps a backlog drain bounded per build while recent months still
   fill steadily. */
const DIGEST_MAX_N = Number(process.env.DIGEST_MAX ?? 4)
const DIGEST_MAX = Number.isFinite(DIGEST_MAX_N) ? Math.max(0, Math.floor(DIGEST_MAX_N)) : 4
/* commit filler work in chunks (by count and elapsed time) so a killed build
   keeps its finished translations instead of redoing the whole batch — a full
   200-post cap of long relay posts is ~2 h of FuguMT at ~55 chars/s, all of
   which the old commit-at-end loop threw away on any restart */
const FILLER_CHUNK = 25
const FILLER_CHUNK_MS = 5 * 60_000
// messages are short (avg ~40 chars); the full corpus is ~8 min of FuguMT,
// so this cap only bounds a single boot build, spread over a few boots
const MSG_FILLER_MAX = 400

function loadTranslations(file) {
  let st = null
  try {
    st = fs.statSync(file)
  } catch {
    return null // not wired or not there — JA-only search
  }
  if (!st.isFile()) return null // compose auto-creates a missing bind mount as a dir
  const map = new Map()
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (r.k && typeof r.en === 'string' && r.en.trim())
        map.set(r.k, { en: r.en, src: r.src ?? 'gemma4' })
    } catch {
      /* tolerate a torn final line (crash mid-append); the rest is fine */
    }
  }
  return map
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')
const ROOT = path.resolve(VIEWER, '..')
// In the container these are set by the environment (docs/deployment.md):
//   MEDIA_DIR   the archive volume
//   PUBLIC_DIR  where index.json + thumbs/ land (the server serves it at / and /thumbs)
//   ARCHIVE_CONFIG  archive.config.json override
const MEDIA = path.resolve(process.env.MEDIA_DIR || path.join(ROOT, 'media'))
const PUB = path.resolve(process.env.PUBLIC_DIR || path.join(VIEWER, 'public'))
const CONFIG = path.resolve(process.env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'))
const THUMBS = path.join(PUB, 'thumbs')
const BLOG_THUMBS = path.join(THUMBS, 'blog') // square card crops for blog lists
/* canonical song titles (wiki page titles) for translation/digest prompts */
const SONGS = loadSongRoster(path.join(PUB, 'song-titles.json'))

const argv = process.argv.slice(2)
const makeThumbs = !argv.includes('--no-thumbs')
const forceThumbs = argv.includes('--force-thumbs')
const QUIET = argv.includes('--quiet')

const TYPES = ['picture', 'video', 'voice']
const MIME = {
  picture: 'image/jpeg',
  video: 'video/mp4',
  voice: 'audio/mp4',
}
const THUMB_W = 400

const say = (...a) => !QUIET && console.log(...a)

// helpers
const enc = (p) => p.split('/').map(encodeURIComponent).join('/')
/* grab-blog's norm_name: the mirror dirs' name key, mirrored here so the
   roster joins back (roster names differ in kana width / 﨑 for some).
   B4: null-safe — unarchived roster members carry key: null, and a face
   lookup on them must fall through to the thumb instead of TypeError-ing
   the whole build. */
const normKey = (s) => (s ?? '').replace(/_/g, ' ').replace(/﨑/g, '崎').replace(/ /g, '').toLowerCase()

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`  ! ${path.relative(ROOT, file)}: ${e.message}`)
    return null
  }
}

/** the chat avatar the member actually chose: the `thumbnail` file in
    profile/_profile.json — NOT the newest file in profile/ (a member can have
    several cached variants there, and newer ≠ current) */
function profileAvatar(dir, memberId) {
  const pdir = path.join(dir, 'profile')
  const list = readJson(path.join(pdir, '_profile.json'))
  const entries = Array.isArray(list) ? list : list ? [list] : []
  // some folders cache the whole member list; pick this member's own entry
  const me = entries.find((e) => e.id === memberId) ?? entries[0]
  const name = me?.thumbnail ? me.thumbnail.split('?')[0].split('/').pop() : null
  if (name && fs.existsSync(path.join(pdir, name))) return name
  return null
}

/** newest asset in a folder, by the <id>-<YYYYMMDD>-<HHMMSS> stamp in the name */
function newestAsset(dir) {
  if (!fs.existsSync(dir)) return null
  const files = fs
    .readdirSync(dir)
    .filter((f) => !f.startsWith('_') && !f.startsWith('.'))
    .filter((f) => /\.(jpe?g|png|jfif|gif|webp)$/i.test(f))
  if (!files.length) return null
  return files.sort().at(-1)
}

/** id -> filename for every file in a member's media folders */
function filesByMessageId(slugDir) {
  const map = new Map()
  for (const type of TYPES) {
    const dir = path.join(slugDir, type)
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir)) {
      const m = /^(\d+)_/.exec(f)
      if (!m) continue
      map.set(Number(m[1]), { type, name: f })
    }
  }
  return map
}

function ffmpegAvailable() {
  const r = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' })
  return !r.error && r.status === 0
}

/** seconds, rounded — for the media-list duration badge (the API doesn't
    carry duration, so it's probed from the archived file) */
function probeDuration(file) {
  const r = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  if (r.error || r.status !== 0) return null
  const s = parseFloat(r.stdout.toString().trim())
  return Number.isFinite(s) ? Math.round(s) : null
}

/** tiny promise pool so ~200 ffmpeg calls don't take forever */
async function pool(items, workers, fn) {
  let i = 0
  let done = 0
  const run = async () => {
    while (true) {
      const k = i++
      if (k >= items.length) return
      await fn(items[k])
      if (++done % 40 === 0) say(`    thumbs ${done}/${items.length}`)
    }
  }
  await Promise.all(Array.from({ length: workers }, run))
}

function ffmpegTo(out, input, video, square, top) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y']
  if (video) args.push('-i', input, '-frames:v', '1')
  else args.push('-i', input)
  // square: cover-crop to a THUMB_W square — what the browser's
  // object-fit: cover would do, but paid once here instead of shipping the
  // multi-MB original to every list view
  args.push(
    '-vf',
    square
      ? top
        /* portraits: faces sit in the top ~40% — bias the square crop to
           the top edge instead of the default center */
        ? `scale=${THUMB_W}:${THUMB_W}:force_original_aspect_ratio=increase,crop=${THUMB_W}:${THUMB_W}:0:0`
        : `scale=${THUMB_W}:${THUMB_W}:force_original_aspect_ratio=increase,crop=${THUMB_W}:${THUMB_W}`
      : `scale=${THUMB_W}:-2`,
    '-q:v',
    '3',
    out,
  )
  const r = spawnSync('ffmpeg', args, { stdio: 'ignore' })
  return r.status === 0
}

/** cache-buster for a face thumb: the SOURCE file's mtime (seconds). A new
    single release swaps the upstream portrait (grab_single replaces the
    mirror file, mtime moves), which mints a new URL — browsers never hold a
    stale face past the thumb Cache-Control window, because the old URL is
    simply no longer referenced by index.json. */
function faceVersion(src) {
  try {
    return Math.floor(fs.statSync(src).mtimeMs / 1000)
  } catch {
    return 'x'
  }
}

/** drop superseded face-crop variants in a thumb dir (out excluded) — the
    version in the name changes with every upstream portrait refresh */
function pruneFaceVariants(dir, keepBase) {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (f !== keepBase && /^_(single|talk)\.\d+\.jpg$/.test(f)) {
        try { fs.unlinkSync(path.join(dir, f)) } catch {}
      }
    }
  } catch {}
}

/** blog thumb file name: files/<n>.<ext> -> <n>.jpg (square JPEG crop).
    server.mjs's blogThumbName() must stay in sync — it rebuilds these URLs
    for the /api/blog routes and recovers originals by stem in its fallback. */
function thumbName(thumbnail) {
  const base = thumbnail.split('?')[0].split('/').pop() ?? ''
  const i = base.lastIndexOf('.')
  return (i > 0 ? base.slice(0, i) : base) + '.jpg'
}

// main
if (!fs.existsSync(MEDIA)) {
  // In a container the media volume can legitimately be empty on first boot —
  // write an empty index instead of failing so the viewer still comes up; the
  // fs-watch on the server re-indexes as soon as the syncer lands files.
  console.warn(`no media/ archive at ${MEDIA} — writing an empty index`)
}
const config = readJson(CONFIG) ?? { members: {} }
const displayName = config.display_name ?? 'raff'
const sites = config.sites ?? {}

/* group-first layout: media/<site>/messages/<member>… and media/<site>/blogs/
   <member>…. Legacy flat trees (media/<member> with _member.json, media/blogs/
   <member>) are still indexed — their /media URLs keep resolving wherever the
   dirs physically are, so indexing works before and after a migration. */
const siteScan = fs.existsSync(MEDIA)
  ? fs.readdirSync(MEDIA, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
  : []
const slugs = [] // { slug, siteHint } — siteHint is layout-derived, meta wins
const legacyBlogRoots = [] // { root, siteHint }
for (const d of siteScan) {
  if (d.name === 'blogs') {
    legacyBlogRoots.push({ root: path.join(MEDIA, d.name), siteHint: null }) // legacy flat blogs tree
    continue
  }
  if (fs.existsSync(path.join(MEDIA, d.name, '_member.json'))) {
    slugs.push({ slug: d.name, siteHint: null }) // legacy flat message member
    continue
  }
  for (const sub of ['messages', 'blogs']) {
    const root = path.join(MEDIA, d.name, sub)
    if (sub === 'messages') {
      if (fs.existsSync(root))
        for (const m of fs.readdirSync(root, { withFileTypes: true }))
          if (m.isDirectory() && !m.name.startsWith('.')) slugs.push({ slug: m.name, siteHint: d.name })
    } else if (fs.existsSync(root)) {
      legacyBlogRoots.push({ root, siteHint: d.name })
    }
  }
}

const members = []
const thumbJobs = []
/* archive weight for the Talk Info panel: every archived member's media on
   disk (type files + single/profile art), one recursive walk per member —
   byte sizes aren't derivable from the index (file names only) */
const diskStats = { files: 0, bytes: 0 }
const walkDisk = (dir) => {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue
    const p = path.join(dir, d.name)
    if (d.isDirectory()) walkDisk(p)
    else {
      diskStats.files++
      diskStats.bytes += fs.statSync(p).size
    }
  }
}

for (const { slug, siteHint } of slugs) {
  const dir = siteHint
    ? path.join(MEDIA, siteHint, 'messages', slug)
    : path.join(MEDIA, slug)
  let messages = readJson(path.join(dir, '_messages.json'))
  let source = '_messages.json'
  if (!messages) {
    messages = readJson(path.join(dir, '_manifest.json')) // media-only fallback
    source = '_manifest.json'
  }
  if (!messages?.length) {
    console.warn(`  ! ${slug}: no _messages.json / _manifest.json — skipped`)
    continue
  }

  // site attribution: _member.json (written by grab-media.py) wins over config
  // then the layout-derived site (media/<site>/messages/<slug>)
  const meta = readJson(path.join(dir, '_member.json')) ?? {}
  const conf = config.members?.[slug] ?? {}
  // a folder that isn't anywhere attributable still gets indexed — under the first site
  const site = meta.site ?? conf.site ?? siteHint ?? Object.keys(sites)[0] ?? null
  if (!meta.site && !conf.site && !siteHint)
    console.warn(`  ! ${slug}: not in archive.config.json — assuming site "${site}" (add it if that's wrong)`)

  const files = filesByMessageId(dir)
  walkDisk(dir)
  const counts = { text: 0, picture: 0, video: 0, voice: 0 }
  const thumbDirName = slug
  let missing = 0

  const msgs = []
  for (const m of messages) {
    counts[m.type] = (counts[m.type] ?? 0) + 1
    const hit = files.get(m.id)
    const entry = {
      id: m.id,
      type: m.type,
      at: m.published_at,
      updated: m.updated_at,
      // keep %%% / ％％％ as the placeholder: the viewer expands it with the
      // signed-in reader's preferred name at render time (per-account, no
      // rebuild, and preferred names stay out of the search corpus)
      text: m.text || null,
      silent: !!m.is_silent,
      fav: !!m.is_favorite,
      mime: hit ? (MIME[m.type] ?? null) : null,
      file: null,
      thumb: null,
      poster: null,
      missing: m.type !== 'text' && !hit, // text messages have no file to archive
    }
    // aspect ratio straight from the API's thumbnail dims (no layout jump)
    if (m.thumbnail_width && m.thumbnail_height) {
      entry.ratio = +(m.thumbnail_width / m.thumbnail_height).toFixed(4)
    }
    if (hit) {
      const rel = `${siteHint ? `${siteHint}/messages/` : ''}${slug}/${hit.type}/${hit.name}`
      entry.file = `/media/${enc(rel)}`
      const tRel = `${thumbDirName}/${m.id}.jpg`
      entry.thumb = `/thumbs/${enc(tRel)}`
      if (m.type === 'video') entry.poster = entry.thumb
      if (m.type === 'video' || m.type === 'voice')
        entry.dur = probeDuration(path.join(dir, hit.type, hit.name))
      fs.mkdirSync(path.join(THUMBS, thumbDirName), { recursive: true })
      thumbJobs.push({
        out: path.join(THUMBS, thumbDirName, `${m.id}.jpg`),
        input: path.join(dir, hit.type, hit.name),
        video: m.type === 'video',
      })
    } else if (m.type !== 'text') {
      missing++
    }
    msgs.push(entry)
  }
  msgs.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))

  const memberId = meta.member_id ?? messages[0]?.member_id ?? null
  const profile = profileAvatar(dir, memberId) ?? newestAsset(path.join(dir, 'profile'))
  const home = newestAsset(path.join(dir, 'single'))

  members.push({
    slug,
    name: meta.name ?? conf.name ?? slug.replace(/_/g, ' '),
    roman: meta.roman ?? conf.roman ?? null,
    /* あいうえお reading for sorting (kanji is ambiguous); kana falls back to name */
    kana: meta.kana ?? conf.kana ?? null,
    site: site ?? null,
    group_id: meta.group_id ?? messages[0]?.group_id ?? null,
    member_id: memberId,
    // home grid uses the single artwork, the thread uses the chat avatar
    // (two independent image systems — see docs/api.md)
    home: home
      ? `/media/${enc(`${siteHint ? `${siteHint}/messages/` : ''}${slug}/single/${home}`)}`
      : null,
    avatar: profile
      ? `/media/${enc(`${siteHint ? `${siteHint}/messages/` : ''}${slug}/profile/${profile}`)}`
      : null,
    first: msgs[0]?.at ?? null,
    last: msgs.at(-1)?.at ?? null,
    counts,
    message_count: msgs.length,
    media_count: counts.picture + counts.video + counts.voice,
    missing,
    source,
    messages: msgs,
  })
}

/* あいうえお order by last name: Intl's Japanese collator handles the kana
   readings in archive.config.json (kanji itself can't be sorted reliably).
   Members without a kana field sort by their kanji name, last. */
const collator = new Intl.Collator('ja')
const sortKey = (m) => m.kana ?? m.name
members.sort((a, b) => collator.compare(sortKey(a), sortKey(b)))

const totals = members.reduce(
  (t, m) => {
    t.messages += m.message_count
    t.media += m.media_count
    return t
  },
  { messages: 0, media: 0, disk: { files: diskStats.files, bytes: diskStats.bytes } },
)

// blogs
/* media/blogs/<name>/blog/_blogs.json — written by tools/grab-blog.py for ALL
   blog members (the official blog is public, no subscription needed). The
   index carries directory metadata only (who, generation, count, latest);
   post bodies are fetched lazily via /api/blog/<key>. Generation labels come
   from public/blog-generations.json (keyed by member_uuid); the full member
   universe (greyed cards until their backfill lands) from the blog-members
   API cache that grab-blog writes under LOGS. */
const gens = readJson(path.join(PUB, 'blog-generations.json')) ?? { nogizaka46: {}, sakurazaka46: {} }
const LOGS = path.resolve(process.env.LOGS_DIR || path.join(ROOT, 'logs'))
const KANJI_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
const genNum = (gen) => {
  const m = /([0-9０-９]+)期生/.exec(gen ?? '')
  if (m) return parseInt(m[1].replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)), 10)
  const k = /([一二三四五六七八九十])期生/.exec(gen ?? '')
  return k ? KANJI_NUM[k[1]] : null
}

const blogMembers = []
/* "${site}/${uuid}" -> archived state. member_uuid is SITE-LOCAL (every site's
   blog API numbers its members 1..N independently), so a bare-uuid key let
   later roots overwrite earlier sites' members (sakura uuid 11 = 菅井友香
   erased hinatazaka uuid 11 = 東村芽依 from the directory). */
const archivedBlogs = new Map()
const blogRows = new Map() // member_key -> full-post mirror for the search DB
/* search text: HTML out (tags → spaces), the common entities decoded, whitespace
   collapsed — the DB mirrors what a reader sees, not the markup. <style>/<script>
   blocks lose their CONTENT too (official blogs embed mail-app CSS like
   `p.p1 {margin: ...}` — searchable, it pollutes every hit) */
const stripHtml = (html) =>
  (html ?? '')
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
/* blog-archive stats for the Info panel (blog tab): the year histogram and
   busiest day need per-post dates (the directory rows only carry first/last),
   and the image totals come from walking every member's files/ dir. Post
   dates are site-local JST strings — slicing them keeps the panel consistent
   with the stamps the UI displays (Japan time verbatim). */
const blogStats = { years: {}, siteYears: {}, busiestDay: null, images: { files: 0, bytes: 0 }, recent: null }
const blogBusiest = new Map()
const blogBusiestSite = new Map() // site key -> Map(day -> posts)

/* trailing windows behind the Info panel's timescale selector (1m / 6m / 1y):
   the panel needs per-day counts per site (any bar granularity), per-member
   window totals (active members, graduated split, most active) and image
   weight per window (attached by post date). Everything is trimmed to the
   longest window at the end, so this payload stays bounded no matter how
   large the archive grows — the lengths must match RANGE_DAYS in
   viewer/src/lib/blogStats.ts. */
const RECENT_WINDOWS = { m1: 30, m6: 182, y1: 365 }
const DAY_MS = 86_400_000
/* day strings are calendar labels (site-local JST), so date math runs in UTC:
   no DST/localtime shift can move a day across a boundary */
const dayMs = (s) => {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(s)
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null
}
const dayStr = (ms) => {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`
}
const blogDaySite = new Map() // site key -> Map(day -> posts)
const blogDayMember = new Map() // `${site}/${uuid}` -> Map(day -> posts)
const blogDayImages = new Map() // day -> { files, bytes } for attributed images

/* blogs: one pass per root found above (site-scoped trees, then the legacy
   flat tree if it still exists); site comes from the layout hint with
   _blogs.json as tiebreak/authority */
const blogFaces = new Map()   // norm(display-name key) -> face URL
const blogUuidFaces = new Map() // site/uuid -> dir key, for archived members
for (const { root: blogsRoot, siteHint } of legacyBlogRoots) {
  for (const key of fs.readdirSync(blogsRoot)) {
    const state = readJson(path.join(blogsRoot, key, 'blog', '_blogs.json'))
    if (!state?.entries?.length) continue
    const blogSite = siteHint ?? state.site ?? null
    const entries = state.entries // oldest-first (grab-blog sorts on write)
    /* blog thumbs: square JPEG crops of each post's thumbnail under
       thumbs/blog/<key>/ — the list/card views fetch these instead of the
       multi-MB originals (which stay at /media for the post/lightbox view).
       Jobs are incremental like the chat grid thumbs; a missing source file
       just skips the job (the server's /thumbs/blog fallback covers gaps). */
    const blogDir = path.join(blogsRoot, key, 'blog')
    for (const e of entries) {
      if (!e.thumbnail) continue
      const input = path.join(blogDir, e.thumbnail)
      if (!fs.existsSync(input)) continue
      fs.mkdirSync(path.join(BLOG_THUMBS, key), { recursive: true })
      thumbJobs.push({
        out: path.join(BLOG_THUMBS, key, thumbName(e.thumbnail)),
        input,
        video: false,
        square: true,
      })
    }
    /* post date → the files a post embeds, for the recent image windows:
       most files are named `<post_id>_…`, the rest only appear by basename
       (hash-named uploads) in the post's content/thumbnail. */
    const dayById = new Map()
    const dayByName = new Map()
    const siteKey = blogSite ?? ''
    for (const e of entries) {
      const day = (e.at ?? '').slice(0, 10)
      if (/^\d{4}\/\d{2}\/\d{2}$/.test(day)) {
        const y = day.slice(0, 4)
        blogStats.years[y] = (blogStats.years[y] ?? 0) + 1
        /* per-site histogram too — the Info panel's chart filters to a site
           when its table row is clicked (legacy flat-tree members land under
           '' and are only ever counted globally) */
        const sy = (blogStats.siteYears[siteKey] ??= {})
        sy[y] = (sy[y] ?? 0) + 1
        blogBusiest.set(day, (blogBusiest.get(day) ?? 0) + 1)
        const bd = blogBusiestSite.get(siteKey) ?? new Map()
        bd.set(day, (bd.get(day) ?? 0) + 1)
        blogBusiestSite.set(siteKey, bd)
        /* day-level mirrors for the timescale views */
        const sd = blogDaySite.get(siteKey) ?? new Map()
        sd.set(day, (sd.get(day) ?? 0) + 1)
        blogDaySite.set(siteKey, sd)
        const mk = `${siteKey}/${state.member_uuid}`
        const md = blogDayMember.get(mk) ?? new Map()
        md.set(day, (md.get(day) ?? 0) + 1)
        blogDayMember.set(mk, md)
        if (/^\d+$/.test(String(e.id ?? ''))) dayById.set(String(e.id), day)
        if (e.thumbnail) dayByName.set(e.thumbnail.replace(/^files\//, ''), day)
        for (const m of (e.content ?? '').matchAll(/files\/([^"'()\s<>]+)/g)) {
          dayByName.set(m[1], day)
          try {
            dayByName.set(decodeURIComponent(m[1]), day)
          } catch {}
        }
      }
    }
    /* full-size originals stay at /media; count them + their weight here so
       the Info panel can show the archive's bulk without a media walk */
    const filesDir = path.join(blogDir, 'files')
    try {
      for (const f of fs.readdirSync(filesDir)) {
        const st = fs.statSync(path.join(filesDir, f))
        if (!st.isFile()) continue
        blogStats.images.files++
        blogStats.images.bytes += st.size
        /* attribute the file to its post's day (skip unattributable uploads:
           their range total is slightly under the all-time walk) */
        const prefix = /^(\d+)_/.exec(f)
        let day = prefix ? dayById.get(prefix[1]) : undefined
        if (!day) {
          day = dayByName.get(f)
          if (!day) {
            try {
              day = dayByName.get(decodeURIComponent(f))
            } catch {}
          }
        }
        if (!day) continue
        const acc = blogDayImages.get(day) ?? { files: 0, bytes: 0 }
        acc.files++
        acc.bytes += st.size
        blogDayImages.set(day, acc)
      }
    } catch {}
    const lastWithThumb = [...entries].reverse().find((e) => e.thumbnail)
    archivedBlogs.set(`${blogSite ?? ''}/${state.member_uuid}`, {
      key,
      site: blogSite,
      uuid: String(state.member_uuid),
      name: state.member ?? key.replace(/_/g, ' '),
      count: entries.length,
      first: entries[0]?.at ?? null,
      last: entries.at(-1)?.at ?? null,
      thumb: lastWithThumb
        ? `/thumbs/blog/${enc(key)}/${enc(thumbName(lastWithThumb.thumbnail))}`
        : null,
    })
    /* archived members also join by uuid (below) */
    const single = newestAsset(path.join(blogsRoot, key, 'single'))
    if (single) blogUuidFaces.set(`${blogSite ?? ''}/${state.member_uuid}`, key)
    /* mirror for the search DB (stage 1): full bodies, keyed per member */
    let srcMtime = null
    try {
      srcMtime = Math.floor(fs.statSync(path.join(blogsRoot, key, 'blog', '_blogs.json')).mtimeMs)
    } catch {}
    blogRows.set(key, {
      site: blogSite,
      uuid: String(state.member_uuid),
      name: state.member ?? key.replace(/_/g, ' '),
      src_mtime: srcMtime,
      posts: entries.map((e) => ({
        id: e.id,
        title: e.title,
        at: e.at,
        body: stripHtml(e.content),
        content: e.content, // v12: the archived HTML itself, for the detail route
        thumb: e.thumbnail ?? null,
      })),
    })
  }
}

/* the universe: every member the app's Blog tab knows about */
for (const site of Object.keys(sites)) {
  const cache = readJson(path.join(LOGS, `blog-members-${site}.json`)) ?? []
  const seen = new Set()
  for (const m of cache) {
    /* the message-app sites' roster carries member_uuid; hinatazaka's roster
       (official-site JSONP) only has the list id — grab-blog treats
       member_uuid || id as the uuid, so match that here */
    const uuid = String(m.member_uuid ?? m.id)
    if (seen.has(uuid)) continue
    seen.add(uuid)
    const g = gens[site]?.[uuid] ?? {}
    const arch = archivedBlogs.get(`${site}/${uuid}`)
    /* staff/research accounts (運営スタッフ, 研究生 …) have no generation in
       the wiki-sourced map and never get archived — emitting them just fills
       the その他 section with empty cards. Opted-in relay diaries (relay:
       true, e.g. the nogizaka 5th/6th-gen 期生リレー) do get archived and keep
       their gen-grouped card. */
    if (!arch && !g.gen) continue
    blogMembers.push({
      key: arch?.key ?? null,
      site,
      uuid,
      /* the roster name is the official app's own display (spaced) — the
         wiki-sourced generation map is only a fallback */
      name: g.relay ? (g.name ?? m.name ?? uuid) : (m.name ?? g.name ?? uuid),
      kana: g.kana ?? null,
      roman: g.roman ?? null,
      gen: g.gen ?? null,
      gen_num: g.gen_num ?? genNum(g.gen),
      relay: !!g.relay,
      graduated: !!g.graduated,
      count: arch?.count ?? 0,
      first: arch?.first ?? null,
      last: arch?.last ?? null,
      thumb: arch?.thumb ?? null,
    })
  }
  /* anything archived but absent from the cache still gets its card */
  for (const arch of archivedBlogs.values()) {
    if (arch.site !== site || seen.has(arch.uuid)) continue
    seen.add(arch.uuid)
    const g = gens[site]?.[arch.uuid] ?? {}
    blogMembers.push({
      key: arch.key, site, uuid: arch.uuid, name: g.name ?? arch.name, kana: g.kana ?? null,
      roman: g.roman ?? null, gen: g.gen ?? null, gen_num: g.gen_num ?? genNum(g.gen),
      relay: !!g.relay,
      graduated: !!g.graduated, count: arch.count,
      first: arch.first, last: arch.last, thumb: arch.thumb,
    })
  }
}
/* the Info panel's pulse scopes these to the site whose table row is
   selected — same single day map, one maximum per site */
const busiestOf = (days) => {
  let best = null
  for (const [date, count] of days)
    if (!best || count > best.count) best = { date, count }
  return best
}
blogStats.busiestDay = busiestOf(blogBusiest)
blogStats.siteBusiestDay = Object.fromEntries(
  [...blogBusiestSite].map(([site, days]) => [site, busiestOf(days)]),
)

/* assemble the timescale windows, anchored at the newest dated post (not the
   build time — a dormant archive keeps meaningful "last month" numbers).
   Only days inside the longest window are shipped, sparse. */
let recentEnd = null
for (const days of blogDaySite.values())
  for (const day of days.keys()) if (!recentEnd || day > recentEnd) recentEnd = day
if (recentEnd) {
  const windowStarts = Object.fromEntries(
    Object.entries(RECENT_WINDOWS).map(([k, n]) => [k, dayStr(dayMs(recentEnd) - (n - 1) * DAY_MS)]),
  )
  const longest = windowStarts.y1
  const inWindow = (day, start) => day >= start && day <= recentEnd

  const siteDays = {}
  for (const [site, days] of blogDaySite) {
    const list = [...days.entries()]
      .filter(([day]) => inWindow(day, longest))
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    if (list.length) siteDays[site] = list
  }

  const members = {}
  for (const [key, days] of blogDayMember) {
    const totals = {}
    for (const [window, start] of Object.entries(windowStarts)) {
      let n = 0
      for (const [day, count] of days) if (inWindow(day, start)) n += count
      if (n) totals[window] = n
    }
    if (Object.keys(totals).length) members[key] = totals
  }

  const images = {}
  for (const [window, start] of Object.entries(windowStarts)) {
    let files = 0
    let bytes = 0
    for (const [day, acc] of blogDayImages)
      if (inWindow(day, start)) {
        files += acc.files
        bytes += acc.bytes
      }
    images[window] = { files, bytes }
  }

  blogStats.recent = { end: recentEnd, siteDays, members, images }
}

/* the portrait mirror scan: every blogs/<key>/single dir grab-blog synced —
   independent of archive state, because the mirror exists mostly for members
   WITHOUT an archive (graduated, unsubscribed). grab-blog keyed the dirs by
   the display name it resolved; the roster joins back through the same
   normalization (half/full-width kana, 﨑/崎, spaces, case) — the uuid join
   only covers archived members, whose _blogs.json carries member_uuid. */
for (const { root: blogsRoot, siteHint } of legacyBlogRoots) {
  let keys = []
  try { keys = fs.readdirSync(blogsRoot) } catch { continue }
  for (const key of keys) {
    const single = newestAsset(path.join(blogsRoot, key, 'single'))
    if (!single) continue
    /* chips are 56px circles — ship the square /thumbs crop (same
       thumbnailer as the blog cards), not the multi-hundred-KB original */
    const src = path.join(blogsRoot, key, 'single', single)
    const v = faceVersion(src)
    const face = `/thumbs/blog/${enc(key)}/_single.${v}.jpg`
    blogFaces.set(`${siteHint ?? ''}/${normKey(key)}`, face)
    const out = path.join(BLOG_THUMBS, key, `_single.${v}.jpg`)
    pruneFaceVariants(path.join(BLOG_THUMBS, key), `_single.${v}.jpg`)
    if (!fs.existsSync(out)) {
      fs.mkdirSync(path.join(BLOG_THUMBS, key), { recursive: true })
      thumbJobs.push({
        out,
        input: path.join(blogsRoot, key, 'single', single),
        video: false,
        square: true,
        top: true,
      })
    }
  }
}
/* the filter sheet's member chips use the official-portrait mirror
   grab-blog syncs to blogs/<key>/single — every roster member has one now
   (relay/ops accounts carry the official none.png placeholder), so the
   chip face no longer borrows the Talk tab's current-single artwork.
   Joins: the roster's display name, the blog dir key (a relay's roster
   name 6期生 differs from its dir 6期生リレー), and the uuid for members
   whose blog dir was keyed by slug. The latest post's thumb stays as the
   last resort for a member the mirror scan somehow missed. */
for (const b of blogMembers) {
  const dirKey = blogUuidFaces.get(`${b.site}/${b.uuid}`)
  b.home =
    (dirKey ? blogFaces.get(`${b.site}/${normKey(dirKey)}`) : null)
    ?? blogFaces.get(`${b.site}/${normKey(b.name)}`)
    ?? (b.key ? blogFaces.get(`${b.site}/${normKey(b.key)}`) : null)
    ?? b.thumb
}
/* sweep the legacy _talk face crops — no index entry references them
   anymore, and their dirs can outlive the mirror scan's per-dir prune */
try {
  for (const d of fs.readdirSync(BLOG_THUMBS)) {
    const dir = path.join(BLOG_THUMBS, d)
    for (const f of fs.readdirSync(dir)) {
      if (/^_talk\.\d+\.jpg$/.test(f)) {
        try { fs.unlinkSync(path.join(dir, f)) } catch {}
      }
    }
  }
} catch {}

const siteOrder = Object.keys(sites)
/* members sort by kana reading when we have it — Intl.Collator('ja') can't
   reliably order bare-kanji names. Relay 期生リレー accounts are pseudo-members
   of their generation: pin them to the FRONT of their gen group (before the
   person cards) so sibling relays — e.g. nogizaka 4期生 + 新4期生 — always sit
   next to each other instead of drifting to opposite ends of the section by
   name collation. Sibling relays order by the relay's first post (the official
   site's list ids are assigned out of order — 新4期生 = 40001 predates
   4期生 = 40005 numerically — so id order would mislead). */
const blogSortKey = (b) => b.kana ?? b.name ?? ''
blogMembers.sort(
  (a, b) =>
    siteOrder.indexOf(a.site) - siteOrder.indexOf(b.site) ||
    (b.gen_num ?? 0) - (a.gen_num ?? 0) ||
    (b.relay ? 1 : 0) - (a.relay ? 1 : 0) ||
    (a.relay && b.relay
      ? String(a.first ?? '9999').localeCompare(String(b.first ?? '9999'))
      : 0) ||
    collator.compare(blogSortKey(a), blogSortKey(b)),
)

// thumbnails (video poster frames + grid thumbs + blog card crops),
// incremental like the archiver — must run AFTER both the chat and blog
// loops so one pool covers all queued jobs
let thumbNote = 'skipped'
if (makeThumbs && thumbJobs.length) {
  if (!ffmpegAvailable()) {
    thumbNote = 'no ffmpeg — skipped'
    console.warn('ffmpeg not found: video posters / grid thumbs disabled (viewer falls back to full files)')
  } else {
    const todo = forceThumbs ? thumbJobs : thumbJobs.filter((j) => !fs.existsSync(j.out))
    fs.mkdirSync(THUMBS, { recursive: true })
    const t0 = Date.now()
    await pool(todo, 4, async (j) => ffmpegTo(j.out, j.input, j.video, j.square, j.top))
    thumbNote = `${todo.length} new / ${thumbJobs.length} total (${((Date.now() - t0) / 1000).toFixed(1)}s)`
  }
}

const index = {
  display_name: displayName,
  sites,
  totals,
  members,
  blogs: { members: blogMembers, stats: blogStats },
}

// semantic no-op detection
// Hash the index payload (everything except generated_at/content_hash). If the
// hash matches the served index, skip the write entirely: generated_at stays
// put, /api/version stops changing, and clients never reload. This is what
// keeps a long blog sync (hundreds of images landing one by one before
// _blogs.json finally updates) from refreshing the UI every minute. The DB
// mirror skips independently — the DB itself remembers the content hash of its
// last completed sync (meta table), so a killed sync leaves it unmarked and
// the next build heals it even though the index content didn't change.
const canonical = (v) => {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  if (v && typeof v === 'object')
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}'
  return JSON.stringify(v ?? null)
}
const payloadHash = (idx) => {
  const { generated_at, content_hash, ...payload } = idx
  return crypto.createHash('sha256').update(canonical(payload)).digest('hex')
}
const DB_PATH = process.env.DB_PATH || path.join(PUB, 'index.sqlite')
let old = null
try {
  old = JSON.parse(fs.readFileSync(path.join(PUB, 'index.json'), 'utf8'))
} catch {
  /* first build / unreadable — treat as changed */
}
const hash = payloadHash(index)
const contentChanged = !old || payloadHash(old) !== hash
if (!contentChanged) {
  say(`index unchanged — skipped write (clients keep their state)`)
} else {
  // generated_at only moves when the content actually changes: this timestamp
  // is what the client version poll watches, so it must not bump on no-ops
  index.generated_at = new Date().toISOString()
  index.content_hash = hash

  // index.json is written atomically (tmp + rename): the server may serve it to
  // polling clients while a rebuild lands, so a truncated write must never be
  // observable under the final name.
  fs.mkdirSync(PUB, { recursive: true })
  const indexTmp = path.join(PUB, 'index.json.tmp')
  fs.writeFileSync(indexTmp, JSON.stringify(index))
  fs.renameSync(indexTmp, path.join(PUB, 'index.json'))

  say(`index.json: ${members.length} members, ${totals.messages} messages, ${totals.media} media, ${blogMembers.length} blog members`)
  say(`thumbs: ${thumbNote}`)
}

/* Names for the translation glossary/guard: the 11 message accounts alone miss
   every blog-only member, so the sidecar guessed their romanizations. */
const translationMembers = buildTranslationRoster({ config, members, blogMembers })

// search DB mirror (stage 1/3/5)
// Runs after index.json is written so a DB problem can never block serving.
// Derived + rebuildable: delete the file and the next build recreates it.
// Skipped only when the DB itself carries this exact content hash — a hash
// match on index.json alone is not enough, because a killed sync leaves
// partial progress (per-member commits) that must heal on the next build.
const dbSig = dbSignature()
/* fan-wiki career facts (Phase 3): the syncer's v2 wiki-members-<site>.json
   files on the shared logs volume. Stat gate like trans_sig: a cache refresh
   (or one-time v1→v2 recrawl) retriggers the DB block even when media is
   unchanged. */
const wikiSig = wikiCacheSig(LOGS)
const factMembers = []
const factKeys = new Set()
for (const [member_key, m] of blogRows) {
  factMembers.push({ member_key, site: m.site, name: m.name })
  factKeys.add(member_key)
}
for (const b of blogMembers) {
  if (b.key && !factKeys.has(b.key) && b.name) {
    factMembers.push({ member_key: b.key, site: b.site, name: b.name, roman: b.roman })
    factKeys.add(b.key)
  }
}
/* Per-member _blogs.json mtimes (the stamp the detail route compares to decide
   whether its DB copy is current). The file CONTENT can be identical while
   the mtime moves — grab-blog and the repair passes rewrite tmp+rename — and
   such a rewrite changes no content hash, so without this gate the sync would
   never run and every affected member would stay pinned to the slow file-parse
   path. Free to compute: build-index already stats every member's file. */
const blogMtimeSig = crypto
  .createHash('sha256')
  .update([...blogRows].map(([key, m]) => `${key}:${m.src_mtime ?? ''}`).sort().join('\n'))
  .digest('hex')
// routed EN index: the translations file gets its own sync gate (trans_sig,
// size+mtime) — without it a new/updated file would wait for unrelated media
// churn, because the DB block otherwise skips entirely on unchanged content.
// Sig is stat-based (free); the per-post body_en comparison inside
// syncTranslations is what actually decides re-work.
const transSig = (() => {
  try {
    const st = fs.statSync(TRANSLATIONS_EN)
    return st.isFile() ? `${st.size}:${Math.floor(st.mtimeMs / 1000)}` : null
  } catch {
    return null
  }
})()
// same gate for the message translations file (msg_file_sig)
const msgFileSig = (() => {
  try {
    const st = fs.statSync(TRANSLATIONS_MSG)
    return st.isFile() ? `${st.size}:${Math.floor(st.mtimeMs / 1000)}` : null
  } catch {
    return null
  }
})()
if (
  !contentChanged &&
  fs.existsSync(DB_PATH) &&
  readDbMeta(DB_PATH, 'content_hash') === hash &&
  readDbMeta(DB_PATH, 'build_sig') === dbSig &&
  readDbMeta(DB_PATH, 'blog_mtimes') === blogMtimeSig &&
  (!transSig || readDbMeta(DB_PATH, 'trans_sig') === transSig) &&
  (!msgFileSig || readDbMeta(DB_PATH, 'msg_file_sig') === msgFileSig) &&
  readDbMeta(DB_PATH, 'msg_en_done') === '1' &&
  readDbMeta(DB_PATH, 'wiki_sig') === wikiSig
) {
  say(`search DB already in sync — skipped`)
} else {
  const tokenize = await buildTokenizer(say) // null ⇒ surface-only search
  const embedder = await buildEmbedder(say) // null ⇒ exact-only search
  /* v10: the search DB carries the member→site map (site-scoped search).
     Same default as the client's member filter — an unattributable member is
     treated as nogizaka46 rather than dropped from every site's search. */
  const memberSites = new Map(members.map((m) => [m.slug, m.site ?? 'nogizaka46']))
  const db = await openSearchDb(DB_PATH, say, tokenize, embedder, memberSites)
  if (db) {
    const t0 = Date.now()
    try {
      const msgRows = new Map(members.map((m) => [m.slug, m.messages.map((msg) => ({ id: msg.id, at: msg.at, type: msg.type, text: msg.text ?? null }))]))
      const ps = await db.syncBlogPosts(blogRows)
      const ms = await db.syncMessages(msgRows, memberSites)
      // reference career facts from the fan-wiki cache (docs/digests.md §1.1)
      const wikiEntries = loadWikiFacts(LOGS, factMembers)
      const factStat = { added: 0, updated: 0, unchanged: 0 }
      for (const f of wikiEntries.entries) {
        const action = db.upsertFact(f)
        if (action in factStat) factStat[action]++
      }
      if (wikiEntries.entries.length || wikiEntries.unmatched || wikiEntries.skipped) {
        say(
          `db: member facts +${factStat.added}/~${factStat.updated} (${factStat.unchanged} unchanged, ` +
            `${wikiEntries.unmatched} unmatched, ${wikiEntries.skipped} skipped)`,
        )
      }
      // routed EN index (search-db.md §5.7): mirror the translations file,
      // run the FuguMT filler for posts it doesn't cover, then embed — that
      // order, so fresh filler rows embed in this same build. Runs after both
      // syncs so rowids are current.
      const translations = loadTranslations(TRANSLATIONS_EN)
      // message translations file (§7 item 8): same tier — file rows win over
      // the filler; a stale gemma4 row waits for the next file refresh
      const msgTranslations = loadTranslations(TRANSLATIONS_MSG)
      let msgFileTranslated = 0
      let fillerPending = 0
      let msgFillerPending = 0
      if (translations?.size) {
        const ts = db.syncTranslations(translations)
        say(
          `db: EN translations mirrored (+${ts.added}/~${ts.updated}, ${ts.unchanged} unchanged, ${ts.reconfirmed} reconfirmed, ${ts.orphans} unmatched)`,
        )
      }
      if (msgTranslations?.size) {
        const mts = db.syncMessageTranslations(msgTranslations)
        msgFileTranslated = mts.added + mts.updated
        say(
          `db: msg EN translations mirrored (+${mts.added}/~${mts.updated}, ${mts.unchanged} unchanged, ${mts.reconfirmed} reconfirmed, ${mts.orphans} unmatched)`,
        )
      }
      // EN filler (§7.1) for posts, and (§7 item 8) for messages: with
      // TRANSLATE_URL set that is the Gemma E-tier sidecar (search-db.md §3.2),
      // otherwise FuguMT. One translator serves both kinds; file-tier rows
      // (gemma4, hosted models) always win, and a stronger filler re-translates
      // a weaker one's rows through UPGRADE_FROM.
      // Messages are short casual texts (avg ~40 chars) — the whole corpus is
      // minutes of translation, so MSG_FILLER_MAX just bounds one build.
      let fillerTranslated = 0
      let msgFillerTranslated = 0
      if (EN_FILLER) {
        const { todo, staleGemma } = db.enFillerTargets({ upgradeFrom: UPGRADE_FROM })
        const msgTodo = db.msgFillerTargets({ upgradeFrom: UPGRADE_FROM })
        if (staleGemma) say(`en filler: ${staleGemma} stale file-tier rows left to the next file refresh`)
        // targets first — a filler is only worth loading when there is work
        if (todo.length || msgTodo.length) {
          /* the sidecar may still be loading its GGUF when the viewer boots
             (and it may be asleep): wait for /health before the first request,
             else a boot-order race would leave a whole build untranslated */
          const ready = TRANSLATE_URL ? await probeTranslator(TRANSLATE_URL, say) : true
          const filler = !ready
            ? null
            : TRANSLATE_URL
            ? buildLlmFiller({
                endpoint: TRANSLATE_URL,
                src: FILLER_SRC,
                members: translationMembers,
                songs: SONGS,
                contextChars: TRANSLATE_CONTEXT_CHARS,
                maxChars: TRANSLATE_MAX_CHARS,
                maxTokens: TRANSLATE_MAX_TOKENS,
                timeoutMs: TRANSLATE_TIMEOUT_MS,
                log: say,
              })
            : await buildFuguMTFiller({ say, members: translationMembers, songs: SONGS, shows: SHOW_TITLES })
          if (!filler) {
            // no downgrade, no partial writes: the rows stay targets and the
            // next rebuild (minutes away) retries with the filler available
            fillerPending = todo.length
            msgFillerPending = msgTodo.length
          } else {
            const model = TRANSLATE_MODEL_NOTE ? ` (${TRANSLATE_MODEL_NOTE})` : ''
            say(
              `en filler: ${filler.src}${model} — ${todo.length} posts, ${msgTodo.length} messages to translate`,
            )
            const work = todo.slice(0, FILLER_MAX)
            if (todo.length > work.length) say(`en filler: capping at ${work.length}/${todo.length} posts this build`)
            const map = new Map()
            let failed = 0
            let tChunk = Date.now()
            const flushChunk = () => {
              if (!map.size) return
              const fst = db.syncTranslations(map)
              fillerTranslated += fst.added + fst.updated + fst.reconfirmed
              map.clear()
            }
            const t0 = Date.now()
            let chars = 0
            let done = 0
            for await (const { item: p, res: r } of mapPool(work, FILLER_CONCURRENCY, (p) => filler.post(p))) {
              chars += (p.body?.length ?? 0) + (p.title?.length ?? 0)
              if (r?.en) {
                map.set(`${p.member_key}/${p.post_id}`, { en: r.en, src: r.src })
                if (map.size >= FILLER_CHUNK || Date.now() - tChunk >= FILLER_CHUNK_MS) {
                  flushChunk()
                  tChunk = Date.now()
                }
              } else failed++
              done++
              if (done % 25 === 0) {
                const cps = chars / Math.max(1, (Date.now() - t0) / 1000)
                say(`en filler: ${done}/${work.length} posts, ~${cps.toFixed(0)} src chars/s`)
              }
            }
            flushChunk()
            if (fillerTranslated || failed) {
              const cps = chars / Math.max(1, (Date.now() - t0) / 1000)
              say(
                `en filler: ${fillerTranslated} posts translated (${failed} failed, ~${cps.toFixed(0)} src chars/s)`,
              )
            }
            // anything not translated this build (failures + cap leftover)
            // must retry — keep the file gate unpinned so the next build reruns
            fillerPending = todo.length - work.length + failed
            // messages: no title, no cap pressure at this corpus size
            const msgWork = msgTodo.slice(0, MSG_FILLER_MAX)
            if (msgTodo.length > msgWork.length) say(`msg filler: capping at ${msgWork.length}/${msgTodo.length} messages this build`)
            const mmap = new Map()
            let msgFailed = 0
            let tMsgChunk = Date.now()
            const flushMsgChunk = () => {
              if (!mmap.size) return
              const mst = db.syncMessageTranslations(mmap)
              msgFillerTranslated += mst.added + mst.updated + mst.reconfirmed
              mmap.clear()
            }
            let msgDone = 0
            const tMsg0 = Date.now()
            for await (const { item: m, res: r } of mapPool(msgWork, FILLER_CONCURRENCY, (m) =>
              filler.message(
                m,
                // the LLM filler uses the neighbouring messages as reference
                // material; FuguMT ignores the window (no prompt to carry it)
                TRANSLATE_URL && TRANSLATE_CONTEXT
                  ? db.messageWindow(m.slug, m.msg_id, TRANSLATE_CONTEXT)
                  : undefined,
              ),
            )) {
              if (r?.en) {
                mmap.set(`${m.slug}/${m.msg_id}`, { en: r.en, src: r.src })
                if (mmap.size >= 100 || Date.now() - tMsgChunk >= 2 * 60_000) {
                  flushMsgChunk()
                  tMsgChunk = Date.now()
                }
              } else msgFailed++
              msgDone++
              if (msgDone % 100 === 0) {
                say(
                  `msg filler: ${msgDone}/${msgWork.length} messages — ${((Date.now() - tMsg0) / 1000).toFixed(0)}s`,
                )
              }
            }
            flushMsgChunk()
            if (msgFillerTranslated || msgFailed) {
              say(`msg filler: ${msgFillerTranslated} messages translated (${msgFailed} failed)`)
            }
            msgFillerPending = msgTodo.length - msgWork.length + msgFailed
          }
        }
      }
      // the EN embed passes are needed when EN rows can have changed — via the
      // file, the post filler, the message filler, or removed posts/messages
      // (whose EN rows need sweeping). The en_md5 gates keep reruns cheap.
      const needPostEmbed = Boolean(translations?.size || fillerTranslated)
      const needMsgEmbed = Boolean(msgTranslations?.size || msgFileTranslated || msgFillerTranslated || ms.removed > 0)
      let es = null
      let esm = null
      if (needPostEmbed || needMsgEmbed) {
        const enEmbedder = await buildEmbedder(say, EN_MODEL_ID)
        if (enEmbedder) {
          if (needPostEmbed) {
            es = await db.syncEnChunks(enEmbedder, say)
            say(
              `db: EN chunks embedded (${es.embedded} new, ${es.failed} failed, ${es.orphans} orphans dropped) — routed index ${es.embedded || es.orphans ? 'updated' : 'unchanged'}`,
            )
          }
          if (needMsgEmbed) {
            esm = await db.syncMsgEnVectors(enEmbedder, say)
            say(
              `db: msg EN vectors embedded (${esm.embedded} new, ${esm.failed} failed, ${esm.orphans} orphans dropped) — message EN index ${esm.embedded || esm.orphans ? 'updated' : 'unchanged'}`,
            )
          }
          // pin the file gate only once every EN chunk embedded and no filler
          // work is left pending — a partial embed or a capped/failed filler
          // must retry on the next build (the gates keep the resume cheap)
          if (transSig && es?.failed === 0 && (!esm || esm.failed === 0) && fillerPending === 0 && msgFillerPending === 0) db.setMeta('trans_sig', transSig)
          // the message gate: pinned once no message filler work is pending and
          // the vectors are clean — without it a deploy on unchanged content
          // would skip the whole DB block and never start the message filler
          if ((!esm || esm.failed === 0) && msgFillerPending === 0) {
            db.setMeta('msg_en_done', '1')
            if (msgFileSig) db.setMeta('msg_file_sig', msgFileSig)
          }
        } else {
          say(`db: EN rows updated but the EN embedder is unavailable — vectors wait for the next build`)
        }
      }
      // mark only after both syncs completed — a kill must leave the DB
      // unmarked so the next build retries
      db.setMeta('content_hash', hash)
      db.setMeta('blog_mtimes', blogMtimeSig)
      db.setMeta('wiki_sig', wikiSig)
      // only pin the build signature once an embedder actually loaded —
      // otherwise a transient model-download failure would mark the DB "in
      // sync" with no vectors and never retry
      if (embedder) db.setMeta('build_sig', dbSig)
      say(
        `db: posts +${ps.added}/~${ps.updated}/-${ps.removed} (${ps.unchanged} unchanged), ` +
          `messages +${ms.added}/~${ms.updated}/-${ms.removed} (${ms.unchanged} unchanged)` +
          (ms.unsited ? ` (${ms.unsited} without a site)` : '') +
          (embedder ? `, embedded ${ps.embedded} post chunks + ${ms.embedded} messages` : '') +
          ` — ${Date.now() - t0}ms`,
      )
    } catch (e) {
      say(`! search DB sync failed (${e.message}) — continuing without it`)
    } finally {
      db.close()
    }
  }
}

/* shared AI digests (docs/digests.md Phase 1): opt-in via DIGESTS=1. Runs
   after the search-DB sync (and also on builds where that block was skipped
   as unchanged), so a digest failure can never block index/DB readiness and
   a pending digest retries on the next build. Priority: open archive month
   first, then newest closed months descending (selectPendingDigests). Each
   finished row commits immediately; failures leave the bucket pending.
   /api/health is served before build-index starts (server.mjs listens
   first), so a capped digest batch does not hold health. */
if (DIGESTS && DIGEST_MAX > 0) {
  if (!TRANSLATE_URL) say('digests: DIGESTS=1 but TRANSLATE_URL is unset — skipped')
  else if (!fs.existsSync(DB_PATH)) say('digests: search DB missing — skipped')
  else {
    const dstore = openDigestStore(DB_PATH, say)
    if (dstore) {
      try {
        const pending = selectPendingDigests({
          buckets: dstore.digestBuckets(),
          existing: dstore.digestRows(),
          src: TRANSLATE_SRC,
        })
        if (pending.length) {
          const work = pending.slice(0, DIGEST_MAX)
          say(
            `digests: ${pending.length} pending, generating ${work.length}` +
              (work.length < pending.length ? ` (cap ${DIGEST_MAX})` : ''),
          )
          const ready = await probeTranslator(TRANSLATE_URL, say)
          if (!ready) say('digests: translator unavailable — pending buckets wait for the next build')
          else {
            const roster = buildRoster({ config, generations: gens })
            const gen = createDigestGenerator({
              endpoint: TRANSLATE_URL,
              src: TRANSLATE_SRC,
              members: roster,
              songs: SONGS,
              concurrency: TRANSLATE_CONCURRENCY,
              timeoutMs: TRANSLATE_TIMEOUT_MS,
              log: say,
            })
            let done = 0
            let ok = 0
            let failed = 0
            const tDig = Date.now()
            for await (const { item: job, res: row, error: err } of mapPool(work, TRANSLATE_CONCURRENCY, async (job) => {
              const posts = dstore.digestBucketPosts(job.bucket.member_key, job.bucket.month)
              if (!posts.length) throw new Error(`${job.bucket.member_key}/${job.bucket.month}: no posts`)
              return gen.digestBucket({ ...job.bucket, posts })
            })) {
              done++
              if (err) {
                failed++
                say(`! digest: ${job.bucket.member_key} ${job.bucket.month}: ${err.message}`)
              } else {
                try {
                  const action = dstore.upsertDigest(row)
                  ok++
                  say(`digest: ${job.bucket.member_key} ${job.bucket.month} ${action} — "${row.title}" (${done}/${work.length})`)
                } catch (e) {
                  failed++
                  say(`! digest: ${job.bucket.member_key} ${job.bucket.month}: ${e.message}`)
                }
              }
            }
            say(`digests: ${ok} written, ${failed} failed — ${((Date.now() - tDig) / 1000).toFixed(1)}s`)
          }
        }
      } catch (e) {
        say(`! digests: ${e.message}`)
      } finally {
        dstore.close()
      }
    }
  }
}
/* member profile cards (Phase 3): follow the digests under the same
   DIGESTS=1/DIGEST_MAX cap. Pending selection computes deterministic stats +
   input hashes; failures leave rows pending for the next build. */
if (DIGESTS && DIGEST_MAX > 0 && TRANSLATE_URL && fs.existsSync(DB_PATH)) {
  const cstore = openDigestStore(DB_PATH, say)
  if (cstore) {
    try {
      const roster = buildRoster({ config, generations: gens })
      const asOf = cstore.latestPostMonth()
      const pending = asOf ? pendingCardsFromStore({ store: cstore, roster, asOf, src: TRANSLATE_SRC }) : []
      if (pending.length) {
        const work = pending.slice(0, DIGEST_MAX)
        say(
          `cards: ${pending.length} pending, generating ${work.length}` +
            (work.length < pending.length ? ` (cap ${DIGEST_MAX})` : ''),
        )
        const ready = await probeTranslator(TRANSLATE_URL, say)
        if (!ready) say('cards: translator unavailable — pending cards wait for the next build')
        else {
          const gen = createCardGenerator({
            endpoint: TRANSLATE_URL,
            src: TRANSLATE_SRC,
            roster,
            songs: SONGS,
            timeoutMs: TRANSLATE_TIMEOUT_MS,
            log: say,
          })
          let done = 0
          let ok = 0
          let failed = 0
          const tCard = Date.now()
          for await (const { item: job, res: row, error: err } of mapPool(work, TRANSLATE_CONCURRENCY, (job) =>
            gen.cardForMember(job),
          )) {
            done++
            if (err) {
              failed++
              say(`! card: ${job.member.member_key}: ${err.message}`)
            } else {
              try {
                const action = cstore.upsertCard(row)
                ok++
                say(
                  `card: ${job.member.member_key} ${action} — ${Object.keys(row.card.sections).length} section(s) (${done}/${work.length})`,
                )
              } catch (e) {
                failed++
                say(`! card: ${job.member.member_key}: ${e.message}`)
              }
            }
          }
          say(`cards: ${ok} written, ${failed} failed — ${((Date.now() - tCard) / 1000).toFixed(1)}s`)
        }
      }
    } catch (e) {
      say(`! cards: ${e.message}`)
    } finally {
      cstore.close()
    }
  }
}

/* notable-month sync (v16): deterministic prune only — remove months whose
   source candidates vanished; existing stale rows stay servable until the
   Editor Pass CLI (generate-notables.mjs) regenerates them. No model calls
   happen on boot. */
if (DIGESTS && fs.existsSync(DB_PATH)) {
  const nstore = openDigestStore(DB_PATH, say)
  if (nstore) {
    try {
      const ns = syncNotableMonths(nstore)
      if (ns.pruned) say(`notables: ${ns.months} month(s), -${ns.pruned} pruned`)
    } catch (e) {
      say(`! notables: ${e.message}`)
    } finally {
      nstore.close()
    }
  }
}

for (const m of members) {
  const c = m.counts
  say(
    `  ${(m.roman ?? m.name).padEnd(17)} ${String(m.message_count).padStart(4)} msgs  ` +
      `img ${String(c.picture).padStart(3)} vid ${String(c.video).padStart(3)} voice ${String(c.voice).padStart(3)}` +
      (m.missing ? `  (${m.missing} not archived)` : ''),
  )
}
