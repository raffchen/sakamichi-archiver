/* Blog read/unread tracking — per-post read sets + scroll-depth progress,
   persisted to localStorage (browser-local by design: the Blog tab is
   publicly browsable when the login gate is on, so read state must never
   live server-side where a visitor could see or disturb it).

   Model, per member key (the directory name under media/blogs/):
   - `read`     — the set of post ids marked read. Auto-marked when a post's
     scroll depth reaches READ_PCT (95%), or by the manual toggle /
     mark-all-read. Stored RANGE-COMPRESSED ("102301,102305,102310-102318").
     Blog post ids are the site's own (sparse, non-sequential), so ranges
     mostly collapse nothing — they're cheap insurance, not the main win.
   - `allRead`  — wildcard members ("mark all read"): EVERY post reads
     without materializing thousands of unknown ids. An `unread` exception
     set holds the posts the user re-marked unread afterwards, so the
     wildcard stays tiny and unread counts stay exact (total − exceptions).
   - `progress` — in-progress scroll depth per post (0-99), DELETED the
     moment the post reads. In-progress posts aren't in the read set, so
     they naturally count as unread — no double-counting anywhere.

   A post id absent from all of this is UNREAD — which is also exactly what
   newly archived posts are, so "new posts arrive unread" falls out of the
   model for free. Unread count per member = total (the index's
   BlogMemberInfo.count) − read count; the directory computes it without
   fetching any post lists.

   Reactivity: the exported maps are Svelte 5 $state. Mutations REPLACE the
   member's entry (new Set / new object) rather than mutating in place, so
   any $derived reading them re-runs. */

import { auth } from './auth.svelte'

const KEY = 'sakamichi-viewer:blog-read'
const VERSION = 1

/* scroll depth (as a percentage of max scroll) at which a post reads */
export const READ_PCT = 95

/* ids are inconsistent at runtime: _blogs.json (and thus the list API)
   carries them as STRINGS, while ui.blogPost is a NUMBER (blogHash
   Number()s the hash param). Set/Map lookups don't coerce, so a string
   "51687" would miss a stored 51687 — normalize to a number at every
   boundary here instead of trusting each call site. */
const normId = (id: number | string): number | null => {
  const n = Number(id)
  return Number.isFinite(n) ? n : null
}

/* ---------- range codec: sorted unique number[] <-> "a-b,c" ---------- */

