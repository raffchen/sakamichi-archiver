/* search-pool.mjs — a small pool of search worker threads (main-thread side).

   The search itself runs in scripts/search-worker.mjs; this module owns the
   workers: spawn lazily, dispatch each search to the least-busy one, push the
   member directory and the warm-up request, and survive a worker dying. Why a
   thread at all: search is 0.25-0.8 s of synchronous work, so running it on the
   request thread blocked every other route (docs/perf-audit.md §3.5/§4).

   Failure model: a worker that exits, errors, or exceeds `timeoutMs` fails its
   in-flight searches (the caller answers `available: false`, which the client
   already handles) and is dropped; the next search spawns a fresh one. Nothing
   here retries a failed search — a retry would double a heavy computation that
   just proved it cannot complete.

   `spawn` is injected so the pool can be tested without real threads; in
   production it is () => new Worker(new URL('./search-worker.mjs', import.meta.url)). */

export function createSearchPool({ size = 1, spawn, timeoutMs = 120_000, log = () => {} } = {}) {
  if (typeof spawn !== 'function') throw new Error('createSearchPool: spawn is required')
  const maxSize = Math.max(1, size)
  const slots = [] // { worker, pending: Map<id, { resolve, reject, timer }>, alive }
  let nextId = 1
  let membersMsg = null // last directory pushed, replayed to new workers
  const counters = { spawned: 0, died: 0, timeouts: 0, searches: 0 }

  const settleAll = (slot, err) => {
    for (const [, p] of slot.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    slot.pending.clear()
  }

  const drop = (slot, reason) => {
    if (!slot.alive) return
    slot.alive = false
    const i = slots.indexOf(slot)
    if (i >= 0) slots.splice(i, 1)
    counters.died++
    log(`! search worker ${reason} — ${slot.pending.size} in-flight search(es) failed, will respawn on demand`)
    settleAll(slot, Object.assign(new Error(`search worker ${reason}`), { code: 'SEARCH_WORKER_LOST' }))
    try {
      slot.worker.terminate?.()
    } catch {}
  }

  const makeSlot = () => {
    const worker = spawn()
    const slot = { worker, pending: new Map(), alive: true }
    counters.spawned++
    worker.on('message', (msg) => {
      if (msg && msg.type === 'log') {
        log(msg.message)
        return
      }
      if (msg && msg.type === 'members-ok') return
      if (msg && msg.type === 'warmed') return
      if (msg && msg.type === 'pong') return
      if (msg && msg.id != null) {
        const p = slot.pending.get(msg.id)
        if (!p) return
        slot.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.ok) p.resolve(msg.payload)
        else p.reject(Object.assign(new Error(msg.error?.message ?? 'search failed'), { code: msg.error?.code }))
      }
    })
    worker.on('error', (e) => drop(slot, `crashed (${e?.message ?? e})`))
    worker.on('exit', (code) => {
      if (slot.alive) drop(slot, `exited (${code})`)
    })
    if (membersMsg) worker.postMessage(membersMsg)
    slots.push(slot)
    return slot
  }

  const pick = () => {
    if (!slots.length) return makeSlot()
    /* an idle worker takes it; otherwise grow the pool up to `size`; only when
       every worker is busy and the pool is full does the least-busy one get a
       second search queued behind its current one (the gate normally keeps
       concurrency at the pool size, so that is the shutdown/race case) */
    const idle = slots.find((s) => s.pending.size === 0)
    if (idle) return idle
    if (slots.length < maxSize) return makeSlot()
    return slots.reduce((best, s) => (s.pending.size < best.pending.size ? s : best), slots[0])
  }

  /** Run one search. Resolves to the /api/search payload. */
  const run = (params) => {
    const slot = pick()
    const id = nextId++
    counters.searches++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        counters.timeouts++
        /* a synchronous native call cannot be cancelled: the only way out of a
           hung search is to lose the thread, which rejects every search on it
           (this one included) through drop → settleAll */
        drop(slot, `timed out after ${timeoutMs} ms`)
      }, timeoutMs)
      timer.unref?.()
      slot.pending.set(id, { resolve, reject, timer })
      try {
        slot.worker.postMessage({ id, type: 'search', params })
      } catch (e) {
        drop(slot, `unusable (${e?.message ?? e})`)
      }
    })
  }

  /** Push the member directory (slug → { name, roman, site, avatar }). */
  const setMembers = (members) => {
    membersMsg = { type: 'members', members }
    for (const s of slots) {
      try {
        s.worker.postMessage(membersMsg)
      } catch {}
    }
  }

  /** Load the models in every live worker (boot, after the index build). */
  const warm = () => {
    for (const s of slots) {
      try {
        s.worker.postMessage({ type: 'warm' })
      } catch {}
    }
  }

  /** Spawn eagerly so `warm()` has someone to talk to. */
  const start = () => {
    while (slots.length < maxSize) makeSlot()
  }

  const close = () => {
    for (const s of slots.slice()) {
      s.alive = false
      try {
        s.worker.postMessage({ type: 'close' })
      } catch {}
      try {
        s.worker.terminate?.()
      } catch {}
    }
    slots.length = 0
  }

  return {
    run,
    setMembers,
    warm,
    start,
    close,
    stats: () => ({ ...counters, size: slots.length, target: maxSize, pending: slots.reduce((n, s) => n + s.pending.size, 0) }),
  }
}
