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
   writing state directly so a merge never echoes back as ops. */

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

/* called once App's auth check resolves: sync for sessions the server
   considers authed (or when no gate is configured — a passwordless box is
   private anyway); anonymous visitors on a gated deployment stay local */
export async function initReadSync() {
  if (started) return
  if (auth.required && !auth.authed) return
  started = true
  syncOn = true
  try {
    const r = await fetch('/api/blog-read')
    if (r.status === 404) {
      syncOn = false // dev server / old image: no endpoint
      return
    }
    if (r.ok) {
      const j = await r.json()
      for (const merge of mergers) merge(j)
    }
  } catch {
    /* offline — local state stands; ops still flow (and retry) on mutation */
  }
  window.addEventListener('pagehide', () => void flushOps())
  window.addEventListener('online', () => void flushOps())
}
