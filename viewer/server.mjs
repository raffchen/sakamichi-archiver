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
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import sirv from 'sirv'
import {
  blogRoots,
  blogMedia,
  blogMirrorUrl,
  blogThumb,
  blogLead,
  blogMonths,
  filterBlogMonth,
  byAt,
  blogPage,
  withLead,
  scanBlogPosts,
  siteNeighbors,
} from './scripts/blog-feed.mjs'
import { AUTH_TTL_MS, makeAuthConfig, parseSessionCookie, sessionCookieValue } from './scripts/auth.mjs'
import { needsAuth } from './scripts/auth-gate.mjs'
import { createDigestApi, emptyDigestPayload, memberKeyFromDigestPath } from './scripts/digest-api.mjs'
import { createNotableApi, emptyNotablePayload, loadMemberNameMap, normalizeMonthParam } from './scripts/notables.mjs'
import { cleanDisplayName, loadProfiles, profileName, saveProfiles, setProfileName } from './scripts/profiles.mjs'
import { slimIndex } from './scripts/slim-index.mjs'
import { createSearchGate, searchKey } from './scripts/search-gate.mjs'
import { readerNameQuery } from './scripts/search-name.mjs'
import { createSearchPool } from './scripts/search-pool.mjs'
import { hasTranslatableJapanese } from './scripts/translate-llm.mjs'

