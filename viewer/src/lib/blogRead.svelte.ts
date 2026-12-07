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

import { recordOp, registerMerge } from './readSync.svelte'
import { IS_GUEST, guestBlogReadKeys, legacyKey, scopedKey } from './readerScope'

const BASE = 'blog-read'
const KEY = scopedKey(BASE)
const LEGACY = legacyKey(BASE)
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

/* range codec: sorted unique number[] <-> "a-b,c" */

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

/* load / save */

type StoredMember = { r: string; u?: string; p?: Record<string, number> }
type Stored = { v: number; members: Record<string, StoredMember> }

/** load one stored namespace; null when absent/invalid (private mode too) */
function loadStored(key = KEY): Stored | null {
  try {
    const j = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (j?.v !== VERSION || typeof j.members !== 'object' || !j.members) return null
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
    return null
  }
}

/* Guest scope migrates the pre-accounts key into the guest namespace at load;
   a logged-in account does not fall back — its legacy data is adopted by
   adoptGuestBlogRead() instead (so both sources are merged once, in order). */
let initial = loadStored()
if (!initial && IS_GUEST) {
  initial = loadStored(LEGACY)
  if (initial) {
    try {
      localStorage.setItem(KEY, JSON.stringify(initial))
      localStorage.removeItem(LEGACY)
    } catch {
      /* private mode — keep using the in-memory copy */
    }
  }
}
initial ??= { v: VERSION, members: {} }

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

/* queries */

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

/* first-unread jump

   Walk a list OLDEST-FIRST (the ?order=asc page order) in pages and stop
   at the first post that isn't read. The target is the oldest unread
   wherever it sits: a fully-read streak (or a mark-all, or newer posts
   wearing in-progress chips) further up the archive doesn't move it —
   in-progress posts aren't in the read set, so they read as unread and
   remain valid targets. Read state is local (this module's maps), so the
   walk is pure network reads. Returns the hit's id, its optional member
   key (feed rows carry one; member-list rows don't need it), and its
   0-based position in the ascending order (the caller derives the page
   from it), or null when everything is read. */
export async function findFirstUnread(
  isUnread: (row: { id: number | string; key?: string }) => boolean,
  fetchPage: (offset: number, limit: number) => Promise<{ id: number | string; key?: string }[]>,
  limit = 200,
): Promise<{ id: number | string; key?: string; index: number } | null> {
  for (let offset = 0; ; offset += limit) {
    const entries = await fetchPage(offset, limit)
    for (let i = 0; i < entries.length; i++)
      if (isUnread(entries[i])) return { ...entries[i], index: offset + i }
    if (entries.length < limit) return null
  }
}

/* the member-list flavor: one member's list, read state keyed by it */
export async function findOldestUnreadBlogPost(
  key: string,
  fetchPage: (offset: number, limit: number) => Promise<{ id: number | string }[]>,
  limit = 200,
): Promise<{ id: number | string; index: number } | null> {
  const hit = await findFirstUnread((row) => !isBlogRead(key, row.id), fetchPage, limit)
  return hit ? { id: hit.id, index: hit.index } : null
}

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

/* snapshots (L4 undo)

   Bulk actions can be undone exactly. Capture the affected members' internal
   shape (wildcard, plain read set, wildcard exceptions and scroll progress)
   before the action; restoring it is a local replacement plus one `restore`
   sync op so another device converges on the same undo. */
export type BlogReadSnapshot = Record<
  string,
  { all: boolean; read: number[]; unread: number[]; progress: Record<string, number> }
>

export function snapshotBlogRead(keys: Iterable<string>): BlogReadSnapshot {
  const out: BlogReadSnapshot = {}
  for (const key of new Set(keys)) {
    out[key] = {
      all: allReadSet.has(key),
      read: [...(readMap[key] ?? [])],
      unread: [...(unreadExMap[key] ?? [])],
      progress: { ...(progressMap[key] ?? {}) },
    }
  }
  return out
}

export function restoreBlogRead(snapshot: BlogReadSnapshot): void {
  const nextRead = { ...readMap }
  const nextAll = new Set(allReadSet)
  const nextUnread = { ...unreadExMap }
  const nextProgress = { ...progressMap }

  for (const [key, snap] of Object.entries(snapshot)) {
    delete nextRead[key]
    nextAll.delete(key)
    delete nextUnread[key]
    delete nextProgress[key]
    if (snap.all) nextAll.add(key)
    else if (snap.read.length) nextRead[key] = new Set(snap.read)
    if (snap.unread.length) nextUnread[key] = new Set(snap.unread)
    if (Object.keys(snap.progress).length) nextProgress[key] = { ...snap.progress }
  }

  readMap = nextRead
  allReadSet = nextAll
  unreadExMap = nextUnread
  progressMap = nextProgress
  persistNow()

  for (const [key, snap] of Object.entries(snapshot)) {
    recordOp({
      t: 'restore',
      k: key,
      all: snap.all,
      r: snap.read,
      u: snap.unread,
      p: snap.progress,
    })
  }
}

