#!/usr/bin/env node
/*
 * server.mjs — the production server for the viewer (docker; docs/deployment.md)
 *
 * What it does, in order:
 *   1. serves the built static bundle (dist/) at /
 *   2. mounts the archive at /media/** via sirv — Range support + percent-encoded
 *      Japanese folder names, ported 1:1 from the serveArchive() plugin in
 *      vite.config.ts (same options, same headers)
 *   3. serves runtime-built files (public/) at /index.json + /thumbs/**
 *      as a fallback chain — dev mode so files created after startup resolve
 *   4. builds the index at startup (build-index.mjs, needs ffmpeg) and rebuilds
 *      it (debounced fs-watch) whenever the media volume changes
 *   5. /api/* — index + version + health for the client and the container
 *      healthcheck
 *   6. optional login gate (VIEWER_PASSWORD): the talk/message side answers
 *      401 to anonymous clients while the blog archive stays public — the
 *      login screen lives in the SPA (viewer/src/lib/auth.svelte.ts), no
 *      basic_auth popup. Unset ⇒ everything is public (local dev).
 *
 * Config (env, with the local-development layout as default):
 *   PORT        :8080
 *   MEDIA_DIR   <repo>/media
 *   DIST_DIR    <viewer>/dist
 *   PUBLIC_DIR  <viewer>/public
 *
 * `npm run dev` / `vite preview` remain the local development path; this file
 * is only the production entry point.
 */
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import sirv from 'sirv'
import {
  blogRoots,
  blogMedia,
  blogMirrorUrl,
  blogThumb,
  blogLead,
  byAt,
  blogPage,
  withLead,
  scanBlogPosts,
  siteNeighbors,
} from './scripts/blog-feed.mjs'
import { slimIndex } from './scripts/slim-index.mjs'
import { createSearchGate, searchKey } from './scripts/search-gate.mjs'

const VIEWER = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(VIEWER, '..')
const MEDIA = path.resolve(process.env.MEDIA_DIR || path.join(ROOT, 'media'))
const DIST = path.resolve(process.env.DIST_DIR || path.join(VIEWER, 'dist'))
const PUB = path.resolve(process.env.PUBLIC_DIR || path.join(VIEWER, 'public'))
const LOGS = path.resolve(process.env.LOGS_DIR || path.join(ROOT, 'logs'))
const DB_PATH = process.env.DB_PATH || path.join(PUB, 'index.sqlite')
const UPLOAD_TOKEN = process.env.UPLOAD_TOKEN || ''

/* optional login gate (VIEWER_PASSWORD)
   The talk/message side of the archive is subscription content; the blog
   archive is fine to be public. When VIEWER_PASSWORD is set, every path
   carrying message data (needsAuth below) answers 401 until the client
   POSTs the password to /api/login; the SPA shows its own login screen
   instead of a basic_auth popup.

   Sessions are stateless: the cookie carries an expiry plus an HMAC
   signature whose key is derived from the password itself. Nothing lives
   in a file or DB, sessions survive container restarts, and changing the
   password invalidates every session at once (the derived key changes).
   Unset ⇒ the gate is off entirely (local dev, vite dev has no server). */
const AUTH_PW = process.env.VIEWER_PASSWORD || ''
const AUTH_COOKIE = 'sakamichi_auth'
const AUTH_TTL_MS = 30 * 864e5 // 30 days
const AUTH_SECRET = AUTH_PW
  ? crypto.createHash('sha256').update('sakamichi-auth-v1:' + AUTH_PW).digest()
  : null
const authSignature = (exp) =>
  crypto.createHmac('sha256', AUTH_SECRET).update('auth:' + exp).digest('hex')

/** fixed-length constant-time string comparison (hash both sides first) */
function safeEqStr(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest()
  const hb = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(ha, hb)
}

/* A4: single URL-path segment → filesystem-name guard: no separators, no
   bare dot/dot-dot. Used anywhere a decoded segment feeds path.join or a
   directory scan (the /api/blog/<key> route and blogThumbFallback). */
const safeSegment = (s) => (s && !/[/\\]|^\.{1,2}$/.test(s) ? s : null)

const parseCookies = (req) => {
  const out = {}
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
  }
  return out
}

function isAuthed(req) {
  if (!AUTH_SECRET) return true // gate disabled — everything is public
  const raw = parseCookies(req)[AUTH_COOKIE]
  if (!raw) return false
  const dot = raw.indexOf('.')
  const exp = Number(raw.slice(0, dot))
  const sig = raw.slice(dot + 1)
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[0-9a-f]{64}$/.test(sig)) return false
  return safeEqStr(sig, authSignature(exp))
}

/** which paths carry talk/message data — the login boundary; the blog
    archive (and its media) is deliberately public. /index.json is the RAW
    on-disk index (unslimmed, full texts) so it must never reach an
    anonymous client; the slimmed /api/index handles that (anon variant
    below). Fail closed on media: everything under /media/ and /thumbs/ is
    gated EXCEPT the blog trees — media/**…/blogs/** (site-scoped + legacy
    flat) and /thumbs/blog/** — so talk thumbnails (/thumbs/<slug>/<id>.jpg,
    which carry no /messages/ segment; build-index uses the bare slug as
    thumbDirName) can't leak. Anything un-decodable stays gated. */