const VIEWER = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(VIEWER, '..')
const MEDIA = path.resolve(process.env.MEDIA_DIR || path.join(ROOT, 'media'))
const DIST = path.resolve(process.env.DIST_DIR || path.join(VIEWER, 'dist'))
const PUB = path.resolve(process.env.PUBLIC_DIR || path.join(VIEWER, 'public'))
const LOGS = path.resolve(process.env.LOGS_DIR || path.join(ROOT, 'logs'))
const DB_PATH = process.env.DB_PATH || path.join(PUB, 'index.sqlite')
const UPLOAD_TOKEN = process.env.UPLOAD_TOKEN || ''
const ARCHIVE_CONFIG = path.resolve(process.env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'))

/* optional login gate (VIEWER_USERS_FILE, or legacy VIEWER_PASSWORD)
   The talk/message side of the archive is subscription content; the blog
   archive is fine to be public. When accounts are configured, every path
   carrying message data (needsAuth below) answers 401 until the client
   POSTs credentials to /api/login; the SPA shows its own login screen
   instead of a basic_auth popup.

   Accounts live in a hashed credentials file (VIEWER_USERS_FILE); the old
   single-password VIEWER_PASSWORD path remains as a legacy fallback. Sessions
   are stateless: the cookie carries the username + expiry plus an HMAC
   signature signed with VIEWER_AUTH_SECRET (or a secret derived from the
   credentials when it is unset). Nothing lives in a file or DB, sessions
   survive container restarts, and changing VIEWER_AUTH_SECRET logs everyone
   out at once. Unset ⇒ the gate is off entirely (local dev). */
let authConfig
try {
  authConfig = makeAuthConfig({
    usersFile: process.env.VIEWER_USERS_FILE || '',
    legacyPassword: process.env.VIEWER_PASSWORD || '',
    legacyUser: process.env.VIEWER_OWNER || '',
    authSecret: process.env.VIEWER_AUTH_SECRET || '',
  })
} catch (e) {
  console.error(`! auth config: ${e.message}`)
  process.exit(1)
}
const AUTH_ENABLED = authConfig.enabled
const AUTH_SECRET = authConfig.secret
const AUTH_COOKIE = 'sakamichi_auth'
const READER_COOKIE = 'sakamichi_reader'

/* preferred names live next to the search DB (derived DB, persistent state) */
const PROFILES_PATH = path.join(path.dirname(DB_PATH), 'reader-profiles.json')
let profiles = null
const getProfiles = () => (profiles ??= loadProfiles(PROFILES_PATH))
/* legacy single-password mode has no credentials display_name: its fallback
   is archive.config.json's display name */
let configDisplayName = ''
try {
  const c = JSON.parse(fs.readFileSync(ARCHIVE_CONFIG, 'utf8'))
  if (typeof c.display_name === 'string') configDisplayName = c.display_name.trim()
} catch {
  /* missing config in a stripped deployment — fall back to the username */
}
const resolvedDisplayName = (user) => {
  const preferred = profileName(getProfiles(), user)
  if (preferred) return preferred
  if (authConfig.usernameRequired) return authConfig.displayName(user) || user
  return configDisplayName || authConfig.displayName(user) || user
}

const sessionUser = (req) => {
  if (!AUTH_ENABLED) return null
  const user = parseSessionCookie(parseCookies(req)[AUTH_COOKIE], AUTH_SECRET)
  /* stateless signature is not enough: removing an account must revoke its
     old cookie after the restart that reloads the credentials file */
  return user && authConfig.users.has(user) ? user : null
}
const isAuthed = (req) => !AUTH_ENABLED || !!sessionUser(req)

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

/* needsAuth (the login boundary) lives in scripts/auth-gate.mjs so its
   path table is unit-tested — imported above. */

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

/* Tier 1 search gate (docs/perf-audit.md §4): one search at a time, a short
   queue behind it, 10 minutes of answers cached, and identical queries
   coalesced. Without it, four simultaneous searches stalled every other route
   for ~10 s — search is 0.5 s (CJK) to 1.5 s (EN) of blocked event loop, and
   nothing bounded how many could be in flight. `concurrency` stays 1 until
   search leaves the request thread: today a second slot only interleaves two
   blocking computations, it does not add throughput. */
/* how many search threads (each holds its own copy of the models, ~350 MB) */
const SEARCH_WORKERS = Math.max(1, Number(process.env.SEARCH_WORKERS) || 1)
const SEARCH_CONCURRENCY = Math.max(1, Number(process.env.SEARCH_CONCURRENCY) || SEARCH_WORKERS)
const SEARCH_QUEUE = Math.max(0, Number(process.env.SEARCH_QUEUE ?? 4))
const SEARCH_CACHE_MS = Math.max(0, Number(process.env.SEARCH_CACHE_MS ?? 600000))
const SEARCH_CACHE_MAX = Math.max(0, Number(process.env.SEARCH_CACHE_MAX ?? 200))
const searchGate = createSearchGate({
  concurrency: SEARCH_CONCURRENCY,
  queueMax: SEARCH_QUEUE,
  ttlMs: SEARCH_CACHE_MS,
  maxEntries: SEARCH_CACHE_MAX,
})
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
/* Search runs in worker threads (docs/perf-audit.md §4, Tier 2): the
   computation is 0.25-0.8 s of synchronous work, and on the request thread
   that blocked every other route (four simultaneous searches held /api/index
   for 10.2 s before the gate, and one CJK search still cost readers ~0.15 s
   after it). The gate below stays here and bounds how many may queue; each
   one is then handed to a worker. SEARCH_WORKERS=1 is enough to keep readers
   free; raise it to use more cores (each worker holds its own copy of the
   models, ~350 MB). */
const searchPool = createSearchPool({
  size: SEARCH_WORKERS,
  timeoutMs: Number(process.env.SEARCH_TIMEOUT_MS) || 120_000,
  log: (msg) => say(msg), // say() is defined further down (module eval order)
  spawn: () => new Worker(new URL('./scripts/search-worker.mjs', import.meta.url)),
})
/* the worker renders names/avatars from the same index.json the routes use;
   push it when the built index changes (mtime) rather than per request */
let pushedMembersMtime = 0
const syncSearchMembers = () => {
  const idx = getIndex()
  if (!idx || idx.mtime === pushedMembersMtime) return
  pushedMembersMtime = idx.mtime
  const members = [...idx.bySlug.values()].map((m) => ({ slug: m.slug, name: m.name, roman: m.roman, site: m.site, avatar: m.avatar }))
  searchPool.setMembers(members)
}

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
/* shared digests + member card API (docs/digests.md §3): shares getFeedDb's
   lazy read DB handle; cached per member behind a table-revision stamp. */
const digestApi = createDigestApi({ getDb: getFeedDb })
const notableMemberNames = loadMemberNameMap({
  configFile: ARCHIVE_CONFIG,
  generationsFile: path.join(PUB, 'blog-generations.json'),
})
const notableApi = createNotableApi({ getDb: getFeedDb, memberNames: notableMemberNames })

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

/* reader-state sync (/api/blog-read)
   The client tracks reading progress in localStorage — blog read/unread
   sets (lib/blogRead.svelte.ts) and the talk side's per-member seen
   markers (store.svelte.ts) — and logged-in devices sync both through
   here so progress follows the reader across phone/desktop. Anonymous
   visitors never reach these routes (needsAuth above) and stay browser-local.

   Reader state is PER ACCOUNT: one small JSON sidecar per reader under
   reader-state/<username>.json, next to the derived search DB (the sidecars
   survive rebuilds; the DB does not). The fold/rev logic is unchanged, just
   scoped by the session user. A no-gate/dev deployment uses the implicit
   `local` reader. The old single blog-read-state.json is migrated once to the
   owner account and kept as a .pre-multiuser backup for rollback.
   Shape mirrors the client's model, expanded (no range compression
   server-side): members[key] = {all?, u?: [ids], r?: [ids], p?: {id: pct}}
   plus seen[slug] = last-read ISO stamp for talk members. The client POSTs
   ops (marks/unmarks/mark-all/progress/seen) and the server FOLDS them into
   this state — fold, not replace, so two devices merging out of order can't
   lose each other's reads (read is forever; seen only advances; unmark is an
   explicit op that works against both blog shapes). */
const READER_STATE_DIR = path.join(path.dirname(DB_PATH), 'reader-state')
const LEGACY_READ_STATE_PATH = path.join(path.dirname(DB_PATH), 'blog-read-state.json')
const LEGACY_READ_STATE_BACKUP = path.join(path.dirname(DB_PATH), 'blog-read-state.pre-multiuser.json')
const LOCAL_READER = 'local'
const READER_USER_RE = /^[A-Za-z0-9_-]{1,32}$/
const readStates = new Map()
/* `rev` is each sidecar's revision, bumped by every save. Polling clients
   send the one they hold and get `{rev, unchanged:true}` back when it
   still matches, so an idle 30 s tick doesn't re-download the whole state.
   Clients compare by INEQUALITY, not `>`, so a restart that loses a few
   increments (or a rebuilt file) reads as a change, never as "nothing
   ever again".

   The counter has no practical ceiling to hit (one bump per applied ops
   batch, and the client's 800 ms flush debounce caps that at ~1.25/s per
   device — ~2^53 is some 2×10^8 years away), but the ONE way this design
   can brick itself is a rev that stops moving: above 2^53, `rev + 1` is
   `rev`, so every poll would keep "matching" and no client would ever pull
   again. So the counter is bounded to values that can still increment and
   wraps to 0 at the top — a drop is safe because clients compare by
   inequality (they pull, then resync to the new number). */
const MAX_REV = Number.MAX_SAFE_INTEGER - 1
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

const readerStatePath = (user) => path.join(READER_STATE_DIR, `${user}.json`)
const readerUser = (req) => (AUTH_ENABLED ? sessionUser(req) : LOCAL_READER)

/* one-time migration: the pre-accounts sidecar belongs to the owner. Keep a
   backup next door so a rollback can restore the old file by hand. */
function migrateLegacyReadState() {
  try {
    if (!fs.existsSync(LEGACY_READ_STATE_PATH)) return
    const owner = AUTH_ENABLED ? authConfig.owner : LOCAL_READER
    if (!READER_USER_RE.test(owner || '')) {
      console.log(`[server] ! reader state: refusing unsafe owner ${JSON.stringify(owner)}`)
      return
    }
    fs.mkdirSync(READER_STATE_DIR, { recursive: true })
    const target = readerStatePath(owner)
    if (!fs.existsSync(target)) {
      const tmp = target + '.tmp'
      fs.copyFileSync(LEGACY_READ_STATE_PATH, tmp)
      fs.renameSync(tmp, target)
      console.log(`[server] reader state: migrated blog-read-state.json -> reader-state/${owner}.json`)
    }
    if (!fs.existsSync(LEGACY_READ_STATE_BACKUP)) {
      fs.renameSync(LEGACY_READ_STATE_PATH, LEGACY_READ_STATE_BACKUP)
      console.log(`[server] reader state: legacy sidecar kept as ${path.basename(LEGACY_READ_STATE_BACKUP)}`)
    } else {
      fs.rmSync(LEGACY_READ_STATE_PATH, { force: true })
    }
  } catch (e) {
    console.log(`[server] ! reader-state migration failed: ${e.message}`)
  }
}
migrateLegacyReadState()

/* self-heal anything a pre-fix server stored: polluted keys are deleted
   (JSON.parse gives them as own properties), junk stamps could never be
   exceeded so they only freeze markers */
function sanitizeReadState(j) {
  if (!j || j.v !== 1 || !j.members || typeof j.members !== 'object') return null
  for (const bucket of ['members', 'seen']) {
    const b = j[bucket]
    if (!b || typeof b !== 'object') continue
    for (const k of DANGEROUS_KEYS) delete b[k]
    if (bucket === 'seen')
      for (const [k, at] of Object.entries(b)) if (!ISO_STAMP_RE.test(at)) delete b[k]
  }
  /* pre-rev sidecar, or a value the counter could never move past
     (junk from a hand edit or a bad merge): start the count over —
     clients holding the old number see the change and pull */
  if (!Number.isInteger(j.rev) || j.rev < 0 || j.rev > MAX_REV) j.rev = 0
  return j
}

const getReadState = (user) => {
  if (!READER_USER_RE.test(user || '')) return null
  const cached = readStates.get(user)
  if (cached) return cached
  let st = null
  try {
    st = sanitizeReadState(JSON.parse(fs.readFileSync(readerStatePath(user), 'utf8')))
  } catch {
    /* first boot, or a corrupt file — start clean */
  }
  st ??= { v: 1, rev: 0, members: {} }
  readStates.set(user, st)
  return st
}

const saveReadState = (user) => {
  const st = getReadState(user)
  if (!st) return
  try {
    /* only real changes reach here (the POST handler gates on n); wraps
       rather than stalls at the ceiling — see MAX_REV */
    st.rev = st.rev >= MAX_REV ? 0 : st.rev + 1
    fs.mkdirSync(READER_STATE_DIR, { recursive: true })
    const file = readerStatePath(user)
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(st))
    fs.renameSync(tmp, file) // atomic — no torn files on crash
  } catch (e) {
    say(`! read-state save failed for ${user}: ${e.message}`)
  }
}
/* member state bucket, created on demand; junk entries self-heal here.
   Dangerous keys get a throwaway bucket — writes to it discard, so a
   hostile op can't reach Object.prototype (defense in depth behind the
   safeKey guards in foldReadOps). */