/* mutations */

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
  /* reassign, don't .add(): the reactive set must be replaced for the live
     strip/dot readers to re-run (a Set-mutation on the $state proxy doesn't
     propagate — the member list's "mark all" silently stale-updated) */
  const next = new Set(allReadSet)
  next.add(key)
  allReadSet = next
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

/* server sync (phase 2)

   The ops pipeline, flush, and init live in lib/readSync.svelte.ts (shared
   with the talk side's seen markers); this module registers its own merge
   handler and emits ops from its mutations. Fold-not-replace keeps two
   devices safe: reads are unioned forever, and "mark unread" is an explicit
   op the server can apply against either shape (plain set or wildcard +
   exception), so out-of-order merges can't lose the other device's
   check-offs. */

/* fold a server GET response INTO the local state — union everywhere, and
   progress takes the deeper of the two depths. Direct state writes (not the
   mark* functions) so merging never generates ops back to the server.

   `u` needs shape-dependent handling: for a wildcard member it lists unread
   EXCEPTIONS (union them in), for a plain member it's TOMBSTONES — ids the
   user unmarked on another device — which must be SUBTRACTED from the local
   read set, because a pure union could never propagate a removal (device B
   merged the read, device A unmarked, B's union kept it read forever). */
export function mergeServerState(members: Record<string, unknown>) {
  const nums = (v: unknown): number[] =>
    Array.isArray(v) ? v.filter((x): x is number => Number.isFinite(x as number)) : []
  /* `u` ids void scroll progress too: the server deletes a post's progress
     when it's unmarked, so a surviving `u` entry means any progress THIS
     device still holds for it is stale (same union-can't-revoke problem as
     the read set — device B kept showing a 70% chip on an unread post). */
  const voidProgress = (k: string, ids: number[]) => {
    if (!ids.length || !progressMap[k]) return
    const merged = { ...progressMap[k] }
    let changed = false
    for (const id of ids) {
      if (String(id) in merged) {
        delete merged[String(id)]
        changed = true
      }
    }
    if (changed) progressMap[k] = merged
  }
  for (const [k, raw] of Object.entries(members ?? {})) {
    const m = raw as { all?: unknown; u?: unknown; r?: unknown; p?: Record<string, number> }
    if (!m || typeof m !== 'object') continue
    const uIds = nums(m.u)
    if (m.all) {
      if (!allReadSet.has(k)) {
        const next = new Set(allReadSet)
        next.add(k)
        allReadSet = next // reassign — a Set .add() doesn't propagate reactively
      }
      if (uIds.length) {
        unreadExMap[k] = new Set([...(unreadExMap[k] ?? []), ...uIds])
        voidProgress(k, uIds)
      }
    } else {
      const ids = nums(m.r)
      if (ids.length || uIds.length) {
        if (allReadSet.has(k)) {
          /* this device reads the whole member: server tombstones are just
             more unread exceptions here */
          if (uIds.length) {
            unreadExMap[k] = new Set([...(unreadExMap[k] ?? []), ...uIds])
            voidProgress(k, uIds)
          }
        } else {
          const merged = new Set([...(readMap[k] ?? []), ...ids])
          for (const x of uIds) merged.delete(x) // tombs beat the union
          readMap[k] = merged
          voidProgress(k, uIds)
        }
      }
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

/* stored guest shape (range strings) -> mergeServerState's array shape */
function storedMembersForMerge(members: Stored['members']): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, m] of Object.entries(members)) {
    const u = decodeRanges(m.u ?? '')
    out[k] = m.r === '*'
      ? { all: 1, u, ...(m.p ? { p: m.p } : {}) }
      : { r: decodeRanges(m.r), u, ...(m.p ? { p: m.p } : {}) }
  }
  return out
}

/* the same stored guest state as ops, so the server also receives progress
   that was made before the reader had an account */
function emitAdoptedOps(members: Stored['members']): void {
  for (const [k, m] of Object.entries(members)) {
    if (m.r === '*') {
      recordOp({ t: 'all', k })
    } else {
      for (const id of decodeRanges(m.r)) recordOp({ t: 'read', k, id })
    }
    for (const id of decodeRanges(m.u ?? '')) recordOp({ t: 'unread', k, id })
    for (const [id, pct] of Object.entries(m.p ?? {})) {
      const n = Number(id)
      if (/^\d+$/.test(id) && Number.isFinite(n) && pct >= 1 && pct < READ_PCT)
        recordOp({ t: 'progress', k, id: n, pct })
    }
  }
}

/** One-time guest → account adoption (called after initReadSync, so the ops
    queue is live). Both the new guest namespace and the pre-accounts key are
    folded in; the guest keys are cleared afterwards. */
export function adoptGuestBlogRead(): void {
  for (const key of guestBlogReadKeys()) {
    const j = loadStored(key)
    if (!j) continue
    mergeServerState(storedMembersForMerge(j.members))
    emitAdoptedOps(j.members)
  }
  try {
    for (const key of guestBlogReadKeys()) localStorage.removeItem(key)
  } catch {
    /* private mode — nothing to clear */
  }
}

registerMerge((j) => mergeServerState(((j as { members?: Record<string, unknown> }) ?? {}).members ?? {}))