function needsAuth(p, qp) {
  if (p.startsWith('/api/member/')) return true
  if (p === '/api/search') return qp.get('type') !== 'blog' // blog search stays public
  /* the reader's state (blog read/unread + talk seen markers) — personal
     data, so it rides the login boundary even though the blog archive
     itself is public */
  if (p === '/api/blog-read') return true
  if (p === '/index.json') return true
  if (/^\/thumbs\//.test(p)) return !/^\/thumbs\/blog(\/|$)/.test(p)
  if (/^\/media\//.test(p)) {
    try {
      return !/\/blogs\//.test(decodeURIComponent(p))
    } catch {
      return true // un-decodable path — treat as sensitive
    }
  }
  return false
}

/* A5: state-changing POSTs must declare JSON — a cross-site form (the
   text/plain enctype trick that SameSite=Lax doesn't fully cover) can't
   produce that header, and no legitimate client posts without it. */
const wantsJson = (req) => /^application\/json\b/i.test(String(req.headers['content-type'] || ''))

/* A6: behind the reverse proxy every connection arrives from the docker
   bridge gateway — ONE shared socket IP — so throttling on it would let one
   person's typos lock out every user at once. When the connection comes
   from a private (proxy/LAN) address, key on the RIGHTMOST
   X-Forwarded-For hop instead: the proxy appends the real client last, so
   a client-supplied prefix can't spoof it. Direct connections from public
   addresses keep the socket IP (their XFF is ignorable garbage). */
const isPrivateIp = (ip) =>
  ip === '::1' ||
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
  (/^::ffff:/.test(ip) && isPrivateIp(ip.slice(7)))
const clientIp = (req) => {
  const sock = String(req.socket.remoteAddress || '?').replace(/^::ffff:/, '')
  if (!isPrivateIp(sock)) return sock
  const xff = String(req.headers['x-forwarded-for'] || '')
  const last = xff.split(',').map((s) => s.trim()).filter(Boolean).pop()
  return last || sock
}

/* naive per-IP throttle on failed logins: escalating lockout, in-memory
   (resets on restart — the goal is slowing brute force, not forensics).
   A6: the old curve (1.5 s steps capped at 12 s) still allowed ~300
   guesses/hour — this one doubles from 3 s to a 5-minute cap, holding an
   IP to ~12 guesses in the first minute, then minutes per attempt. One
   typo still doesn't lock anyone out (the window opens at the 2nd fail). */
const loginFails = new Map() // ip → { n, until }
const loginBackoffMs = (n) =>
  n < 2 ? 0 : Math.min(1500 * Math.pow(2, n - 1), 300000)
const loginThrottled = (ip) => {
  const rec = loginFails.get(ip)
  return rec && rec.until > Date.now() ? rec.until : 0
}
const loginFailed = (ip) => {
  if (loginFails.size > 500)
    for (const [k, v] of loginFails) if (v.until < Date.now()) loginFails.delete(k)
  const n = (loginFails.get(ip)?.n ?? 0) + 1
  loginFails.set(ip, { n, until: Date.now() + loginBackoffMs(n) })
}

/* kuromoji, lazy: only the reading-snippet fallback needs token positions,
   so the ~0.5 s dictionary load happens on the first search that needs it */
let tokenizerPromise = null
const getTokenizer = () =>
  (tokenizerPromise ??= import(path.join(VIEWER, 'scripts', 'tokenize.mjs'))
    .then((m) => m.buildTokenizer(say))
    .catch(() => null))

/* stage 5: embedding model, lazy — ~5 s model load + a few hundred MB RAM on
   the first search; null ⇒ related stays empty and search stays exact-only */
let embedderPromise = null
const getEmbedder = () =>
  (embedderPromise ??= import(path.join(VIEWER, 'scripts', 'embed.mjs'))
    .then((m) => m.buildEmbedder(say))
    .catch(() => null))

/* routed/hybrid EN index (search-db.md §5.7): latin-script queries route to
   the EN index (vec_posts_en over ja→en translations), CJK queries keep the
   JA index. Hard route, not a score merge — the two models' cosines don't
   share a scale. The EN side is lazy on top of lazy: model loads + tables
   probed on the first latin query, then cached; any failure (no model, no
   table, empty index) falls back to the JA path. Only blog posts are routed —
   messages have no translations, so they always stay on the JA vectors. */
let enStatePromise = null
async function getEnState() {
  enStatePromise ??= import(path.join(VIEWER, 'scripts', 'embed.mjs'))
    .then(async (m) => {
      const embedder = await m.buildEmbedder(say, m.EN_MODEL_ID)
      if (!embedder) return null
      return { embedder, dims: m.EN_DIM }
    })
    .catch(() => null)
  return enStatePromise
}
/* cross-encoder reranker for the EN-routed related section (search-db.md
   E19): reranks the top-K posts by relevance logits over the whole
   translated body. Measured +35 % served MRR over the cosine order at
   ~0.7 s/query (top-20, ms-marco-MiniLM q8). EN_RERANK=0 disables; any
   load/score failure falls back to the cosine order. */
const EN_RERANK = process.env.EN_RERANK !== '0'
const EN_RERANK_K = Number(process.env.EN_RERANK_K) || 20
let rerankerPromise = null
async function getReranker() {
  if (!EN_RERANK) return null
  rerankerPromise ??= import(path.join(VIEWER, 'scripts', 'rerank.mjs'))
    .then((m) => m.buildReranker(say))
    .catch(() => null)
  return rerankerPromise
}
/* Tier 1 search gate (docs/perf-audit.md §4): one search at a time, a short
   queue behind it, 10 minutes of answers cached, and identical queries
   coalesced. Without it, four simultaneous searches stalled every other route
   for ~10 s — search is 0.5 s (CJK) to 1.5 s (EN) of blocked event loop, and
   nothing bounded how many could be in flight. `concurrency` stays 1 until
   search leaves the request thread: today a second slot only interleaves two
   blocking computations, it does not add throughput. */
const SEARCH_CONCURRENCY = Math.max(1, Number(process.env.SEARCH_CONCURRENCY) || 1)
const SEARCH_QUEUE = Math.max(0, Number(process.env.SEARCH_QUEUE ?? 4))
const SEARCH_CACHE_MS = Math.max(0, Number(process.env.SEARCH_CACHE_MS ?? 600000))
const SEARCH_CACHE_MAX = Math.max(0, Number(process.env.SEARCH_CACHE_MAX ?? 200))
const searchGate = createSearchGate({
  concurrency: SEARCH_CONCURRENCY,
  queueMax: SEARCH_QUEUE,
  ttlMs: SEARCH_CACHE_MS,
  maxEntries: SEARCH_CACHE_MAX,
})
/* CJK = kana, CJK ideographs, fullwidth forms — the JA index's script */
const CJK_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
/* other non-latin scripts (E21): hangul, Cyrillic, Greek, Arabic, Hebrew,
   Indic, Thai/Lao, Tibetan/Myanmar, Georgian, Khmer. bge-small-en scores
   these queries at 0.000 — noise — while granite (multilingual) retrieves
   them cross-lingually on the JA index for free, so they route there. */
const NON_EN_SCRIPT_RE = /[\u0370-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u0dff\u0e00-\u0eff\u0f00-\u109f\u10a0-\u10ff\u1100-\u11ff\u1780-\u17ff\u3130-\u318f\uac00-\ud7af]/

/* semantic cutoffs: absolute cosines are model-specific (median body-chunk cos
   ≈0.83 e5-small / 0.59 granite / 0.39 bge-m3), so the default tracks the
   configured model — here granite-embedding-278m (the scripts/eval-semantic
   harness). The floor alone can't separate, so hits must also be within GAP of
   the best hit. Both tunable per env. */
const SEMANTIC_MIN_COS = Number(process.env.SEMANTIC_MIN_COS) || 0.45
const SEMANTIC_GAP = Number(process.env.SEMANTIC_GAP) || 0.06
/* EN cutoffs, measured on the live EN index over the 213 EN-routed v3 eval
   queries (search-db.md E18): the top-150 KNN pool floor never falls below
   0.610 and the worst labeled-target cosine is 0.620, so bge-small's score
   band is compressed — no floor inside 0.61–0.62 can separate targets from
   junk, and MRR is flat across the whole cutoff grid. 0.60 is therefore
   inert on the Gemma-only index (current behavior unchanged) but becomes a
   real junk floor the moment scores drift down — e.g. once the FuguMT filler
   (§7.1) starts mixing lower-quality translations into the index. Checked at
   34 filler posts (E20): fugumt chunks sit inside the gemma band, no drift —
   re-run the live-eval check as filler volume grows. GAP 0.06 matches the JA side: pre-cap lists
   average ~19 candidates (cap still binds), junk −15 % for −0.15 hits/query
   vs the old 0.1 placeholder. */
const EN_MIN_COS = Number(process.env.EN_MIN_COS) || 0.6
const EN_GAP = Number(process.env.EN_GAP) || 0.06
/* unscoped (mixed-corpus) related budgets per group; a scoped search gives the
   active group the full 20 */
const BLOG_CAP = 12
const MSG_CAP = 8
/* stage 6: set SEMANTIC_LOG=1 to log per-query score distributions (tuning aid) */
const SEMANTIC_LOG = process.env.SEMANTIC_LOG === '1'
/* v10 site scoping: warn once if a pre-migration DB is still being read
   (see the /api/search probe) instead of logging per request */
let siteScopeWarned = false

/* long-lived read-only handle for the DB-backed /api/blog feed (O(1) reads;
   any failure falls back to the file scan per request) */
const BUSY_MS = 5000
/* SQLite's default busy timeout is 0: a reader that collides with a writer
   (a build's per-member transaction, or an operator's VACUUM) gets
   SQLITE_BUSY immediately instead of waiting, which surfaces as an
   "available: false" search or a file-scan blog response for one request.
   Waiting is what we want there. The writer gets a longer grace so a manual
   maintenance window doesn't fail a build mid-sync. */
const OPEN_READONLY = { readOnly: true, timeout: BUSY_MS }

let feedDb = null
const getFeedDb = () => {
  if (feedDb !== null) return feedDb
  /* B3: the server listens before buildIndex() produces the DB, so on a
     fresh volume an early /api/blog hit used to cache feedDb = false here
     and every request took the file-scan path for the container's whole
     lifetime. An ABSENT file is not a failure — return null uncached and
     let the next request retry the open once the build lands. Only a
     genuinely failed open (corrupt file, permissions) memoizes false —
     hammering a broken DB per request would just thrash. */
  if (!fs.existsSync(DB_PATH)) return null
  try {
    feedDb = new DatabaseSync(DB_PATH, OPEN_READONLY)
  } catch (e) {
    say(`! feed DB unavailable (${e.message}) — /api/blog reads files`)
    feedDb = false
  }
  return feedDb || null
}
const PORT = Number(process.env.PORT || 8080)
const INDEX = path.join(PUB, 'index.json')
/* stage 4: the slim /api/index payload (scripts/slim-index.mjs) — message
   texts for all but the most recent few are dropped (talk-list previews only
   need the last one; deep history comes from /api/member/<slug>). Keeps the
   download flat as the archive grows; the disk index stays full. Cached on
   the index's mtime. */
const slimCache = { mtime: 0, full: /** @type {string | null} */ (null), anon: /** @type {string | null} */ (null) }

// session-cookie upload (docs/deployment.md §3.7): site key → cookie file
// (same names harvest-session.py writes, so grab-media.py needs no changes)
const COOKIE_FILES = {
  nogizaka46: 'nogizaka-session-cookie.txt',
  sakurazaka46: 'sakura-session-cookie.txt',
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const audit = (msg) => console.log(`[audit] ${new Date().toISOString()} ${msg}`)

/** constant-time bearer check; disabled entirely when UPLOAD_TOKEN is unset */
function authorized(req) {
  if (!UPLOAD_TOKEN) return false
  const got = Buffer.from(req.headers.authorization || '')
  const want = Buffer.from('Bearer ' + UPLOAD_TOKEN)
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

/* reader-state sync (/api/blog-read, phase 2)
   The client tracks reading progress in localStorage — blog read/unread
   sets (lib/blogRead.svelte.ts) and the talk side's per-member seen
   markers (store.svelte.ts) — and logged-in devices sync both through
   here so progress follows the reader across phone/desktop. Anonymous
   visitors never reach these routes (needsAuth above, when
   VIEWER_PASSWORD is set) and stay browser-local.

   Store: a small JSON sidecar NEXT TO the search DB. The DB itself is
   derived and rebuildable — user state must survive its rebuilds — while
   the db volume persists across image rebuilds, so a sibling file is the
   right home. Shape mirrors the client's model, expanded (no range
   compression server-side): members[key] = {all?, u?: [ids], r?: [ids],
   p?: {id: pct}} plus seen[slug] = last-read ISO stamp for talk members.
   The client POSTs ops (marks/unmarks/mark-all/progress/seen) and the
   server FOLDS them into this state — fold, not replace, so two devices
   merging out of order can't lose each other's reads (read is forever;
   seen only advances; unmark is an explicit op that works against both
   blog shapes). */
const READ_STATE_PATH = path.join(path.dirname(DB_PATH), 'blog-read-state.json')
let readState = null
/* A3: keys that resolve to inherited slots (`members['__proto__']` IS
   Object.prototype) would turn fold writes into process-wide prototype
   pollution — never fold ops for them. Length cap: real keys are slugs /
   directory keys / uuids, all well under this; the body cap is 512 KB. */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const safeKey = (k) =>
  typeof k === 'string' && k && k.length <= 120 && !DANGEROUS_KEYS.has(k) ? k : null
/* stamps are UTC ISO 8601 (lexicographic == chronological for the fold's
   max) — anything else could pin a marker above every real stamp forever */
const ISO_STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/
const getReadState = () => {
  if (readState) return readState
  try {
    const j = JSON.parse(fs.readFileSync(READ_STATE_PATH, 'utf8'))
    if (j?.v === 1 && j.members && typeof j.members === 'object') {
      /* self-heal anything a pre-fix server stored: polluted keys are
         deleted (JSON.parse gives them as own properties), junk stamps
         could never be exceeded so they only freeze markers */
      for (const bucket of ['members', 'seen']) {
        const b = j[bucket]
        if (!b || typeof b !== 'object') continue
        for (const k of DANGEROUS_KEYS) delete b[k]
        if (bucket === 'seen')
          for (const [k, at] of Object.entries(b)) if (!ISO_STAMP_RE.test(at)) delete b[k]
      }
      readState = j
    } else readState = { v: 1, members: {} }
  } catch {
    readState = { v: 1, members: {} } // first boot, or a corrupt file — start clean
  }
  return readState
}
const saveReadState = () => {
  try {
    const tmp = READ_STATE_PATH + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(getReadState()))
    fs.renameSync(tmp, READ_STATE_PATH) // atomic — no torn files on crash
  } catch (e) {
    say(`! read-state save failed: ${e.message}`)
  }
}
/* member state bucket, created on demand; junk entries self-heal here.
   Dangerous keys get a throwaway bucket — writes to it discard, so a
   hostile op can't reach Object.prototype (defense in depth behind the
   safeKey guards in foldReadOps). */
const readMember = (k) => {
  const members = getReadState().members
  if (!safeKey(k)) return {}
  if (!members[k] || typeof members[k] !== 'object') members[k] = {}
  return members[k]
}
const readId = (x) => (Number.isFinite(x) ? Math.trunc(x) : null)

/** apply one client ops batch; returns how many ops applied */
function foldReadOps(body) {
  let n = 0
  const pairs = (v) => (Array.isArray(v) ? v : [])
  /* `u` doubles as the TOMBSTONE set for plain members: an unmark must
     outlive the device that made it, so the server remembers it as an
     explicit unread entry and clients subtract it on merge — a pure union
     could never propagate a removal (this exact bug: device B merged the
     read, device A unmarked, B refreshed and still showed read). Re-reading
     clears the tombstone. */
  for (const [k, id] of pairs(body?.read)) {
    if (!safeKey(k)) continue
    const nid = readId(id)
    if (nid == null) continue
    const m = readMember(k)
    if (m.all) {
      if (m.u?.length) {
        m.u = m.u.filter((x) => x !== nid)
        if (!m.u.length) delete m.u
      }
    } else {
      m.r = [...new Set([...(m.r || []), nid])]
      if (m.u?.length) {
        m.u = m.u.filter((x) => x !== nid) // re-read clears the tombstone
        if (!m.u.length) delete m.u
      }
    }
    if (m.p) {
      delete m.p[nid]
      if (!Object.keys(m.p).length) delete m.p // don't leave empty p:{} shells
    }
    n++
  }
  for (const [k, id] of pairs(body?.unread)) {
    if (!safeKey(k)) continue
    const nid = readId(id)
    if (nid == null) continue
    const m = readMember(k)
    if (m.all) {
      m.u = [...new Set([...(m.u || []), nid])]
    } else {
      if (m.r) {
        m.r = m.r.filter((x) => x !== nid)
        if (!m.r.length) delete m.r
      }
      m.u = [...new Set([...(m.u || []), nid])] // tombstone for other devices
    }
    if (m.p) {
      delete m.p[nid]
      if (!Object.keys(m.p).length) delete m.p // don't leave empty p:{} shells
    }
    n++
  }
  for (const k of pairs(body?.all)) {
    if (!safeKey(k)) continue
    const m = readMember(k)
    m.all = 1
    delete m.r
    delete m.u
    delete m.p
    n++
  }
  /* an undo sends the exact member shape captured before the bulk action.
     Unlike the fold ops above this is deliberately a REPLACE for that member:
     the user explicitly asked to go back, and the client's snapshot already
     contains their prior wildcard/read/exception/progress state. */
  for (const st of pairs(body?.restore)) {
    if (!st || typeof st !== 'object' || !safeKey(st.k)) continue
    const members = getReadState().members
    const m = {}
    if (st.all) {
      m.all = 1
      const u = [...new Set(pairs(st.u).map(readId).filter((x) => x != null))]
      if (u.length) m.u = u
    } else {
      const r = [...new Set(pairs(st.r).map(readId).filter((x) => x != null))]
      const u = [...new Set(pairs(st.u).map(readId).filter((x) => x != null))]
      const p2 = {}
      if (st.p && typeof st.p === 'object')
        for (const [id, pct] of Object.entries(st.p)) {
          const nid = readId(Number(id))
          const p = Number(pct)
          if (nid != null && Number.isFinite(p) && p >= 1 && p < 95) p2[nid] = p
        }
      if (r.length) m.r = r
      if (u.length) m.u = u
      if (Object.keys(p2).length) m.p = p2
    }
    if (Object.keys(m).length) members[st.k] = m
    else delete members[st.k]
    n++
  }

  const prog = body?.progress
  if (prog && typeof prog === 'object') {
    for (const [k, posts] of Object.entries(prog)) {
      if (!safeKey(k) || !posts || typeof posts !== 'object') continue
      const m = readMember(k)
      for (const [id, pct] of Object.entries(posts)) {
        const nid = readId(Number(id))
        const p = Number(pct)
        if (nid == null || !Number.isFinite(p) || p < 1) continue
        if (p >= 95) {
          /* deep-enough progress IS a read — same rule as the client */
          if (m.all) {
            if (m.u?.length) {
              m.u = m.u.filter((x) => x !== nid)
              if (!m.u.length) delete m.u
            }
          } else {
            m.r = [...new Set([...(m.r || []), nid])]
            if (m.u?.length) {
              m.u = m.u.filter((x) => x !== nid) // re-read clears the tombstone
              if (!m.u.length) delete m.u
            }
          }
          if (m.p) {
            delete m.p[nid]
            if (!Object.keys(m.p).length) delete m.p
          }
        } else {
          m.p = m.p || {}
          m.p[nid] = Math.max(m.p[nid] || 0, Math.min(p, 94.5)) // deepest wins
        }
        n++
      }
    }
  }
  /* talk side: seen[slug] = last-read ISO stamp, folded with max — stamps
     are UTC ISO 8601, so lexicographic order IS chronological, and a
     marker only ever moves forward across devices (the client's markSeen
     has the same only-advances rule) */
  const seen = body?.seen
  if (seen && typeof seen === 'object') {
    const st = getReadState()
    if (!st.seen || typeof st.seen !== 'object') st.seen = {}
    for (const [slug, at] of Object.entries(seen)) {
      if (!safeKey(slug) || typeof at !== 'string' || !ISO_STAMP_RE.test(at)) continue
      const cur = Object.hasOwn(st.seen, slug) ? st.seen[slug] : undefined
      if (typeof cur !== 'string' || cur < at) {
        st.seen[slug] = at
        n++
      }
    }
  }
  return n
}

/** read the request body with a hard size cap (a session uuid is 36 bytes);
    over-cap data is drained silently so the 413 response still gets sent */
function readBody(req, cap = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0
    let done = false
    const chunks = []
    const settle = (fn, val) => {
      if (!done) {
        done = true
        fn(val)
      }
    }
    req.on('data', (c) => {
      size += c.length
      if (size > cap) {
        settle(reject, Object.assign(new Error('payload too large'), { status: 413 }))
        return // drain
      }
      chunks.push(c)
    })
    req.on('end', () => settle(resolve, Buffer.concat(chunks).toString('utf8')))
    req.on('error', (e) => settle(reject, e))
  })
}

