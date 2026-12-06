// @vitest-environment node
/* search-pool.test.mjs — the main-thread side of the search worker pool
   (docs/perf-audit.md §4, Tier 2). What matters is the failure behavior: a
   worker that dies must fail its in-flight searches (the route then answers
   available:false) and must not be reused, and it must not take the process
   with it. `spawn` is injected so these run without real threads. */
import { describe, expect, it } from 'vitest'
import { createSearchPool } from './search-pool.mjs'

const fakeWorker = () => {
  const handlers = {}
  const sent = []
  const w = {
    sent,
    terminated: 0,
    postMessage: (msg) => sent.push(msg),
    on: (evt, fn) => {
      ;(handlers[evt] ??= []).push(fn)
    },
    terminate: () => {
      w.terminated++
    },
    emit: (evt, arg) => (handlers[evt] ?? []).forEach((fn) => fn(arg)),
    /* reply to the last search message, as the real worker would */
    reply: (id, payload) => w.emit('message', { id, ok: true, payload }),
    fail: (id, message) => w.emit('message', { id, ok: false, error: { message } }),
  }
  return w
}

describe('search-pool', () => {
  it('spawns lazily and dispatches one search per worker', async () => {
    const workers = []
    const pool = createSearchPool({ size: 1, spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    expect(workers.length).toBe(0)
    const p = pool.run({ raw: 'x' })
    expect(workers.length).toBe(1)
    const sent = workers[0].sent.at(-1)
    expect(sent).toMatchObject({ type: 'search', params: { raw: 'x' } })
    workers[0].reply(sent.id, { available: true, exact: [], related: [] })
    await expect(p).resolves.toEqual({ available: true, exact: [], related: [] })
    expect(pool.stats()).toMatchObject({ spawned: 1, searches: 1, pending: 0 })
  })

  it('spreads searches over the pool and reuses the least busy worker', async () => {
    const workers = []
    const pool = createSearchPool({ size: 2, spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    const a = pool.run({ raw: 'a' })
    const b = pool.run({ raw: 'b' })
    expect(workers.length).toBe(2)
    expect(workers[0].sent.at(-1).params.raw).toBe('a')
    expect(workers[1].sent.at(-1).params.raw).toBe('b')
    const c = pool.run({ raw: 'c' }) // both busy → least busy is the first
    expect(workers[0].sent.filter((m) => m.type === 'search').length).toBe(2)
    workers[0].reply(...[workers[0].sent.find((m) => m.type === 'search' && m.params.raw === 'a').id, 'A'])
    workers[1].reply(workers[1].sent.at(-1).id, 'B')
    const cId = workers[0].sent.at(-1).id
    workers[0].reply(cId, 'C')
    await expect(Promise.all([a, b, c])).resolves.toEqual(['A', 'B', 'C'])
  })

  it('a worker crash fails its in-flight search and the next search respawns', async () => {
    const workers = []
    const logs = []
    const pool = createSearchPool({ size: 1, log: (m) => logs.push(m), spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    const first = pool.run({ raw: 'crash' })
    workers[0].emit('exit', 139)
    await expect(first).rejects.toMatchObject({ code: 'SEARCH_WORKER_LOST' })
    expect(logs.join('\n')).toMatch(/crashed|exited/)
    expect(pool.stats()).toMatchObject({ died: 1, size: 0 })
    const second = pool.run({ raw: 'retry' })
    expect(workers.length).toBe(2)
    workers[1].reply(workers[1].sent.at(-1).id, { ok: true })
    await expect(second).resolves.toEqual({ ok: true })
  })

  it('a search error from the worker rejects that search only', async () => {
    const workers = []
    const pool = createSearchPool({ size: 1, spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    const a = pool.run({ raw: 'bad' })
    const b = pool.run({ raw: 'good' })
    const [ma, mb] = workers[0].sent.filter((m) => m.type === 'search')
    workers[0].fail(ma.id, 'kaboom')
    await expect(a).rejects.toThrow('kaboom')
    workers[0].reply(mb.id, 'fine')
    await expect(b).resolves.toBe('fine')
    expect(pool.stats().died).toBe(0) // a failed search is not a dead worker
  })

  it('a hung search times out and takes the worker down with it', async () => {
    const workers = []
    const pool = createSearchPool({ size: 1, timeoutMs: 20, spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    const p = pool.run({ raw: 'hang' })
    await expect(p).rejects.toMatchObject({ code: 'SEARCH_WORKER_LOST' })
    expect(workers[0].terminated).toBe(1)
    expect(pool.stats()).toMatchObject({ timeouts: 1, died: 1 })
  })

  it('replays the member directory to workers spawned later, and warm reaches live ones', () => {
    const workers = []
    const pool = createSearchPool({ size: 1, spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    pool.setMembers([{ slug: 'a', name: 'A' }])
    pool.start()
    expect(workers[0].sent[0]).toMatchObject({ type: 'members', members: [{ slug: 'a', name: 'A' }] })
    pool.warm()
    expect(workers[0].sent.at(-1)).toEqual({ type: 'warm' })
    /* a worker spawned after the push still gets the directory */
    const sizeTwo = createSearchPool({ size: 2, spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    sizeTwo.setMembers([{ slug: 'b' }])
    sizeTwo.start()
    expect(workers.at(-1).sent[0]).toMatchObject({ type: 'members', members: [{ slug: 'b' }] })
  })

  it('forwards worker log lines to the server log', () => {
    const workers = []
    const logs = []
    const pool = createSearchPool({ size: 1, log: (m) => logs.push(m), spawn: () => (workers.push(fakeWorker()), workers.at(-1)) })
    pool.run({ raw: 'x' })
    workers[0].emit('message', { type: 'log', message: 'rerank: top 20 of 416 reranked in 460ms' })
    expect(logs).toEqual(['rerank: top 20 of 416 reranked in 460ms'])
  })
})