const readMember = (user, k) => {
  const st = getReadState(user)
  if (!st || !safeKey(k)) return {}
  const members = st.members
  if (!members[k] || typeof members[k] !== 'object') members[k] = {}
  return members[k]
}
const readId = (x) => (Number.isFinite(x) ? Math.trunc(x) : null)

/** apply one client ops batch; returns how many ops applied */
function foldReadOps(user, body) {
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
    const m = readMember(user, k)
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
    const m = readMember(user, k)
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
    const m = readMember(user, k)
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
    const members = getReadState(user).members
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
      const m = readMember(user, k)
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
    const st = getReadState(user)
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

const SYNC_STATE_FILE = path.join(LOGS, 'sync-state.json')
const readJsonFile = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null // missing/unreadable — the status page degrades to "no record"
  }
}

/* the blog pass has its own per-site record (tools/grab-blog.py), the mirror
   of grab-media's session-status file — same shape so the page can show Talk
   and Blog rows side by side */
function blogStatus() {
  const sites = {}
  let names = []
  try {
    names = fs.readdirSync(LOGS)
  } catch {
    return sites
  }
  for (const name of names) {
    const m = /^(.+)-blog-status\.json$/.exec(name)
    if (!m) continue
    const status = readJsonFile(path.join(LOGS, name))
    sites[m[1]] = {
      ok: status?.ok ?? null,
      checked_at: status?.checked_at ?? null,
      last_error: status?.last_error ?? null,
      new_posts: Number.isFinite(status?.new_posts) ? status.new_posts : null,
    }
  }
  return sites
}