function sessionStatus() {
  const sites = {}
  for (const [site, cookieFile] of Object.entries(COOKIE_FILES)) {
    let status = null
    try {
      status = JSON.parse(fs.readFileSync(path.join(LOGS, `${site}-session-status.json`), 'utf8'))
    } catch { /* no record yet */ }
    let cookieAgeDays = null
    try {
      // mtime updates on every rotation — i.e. on every successful renewal
      cookieAgeDays = +((Date.now() - fs.statSync(path.join(LOGS, cookieFile)).mtimeMs) / 864e5).toFixed(3)
    } catch { /* no cookie file yet */ }
    sites[site] = {
      ok: status?.ok ?? null,
      checked_at: status?.checked_at ?? null,
      last_error: status?.last_error ?? null,
      cookie_age_days: cookieAgeDays,
    }
  }
  return sites
}

const say = (...a) => console.log(`[server]`, ...a)

// reindex
let rebuilding = false
let dirtyDuringRebuild = false
let lastError = null

function buildIndex() {
  return new Promise((resolve) => {
    if (rebuilding) {
      dirtyDuringRebuild = true
      return resolve()
    }
    rebuilding = true
    say('building index…')
    const child = spawn(
      process.execPath,
      [path.join(VIEWER, 'scripts', 'build-index.mjs')],
      { stdio: 'inherit', env: { ...process.env } },
    )
    child.on('exit', (code) => {
      rebuilding = false
      lastError = code === 0 ? null : `build-index exited ${code}`
      if (code !== 0) say(`! index build failed (${code})`)
      resolve()
      if (dirtyDuringRebuild) {
        dirtyDuringRebuild = false
        buildIndex()
      }
    })
  })
}

/**
 * Debounced watch on the media volume's METADATA — same shape as the
 * watchArchive() plugin in vite.config.ts (one big sync lands hundreds of
 * files; re-arm if edits arrive while a rebuild is running). Unlike the dev
 * plugin there is no websocket to ping: clients poll /api/version and reload
 * on change.
 *
 * Why not fs.watch(MEDIA, { recursive: true }): the index only changes when
 * the archive's metadata JSONs change (_messages.json/_member.json/…,
 * _blogs.json, _profile.json) — image/video bytes alone never alter it, and
 * both writers land media BEFORE the JSONs that reference them, so the JSON
 * write is the commit point. Media trees hold tens of thousands of files on
 * a FUSE mount where node's recursive fallback burns an inotify watch PER
 * FILE — which exhausted the kernel pool (ENOSPC, shared per-user with
 * every root container on the host) and killed the server. So: watch
 * directories non-recursively, skipping the media-only dirs (files/,
 * picture/, single/, video/), add watchers as new dirs appear, and re-arm
 * any watcher that dies. ~1–2 hundred watches instead of ~60k.
 */
const MEDIA_ONLY_DIRS = new Set(['files', 'picture', 'single', 'video'])

function watchMedia() {
  let timer = null
  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      buildIndex()
    }, 1500)
  }
  const watchers = new Map() // dir -> FSWatcher
  /* returns true when a NEW watcher was added — the caller rebuilds then,
     because content may already sit inside a dir that appeared (and got
     watched) after its files were written */
  const watchDir = (dir) => {
    if (watchers.has(dir)) return false
    if (MEDIA_ONLY_DIRS.has(path.basename(dir))) return false
    let w
    try {
      w = fs.watch(dir, (eventType, filename) => {
        /* a new member/blog dir under a watched parent needs its own watch */
        if (filename) {
          const sub = path.join(dir, filename)
          try {
            if (fs.statSync(sub).isDirectory() && watchDir(sub)) schedule()
          } catch {}
        }
        schedule()
      })
    } catch (e) {
      say(`! cannot watch ${dir} (${e.message})`)
      return
    }
    /* a single dead watcher must not take the server down (see ENOSPC note) */
    w.on('error', (e) => {
      say(`! watch on ${path.relative(MEDIA, dir) || '.'} failed (${e.message})`)
      try {
        w.close()
      } catch {}
      watchers.delete(dir)
    })
    watchers.set(dir, w)
    let subs
    try {
      subs = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return true
    }
    for (const ent of subs) {
      if (ent.isDirectory()) watchDir(path.join(dir, ent.name))
    }
    return true
  }
  watchDir(MEDIA)
  /* re-arm sweep: revives watchers killed by transient errors and picks up
     dirs created while a watcher was down — cheap (a few hundred stats).
     Any newly-covered dir schedules a rebuild: files may have landed inside
     it before the watcher existed. */
  const sweep = setInterval(() => {
    try {
      let added = false
      const walk = (dir) => {
        if (watchDir(dir)) added = true
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (ent.isDirectory()) walk(path.join(dir, ent.name))
        }
      }
      walk(MEDIA)
      if (added) schedule()
    } catch {}
  }, 60000)
  say(`watching ${MEDIA} metadata (${watchers.size} dirs) for changes`)
  return { watchers, sweep }
}

