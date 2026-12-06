// @vitest-environment node
/* search-gate.test.mjs — the search concurrency gate (docs/perf-audit.md §4,
   Tier 1). The gate is what stands between "one user searching" and "the whole
   site stops": these tests pin the three mechanisms (cache, singleflight,
   semaphore) and the refusal path, because each of them is silent when wrong —
   a broken singleflight just makes the stall four times longer, a broken cache
   serves a stale query, a broken semaphore returns busy to everyone. */
import { describe, expect, it } from 'vitest'
import { createSearchGate, searchKey, SearchBusyError } from './search-gate.mjs'

const defer = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('searchKey', () => {
  it('separates the arguments that change the answer', () => {
    const base = { q: 'sakura', type: 'blog', member: null, site: 'nogizaka46', limit: 30 }
    const keys = new Set([
      searchKey(base),
      searchKey({ ...base, q: 'sakuraa' }),
      searchKey({ ...base, type: 'message' }),
      searchKey({ ...base, member: 'member_a' }),
      searchKey({ ...base, site: 'sakurazaka46' }),
      searchKey({ ...base, limit: 10 }),
    ])
    expect(keys.size).toBe(6)
  })

  it('is insensitive to null vs omitted optionals', () => {
    expect(searchKey({ q: 'x' })).toBe(searchKey({ q: 'x', type: null, member: null, site: null }))
  })
})

describe('semaphore', () => {
  it('runs one at a time at concurrency 1, in FIFO order', async () => {
    const gate = createSearchGate({ concurrency: 1 })
    const order = []
    let active = 0
    let peak = 0
    const job = (name, ms) => async () => {
      active++
      peak = Math.max(peak, active)
      order.push(name)
      await new Promise((r) => setTimeout(r, ms))
      active--
      return name
    }
    const all = await Promise.all([
      gate.run('a', job('a', 5)),
      gate.run('b', job('b', 1)),
      gate.run('c', job('c', 1)),
    ])
    expect(peak).toBe(1)
    expect(order).toEqual(['a', 'b', 'c'])
    expect(all.map((r) => r.value)).toEqual(['a', 'b', 'c'])
    expect(all.every((r) => r.source === 'computed')).toBe(true)
    expect(gate.stats()).toMatchObject({ computed: 3, queued: 2, active: 0, queue: 0 })
  })

  it('allows `concurrency` in flight and no more', async () => {
    const gate = createSearchGate({ concurrency: 2 })
    let active = 0
    let peak = 0
    const job = () => async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 3))
      active--
    }
    await Promise.all([1, 2, 3, 4].map((i) => gate.run(`k${i}`, job())))
    expect(peak).toBe(2)
  })
})

describe('singleflight', () => {
  it('coalesces identical queries into one computation', async () => {
    const gate = createSearchGate({ concurrency: 4 })
    const d = defer()
    let calls = 0
    const fn = () => {
      calls++
      return d.promise
    }
    const p1 = gate.run('same', fn)
    const p2 = gate.run('same', fn)
    const p3 = gate.run('same', fn)
    await tick()
    d.resolve({ hits: [1] })
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    expect(calls).toBe(1)
    expect([r1.source, r2.source, r3.source]).toEqual(['computed', 'coalesced', 'coalesced'])
    expect(r2.value).toEqual({ hits: [1] })
    expect(gate.stats().coalesced).toBe(2)
  })

  it('does not coalesce different queries', async () => {
    const gate = createSearchGate({ concurrency: 4 })
    let calls = 0
    await Promise.all([
      gate.run('a', async () => ++calls),
      gate.run('b', async () => ++calls),
    ])
    expect(calls).toBe(2)
  })

  it('a failure reaches every waiter and is not cached', async () => {
    const gate = createSearchGate({ concurrency: 2 })
    const d = defer()
    let calls = 0
    const fn = () => {
      calls++
      return d.promise
    }
    const p1 = gate.run('boom', fn)
    const p2 = gate.run('boom', fn)
    d.reject(new Error('kaboom'))
    await expect(p1).rejects.toThrow('kaboom')
    await expect(p2).rejects.toThrow('kaboom')
    expect(calls).toBe(1)
    expect(gate.size()).toBe(0)
    /* the gate is usable again afterwards (a retry recomputes) */
    const again = await gate.run('boom', async () => 'ok')
    expect(again.value).toBe('ok')
    expect(gate.stats().failed).toBe(1)
  })
})

describe('cache', () => {
  it('a repeat query answers from the cache without calling fn', async () => {
    const gate = createSearchGate()
    let calls = 0
    const first = await gate.run('q', async () => ({ n: ++calls }))
    const second = await gate.run('q', async () => ({ n: ++calls }))
    expect(first.source).toBe('computed')
    expect(second.source).toBe('cache')
    expect(second.value).toEqual({ n: 1 })
    expect(calls).toBe(1)
    expect(gate.stats().hits).toBe(1)
  })

  it('honours the TTL', async () => {
    let clock = 1000
    const gate = createSearchGate({ ttlMs: 500, now: () => clock })
    let calls = 0
    await gate.run('q', async () => ++calls)
    clock += 499
    expect((await gate.run('q', async () => ++calls)).source).toBe('cache')
    clock += 2 // 501 ms after the write
    expect((await gate.run('q', async () => ++calls)).source).toBe('computed')
    expect(calls).toBe(2)
  })

  it('evicts the least recently used entry', async () => {
    let clock = 0
    const gate = createSearchGate({ maxEntries: 2, now: () => clock++ })
    await gate.run('a', async () => 'A')
    await gate.run('b', async () => 'B')
    await gate.run('a', async () => 'A2') // refresh 'a' → 'b' is now oldest
    await gate.run('c', async () => 'C') // evicts 'b'
    expect(gate.size()).toBe(2)
    expect((await gate.run('a', async () => 'A3')).value).toBe('A')
    expect((await gate.run('b', async () => 'B2')).value).toBe('B2')
  })

  it('does not cache a falsy result twice (null/0 are legitimate values)', async () => {
    const gate = createSearchGate()
    let calls = 0
    const fn = async () => {
      calls++
      return null
    }
    await gate.run('n', fn)
    await gate.run('n', fn)
    expect(calls).toBe(1)
  })
})

describe('refusal', () => {
  it('rejects with SEARCH_BUSY once the queue is full, without running fn', async () => {
    const gate = createSearchGate({ concurrency: 1, queueMax: 2 })
    const d = defer()
    let calls = 0
    const fn = () => {
      calls++
      return d.promise
    }
    const running = gate.run('k0', fn) // occupies the slot
    const q1 = gate.run('k1', fn) // queued
    const q2 = gate.run('k2', fn) // queued — queue now full
    await expect(gate.run('k3', fn)).rejects.toBeInstanceOf(SearchBusyError)
    await expect(gate.run('k3', fn)).rejects.toMatchObject({ code: 'SEARCH_BUSY', retryAfterS: 2 })
    expect(calls).toBe(1)
    expect(gate.stats()).toMatchObject({ rejected: 2, queue: 2, active: 1 })
    d.resolve('done')
    await Promise.all([running, q1, q2])
    expect(calls).toBe(3)
  })

  it('queueMax 0 refuses every request beyond the slots', async () => {
    const gate = createSearchGate({ concurrency: 1, queueMax: 0 })
    const d = defer()
    const running = gate.run('a', () => d.promise)
    await expect(gate.run('b', async () => 1)).rejects.toMatchObject({ code: 'SEARCH_BUSY' })
    d.resolve(1)
    await running
  })
})