const earliestStamp = (...stamps) =>
  stamps.filter((s) => typeof s === 'string' && s).sort()[0] ?? null

/** The /status page's sync half: per-site Talk/Blog outcomes + the syncer's
    next wake times (tools/sync-state.py). Kept separate from the translation
    DB read so a broken search DB cannot hide the sync timings. */
function syncSnapshot() {
  const talk = sessionStatus()
  const blog = blogStatus()
  const state = readJsonFile(SYNC_STATE_FILE)
  const configured = Array.isArray(state?.sites)
    ? state.sites
    : typeof state?.sites === 'string'
      ? state.sites.split(/\s+/)
      : []
  const sites = [...new Set([...configured, ...Object.keys(talk), ...Object.keys(blog)].filter(Boolean))].sort()
  const talkNext = earliestStamp(state?.next?.probe, state?.next?.full)
  return {
    state,
    next: {
      talk: talkNext,
      talk_kind: talkNext ? (talkNext === state?.next?.full ? 'full' : 'probe') : null,
      blog: state?.next?.blog ?? null,
    },
    sites: Object.fromEntries(
      sites.map((site) => [site, { talk: talk[site] ?? null, blog: blog[site] ?? null }]),
    ),
  }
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
    res.setHeader('Cache-Control', !AUTH_ENABLED || /\/blogs\//.test(file) ? 'public, max-age=86400' : 'private, max-age=86400')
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
    if (/^\/thumbs\/blog\//.test(file) || !AUTH_ENABLED) {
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

// handler
const app = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const p = url.pathname

  if (p === '/api/health') {
    // alive regardless of index state — the healthcheck must not flap while
    // the first index build is still running
    return sendJson(res, 200, { ok: true, lastError })
  }

  /* archive status: when each tab last synced, when the syncer's next Talk/
     Blog pass is due, and the translation coverage (search-db.md §5.7/§7
     item 8). Aggregate counts and timestamps only — no message or post
     content, so it stays public like health. The HTML page at /status
     renders it for humans; the JSON endpoint is the same data for scripts. */
  if (p === '/api/translation-status' || p === '/status') {
    let data = null
    let err = null
    try {
      if (!fs.existsSync(DB_PATH)) throw new Error('search DB not built yet')
      const sdb = new DatabaseSync(DB_PATH, OPEN_READONLY)
      try {
        const group = (t) =>
          Object.fromEntries(sdb.prepare(`SELECT src, COUNT(*) c FROM ${t} GROUP BY src`).all().map((r) => [r.src, r.c]))
        const msgEligible = sdb
          .prepare("SELECT rowid, text FROM messages WHERE text IS NOT NULL AND length(trim(text)) >= 2")
          .all()
          .filter((r) => hasTranslatableJapanese(r.text))
        const translatedMsgIds = new Set(
          sdb.prepare('SELECT message_rowid FROM message_trans').all().map((r) => r.message_rowid),
        )
        const messages = {
          eligible: msgEligible.length,
          bySrc: group('message_trans'),
          stale: sdb
            .prepare('SELECT COUNT(*) c FROM message_trans t JOIN messages m ON m.rowid = t.message_rowid WHERE t.body_md5 IS NOT m.body_md5')
            .get().c,
          uncovered: msgEligible.filter((r) => !translatedMsgIds.has(r.rowid)).length,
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
    const sync = syncSnapshot()
    if (p === '/api/translation-status') {
      if (err) return sendJson(res, 503, { error: err, sync })
      return sendJson(res, 200, { ...data, sync, generated_at: new Date().toISOString() })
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
    const stamp = (v) =>
      v ? `<time datetime="${esc(v)}">${esc(v)}</time>` : '<span class="muted">—</span>'
    const result = (s, extra = '') => {
      if (!s) return '<span class="muted">no record</span>'
      if (s.ok === true) return `OK${extra}`
      if (s.ok === false)
        return `<span class="bad">failed${s.last_error ? `: ${esc(s.last_error)}` : ''}</span>`
      return '<span class="muted">—</span>'
    }
    const syncRows = Object.entries(sync.sites)
      .map(([site, s]) => {
        return (
          `<tr><td>${esc(site)}</td><td>Talk</td><td>${stamp(s.talk?.checked_at)}</td>` +
          `<td>${stamp(sync.next.talk)}${sync.next.talk_kind ? ` <small>(${sync.next.talk_kind})</small>` : ''}</td>` +
          `<td>${result(s.talk)}</td></tr>` +
          `<tr><td></td><td>Blog</td><td>${stamp(s.blog?.checked_at)}</td><td>${stamp(sync.next.blog)}</td>` +
          `<td>${result(s.blog, s.blog?.new_posts ? ` <small>(+${s.blog.new_posts} new)</small>` : '')}</td></tr>`
        )
      })
      .join('')
    const syncBody =
      '<h2>Sync status</h2>' +
      (syncRows
        ? `<table><tr><th>Site</th><th>Tab</th><th>Last synced</th><th>Next sync</th><th>Result</th></tr>${syncRows}</table>`
        : '<p class="muted">No sync records yet.</p>') +
      `<small>${
        sync.state?.updated_at
          ? `schedule written ${stamp(sync.state.updated_at)}`
          : 'the syncer has not written a schedule yet'
      }</small>`
    const gateList = data
      ? Object.entries(data.gates)
          .map(([k, v]) => `<li><code>${esc(k)}</code>: ${v ? 'pinned' : 'unset'}</li>`)
          .join('')
      : ''
    const body =
      syncBody +
      (data
        ? section('Messages (text-bearing)', data.messages, 'eligible') +
          section('Posts', data.posts, 'total') +
          `<h2>Build gates</h2><ul>${gateList}</ul>`
        : `<h2>Translation coverage</h2><p>unavailable: ${esc(err)}</p>`)
    const generated = new Date().toISOString()
    /* The server renders UTC (timezone-agnostic, cache-safe); this tiny
       script rewrites every <time> in the reader's own zone and keeps the
       exact UTC stamp in the title. Without JS the page degrades to UTC. */
    const localizeTimes =
      `<script>(()=>{` +
      `const f=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'long'});` +
      `for(const t of document.querySelectorAll('time[datetime]')){` +
      `const d=new Date(t.getAttribute('datetime'));if(isNaN(+d))continue;` +
      `const u=t.textContent;t.textContent=f.format(d);t.title='UTC '+u;}` +
      `const n=document.getElementById('tz-note');` +
      `if(n)n.textContent='Times in '+Intl.DateTimeFormat().resolvedOptions().timeZone;` +
      `})()</script>`
    return sendHtml(
      res,
      200,
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>Archive status</title><style>` +
        `body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#e8e6e3;background:#141414}` +
        `table{border-collapse:collapse;margin:.5rem 0 1.5rem}th,td{border:1px solid #444;padding:.3rem .8rem;text-align:left}` +
        `th{font-weight:600;color:#bbb}td:last-child,th:last-child{text-align:right;font-variant-numeric:tabular-nums}` +
        `time{font-variant-numeric:tabular-nums;white-space:nowrap}.muted{color:#888}.bad{color:#e88}` +
        `h1{font-size:1.3rem}h2{font-size:1.05rem;margin-top:1.5rem}small{color:#888}ul{color:#aaa}</style></head><body>` +
        `<h1>Archive status</h1><small>generated <time datetime="${esc(generated)}">${esc(generated)}</time> — sync timings + translation coverage · <span id="tz-note">Times shown in UTC</span></small>${body}${localizeTimes}</body></html>`,
    )
  }


  /* login gate: status + login + logout, then the path gate. Everything
     below that carries talk data answers 401 {error:'auth required'} to
     anonymous clients (needsAuth above); the SPA's login screen (auth.svelte.ts)
     handles the UX. ---- */
  if (p === '/api/auth') {
    const user = sessionUser(req)
    return sendJson(res, 200, {
      required: AUTH_ENABLED,
      authed: !AUTH_ENABLED || !!user,
      user: user ?? null,
      display_name: user ? resolvedDisplayName(user) : null,
      username_required: AUTH_ENABLED && authConfig.usernameRequired,
    })
  }

  if (p === '/api/profile' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    const user = sessionUser(req)
    if (!user) return sendJson(res, 401, { error: 'auth required' })
    let body
    try {
      body = JSON.parse((await readBody(req, 4096)) || '{}')
    } catch {
      return sendJson(res, 400, { error: 'bad json' })
    }
    const name = cleanDisplayName(body?.display_name)
    if (!name) return sendJson(res, 400, { error: 'display_name must be 1-40 characters with no control characters' })
    const current = getProfiles()
    const next = { v: current.v, users: { ...current.users } }
    if (!setProfileName(next, user, name)) return sendJson(res, 400, { error: 'invalid display_name' })
    try {
      saveProfiles(PROFILES_PATH, next)
    } catch (e) {
      say(`! profile save failed for ${user}: ${e.message}`)
      return sendJson(res, 500, { error: 'could not save display_name' })
    }
    profiles = next
    audit(`profile name updated for ${user}`)
    return sendJson(res, 200, { ok: true, user, display_name: name })
  }

  if (p === '/api/login' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    if (!AUTH_ENABLED) return sendJson(res, 400, { error: 'auth disabled (no reader accounts configured)' })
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
    const username = typeof body.username === 'string' ? body.username.trim() : ''
    const loginUser = username || (authConfig.usernameRequired ? '' : authConfig.owner)
    let ok = false
    if (loginUser && typeof body.password === 'string' && body.password) {
      ok = await authConfig.verify(loginUser, body.password)
    }
    if (ok) {
      loginFails.delete(ip)
      const exp = Date.now() + AUTH_TTL_MS
      // Caddy terminates TLS and sets x-forwarded-proto (trusted_proxies is
      // configured) — Secure only applies when the client actually used https
      const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''
      const attrs = `Path=/; SameSite=Lax; Max-Age=${AUTH_TTL_MS / 1000}${secure}`
      res.setHeader('Set-Cookie', [
        `${AUTH_COOKIE}=${sessionCookieValue(loginUser, exp, AUTH_SECRET)}; HttpOnly; ${attrs}`,
        `${READER_COOKIE}=${encodeURIComponent(loginUser)}; ${attrs}`,
      ])
      audit(`login ok as ${loginUser} from ${ip}`)
      return sendJson(res, 200, { ok: true, user: loginUser })
    }
    loginFailed(ip)
    const loggedUser = username.replace(/[^A-Za-z0-9_-]/g, '?').slice(0, 32)
    audit(`login failed${loggedUser ? ` for ${loggedUser}` : ''} from ${ip}`)
    return sendJson(res, 401, { error: 'wrong credentials' })
  }

  if (p === '/api/logout' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    // match the login cookie's Secure attribute when the client came over TLS
    const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''
    res.setHeader('Set-Cookie', [
      `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
      `${READER_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secure}`,
    ])
    return sendJson(res, 200, { ok: true })
  }

  if (!isAuthed(req) && needsAuth(p, url.searchParams)) {
    return sendJson(res, 401, { error: 'auth required' })
  }

  /* blog read/unread sync (see the block near authorized()) */
  if (p === '/api/blog-read' && req.method === 'GET') {
    const user = readerUser(req)
    const st = user ? getReadState(user) : null
    if (!st) return sendJson(res, 401, { error: 'auth required' })
    /* polling client already has this revision — skip the payload */
    const raw = url.searchParams.get('rev')
    const since = raw === null ? NaN : Number(raw)
    if (Number.isFinite(since) && since === st.rev)
      return sendJson(res, 200, { rev: st.rev, unchanged: true })
    return sendJson(res, 200, st)
  }
  if (p === '/api/blog-read' && req.method === 'POST') {
    if (!wantsJson(req)) return sendJson(res, 415, { error: 'content-type must be application/json' })
    const user = readerUser(req)
    if (!user || !getReadState(user)) return sendJson(res, 401, { error: 'auth required' })
    let body
    try {
      body = JSON.parse((await readBody(req, 512 * 1024)) || '{}')
    } catch {
      return sendJson(res, 400, { error: 'bad json' })
    }
    const n = foldReadOps(user, body)
    if (n) saveReadState(user)
    return sendJson(res, 200, { ok: true, applied: n, rev: getReadState(user).rev })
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

  /* one member's message translations — the thread's per-message toggle
     (search-db.md §7 item 8). This is exactly the text the routed EN search
     index embeds, served read-only from message_trans: the same ja→en rows
     the user would otherwise only reach through search. Stale rows (the
     Japanese was edited after translating) are withheld — a translation must
     always describe the bubble it sits under; the boot filler re-translates
     them and the next request picks them up. `src` rides along so the UI can
     name the model that produced the text (gemma4 backfill vs fugumt filler). */
  if (p.startsWith('/api/translations/')) {
    let slug
    try {
      slug = decodeURIComponent(p.slice('/api/translations/'.length)).replace(/\/$/, '')
    } catch {
      return sendJson(res, 400, { error: 'bad slug' })
    }
    if (!slug) return sendJson(res, 400, { error: 'member slug required' })
    const db = getFeedDb()
    if (!db) return sendJson(res, 503, { error: 'search DB not built yet' })
    try {
      const rows = db
        .prepare(
          `SELECT m.msg_id AS id, t.body_en AS en, t.src AS src
             FROM messages m JOIN message_trans t ON t.message_rowid = m.rowid
            WHERE m.slug = ? AND t.body_md5 IS m.body_md5 AND length(trim(t.body_en)) > 0
            ORDER BY m.msg_id`,
        )
        .all(slug)
      return sendJson(res, 200, {
        slug,
        translations: Object.fromEntries(rows.map((r) => [String(r.id), { en: r.en, src: r.src }])),
      })
    } catch (e) {
      say(`! /api/translations failed (${e.message})`)
      return sendJson(res, 503, { error: 'translations unavailable' })
    }
  }

  /* shared group Digest feed (v16 notable_months): month-grouped happening
     storylines with cross-month attachments folded in. Public like the
     digests. ?month=YYYY-MM returns that month (empty storylines when none);
     optional ?site=<site> filters storylines to one group. */
  if (p === '/api/digests/notable') {
    const qp = new URL(req.url, 'http://x').searchParams
    const rawMonth = qp.get('month')
    const rawSite = qp.get('site')
    let month = null
    if (rawMonth != null && rawMonth !== '') {
      month = normalizeMonthParam(rawMonth)
      if (!month) return sendJson(res, 400, { error: 'bad month (expected YYYY-MM)' })
    }
    const site = rawSite != null && rawSite.trim() !== '' ? rawSite.trim().toLowerCase() : null
    let payload
    try {
      payload = notableApi.getNotable({ month, site })
    } catch (e) {
      say(`! /api/digests/notable failed (${e.message})`)
      return sendJson(res, 503, { error: 'notables unavailable' })
    }
    if (!payload) return sendJson(res, 200, emptyNotablePayload())
    return sendJson(res, 200, payload)
  }

  /* shared AI digests + member card for one member (docs/digests.md §3):
     read from the v15 tables; absent DB = empty payload, read failure = 503.
     Public like the blog archive it summarizes (needsAuth leaves it open). */
  if (p.startsWith('/api/digests/member/')) {
    const key = memberKeyFromDigestPath(p)
    if (!key) return sendJson(res, 400, { error: 'bad member key' })
    let payload
    try {
      payload = digestApi.getMemberDigest(key)
    } catch (e) {
      say(`! /api/digests/member failed (${e.message})`)
      return sendJson(res, 503, { error: 'digests unavailable' })
    }
    return sendJson(res, 200, payload ?? emptyDigestPayload())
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
    /* Occurrences of the reader's preferred name in a message query stand for
       the app's %%% placeholder — rewrite at request time, before the cache
       key, so no per-user index (or reindex) is needed. Surrounding text and
       whitespace stay literal; blog-only search is untouched. */
    const reader = sessionUser(req)
    const effectiveRaw = readerNameQuery(raw, reader ? resolvedDisplayName(reader) : '', scope)
    const nameQuery = effectiveRaw !== raw
    const t0 = Date.now()
    /* Tier 1 gate (docs/perf-audit.md §4): cache → singleflight → semaphore.
       Identical queries share one computation, repeats answer from a 10-minute
       LRU, and past the queue the request is refused with 429 + Retry-After
       instead of starving every other route for 10 s. */
    let payload
    try {
      const r = await searchGate.run(
        searchKey({ q: effectiveRaw, type: scope, member: memberKey, site, limit }),
        () => {
          syncSearchMembers()
          return searchPool.run({ raw: effectiveRaw, limit, scope, memberKey, site, t0 })
        },
      )
      payload = r.source === 'computed' ? r.value : { ...r.value, took_ms: Date.now() - t0, cached: true }
      /* a rewritten name query has no meaningful semantic form (the embedding
         would search for the literal placeholder) — exact hits only */
      if (nameQuery) payload = { ...payload, related: [] }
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
       newest-first (the official app's list view). ?month=YYYY-MM narrows
       the list (and its total/pagination) to one month; months always lists
       the member's full month counts for the post sidebar picker. */
    const monthParam = q.get('month')
    if (monthParam != null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam))
      return sendJson(res, 400, { error: 'month must be YYYY-MM' })
    const rows = filterBlogMonth(list.rows, monthParam)
    const { total, page } = blogPage(rows, { offset, limit, order: q.get('order') === 'asc' ? 'asc' : 'desc' })
    return sendJson(res, 200, {
      key,
      member: list.member,
      site: list.site,
      total,
      entries: page,
      months: blogMonths(list.rows),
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
  /* spawn + warm the search workers now: the models are ~2 s of load and the
     first visitor would otherwise pay it inside the only search slot */
  syncSearchMembers()
  searchPool.start()
  searchPool.warm()
  const watching = watchMedia()
  if (!watching) {
    // no fs-watch available (network volume etc.) — rebuild periodically as a
    // fallback; build-index skips the write when nothing changed, so clients
    // only reload if the archive content actually moved
    say('falling back to a 6h rebuild interval')
    setInterval(buildIndex, 6 * 60 * 60 * 1000).unref()
  }
})