// static
const mediaFiles = sirv(MEDIA, {
  dev: true, // check the filesystem per request: the syncer adds files while we run
  single: false,
  extensions: [],
  setHeaders(res, file) {
    // .jfif is JPEG; some CDNs serve it without a usable type
    if (/\.jfif$/i.test(file)) res.setHeader('Content-Type', 'image/jpeg')
    /* A5: no wildcard CORS — the SPA and the API are same-origin in
       production (vite dev has its own proxy), so the header only ever
       served cross-origin reads of the archive from any web page the
       visitor had open. <img> tags never needed it in the first place.
       Message media also stays out of shared caches once the login gate
       is on (A1). */
    res.setHeader('Cache-Control', !AUTH_SECRET || /\/blogs\//.test(file) ? 'public, max-age=86400' : 'private, max-age=86400')
  },
})

const distFiles = sirv(DIST, {
  dev: false,
  single: false, // hash routing — nothing but / needs the shell
  setHeaders(res, file) {
    /* the shell must revalidate on every load: each deploy changes the
       hashed asset names it references, and a stale shell (browser or
       Cloudflare edge — which cached it for 4h when the origin sent no
       cache header) ends up 404ing its own assets. Hashed assets are the
       opposite: content-addressed, safe to cache forever. */
    /* sirv passes the URL pathname — the shell arrives as '/' or '/index.html' */
    if (file === '/' || /\/index\.html$/.test(file)) {
      res.setHeader('Cache-Control', 'no-cache')
    } else if (/\/assets\//.test(file)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    }
  },
})

const pubFiles = sirv(PUB, {
  dev: true, // thumbs/ and index.json are created after startup
  single: false,
  extensions: [],
  setHeaders(res, file) {
    if (/\.jfif$/i.test(file)) res.setHeader('Content-Type', 'image/jpeg')
    /* thumbs are the whole point of the crop pipeline — a week here keeps
       tab/list switches from re-fetching them. They're write-once per source
       name (build-index skips existing outputs), so long caching adds no
       staleness the build itself doesn't already have. index.json (and
       everything else under public/) keeps sirv's no-store.
       /thumbs/blog/** is public (needsAuth); talk thumbs (/thumbs/<slug>/…)
       ride the login boundary, so with the gate on they stay out of shared
       caches. No wildcard CORS either way (A5 — same-origin SPA). */
    if (/^\/thumbs\/blog\//.test(file) || !AUTH_SECRET) {
      if (/^\/thumbs\//.test(file)) res.setHeader('Cache-Control', 'public, max-age=604800')
    } else if (/^\/thumbs\//.test(file)) {
      res.setHeader('Cache-Control', 'private, max-age=604800')
    }
  },
})

/* C1: one mtime-gated cache for the disk index — the raw buffer, the parsed
   object and a slug map. /api/version (a 30 s/tab poll), /api/member,
   /api/index's slim pass and /api/search's message lookups all used to
   readFileSync + JSON.parse the full index synchronously on the event loop
   per request. Swapped wholesale on every mtime change, so a live rebuild
   swaps it atomically (build-index writes tmp+rename). Unavailable (missing
   or unreadable) means null for every caller — a truncated index.json can't
   happen (atomic rename), so the callers don't distinguish the two. */
const indexCache = { mtime: 0, raw: null, parsed: null, bySlug: null }
const getIndex = () => {
  let st = null
  try {
    st = fs.statSync(INDEX)
  } catch {
    return null
  }
  if (indexCache.mtime === st.mtimeMs && indexCache.parsed) return indexCache
  try {
    const raw = fs.readFileSync(INDEX)
    const parsed = JSON.parse(raw)
    indexCache.mtime = st.mtimeMs
    indexCache.raw = raw
    indexCache.parsed = parsed
    indexCache.bySlug = new Map(parsed.members.map((m) => [m.slug, m]))
    return indexCache
  } catch (e) {
    say(`! index.json unreadable (${e.message})`)
    return null
  }
}

/* Per-member blog list rows, mtime-gated like indexCache above. Each
   _blogs.json is re-read on every request otherwise, and deriving the list
   row (strip the HTML to a 140-char lead) is the expensive half: ~27 ms for
   a 1,568-post member against ~28 ms to parse the file. Rows drop `content` —
   the post-detail route still reads the file, since it must serve the
   archived HTML itself. Bounded by design: one entry per member dir (148 in
   2026-12, ~11 MB total), and a sync lands atomically (grab-blog writes
   tmp+rename), so mtime+size identifies a version. */
const blogListCache = new Map()
const blogListRows = (file, dir, site) => {
  let st = null
  try {
    st = fs.statSync(file)
  } catch {
    return null
  }
  const hit = blogListCache.get(file)
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit
  let state = null
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  /* thumb = the square /thumbs/blog/ crop for the list row; `thumbnail` stays
     the bare files/ name (the client derives the full-size URL from it for
     the lightbox). dir, not key — thumbs/ is laid out by physical folder
     name, which the fold matching may not return verbatim. */
  const rows = (state.entries ?? []).map(({ content, ...e }) => ({
    ...e,
    lead: blogLead(content),
    thumb: e.thumbnail ? blogThumb(dir, e.thumbnail) : null,
  }))
  const out = { mtime: st.mtimeMs, size: st.size, rows, member: state.member, site: state.site ?? site }
  blogListCache.set(file, out)
  return out
}

/* The archived HTML for one post, out of the search DB when that copy is
   current. Null means "no usable DB copy" — no DB at all, a pre-v12 row
   (content_html still NULL), or a member file modified after the build
   (posts.src_mtime is the mtime the indexer saw) — and the caller falls back
   to parsing the file, so the files stay the authority. Both sides are in
   MILLISECONDS (build-index stores Math.floor(mtimeMs)) and floored on the
   caller's side too: equality is the normal case, and a same-millisecond edit
   is picked up by the build the fs watcher triggers. The mtime comes from the
   list-row cache's own stat — a second statSync per request is free on a
   local disk but ~4 ms on a network share. */
const postHtml = (memberKey, id, mtimeMs) => {
  const db = getFeedDb()
  if (!db) return null
  let row = null
  try {
    row = db
      .prepare('SELECT content_html, src_mtime FROM posts WHERE member_key = ? AND post_id = ? LIMIT 1')
      .get(memberKey, String(id))
  } catch {
    return null // corrupt DB — the file path still answers
  }
  if (!row || row.content_html == null) return null
  if (Math.floor(mtimeMs ?? 0) > (row.src_mtime ?? 0)) return null
  return row.content_html
}

/* A2: search snippets are transported as structured {s, hit} parts, not
   pre-built HTML — the client renders the <mark> itself, so indexed text
   (blog bodies carry entity-decoded <...>, titles/messages are verbatim)
   can never inject markup. windowParts builds a ±context window around the
   first (case-insensitive) needle occurrence; markParts parses SQLite
   snippet() output (<mark> tags) — a literal '<mark>' in the source text
   reads as a marker, which costs at most a spurious highlight. */
const windowParts = (window, needle, lead, tail) => {
  const parts = []
  const li = window.toLowerCase().indexOf(needle.toLowerCase())
  if (li < 0) return [{ s: window }]
  if (li > 0) parts.push({ s: window.slice(0, li) })
  parts.push({ s: window.slice(li, li + needle.length), hit: true })
  if (li + needle.length < window.length) parts.push({ s: window.slice(li + needle.length) })
  if (lead) parts.unshift({ s: '…' })
  if (tail) parts.push({ s: '…' })
  return parts
}

const markParts = (marked) => {
  const parts = []
  let hit = false
  for (const seg of marked.split(/(<\/\/mark>)/)) {
    if (seg === '<mark>') hit = true
    else if (seg === '</mark>') hit = false
    else if (seg) parts.push(hit ? { s: seg, hit: true } : { s: seg })
  }
  return parts
}

function sendJson(res, status, body, cache = 'no-store') {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': cache,
  })
  res.end(JSON.stringify(body))
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(html)
}

/* /api/search — the whole computation behind the gate in the route below:
   FTS over posts_fts/messages_fts, then the semantic section (KNN over
   sqlite-vec, cosine cutoffs, cross-encoder rerank for EN-routed queries).

   Returns the payload instead of writing the response: that is what lets the
   gate cache it, coalesce identical queries, and run it behind a semaphore
   (docs/perf-audit.md §4). Each search costs 0.5 s (CJK) to 1.5 s (EN) of
   BLOCKED event loop, so letting them pile up stopped the whole site.

   Called with the request-decoded scope; `t0` is the request start, so
   took_ms reports what the user waited for (queue wait included). */
async function searchCore({ raw, limit, scope, memberKey, site, t0 }) {
  // stage 3: match readings, not just surface text. Normalize the query the
  // same way the indexer normalized the readings: katakana → hiragana (incl.
  // half-width kana), latin lowercased. Surface columns match the raw query,
  // reading columns match the normalized one — one MATCH covers both.
  const kataToHira = (s) => s
    .replace(/[ｦ-ﾟ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)) // half-width kana
    .replace(/[\u30A1-\u30F6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)) // katakana
    .toLowerCase()
  const normalized = kataToHira(raw)
  const tokens = normalized ? await getTokenizer().then((t) => t ?? null).catch(() => null) : null
  const empty = { available: false, exact: [], related: [], took_ms: 0 }
  if (!raw) return { ...empty, available: true }
  let db = null
  try {
    if (fs.existsSync(DB_PATH)) {
      db = new DatabaseSync(DB_PATH, { ...OPEN_READONLY, allowExtension: true })
      try {
        const vec = await import('sqlite-vec')
        vec.load(db)
      } catch (e) {
        say(`! sqlite-vec unavailable on the server (${e.message}) — related stays empty`)
      }
    }
  } catch (e) {
    say(`! search DB unreadable (${e.message}) — client falls back`)
  }
  if (!db) return empty

  /* v10 deploy window: the server listens before buildIndex migrates the
     DB, so a search can race the schema. Without messages.site the message
     corpus can't be scoped — degrade to unscoped (logged once) rather than
     500 on the missing column. Posts have carried .site since v1, but drop
     the whole scope so the two corpora stay consistent. The probe is one
     cheap PRAGMA on the handle this request already opened. */
  if (site) {
    let hasSite = false
    try {
      hasSite = db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'site')
    } catch {
      hasSite = false
    }
    if (!hasSite) {
      if (!siteScopeWarned) {
        siteScopeWarned = true
        say('! search: messages.site missing (pre-v10 DB) — site scoping disabled until the index rebuilds')
      }
      site = null
    }
  }

  /* B1: the handle must not outlive the request — before this fix every
     search leaked its connection (and its sqlite side files), so a busy
     server burned fds at ~2/search until EMFILE. Per-request reopen is
     also deliberate: the DB is synced in place by the media watcher, and
     openSearchDb recreates it after a manual delete — a long-lived handle
     (like getFeedDb) would go stale in that edge case, so none. */
  try {
    const results = []
    const cps = [...raw]
    /* When the best match lives in the reading column (kana query vs kanji
       text), snippet(-1) happily shows the kana reading dump — replace it
       with a plain window over the real text so cards never show readings. */
    /* A2: snippets leave the server as structured {s, hit} parts, never
       pre-built HTML — the client renders <mark> itself (SearchScreen), so
       no text segment can inject markup. Matters because blog bodies carry
       entity-decoded <...> after stripHtml, and titles/messages are stored
       verbatim. The FTS snippet() column (which emits <mark> tags) is used
       only as a probe for the matched word. */
    const realParts = (snip, baseText) => {
      const m = /<mark>([\s\S]*?)<\/mark>/.exec(snip)
      /* reading-column match (or no mark at all): find the kanji surface
         word whose kuromoji reading contains the query and mark IT
         (ひかり → 光) */
      if (!m || !baseText.toLowerCase().includes(m[1].toLowerCase())) {
        if (tokens) {
          for (const tok of tokens.tokens(baseText)) {
            const reading = tok.reading ? kataToHira(tok.reading) : ''
            if (reading.includes(normalized) && tok.surface_form && baseText.includes(tok.surface_form)) {
              const surface = tok.surface_form
              const i = baseText.indexOf(surface)
              const start = Math.max(0, i - 30)
              const end = i + Math.max(surface.length, 60)
              return windowParts(baseText.slice(start, end), surface, start > 0, end < baseText.length)
            }
          }
        }
        if (!m) return markParts(snip)
      }
      const hit = m[1]
      const needle = [raw, normalized].find((n) => baseText.toLowerCase().includes(n.toLowerCase())) ?? null
      if (!needle) {
        const w = baseText.slice(0, 100)
        return [{ s: w + (baseText.length > 100 ? '…' : '') }]
      }
      const i = baseText.toLowerCase().indexOf(needle.toLowerCase())
      const start = Math.max(0, i - 30)
      const end = i + Math.max(needle.length, 60)
      return windowParts(baseText.slice(start, end), needle, start > 0, end < baseText.length)
    }
    if (cps.length >= 3) {
      // trigram phrase == exact substring; quotes doubled for FTS safety.
      // Column weights (title, body, reading / text, reading): surface hits
      // rank well above reading-only hits.
      if (scope !== 'message') {
        const postWhere = (memberKey ? ' AND p.member_key = ?' : '') + (site ? ' AND p.site = ?' : '')
        const posts = db
        .prepare(
          `SELECT p.member_key AS "key", p.site, p.post_id AS id, p.title, p.member_name AS member,
                  p.at, p.body, bm25(posts_fts, 10.0, 10.0, 1.0) AS score,
                  snippet(posts_fts, -1, '<mark>', '</mark>', '…', 16) AS fts_snip
           FROM posts_fts JOIN posts p ON p.rowid = posts_fts.rowid
           WHERE posts_fts MATCH ?${postWhere} ORDER BY score LIMIT ?`,
        )
        .all(
          `"${raw.replaceAll('"', '""')}" OR "${normalized.replaceAll('"', '""')}"`,
          ...(memberKey ? [memberKey] : []),
          ...(site ? [site] : []),
          limit,
        )
        for (const { fts_snip, ...row } of posts) {
          results.push({ type: 'blog', ...row, parts: realParts(fts_snip, `${row.title ?? ''} ${row.body ?? ''}`) })
        }
      }
      if (scope !== 'blog') {
        // ?member=<slug> narrows the message corpus to one member's thread;
        // ?site= (v10) narrows it to one archive site
        const msgWhere = (memberKey ? ' AND m.slug = ?' : '') + (site ? ' AND m.site = ?' : '')
        const msgs = db
        .prepare(
          /* C1: select the text here — the old code read the member's full
             messages array out of index.json per query just to find it */
          `SELECT m.slug, m.site, m.msg_id AS id, m.at, m.type, m.text, bm25(messages_fts, 10.0, 1.0) AS score,
                  snippet(messages_fts, 0, '<mark>', '</mark>', '…', 16) AS snippet
           FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE messages_fts MATCH ?${msgWhere} ORDER BY score LIMIT ?`,
        )
        .all(
          `"${raw.replaceAll('"', '""')}" OR "${normalized.replaceAll('"', '""')}"`,
          ...(memberKey ? [memberKey] : []),
          ...(site ? [site] : []),
          limit,
        )
        // slug → display name/site comes from the cached index (search DB stays name-free)
        const members = getIndex()?.bySlug ?? new Map()
        for (const r of msgs) {
          const mem = members.get(r.slug)
          const text = r.text ?? ''
          results.push({
            type: 'message',
            slug: r.slug,
            id: r.id,
            at: r.at,
            mtype: r.type,
            member: mem ? (mem.roman ?? mem.name) : r.slug.replace(/_/g, ' '),
            site: r.site ?? mem?.site ?? null,
            avatar: mem?.avatar ?? null,
            score: r.score,
            parts: realParts(r.snippet, text),
          })
        }
      }
    } else {
      // <3 code points: below the trigram minimum — instr() scan instead
      // (over surface AND reading columns)
      if (scope !== 'message') {
        const postWhere = (memberKey ? ' AND member_key = ?' : '') + (site ? ' AND site = ?' : '')
        const posts = db
          .prepare(
            `SELECT member_key AS "key", site, post_id AS id, title, member_name AS member, at, body, reading
             FROM posts WHERE (instr(title, ?) > 0 OR instr(body, ?) > 0 OR instr(reading, ?) > 0)${postWhere} LIMIT ?`,
          )
          .all(raw, raw, normalized, ...(memberKey ? [memberKey] : []), ...(site ? [site] : []), limit)
        for (const r of posts) {
          const hay = r.title.includes(raw) ? r.title : r.body
          const i = hay.indexOf(raw)
          const start = Math.max(0, i - 30)
          const end = i + raw.length + 60
          results.push({
            type: 'blog',
            ...r,
            score: 0,
            parts: i < 0
              ? [{ s: (r.reading ?? '').slice(0, 60) }]
              : windowParts(hay.slice(start, end), raw, start > 0, end < hay.length),
          })
        }
      }
      if (scope !== 'blog') {
        const msgWhere = (memberKey ? ' AND slug = ?' : '') + (site ? ' AND site = ?' : '')
        const msgs = db
          .prepare(
            `SELECT slug, site, msg_id AS id, at, type, text, reading FROM messages WHERE (instr(text, ?) > 0 OR instr(reading, ?) > 0)${msgWhere} LIMIT ?`,
          )
          .all(raw, normalized, ...(memberKey ? [memberKey] : []), ...(site ? [site] : []), limit)
        const members = getIndex()?.bySlug ?? new Map()
        for (const r of msgs) {
          const mem = members.get(r.slug)
          const text = r.text ?? ''
          const i = text.indexOf(raw)
          const start = Math.max(0, i - 30)
          results.push({
            type: 'message',
            slug: r.slug,
            id: r.id,
            at: r.at,
            mtype: r.type,
            member: mem ? (mem.roman ?? mem.name) : r.slug.replace(/_/g, ' '),
            site: r.site ?? mem?.site ?? null,
            avatar: mem?.avatar ?? null,
            score: 0,
            parts: i < 0
              ? [{ s: text.slice(0, 80) + (text.length > 80 ? '…' : '') }]
              : windowParts(text.slice(start, i + raw.length + 60), raw, start > 0, i + raw.length + 60 < text.length),
          })
        }
      }
    }
    results.sort((a, b) => a.score - b.score) // bm25: lower (more negative) = better
    // stage 5/6: the related (semantic) section — blog posts near the query
    // in embedding space (chunked, vec_posts) plus whole-message vectors
    // (vec_messages). Never fused with exact; exact hits are deduped out.
    const related = []
    const embedder = await getEmbedder()
    if (embedder) {
      /* routed/hybrid (search-db.md §5.7): a latin-script blog query goes to
         the EN index when it has content; CJK and other non-latin-script
         queries (and any EN failure or empty index) keep the JA path —
         granite is multilingual, bge-small-en is not (E21). Messages always
         use the JA vectors. */
      let en = null
      if (!CJK_RE.test(raw) && !NON_EN_SCRIPT_RE.test(raw)) {
        const st = await getEnState()
        if (st) {
          try {
            if (db.prepare('SELECT 1 FROM post_chunks_en LIMIT 1').get()) en = st
          } catch {
            /* no EN tables yet — stay on the JA path */
          }
        }
      }
      const qv = await (en ? en.embedder.query(raw) : embedder.query(raw)).catch(() => null)
      if (qv) {
        const qbuf = Buffer.from(qv.buffer, qv.byteOffset, qv.byteLength)
        const dists = []
        try {
          const members = getIndex()?.bySlug ?? new Map()
          // scoped search needs a wider net: most of the nearest chunks can
          // belong to other members, even though only this member is shown.
          // ~280-char chunks (plus a title vector) roughly double the vector
          // count vs the old 480s, so the limits are sized to still cover the
          // same number of distinct posts.
          /* scoped search needs a wider net: a member can be a thin slice of
             the corpus. v14 partitions the vectors by site (vec0 partition key),
             so a site-scoped KNN only scans that site's rows — measured 424 ms
             for the whole corpus vs 112 ms for one site (search-db.md E27),
             which is the floor of every search since the scan cannot be
             interrupted. Member-scoped queries still need the wider net. */
          const knnLimit = memberKey ? 800 : site ? 450 : 150
          const knnPosts = db
            .prepare(
              `SELECT rowid, distance FROM ${en ? 'vec_posts_en' : 'vec_posts'} WHERE embedding MATCH ?${
                site ? ' AND site = ?' : ''
              } ORDER BY distance LIMIT ${knnLimit}`,
            )
            .all(qbuf, ...(site ? [site] : []))
          const resolve = db.prepare(
            `SELECT p.rowid AS pr, p.member_key AS "key", p.site, p.post_id AS id, p.title, p.member_name AS member, p.at, p.body
             FROM ${en ? 'post_chunks_en' : 'post_chunks'} c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = ?`,
          )
          const bodyEn = db.prepare('SELECT body_en FROM post_trans WHERE post_rowid = ?')
          const byPost = new Map()
          for (const k of knnPosts) {
            dists.push(k.distance)
            const p = resolve.get(k.rowid)
            if (!p || (memberKey && p.key !== memberKey) || (site && p.site !== site)) continue
            const cos = 1 - k.distance
            const kkey = `${p.key}/${p.id}`
            const cur = byPost.get(kkey)
            if (!cur || cos > cur.score) byPost.set(kkey, { ...p, score: cos })
          }
          const exactBlog = new Set(results.filter((r) => r.type === 'blog').map((r) => `${r.key}/${r.id}`))
          const exactMsg = new Set(results.filter((r) => r.type === 'message').map((r) => `${r.slug}/${r.id}`))
          /* the search scope applies to related too: Talk search gets messages,
             Blog search gets posts, the unscoped API search mixes both. Scores
             don't share a scale across corpora (passage-length bias), so each
             group ranks with its own gap rule + budget. */
          const blogCap = scope === 'blog' ? 20 : scope === 'message' ? 0 : BLOG_CAP
          const msgCap = scope === 'message' ? 20 : scope === 'blog' ? 0 : MSG_CAP
          const minCos = en ? EN_MIN_COS : SEMANTIC_MIN_COS
          const gap = en ? EN_GAP : SEMANTIC_GAP
          let cand = [...byPost.values()]
            .filter((c) => !exactBlog.has(`${c.key}/${c.id}`) && c.score >= minCos)
            .sort((a, b) => b.score - a.score)
          /* cross-encoder rerank (EN-routed only, search-db.md E19): relevance
             logits over the whole translated body reorder the top-K. Serve
             plain top-cap by rerank score — the measured optimum (a floor or
             gap on logits only cost MRR); scores surface to the client as
             sigmoid(logit) so the % badge stays meaningful. Any failure ⇒
             cosine order as before. */
          let reranked = false
          if (en && cand.length) {
            const reranker = await getReranker()
            if (reranker) {
              const tR = Date.now()
              const top = cand.slice(0, EN_RERANK_K)
              const scores = await reranker(raw, top.map((c) => bodyEn.get(c.pr)?.body_en ?? '')).catch(() => null)
              if (scores) {
                cand = top
                  .map((c, i) => ({ ...c, score: 1 / (1 + Math.exp(-scores[i])) }))
                  .sort((a, b) => b.score - a.score)
                reranked = true
                if (SEMANTIC_LOG) say(`rerank: top ${top.length} of ${byPost.size} reranked in ${Date.now() - tR}ms`)
              }
            }
          }
          const best = cand[0]?.score ?? 0
          let blogAdded = 0
          for (const c of cand) {
            if (!reranked && c.score < best - gap) break
            if (blogAdded >= blogCap) break
            related.push({
              type: 'blog',
              key: c.key,
              site: c.site,
              id: c.id,
              title: c.title,
              member: c.member,
              at: c.at,
              // reranked scores are relevance logits — no honest % form, so
              // they're omitted and the client hides the similarity badge
              score: reranked ? undefined : c.score,
              parts: [{ s: (c.body ?? '').slice(0, 120) + ((c.body ?? '').length > 120 ? '…' : '') }],
            })
            blogAdded++
          }
          // stage 6: whole-message vectors (second rank group, same cutoffs).
          // Skip the query entirely when the scope excludes messages —
          // otherwise sparse blog results would leave room for messages.
          if (msgCap > 0) {
            /* routed like posts (§7 item 8): an EN-routed query searches the
               FuguMT message translations (vec_messages_en, bge on both
               sides, EN cutoffs); CJK/other scripts and any missing EN
               tables keep the JA vectors + granite cutoffs. */
            let msgEn = null
            if (en) {
              try {
                if (
                  db.prepare('SELECT 1 FROM message_trans LIMIT 1').get() &&
                  db.prepare('SELECT 1 FROM vec_messages_en LIMIT 1').get()
                )
                  msgEn = en
              } catch {
                /* no EN message tables yet — JA fallback */
              }
            }
            const jqv = msgEn
              ? await msgEn.embedder.query(raw).catch(() => null)
              : en
                ? await embedder.query(raw).catch(() => null)
                : qv
            const jqbuf = jqv ? Buffer.from(jqv.buffer, jqv.byteOffset, jqv.byteLength) : null
            const msgTable = msgEn && jqbuf ? 'vec_messages_en' : 'vec_messages'
            const minCos = msgEn ? EN_MIN_COS : SEMANTIC_MIN_COS
            const gap = msgEn ? EN_GAP : SEMANTIC_GAP
            // like posts: a member scope needs a wider net to find that
            // member's nearest messages among everyone else's
            const knnLimitMsg = memberKey ? 400 : site ? 180 : 60
            const knnMsgs = jqbuf
              ? db
                  .prepare(`SELECT rowid, distance FROM ${msgTable} WHERE embedding MATCH ? ORDER BY distance LIMIT ${knnLimitMsg}`)
                  .all(jqbuf)
              : []
            // vec_messages maps via messages.vec_rowid; vec_messages_en is
            // allocated implicitly and mapped through message_trans.vec_rowid
            const resolveMsg = db.prepare(
              msgEn
                ? `SELECT m.slug, m.site, m.msg_id AS id, m.at, m.type, m.text FROM message_trans t JOIN messages m ON m.rowid = t.message_rowid WHERE t.vec_rowid = ?`
                : `SELECT m.slug, m.site, m.msg_id AS id, m.at, m.type, m.text FROM messages m WHERE m.vec_rowid = ?`,
            )
            const candMsg = []
            for (const k of knnMsgs) {
              dists.push(k.distance)
              const m = resolveMsg.get(k.rowid)
              if (!m || (memberKey && m.slug !== memberKey) || (site && m.site !== site)) continue
              const cos = 1 - k.distance
              if (exactMsg.has(`${m.slug}/${m.id}`) || cos < minCos) continue
              const mem = members.get(m.slug)
              candMsg.push({
                type: 'message',
                slug: m.slug,
                id: m.id,
                at: m.at,
                mtype: m.type,
                member: mem ? (mem.roman ?? mem.name) : m.slug.replace(/_/g, ' '),
                site: m.site ?? mem?.site ?? null,
                avatar: mem?.avatar ?? null,
                score: cos,
                parts: [{ s: (m.text ?? '').slice(0, 120) + ((m.text ?? '').length > 120 ? '…' : '') }],
              })
            }
            candMsg.sort((a, b) => b.score - a.score)
            const bestMsg = candMsg[0]?.score ?? 0
            let msgAdded = 0
            for (const c of candMsg) {
              if (c.score < bestMsg - gap) break
              if (msgAdded >= msgCap) break
              related.push(c)
              msgAdded++
            }
          }
          /* group order is preserved (blog first, then messages) — the client
             renders them as separate subsections; no cross-corpus merge sort,
             the scores aren't comparable */
          if (SEMANTIC_LOG && dists.length) {
            const sorted = [...dists].sort((a, b) => a - b).map((d) => (1 - d).toFixed(3))
            say(`semantic: "${raw}" n=${dists.length} cos ${sorted[0]}…${sorted.slice(0, 20).join(' ')} min=${sorted.at(-1)}`)
          }
        } catch (e) {
          say(`! related search failed (${e.message}) — exact section unaffected`)
        }
      }
    }
    return { available: true, exact: results.slice(0, limit), related, took_ms: Date.now() - t0 }
  } catch (e) {
    say(`! /api/search failed (${e.message})`)
    return empty
  } finally {
    try {
      db.close()
    } catch {}
  }
}

