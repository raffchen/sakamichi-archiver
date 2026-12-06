/* search-gate.mjs — bounds concurrent search work, coalesces identical
   queries, and caches recent answers.

   Why this exists (docs/perf-audit.md §3.5): a search costs 0.5 s (CJK path)
   to 1.5 s (EN-routed, cross-encoder) of *blocked* event loop — FTS, a
   brute-force KNN over 211k vectors, and ONNX inference, all synchronous in
   the single request thread. There was no limit on how many could be in
   flight, so four simultaneous searches stalled every other route on the site
   (feed 4.8 s, /api/index 10.2 s, health 6.9 s) and two reader VUs completed
   zero iterations in 20 s.

   Three cheap mechanisms, in the order they are consulted:

     1. LRU cache — repeat queries (a shared link is mostly the same query
        typed by different people) answer in ~1 ms.
     2. singleflight — identical queries already running share one promise, so
        a burst of N becomes one computation plus N-1 awaits.
     3. semaphore + bounded queue — at most `concurrency` searches compute at
        once; the rest wait their turn, and past `queueMax` the gate rejects
        with SEARCH_BUSY so the caller can answer 429 + Retry-After instead of
        letting the work pile up.

   The gate never runs fn() itself in parallel with another: `concurrency`
   above 1 is only useful once search leaves the request thread (Tier 2 in the
   audit), because today each run blocks the loop anyway. */

/** Cache/coalesce key. Only the arguments that change the answer belong here —
 *  `limit` is included because it truncates the result set. */
export function searchKey({ q, type = null, member = null, site = null, limit = 30 }) {
  return `${limit}\u0000${type ?? ''}\u0000${member ?? ''}\u0000${site ?? ''}\u0000${q}`
}

/** Thrown (rejected) when the queue is full. `retryAfterS` is a hint for the
 *  HTTP layer's Retry-After header. */
export class SearchBusyError extends Error {
  constructor(retryAfterS = 2) {
    super('search is busy')
    this.name = 'SearchBusyError'
    this.code = 'SEARCH_BUSY'
    this.retryAfterS = retryAfterS
  }
}

export function createSearchGate({
  concurrency = 1,
  queueMax = 8,
  ttlMs = 10 * 60_000,
  maxEntries = 200,
  now = Date.now,
} = {}) {
  if (concurrency < 1) throw new Error('createSearchGate: concurrency must be >= 1')
  const cache = new Map() // key → { at, value }, Map order doubles as LRU order
  const inflight = new Map() // key → Promise<{ value, source }>
  const queue = []
  let active = 0
  const counters = { hits: 0, coalesced: 0, computed: 0, queued: 0, rejected: 0, failed: 0 }

  const cacheGet = (key) => {
    const e = cache.get(key)
    if (!e) return undefined
    if (now() - e.at > ttlMs) {
      cache.delete(key)
      return undefined
    }
    cache.delete(key) // re-insert: freshest at the tail
    cache.set(key, e)
    return e.value
  }
  const cacheSet = (key, value) => {
    cache.delete(key)
    cache.set(key, { at: now(), value })
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value)
  }
  const pump = () => {
    while (active < concurrency && queue.length) {
      const exec = queue.shift()
      active++
      exec()
    }
  }

  /**
   * Run fn() under the gate. Resolves { value, source } where source is
   * 'cache' | 'coalesced' | 'computed'; rejects with SearchBusyError when the
   * queue is full, or with whatever fn() rejected with.
   */
  const run = (key, fn) => {
    const cached = cacheGet(key)
    if (cached !== undefined) {
      counters.hits++
      return Promise.resolve({ value: cached, source: 'cache' })
    }
    const pending = inflight.get(key)
    if (pending) {
      counters.coalesced++
      /* a distinct promise so the caller can tell it rode along (the listener
         and the computation see the same value) */
      return pending.then((r) => ({ ...r, source: 'coalesced' }))
    }
    if (active >= concurrency && queue.length >= queueMax) {
      counters.rejected++
      return Promise.reject(new SearchBusyError())
    }

    const promise = new Promise((resolve, reject) => {
      const exec = () => {
        let p
        try {
          p = Promise.resolve(fn())
        } catch (e) {
          p = Promise.reject(e)
        }
        p.then(
          (value) => {
            cacheSet(key, value)
            counters.computed++
            resolve({ value, source: 'computed' })
          },
          (e) => {
            counters.failed++
            reject(e)
          },
        ).finally(() => {
          active--
          inflight.delete(key)
          pump()
        })
      }
      if (active < concurrency) {
        active++
        exec()
      } else {
        counters.queued++
        queue.push(exec)
      }
    })
    inflight.set(key, promise)
    return promise
  }

  return {
    run,
    /** Snapshot for logging/tests. `cache` is the live entry count, `queue`
     *  the number still waiting. */
    stats: () => ({ ...counters, cache: cache.size, queue: queue.length, active }),
    size: () => cache.size,
    clear: () => {
      cache.clear()
    },
  }
}
