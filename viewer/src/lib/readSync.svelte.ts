/* Reader-state sync — the phase-2 plumbing shared by BOTH read trackers:
   the blog read/unread sets (lib/blogRead.svelte.ts) and the talk side's
   per-member seen markers (store.svelte.ts). localStorage stays the working
   copy — everything works with the server unreachable, and anonymous
   visitors never sync at all (the endpoint rides the login boundary; a
   public deployment can't show or take your marks).

   Sync is OPS-BASED, not blob-replace: each mutation records an op and a
   debounced flush POSTs batches to /api/blog-read, where the server FOLDS
   them into its stored state. Fold-not-replace is what makes two devices
   safe: reads union forever (blog marks; seen markers only advance), and
   unmarks are explicit ops the server can apply, so out-of-order merges
   can't lose the other device's progress.

   Merging a server GET response back into local state is delegated to
   REGISTERED handlers (registerMerge) — each tracker folds its own shape,
   writing state directly so a merge never echoes back as ops.

   Pulling is a POLL, not a one-shot: ops already reach the server within a
   second, but the other device's progress would otherwise only land on a
   page load. A 30 s tick (matching the /api/version poll in main.ts) keeps
   the two sides converging while the app stays open, and the revision
   short-circuit makes an unchanged tick nearly free. */

import { auth } from './auth.svelte'

export type ReadOp =
  | { t: 'read'; k: string; id: number } // blog post read
  | { t: 'unread'; k: string; id: number } // blog post marked unread
  | { t: 'all'; k: string } // blog member marked all-read (wildcard)
  | { t: 'restore'; k: string; all: boolean; r: number[]; u: number[]; p: Record<string, number> } // undo a read-state change
  | { t: 'progress'; k: string; id: number; pct: number } // blog scroll depth
  | { t: 'seen'; k: string; at: string } // talk member seen through `at` (ISO UTC)

let started = false // init ran (or was declined for anon)
let syncOn = false // flips false again if the server proves to have no endpoint (dev)
let ops: ReadOp[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setTimeout> | null = null
let pulling = false // a pull is in flight — never stack them
let lastRev: number | null = null // server revision already merged into local state

const mergers: ((j: unknown) => void)[] = []

/** register a handler that folds a /api/blog-read GET response into local
    state (called once per fresh module load, from the tracker's module scope) */
export function registerMerge(fn: (j: unknown) => void) {
  mergers.push(fn)
}

/* exposed for tests only */
export const pendingOpsForTests = (): readonly ReadOp[] => ops

export function recordOp(op: ReadOp) {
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
    restore: { k: string; all: boolean; r: number[]; u: number[]; p: Record<string, number> }[]
    progress: Record<string, Record<string, number>>
    seen: Record<string, string>
  } = { read: [], unread: [], all: [], restore: [], progress: {}, seen: {} }
  for (const o of batch) {
    if (o.t === 'read') body.read.push([o.k, o.id])
    else if (o.t === 'unread') body.unread.push([o.k, o.id])
    else if (o.t === 'all') body.all.push(o.k)
    else if (o.t === 'restore') body.restore.push({ k: o.k, all: o.all, r: o.r, u: o.u, p: o.p })
    else if (o.t === 'seen') body.seen[o.k] = o.at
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

/* one server→local merge. Sends the revision already held, so an unchanged
   tick costs a tiny `{rev, unchanged}` reply instead of the whole sidecar. */
async function pullServerState() {
  if (!syncOn || pulling) return
  pulling = true
  try {
    /* never merge over unsent work: a local read folded against the other
       device's tombstone (or the reverse) would flicker until the queued op
       lands. Flush first, and skip the tick if the queue is still full —
       offline, so the POST retry owns it and there's nothing to merge into */
    if (ops.length) await flushOps()
    if (!syncOn || ops.length) return
    const r = await fetch(lastRev == null ? '/api/blog-read' : `/api/blog-read?rev=${lastRev}`)
    if (r.status === 404) {
      syncOn = false // dev server / old image: no endpoint — stay browser-local
      return
    }
    if (!r.ok) return
    const j = (await r.json()) as { rev?: unknown; unchanged?: unknown }
    if (typeof j?.rev === 'number' && Number.isFinite(j.rev)) lastRev = j.rev
    if (j?.unchanged === true) return
    for (const merge of mergers) merge(j)
  } catch {
    /* offline — local state stands; the next tick retries */
  } finally {
    pulling = false
  }
}

/* 30 s matches the /api/version poll in main.ts. Hidden tabs keep re-arming
   but don't fetch — becoming visible pulls immediately (visibilitychange),
   which is the case that matters on a phone (unlock, app switch). */
const POLL_MS = 30_000
function schedulePoll() {
  if (pollTimer || !syncOn) return
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollTick()
  }, POLL_MS)
}
async function pollTick() {
  if (!syncOn) return
  if (document.visibilityState === 'visible') await pullServerState()
  schedulePoll()
}

/* listener refs kept so stopReadSync can detach them (tests, logout) */
const onPageHide = () => void flushOps()
const onOnline = () => void flushOps()
const onVisible = () => {
  if (document.visibilityState === 'visible') void pullServerState()
}

/* called once App's auth check resolves: sync for sessions the server
   considers authed (or when no gate is configured — a passwordless box is
   private anyway); anonymous visitors on a gated deployment stay local */
export async function initReadSync() {
  if (started) return
  if (auth.required && !auth.authed) return
  started = true
  syncOn = true
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  await pullServerState()
  schedulePoll()
}

/* stop polling and detach listeners — tests, and a logout that doesn't
   reload (init may run again afterwards: `started` is cleared) */
export function stopReadSync() {
  started = false
  syncOn = false
  pulling = false
  lastRev = null
  if (pollTimer) clearTimeout(pollTimer)
  if (flushTimer) clearTimeout(flushTimer)
  if (retryTimer) clearTimeout(retryTimer)
  pollTimer = flushTimer = retryTimer = null
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', onVisible)
}