// handler
const app = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const p = url.pathname

  if (p === '/api/health') {
    // alive regardless of index state — the healthcheck must not flap while
    // the first index build is still running
    return sendJson(res, 200, { ok: true, lastError })
  }

  /* translation coverage (search-db.md §5.7/§7 item 8): aggregate counts
     only — no message or post content, so it stays public like health. The
     HTML page at /status renders it for humans; the JSON endpoint is the
     same data for scripts. ---- */
  if (p === '/api/translation-status' || p === '/status') {
    let data = null
    let err = null
    try {
      if (!fs.existsSync(DB_PATH)) throw new Error('search DB not built yet')
      const sdb = new DatabaseSync(DB_PATH, OPEN_READONLY)
      try {
        const group = (t) =>
          Object.fromEntries(sdb.prepare(`SELECT src, COUNT(*) c FROM ${t} GROUP BY src`).all().map((r) => [r.src, r.c]))
        const messages = {
          eligible: sdb
            .prepare("SELECT COUNT(*) c FROM messages WHERE text IS NOT NULL AND length(trim(text)) >= 2")
            .get().c,
          bySrc: group('message_trans'),
          stale: sdb
            .prepare('SELECT COUNT(*) c FROM message_trans t JOIN messages m ON m.rowid = t.message_rowid WHERE t.body_md5 IS NOT m.body_md5')
            .get().c,
          uncovered: sdb
            .prepare("SELECT COUNT(*) c FROM messages m WHERE m.text IS NOT NULL AND length(trim(m.text)) >= 2 AND NOT EXISTS(SELECT 1 FROM message_trans t WHERE t.message_rowid = m.rowid)")
            .get().c,
        }
        const posts = {
          eligible: sdb.prepare('SELECT COUNT(*) c FROM posts').get().c,
          bySrc: group('post_trans'),
          stale: sdb
            .prepare('SELECT COUNT(*) c FROM post_trans t JOIN posts p ON p.rowid = t.post_rowid WHERE t.body_md5 IS NOT p.body_md5')
            .get().c,
          uncovered: sdb
            .prepare('SELECT COUNT(*) c FROM posts p WHERE NOT EXISTS(SELECT 1 FROM post_trans t WHERE t.post_rowid = p.rowid)')
            .get().c,
        }
        const gates = {}
        for (const r of
          sdb.prepare("SELECT key, value FROM meta WHERE key IN ('trans_sig', 'msg_file_sig', 'msg_en_done')").all())
          gates[r.key] = r.value
        data = { messages, posts, gates }
      } finally {
        sdb.close()
      }
    } catch (e) {
      err = e.message
    }
    if (p === '/api/translation-status') {
      if (err) return sendJson(res, 503, { error: err })
      return sendJson(res, 200, { ...data, generated_at: new Date().toISOString() })
    }
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&', '<': '<', '>': '>', '"': '"', "'": '&#39;' })[c])
    const row = (label, c) => `<tr><td>${esc(label)}</td><td>${esc(c)}</td></tr>`
    const section = (title, d, unit) => {
      const srcs = Object.entries(d.bySrc || {}).sort((a, b) => b[1] - a[1])
      const covered = srcs.reduce((a, [, n]) => a + n, 0)
      return (
        `<h2>${esc(title)}</h2><table>` +
        row(unit, d.eligible) +
        srcs.map(([src, n]) => row(`↳ covered by ${src}`, n)).join('') +
        row('covered (total)', covered) +
        row('stale (edited after translating)', d.stale) +
        row('uncovered', d.uncovered) +
        '</table>'
      )
    }
    const gateList = data
      ? Object.entries(data.gates)
          .map(([k, v]) => `<li><code>${esc(k)}</code>: ${v ? 'pinned' : 'unset'}</li>`)
          .join('')
      : ''
    const body = data
      ? section('Messages (text-bearing)', data.messages, 'eligible') +
        section('Posts', data.posts, 'total') +
        `<h2>Build gates</h2><ul>${gateList}</ul>`
      : `<p>unavailable: ${esc(err)}</p>`
    return sendHtml(
      res,
      200,
      `<!doctype html><html><head><meta charset="utf-8"><title>Translation coverage</title><style>` +
        `body{font-family:system-ui,sans-serif;max-width:640px;margin:2rem auto;padding:0 1rem;color:#e8e6e3;background:#141414}` +
        `table{border-collapse:collapse;margin:.5rem 0 1.5rem}td{border:1px solid #444;padding:.3rem .8rem}` +
        `td:last-child{text-align:right;font-variant-numeric:tabular-nums}` +
        `h1{font-size:1.3rem}h2{font-size:1.05rem;margin-top:1.5rem}small{color:#888}ul{color:#aaa}</style></head><body>` +
        `<h1>Translation coverage</h1><small>generated ${esc(new Date().toISOString())} — search-db.md §5.7/§7 item 8</small>${body}</body></html>`,
    )
  }


  /* login gate: status + login + logout, then the path gate. Everything
     below that carries talk data answers 401 {error:'auth required'} to
     anonymous clients (needsAuth above); the SPA's login screen (auth.svelte.ts)
     handles the UX. ---- */
  if (p === '/api/auth') {
    return sendJson(res, 200, { required: !!AUTH_SECRET, authed: isAuthed(req) })
  }

  if (p === '/api/login' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    if (!AUTH_SECRET) return sendJson(res, 400, { error: 'auth disabled (VIEWER_PASSWORD not set)' })
    const ip = clientIp(req)
    const throttledUntil = loginThrottled(ip)
    if (throttledUntil) {
      audit(`login throttled from ${ip}`)
      return sendJson(res, 429, { error: `too many attempts — retry after ${new Date(throttledUntil).toISOString()}` })
    }
    let body = {}
    try {
      body = JSON.parse((await readBody(req)) || '{}')
    } catch {}
    if (typeof body.password === 'string' && body.password && safeEqStr(body.password, AUTH_PW)) {
      loginFails.delete(ip)
      const exp = Date.now() + AUTH_TTL_MS
      // Caddy terminates TLS and sets x-forwarded-proto (trusted_proxies is
      // configured) — Secure only applies when the client actually used https
      const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''
      res.setHeader(
        'Set-Cookie',
        `${AUTH_COOKIE}=${exp}.${authSignature(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${AUTH_TTL_MS / 1000}${secure}`,
      )
      audit(`login ok from ${ip}`)
      return sendJson(res, 200, { ok: true })
    }
    loginFailed(ip)
    audit(`login failed from ${ip}`)
    return sendJson(res, 401, { error: 'wrong password' })
  }

  if (p === '/api/logout' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    // match the login cookie's Secure attribute when the client came over TLS
    const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''
    res.setHeader('Set-Cookie', `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`)
    return sendJson(res, 200, { ok: true })
  }

  if (AUTH_SECRET && !isAuthed(req) && needsAuth(p, url.searchParams)) {
    return sendJson(res, 401, { error: 'auth required' })
  }

  /* blog read/unread sync (see the block near authorized()) */
  if (p === '/api/blog-read' && req.method === 'GET') {
    return sendJson(res, 200, getReadState())
  }
  if (p === '/api/blog-read' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    let body
    try {
      body = JSON.parse((await readBody(req, 512 * 1024)) || '{}')
    } catch {
      return sendJson(res, 400, { error: 'bad json' })
    }
    const n = foldReadOps(body)
    if (n) saveReadState()
    return sendJson(res, 200, { ok: true, applied: n })
  }

  if (p === '/api/version') {
    const c = getIndex()
    if (!c) return sendJson(res, 404, { error: 'no index yet' })
    return sendJson(res, 200, { generated_at: c.parsed.generated_at })
  }

  if (p === '/api/sync/status') {
    // public (unlike /api/secrets/status): the Talk footer shows when the API
    // was last checked — grabbed from the syncer's session-status records,
    // which every grab-media round (probe or full) refreshes. Reads live from
    // the logs dir, so it's fresh between index rebuilds.
    const sites = sessionStatus()
    const checked = Object.values(sites).map((s) => s.checked_at).filter(Boolean).sort()
    return sendJson(res, 200, {
      last_checked: checked.length ? checked[checked.length - 1] : null,
      sites: Object.fromEntries(
        Object.entries(sites).map(([k, v]) => [k, { checked_at: v.checked_at, ok: v.ok }]),
      ),
    })
  }

  if (p === '/api/index') {
    const c = getIndex()
    if (!c) return sendJson(res, 404, { error: 'no index yet (build-index pending or failed)' })
    // stage 4: clients get a SLIM index — message texts for all but the most
    // recent few are dropped (talk-list previews only need the last one; deep
    // history comes from /api/member/<slug> when a thread opens). Keeps the
    // download flat as the archive grows; the disk index stays full (it's the
    // source for /api/member). vite dev serves the raw file — dev keeps full
    // texts + the client-scan search fallback.
    try {
      if (!slimCache.full || slimCache.mtime !== c.mtime) {
        const { full, anon } = slimIndex(c.parsed)
        slimCache.mtime = c.mtime
        slimCache.full = full
        slimCache.anon = anon
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      return res.end(isAuthed(req) ? slimCache.full : slimCache.anon)
    } catch (e) {
      say(`! slimming index failed (${e.message}) — serving raw`)
      // the raw file is unslimmed (full texts) — never an anonymous body
      if (!isAuthed(req)) return sendJson(res, 500, { error: 'index unreadable' })
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      return res.end(c.raw)
    }
  }

  // one member, full texts (stage 4): thread/gallery fetch this on open
  // when the slim index flagged textsTruncated
  if (p.startsWith('/api/member/')) {
    const c = getIndex()
    if (!c) return sendJson(res, 404, { error: 'no index yet (build-index pending or failed)' })
    let slug = decodeURIComponent(p.slice('/api/member/'.length))
    slug = slug.replace(/\/$/, '')
    const mem = c.bySlug.get(slug) ?? null
    if (!mem) return sendJson(res, 404, { error: `unknown member: ${slug}` })
    return sendJson(res, 200, mem)
  }

  // search (stage 2): exact matches over messages + blog posts via FTS5.
  // Reads the indexer's derived SQLite (WAL → concurrent with rebuilds); when
  // the DB is absent/corrupt the endpoint reports available:false and the
  // client falls back to its in-memory scan. The `related` (semantic) section
  // arrives in stage 5 — the shape is final today so the client won't change.
  if (p === '/api/search') {
    const qp = new URL(req.url, 'http://localhost').searchParams
    const raw = (qp.get('q') ?? '').trim()
    const limit = Math.min(Number(qp.get('limit')) || 30, 100)
    // scope: ?type=blog (the Blog tab's / a member's search bar) or
    // ?type=message — omit for the Talk page's everything-search. ?member=<key>
    // narrows the blog corpus to one member's posts.
    const scope = qp.get('type') === 'blog' || qp.get('type') === 'message' ? qp.get('type') : null
    const memberKey = qp.get('member') || null
    /* v10: site-scoped search — the viewer always sends its active site. A
       request without one (older client, direct API use) keeps the previous
       cross-site behavior. */
    let site = qp.get('site') || null
    const t0 = Date.now()
    /* Tier 1 gate (docs/perf-audit.md §4): cache → singleflight → semaphore.
       Identical queries share one computation, repeats answer from a 10-minute
       LRU, and past the queue the request is refused with 429 + Retry-After
       instead of starving every other route for 10 s. */
    let payload
    try {
      const r = await searchGate.run(searchKey({ q: raw, type: scope, member: memberKey, site, limit }), () =>
        searchCore({ raw, limit, scope, memberKey, site, t0 }),
      )
      payload = r.source === 'computed' ? r.value : { ...r.value, took_ms: Date.now() - t0, cached: true }
    } catch (e) {
      if (e && e.code === 'SEARCH_BUSY') {
        /* Refusal is a first-class answer: the client shows "search is busy"
           and the reader path keeps flowing. Logged once per burst is enough
           — the gate counts the rest. */
        say(`! search refused (queue full, ${searchGate.stats().queue} waiting)`)
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Retry-After': String(e.retryAfterS ?? 2),
        })
        return res.end(
          JSON.stringify({ available: false, busy: true, exact: [], related: [], took_ms: Date.now() - t0 }),
        )
      }
      say(`! /api/search failed (${e?.message})`)
      return sendJson(res, 200, { available: false, exact: [], related: [], took_ms: Date.now() - t0 })
    }
    return sendJson(res, 200, payload)
  }

  // session-cookie upload + status (bearer-gated; 404 unless configured)
  if (p.startsWith('/api/secrets/')) {
    if (!UPLOAD_TOKEN) return sendJson(res, 404, { error: 'disabled (UPLOAD_TOKEN not set)' })

    if (p === '/api/secrets/session' && req.method === 'POST') {
      if (!authorized(req)) {
        audit('upload rejected (bad token)')
        return sendJson(res, 401, { error: 'unauthorized' })
      }
      let body
      try {
        body = JSON.parse((await readBody(req)) || '{}')
      } catch (e) {
        audit(`upload rejected (${e.message})`)
        return sendJson(res, e.status ?? 400, { error: e.message })
      }
      const { site, cookie } = body ?? {}
      if (!COOKIE_FILES[site]) {
        audit('upload rejected (unknown site)')
        return sendJson(res, 400, { error: `unknown site; expected one of ${Object.keys(COOKIE_FILES).join(', ')}` })
      }
      if (typeof cookie !== 'string' || !UUID_RE.test(cookie.trim())) {
        audit(`upload rejected (bad cookie shape) for ${site}`)
        return sendJson(res, 400, { error: 'cookie must be the session uuid' })
      }
      fs.mkdirSync(LOGS, { recursive: true })
      const file = path.join(LOGS, COOKIE_FILES[site])
      fs.writeFileSync(file + '.tmp', cookie.trim())
      fs.renameSync(file + '.tmp', file)
      audit(`cookie uploaded for ${site}`)
      return sendJson(res, 200, { ok: true, site })
    }

    if (p === '/api/secrets/status') {
      if (!authorized(req)) return sendJson(res, 401, { error: 'unauthorized' })
      return sendJson(res, 200, { sites: sessionStatus() })
    }

    return sendJson(res, 404, { error: 'unknown api route' })
  }

  // blog posts (tools/grab-blog.py output) — bodies stay on disk and are
  //     fetched lazily: the list strips content to a plain-text lead, the
  //     detail endpoint returns the full HTML for one post
  /* /thumbs/blog/<key>/<name>.jpg can 404 while the thumb pipeline hasn't
     caught up (--no-thumbs, no ffmpeg, brand-new post before a re-index) —
     fall back to the archived original so cards keep rendering. thumbName
     maps files/<n>.<ext> -> <n>.jpg, so the original is recovered by
     stem-matching the member's blog/files dir (a redirect, so it costs one
     extra hop only until the next index build fills thumbs/ in). */
  const blogThumbFallback = (q, s, next2) => {
    try {
      const parts = q.url.split('?')[0].split('/').map(decodeURIComponent)
      if (parts[1] !== 'thumbs' || parts[2] !== 'blog' || !parts[3] || !parts[4]) return next2()
      /* A4: BOTH segments are filesystem names — parts[3] (member dir) goes
         straight into path.join + readdirSync, so a decoded '../..' (or any
         encoded-traversal variant) would walk out of the archive. Stem is
         equality-matched (can't traverse by itself) but gets the same
         guard for defense in depth. */
      const seg = safeSegment(parts[3])
      const stem = safeSegment(parts[4].replace(/\.jpg$/i, ''))
      if (!seg || !stem || stem.includes('..')) return next2()
      const face = stem.match(/^_(single|talk)(\.\d+)?$/)   // cache-busted face crop
      const fold = (w) => w.normalize('NFKC').replace(/\uFA11/g, '\u5D0E')
      for (const { root, site } of blogRoots(MEDIA)) {
        const dir = fs.existsSync(path.join(root, seg))
          ? seg
          : fs.readdirSync(root).find((d) => fold(d) === fold(seg))
        if (!dir) continue
        let hit = null
        try {
          /* B5: the chip-face thumb's original lives under single/ (the
             portrait mirror — a SIBLING of blog/, grab-blog's layout), not
             files/, so it redirects through blogMirrorUrl; the dead
             stem === '_single' branch is gone — the face regex above
             already matches a versionless _single. Post-image thumbs
             recover from blog/files and keep the blogMedia URL. */
          hit = face
            ? fs.readdirSync(path.join(root, dir, 'single')).find((f) => !f.startsWith('_')) ?? null
            : fs
                .readdirSync(path.join(root, dir, 'blog', 'files'))
                .find((f) => f.slice(0, f.lastIndexOf('.')) === stem)
        } catch {}
        if (hit) {
          s.writeHead(302, {
            Location: face ? blogMirrorUrl(site, dir, hit) : blogMedia(site, dir, `files/${hit}`),
          })
          return s.end()
        }
      }
    } catch {}
    return next2()
  }

  if (p === '/api/blog' || p === '/api/blog/') {
    const q = new URL(req.url, 'http://x').searchParams
    const site = q.get('site')
    const limit = Math.min(Number(q.get('limit')) || 60, 200)
    const offset = Math.max(Number(q.get('offset')) || 0, 0)
    const exclude = new Set(
      (q.get('exclude') ?? '')
        .split(',')
        .filter(Boolean)
        .map(decodeURIComponent),
    )
    /* stage 6: read the feed from the search DB when possible — O(1) instead
       of re-reading every member's _blogs.json per request. Falls back to the
       file scan whenever the DB is absent/corrupt (graceful, as always). */
    let feed = null
    let feedTotal = 0
    try {
      const sdb = getFeedDb()
      if (sdb) {
        /* ?order=asc = oldest-first, ?exclude drops members, ?offset+
           ?limit+`total` paginate — all matching the file-scan fallback below */
        const order = q.get('order') === 'asc' ? 'ASC' : 'DESC'
        const exKeys = [...exclude]
        const where = [site ? 'site = ?' : null, exKeys.length ? `member_key NOT IN (${exKeys.map(() => '?').join(',')})` : null]
          .filter(Boolean)
          .join(' AND ')
        const args = [...(site ? [site] : []), ...exKeys]
        /* total counts the WHOLE visible set (exclusions included) — the
           client's pager needs it, not just this page's 25 rows */
        feedTotal = sdb.prepare(`SELECT COUNT(*) AS c FROM posts ${where ? `WHERE ${where}` : ''}`).get(...args).c
        feed = sdb
          .prepare(
            /* the full (at, post_id, member_key) order, not just at: ties are
               real (relay accounts post several entries in one minute) and the
               file-scan fallback and siteNeighbors' rank use the same total
               order — posts_at covers it, so this is still an index walk */
            `SELECT member_key AS "key", post_id AS id, title, at, member_name AS member, site, thumb, body
             FROM posts ${where ? `WHERE ${where}` : ''} ORDER BY at ${order}, post_id ${order}, member_key ${order} LIMIT ? OFFSET ?`,
          )
          .all(...args, limit, offset)
          .map((r) => ({
            key: r.key,
            member: r.member,
            site: r.site,
            id: r.id,
            title: r.title,
            at: r.at,
            thumbnail: r.thumb ? blogMedia(r.site, r.key, r.thumb) : null,
            thumb: r.thumb ? blogThumb(r.key, r.thumb) : null,
            lead: (r.body ?? '').slice(0, 140) || null, // body is stored HTML-stripped
          }))
      }
    } catch (e) {
      feed = null // corrupt DB / missing member dir — fall back below
    }
    if (feed) return sendJson(res, 200, { posts: feed, total: feedTotal })
    const posts = scanBlogPosts({ media: MEDIA, site, exclude })
    posts.sort(byAt(q.get('order') !== 'asc'))
    /* slice BEFORE deriving leads: the scan covers all 37k archived posts,
       the response carries one page (lead stripping is ~5 ms per MB of
       entry HTML) */
    return sendJson(res, 200, {
      posts: posts.slice(offset, offset + limit).map(withLead),
      total: posts.length,
    })
  }

  if (p.startsWith('/api/blog/')) {
    const key = safeSegment(decodeURIComponent(p.split('/')[3] ?? ''))
    if (!key) return sendJson(res, 404, { error: 'no such blog' })
    // 川﨑/崎: U+FA11 has no NFKC decomposition in V8, so fold it manually —
    // some keyboards/URL bars hand back the plain 崎 form
    const fold = (s) => s.normalize('NFKC').replace(/\uFA11/g, '\u5D0E')
    // resolve the member across site-scoped trees first, legacy flat tree last
    const found = (() => {
      for (const { root, site } of blogRoots(MEDIA)) {
        if (fs.existsSync(path.join(root, key))) return { root, dir: key, site }
        const hit = fs.readdirSync(root).find((d) => fold(d) === fold(key))
        if (hit) return { root, dir: hit, site }
      }
      return null
    })()
    if (!found) return sendJson(res, 404, { error: 'no such blog' })
    const dir = found.dir
    const file = path.join(found.root, dir, 'blog', '_blogs.json')
    // grab-blog stores post images as bare "files/<n>" — prefix them so the
    // HTML can be dropped straight into the page (thumbnails likewise)
    const prefixLocal = (html, key) =>
      html
        ? html.replace(/(["'])(files\/)/g, `$1${blogMedia(found.site, key, '')}$2`)
        : html
    const parts = p.split('/').slice(3).map(decodeURIComponent)
    const q = new URL(req.url, 'http://x').searchParams
    if (parts[1] != null) {
      /* The post's archived HTML lives in the search DB (posts.content_html):
         one indexed row read (~0.03 ms; 0.2 ms for the 143 KB largest post)
         instead of parsing the member's whole _blogs.json (28 ms for 1,568
         posts). Files stay authoritative — postHtml() hands back null when the
         copy is missing or the file moved after the build, and this route then
         does exactly what it always did. The member's rows come from the same
         mtime cache the list route uses, so stubs and rank don't touch disk. */
      const cached = blogListRows(file, dir, found.site)
      if (!cached) return sendJson(res, 404, { error: 'no such blog' })
      /* _blogs.json is oldest-first; the post footer's prev/next chain from
         these stubs — the list route is paginated (25/page), so the client
         can't see across page boundaries */
      const list = cached.rows
      const idx = list.findIndex((e) => String(e.id) === parts[1])
      if (idx < 0) return sendJson(res, 404, { error: 'no such post' })
      let html = postHtml(dir, parts[1], cached.mtime)
      if (html === null) {
        let state = null
        try {
          state = JSON.parse(fs.readFileSync(file, 'utf8'))
        } catch {}
        const src = state?.entries?.find((e) => String(e.id) === parts[1])
        if (!src) return sendJson(res, 404, { error: 'no such post' })
        html = src.content
      }
      /* thumb is the LIST row's crop and has never been part of the detail
         payload; the rest of the row is the archived entry's own fields */
      const { thumb: _thumb, ...entry } = { ...list[idx], content: prefixLocal(html, dir) }
      /* scope=site — the cross-member feed context: prev/next (and rank)
         are computed across the WHOLE site's posts, honoring the same
         ?exclude= member list the feed list route uses, so a post opened
         from the feed walks THAT feed instead of chaining within its own
         author. prev/next are chronological in every scope (prev = older,
         next = newer — the same convention the member chain follows, so
         前の投稿/次の投稿 keep their meaning across views); only rank is
         reading-order (?order=asc → oldest-first position). Stubs carry
         the owning member's key — the viewer needs it to build the
         chained post URL. Falls back to the member-scope chain below when
         the post can't be placed in the feed (stale DB + files, or its
         member excluded), so navigation never dead-ends. site is the
         physical dir's site; a legacy flat-tree member (site null) reads
         the all-sites feed. */
      if (q.get('scope') === 'site') {
        const exclude = new Set(
          (q.get('exclude') ?? '')
            .split(',')
            .filter(Boolean)
            .map(decodeURIComponent),
        )
        const nb = siteNeighbors({
          db: getFeedDb(),
          media: MEDIA,
          site: found.site,
          key: dir, // physical dir name — matches rows/DB member_key
          id: parts[1],
          order: q.get('order') === 'asc' ? 'asc' : 'desc',
          exclude,
        })
        if (nb)
          return sendJson(res, 200, {
            key,
            member: cached.member,
            site: cached.site,
            scope: 'site',
            rank: nb.rank,
            entry,
            prev: nb.prev,
            next: nb.next,
          })
      }
      const stub = (e) => (e ? { id: String(e.id), title: e.title } : null)
      /* member scope (default): rank = 0-based position in the ORDERING THE
         VIEWER IS READING (?order=asc → oldest-first index, default
         newest-first) — the viewer derives the back-to-list page from it,
         so the rank must match the list sort the user came from */
      const rank = q.get('order') === 'asc' ? idx : list.length - 1 - idx
      return sendJson(res, 200, {
        key,
        member: cached.member,
        site: cached.site,
        scope: 'member',
        /* 0-based position in the requested ordering — the viewer derives
           the back-to-list page from it (page size is a client setting, and
           the post URL never carries a page number) */
        rank,
        entry,
        prev: stub(list[idx - 1]), // older post (file is oldest-first)
        next: stub(list[idx + 1]), // newer post
      })
    }
    /* member list is paginated by the viewer (25 per page): ?limit caps the
       page (default 25, max 200), ?offset skips into the ordered list.
       `total` lets the client render page controls without a second fetch.
       The derived rows come from an mtime cache, so a request is a stat plus
       an array window — no parse, no HTML stripping. */
    const limit = Math.min(Math.max(Number(q.get('limit')) || 25, 1), 200)
    const offset = Math.max(Number(q.get('offset')) || 0, 0)
    const list = blogListRows(file, dir, found.site)
    if (!list) return sendJson(res, 404, { error: 'no such blog' })
    /* ?order=asc serves the file's native oldest-first order; default is
       newest-first (the official app's list view) */
    const { total, page } = blogPage(list.rows, { offset, limit, order: q.get('order') === 'asc' ? 'asc' : 'desc' })
    return sendJson(res, 200, {
      key,
      member: list.member,
      site: list.site,
      total,
      entries: page,
    })
  }

  if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'unknown api route' })

  // /media/** — the archive (Range-capable, decode percent-encoded slugs).
  // Strip the mount prefix before handing to sirv — same as vite's
  // middlewares.use('/media', serve()) did in the dev server.
  if (p === '/media') {
    res.writeHead(302, { Location: '/media/' })
    return res.end()
  }
  if (p.startsWith('/media/')) {
    req.url = req.url.slice('/media'.length)
    return mediaFiles(req, res)
  }

  // static: built bundle first, then runtime-built files (index.json, thumbs/)
  // (sirv's next() passes no args — the fallback closes over req/res)
  return distFiles(req, res, () =>
    pubFiles(req, res, () =>
      blogThumbFallback(req, res, () => {
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('not found')
      }),
    ),
  )
})