export function encodeRanges(ids: number[]): string {
  const sorted = [...new Set(ids)].sort((a, b) => a - b)
  const parts: string[] = []
  let i = 0
  while (i < sorted.length) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`)
    i = j + 1
  }
  return parts.join(',')
}

export function decodeRanges(s: string): number[] {
  const out: number[] = []
  for (const part of s.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim())
    if (!m) continue // junk segment: skip rather than throw
    const a = Number(m[1])
    const b = m[2] ? Number(m[2]) : a
    if (b < a || b - a > 10_000_000) continue // corrupt or absurd range: skip
    for (let n = a; n <= b; n++) out.push(n)
  }
  return out
}

/* ---------- load / save ---------- */

type StoredMember = { r: string; u?: string; p?: Record<string, number> }
type Stored = { v: number; members: Record<string, StoredMember> }

function loadStored(): Stored {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (j?.v !== VERSION || typeof j.members !== 'object' || !j.members)
      return { v: VERSION, members: {} }
    const members: Stored['members'] = {}
    for (const [k, m] of Object.entries(j.members)) {
      const raw = m as StoredMember
      if (typeof raw?.r !== 'string') continue
      /* progress entries below 1% aren't kept (see setBlogProgress), and
         READ_PCT+ ones shouldn't exist (they'd have read the post) */
      const p: Record<string, number> = {}
      if (raw.p && typeof raw.p === 'object')
        for (const [id, pct] of Object.entries(raw.p))
          if (/^\d+$/.test(id) && typeof pct === 'number' && pct >= 1 && pct < READ_PCT) p[id] = pct
      members[k] = {
        r: raw.r,
        ...(raw.u ? { u: raw.u } : {}),
        ...(Object.keys(p).length ? { p } : {}),
      }
    }
    return { v: VERSION, members }
  } catch {
    return { v: VERSION, members: {} } // nothing stored, junk, or private mode
  }
}

const initial = loadStored()

/* per-member read sets, decoded once from the compressed strings */
let readMap = $state<Record<string, Set<number>>>(
  Object.fromEntries(
    Object.entries(initial.members)
      .filter(([, m]) => m.r !== '*')
      .map(([k, m]) => [k, new Set(decodeRanges(m.r))]),
  ),
)
/* wildcard ("mark all read") members + their unread exceptions */
let allReadSet = $state<Set<string>>(
  new Set(Object.entries(initial.members).filter(([, m]) => m.r === '*').map(([k]) => k)),
)
let unreadExMap = $state<Record<string, Set<number>>>(
  Object.fromEntries(
    Object.entries(initial.members)
      .filter(([, m]) => m.r === '*' && m.u)
      .map(([k, m]) => [k, new Set(decodeRanges(m.u!))]),
  ),
)
/* in-progress scroll depth: memberKey -> postId -> pct (1..READ_PCT-1) */
let progressMap = $state<Record<string, Record<string, number>>>(
  Object.fromEntries(
    Object.entries(initial.members)
      .filter(([, m]) => m.p && Object.keys(m.p).length)
      .map(([k, m]) => [k, { ...m.p! }]),
  ),
)

let saveTimer: ReturnType<typeof setTimeout> | null = null

function persist() {
  try {
    const members: Stored['members'] = {}
    for (const k of new Set([...Object.keys(readMap), ...allReadSet, ...Object.keys(progressMap)])) {
      const m: StoredMember = allReadSet.has(k)
        ? { r: '*', ...(unreadExMap[k]?.size ? { u: encodeRanges([...unreadExMap[k]]) } : {}) }
        : { r: encodeRanges([...(readMap[k] ?? [])]) }
      const p = progressMap[k]
      if (p && Object.keys(p).length) m.p = p
      members[k] = m
    }
    /* a member with nothing read and nothing in progress drops out, so the
       blob never grows past the members the user actually touched */
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, members }))
  } catch {
    /* private mode / quota — tracking just won't survive reloads */
  }
}

/* scroll updates arrive per-frame during a read; coalesce them into one
   storage write per quiet 400ms. Explicit user actions save immediately. */
function persistDebounced() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    persist()
  }, 400)
}

/* ---------- queries ---------- */

export const isBlogRead = (key: string, id: number | string): boolean => {
  const nid = normId(id)
  if (nid == null) return false
  return allReadSet.has(key)
    ? !(unreadExMap[key]?.has(nid) ?? false)
    : (readMap[key]?.has(nid) ?? false)
}

/* in-progress scroll depth, or null when the post isn't mid-read */
export const blogProgress = (key: string, id: number | string): number | null => {
  const nid = normId(id)
  return nid == null ? null : (progressMap[key]?.[String(nid)] ?? null)
}

/* how many of the member's posts are read, given their total post count
   (the index's BlogMemberInfo.count) — no post list needed */
export const blogReadCount = (key: string, total: number): number =>
  allReadSet.has(key) ? total - (unreadExMap[key]?.size ?? 0) : (readMap[key]?.size ?? 0)

/* unread count; in-progress posts aren't in the read set, so they read
   as unread */
export const blogUnreadCount = (key: string, total: number): number =>
  Math.max(0, total - blogReadCount(key, total))

/* aggregate progress across members (BlogMemberInfo rows) — the directory
   strip's "read / total" */
export function blogReadStats(members: { key: string; count: number }[]): {
  read: number
  total: number
} {
  let read = 0
  let total = 0
  for (const b of members) {
    read += blogReadCount(b.key, b.count)
    total += b.count
  }
  return { read, total }
}

/* ---------- mutations ---------- */

function dropProgress(key: string, id: number | string) {
  const nid = normId(id)
  if (nid == null || progressMap[key]?.[String(nid)] === undefined) return
  const p = { ...progressMap[key] }
  delete p[String(nid)]
  progressMap[key] = p
}

function persistNow() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  persist()
}

/* the one mutation shared by the auto-read (95%) and the manual toggle's
   "mark read" side — covers both the per-set and wildcard shapes */
function readOne(key: string, id: number | string) {
  const nid = normId(id)
  if (nid == null) return
  if (allReadSet.has(key)) {
    const ex = unreadExMap[key]
    if (ex?.has(nid)) {
      const next = new Set(ex)
      next.delete(nid)
      unreadExMap[key] = next
    }
  } else {
    const set = new Set(readMap[key] ?? [])
    set.add(nid)
    readMap[key] = set
  }
  dropProgress(key, id)
  persistNow()
  recordOp({ t: 'read', k: key, id: nid })
}

/* manual "mark unread" — works against both shapes: removes from a plain
   set, or adds to the wildcard member's unread exceptions (and resets any
   scroll progress, so the post starts fresh next time) */
export function markBlogUnread(key: string, id: number | string) {
  const nid = normId(id)
  if (nid == null) return
  if (allReadSet.has(key)) {
    const ex = new Set(unreadExMap[key] ?? [])
    ex.add(nid)
    unreadExMap[key] = ex
  } else {
    const set = new Set(readMap[key] ?? [])
    /* deleting an id that wasn't read changes nothing in the set — but the
       progress reset below still matters ("start this post fresh") */
    set.delete(nid)
    readMap[key] = set
  }
  dropProgress(key, id)
  persistNow()
  recordOp({ t: 'unread', k: key, id: nid })
}

/* manual "mark read" — the toggle's other side (idempotent) */
export function markBlogRead(key: string, id: number | string) {
  if (isBlogRead(key, id)) {
    dropProgress(key, id) // still clear any stale in-progress entry
    persistNow()
    return
  }
  readOne(key, id)
}

/* scroll depth update from the post view. >= READ_PCT marks the post read
   (and drops its progress entry); anything below records the depth so a
   reopen can resume. Values <1 aren't worth a row — treat as untouched. */
export function setBlogProgress(key: string, id: number | string, pct: number) {
  const nid = normId(id)
  if (nid == null) return
  if (pct >= READ_PCT) {
    if (!isBlogRead(key, nid)) readOne(key, nid)
    return
  }
  if (pct < 1) return
  const p = { ...(progressMap[key] ?? {}) }
  p[String(nid)] = Math.min(pct, READ_PCT - 0.5)
  progressMap[key] = p
  persistDebounced()
  recordOp({ t: 'progress', k: key, id: nid, pct: Math.min(pct, READ_PCT - 0.5) })
}

/* every post of the member reads — the "I just turned this on over an
   existing archive" seed. Uses the wildcard (the ids aren't known to the
   client without fetching every page) and clears the member's progress. */
export function markAllBlogRead(key: string) {
  allReadSet.add(key)
  if (unreadExMap[key]?.size) {
    const rest = { ...unreadExMap }
    delete rest[key]
    unreadExMap = rest
  }
  if (progressMap[key]) {
    const rest = { ...progressMap }
    delete rest[key]
    progressMap = rest
  }
  persistNow()
  recordOp({ t: 'all', k: key })
}

/* ---------- phase 2: server sync (authenticated sessions only) ----------

   localStorage stays the working copy — everything works with the server
   unreachable, and anonymous visitors never sync at all (the endpoint rides
   the login boundary; a public deployment can't show or take your marks).
   Sync is OPS-BASED, not blob-replace: each mutation records an op and a
   debounced flush POSTs batches to /api/blog-read, where the server FOLDS
   them into its stored state. Fold-not-replace is what makes two devices
   safe: reads are unioned forever, and "mark unread" is an explicit op the
   server can apply against either shape (plain set or wildcard + exception),
   so out-of-order merges can't lose the other device's check-offs. */

type ReadOp =
  | { t: 'read'; k: string; id: number }
  | { t: 'unread'; k: string; id: number }
  | { t: 'all'; k: string }
  | { t: 'progress'; k: string; id: number; pct: number }

let syncOn = false // flips false again if the server proves to have no endpoint (dev)
let ops: ReadOp[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null

/* exposed for tests only */
export const pendingOpsForTests = (): readonly ReadOp[] => ops

function recordOp(op: ReadOp) {
  if (!syncOn) return
  ops.push(op)
  scheduleFlush()
}

function scheduleFlush() {
  if (flushTimer || retryTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushOps()
  }, 800) // coalesce bursts (e.g. reading straight through a feed)
}

async function flushOps() {
  if (!syncOn || !ops.length) return
  const batch = ops
  ops = []
  const body: {
    read: [string, number][]
    unread: [string, number][]
    all: string[]
    progress: Record<string, Record<string, number>>
  } = { read: [], unread: [], all: [], progress: {} }
  for (const o of batch) {
    if (o.t === 'read') body.read.push([o.k, o.id])
    else if (o.t === 'unread') body.unread.push([o.k, o.id])
    else if (o.t === 'all') body.all.push(o.k)
    else (body.progress[o.k] ??= {})[String(o.id)] = o.pct
  }
  try {
    const r = await fetch('/api/blog-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (r.status === 404) {
      syncOn = false // dev server / old image: no endpoint — stay browser-local
      return
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
  } catch {
    ops = [...batch, ...ops] // put the batch back, order intact, retry later
    if (!retryTimer)
      retryTimer = setTimeout(() => {
        retryTimer = null
        flushOps()
      }, 5000)
  }
}

/* fold a server GET response INTO the local state — union everywhere, and
   progress takes the deeper of the two depths. Direct state writes (not the
   mark* functions) so merging never generates ops back to the server. */
export function mergeServerState(members: Record<string, unknown>) {
  for (const [k, raw] of Object.entries(members ?? {})) {
    const m = raw as { all?: unknown; u?: unknown; r?: unknown; p?: Record<string, number> }
    if (!m || typeof m !== 'object') continue
    if (m.all) {
      allReadSet.add(k)
      const ex = Array.isArray(m.u) ? m.u.filter((x): x is number => Number.isFinite(x as number)) : []
      if (ex.length) unreadExMap[k] = new Set([...(unreadExMap[k] ?? []), ...ex])
    } else if (Array.isArray(m.r) && m.r.length) {
      const ids = m.r.filter((x): x is number => Number.isFinite(x as number))
      if (ids.length) readMap[k] = new Set([...(readMap[k] ?? []), ...ids])
    }
    if (m.p && typeof m.p === 'object') {
      const merged = { ...(progressMap[k] ?? {}) }
      for (const [id, pct] of Object.entries(m.p)) {
        const p = Number(pct)
        if (/^\d+$/.test(id) && Number.isFinite(p) && p >= 1)
          merged[id] = Math.max(merged[id] ?? 0, p)
      }
      if (Object.keys(merged).length) progressMap[k] = merged
    }
  }
  persistNow()
}

/* called once App's auth check resolves: sync for sessions the server
   considers authed (or when no gate is configured — a passwordless box is
   private anyway); anonymous visitors on a gated deployment stay local */
export async function initBlogReadSync() {
  if (syncOn) return
  if (auth.required && !auth.authed) return
  syncOn = true
  try {
    const r = await fetch('/api/blog-read')
    if (r.status === 404) {
      syncOn = false // dev server / old image: no endpoint
      return
    }
    if (r.ok) mergeServerState(((await r.json()) as { members?: Record<string, unknown> }).members ?? {})
  } catch {
    /* offline — local state stands; ops still flow (and retry) on mutation */
  }
  window.addEventListener('pagehide', () => void flushOps())
  window.addEventListener('online', () => void flushOps())
}
