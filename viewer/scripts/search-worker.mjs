/* search-worker.mjs — runs the search off the request thread.

   Why a thread and not just cheaper queries (docs/perf-audit.md §3.5, §4
   Tier 2): a search is 0.25 s (CJK) to 0.8 s (EN-routed) of *synchronous*
   work — FTS, a brute-force KNN over the site-partitioned vectors, and ONNX
   inference. The search gate (Tier 1) bounds how many run and stops the
   pile-up, but each one still owns the only event loop while it runs, so every
   other route waits: four simultaneous searches held /api/index for 10.2 s
   before the gate, and a single CJK search still cost readers ~0.15 s after
   it. Here the computation happens on its own thread, so the HTTP thread only
   awaits a message and the reader path never waits for search at all.

   The worker owns everything the search needs: one read-only DB handle
   (revalidated per query by search-core), and the four model sessions
   (kuromoji, granite, bge-small, ms-marco). Nothing is shared with the main
   thread, so no locking and no transferable buffers — the payload is plain
   JSON-able data and structured-clones in well under a millisecond.

   Protocol (postMessage):
     → { id, type: 'search', params }   params = { raw, limit, scope, memberKey, site, t0 }
     → { type: 'members', members }     the index.json bySlug directory, as entries
     → { type: 'warm' }                 load the models now (boot, after the build)
     → { type: 'ping' }
     ← { id, ok: true, payload }        the /api/search body
     ← { id, ok: false, error }         { message, code }
     ← { type: 'log', message }         forwarded to the server's log
     ← { type: 'members-ok', count }
     ← { type: 'pong' }
*/
import { parentPort } from 'node:worker_threads'
import { createSearchCore } from './search-core.mjs'

/* the member directory is pushed by the server (it owns the built index); it is
   only used for display names, avatars and the romanized fallback */
let memberMap = new Map()
const core = createSearchCore({
  dbPath: process.env.DB_PATH || '/data/db/index.sqlite',
  busyMs: Number(process.env.SEARCH_BUSY_MS) || 5000,
  log: (message) => parentPort.postMessage({ type: 'log', message: String(message) }),
  memberMap: () => memberMap,
})

parentPort.on('message', async (msg) => {
  try {
    if (msg.type === 'search') {
      /* t0 travels with the request so took_ms reports what the user waited
         for, queue time in the main thread included */
      const payload = await core.run(msg.params)
      parentPort.postMessage({ id: msg.id, ok: true, payload })
      return
    }
    if (msg.type === 'members') {
      memberMap = new Map(msg.members.map((m) => [m.slug, m]))
      parentPort.postMessage({ type: 'members-ok', count: memberMap.size })
      return
    }
    if (msg.type === 'warm') {
      await core.warm()
      parentPort.postMessage({ type: 'warmed' })
      return
    }
    if (msg.type === 'ping') {
      parentPort.postMessage({ type: 'pong' })
      return
    }
    if (msg.type === 'close') {
      core.close()
      process.exit(0)
    }
    parentPort.postMessage({ type: 'log', message: `! search worker: unknown message ${msg.type}` })
  } catch (e) {
    if (msg.id != null) parentPort.postMessage({ id: msg.id, ok: false, error: { message: String(e?.message ?? e), code: e?.code } })
    else parentPort.postMessage({ type: 'log', message: `! search worker: ${e?.message ?? e}` })
  }
})