// boot
say(`media: ${MEDIA}`)
say(`dist:  ${DIST}`)
say(`logs:  ${LOGS} (upload endpoint ${UPLOAD_TOKEN ? 'enabled' : 'disabled — no UPLOAD_TOKEN'})`)

// listen first, build second: /api/health is green immediately and the client
// gets the index as soon as the build lands (thumbs on a cold volume take a
// while — ffmpeg dominates)
app.listen(PORT, () => say(`listening on :${PORT}`))
buildIndex().then(() => {
  /* Warm the search stack after the build, never before it (ffmpeg/thumbs own
     the start-up). All of it is otherwise paid by the first visitor, inside
     the only search slot: kuromoji ~0.5 s, granite ~1-2 s, bge-small, and the
     reranker's model + ORT session. Every promise here swallows its own
     failure — a missing model degrades search, it never blocks serving. */
  getTokenizer().catch(() => {})
  getEmbedder().catch(() => {})
  getEnState().catch(() => {})
  getReranker().catch(() => {})
  const watching = watchMedia()
  if (!watching) {
    // no fs-watch available (network volume etc.) — rebuild periodically as a
    // fallback; build-index skips the write when nothing changed, so clients
    // only reload if the archive content actually moved
    say('falling back to a 6h rebuild interval')
    setInterval(buildIndex, 6 * 60 * 60 * 1000).unref()
  }
})
