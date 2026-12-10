/* Bounded-concurrency helper for the index build (docs/search-db.md §7.1/E36).

   The ja→en filler used to await one request at a time while the llama.cpp
   sidecar runs `-np 4` slots, so three of them sat idle: measured on the NAS,
   4 concurrent requests are ~2x the throughput of 1 (E31/E32 — E2B 28.9 → 57.4
   src chars/s on CPU, 32.7 → 66.6 on the iGPU).

   Why not `Promise.all`: the build commits translations in chunks as they
   arrive (a killed build keeps finished work) and a 200-post batch must not
   buffer every completion in memory. So this yields each result as it settles.

   Why a queue and not `Promise.race(inFlight)`: racing a Set loses a result
   whenever two workers settle in the same tick — the loser has already been
   removed from the set by its own cleanup handler before the next race reads
   it. Every settled result goes into `queue` instead, and the consumer drains
   that. */

/**
 * Run `worker(item)` over `items` with at most `limit` in flight, yielding
 * `{ item, res, error }` in completion order. A worker that throws does not
 * take the pool down — its item comes back with `error` set.
 *
 * @template T, R
 * @param {Iterable<T>} items
 * @param {number} limit  max concurrent workers (clamped to >= 1)
 * @param {(item: T) => Promise<R>} worker
 * @returns {AsyncGenerator<{item: T, res?: R, error?: unknown}>}
 */
export async function* mapPool(items, limit, worker) {
  const size = Math.max(1, Math.floor(Number(limit)) || 1)
  const queue = []
  let live = 0
  let exhausted = false
  let wake = null

  const notify = () => {
    if (!wake) return
    const w = wake
    wake = null
    w()
  }

  const fill = () => {
    while (!exhausted && live < size) {
      const next = it.next()
      if (next.done) {
        exhausted = true
        break
      }
      live++
      run(next.value)
    }
    if (exhausted && live === 0) notify()
  }

  const run = async (item) => {
    let out
    try {
      out = { item, res: await worker(item) }
    } catch (error) {
      out = { item, error }
    }
    live--
    queue.push(out)
    notify()
    fill() // a slot freed — start the next item without waiting for the consumer
  }

  const it = items[Symbol.iterator]()
  fill()
  for (;;) {
    while (queue.length) yield queue.shift()
    if (exhausted && live === 0) return
    await new Promise((r) => {
      wake = r
    })
  }
}
