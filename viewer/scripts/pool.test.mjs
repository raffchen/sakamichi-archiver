// @vitest-environment node
/* pool.mjs — bounded concurrency for the filler. The property that matters is
   the cap (the sidecar's slot count is the whole point), then that nothing is
   dropped or double-run, and that one bad item cannot wedge the batch. */
import { describe, expect, it } from 'vitest'
import { mapPool } from './pool.mjs'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

describe('mapPool', () => {
  it('never runs more than `limit` workers at once', async () => {
    let live = 0
    let peak = 0
    const items = Array.from({ length: 20 }, (_, i) => i)
    for await (const _ of mapPool(items, 4, async (i) => {
      live++
      peak = Math.max(peak, live)
      await tick(2 + (i % 3))
      live--
      return i * 2
    })) void _
    expect(peak).toBe(4)
  })

  it('yields every item exactly once, with its result', async () => {
    const items = Array.from({ length: 11 }, (_, i) => i)
    const seen = new Map()
    for await (const { item, res } of mapPool(items, 3, async (i) => `r${i}`)) seen.set(item, res)
    expect(seen.size).toBe(items.length)
    for (const i of items) expect(seen.get(i)).toBe(`r${i}`)
  })

  it('yields in completion order, not submit order', async () => {
    const order = []
    for await (const { item } of mapPool([30, 1, 20, 2], 4, async (ms) => {
      await tick(ms)
      return ms
    })) order.push(item)
    expect(order).toEqual([1, 2, 20, 30])
  })

  it('isolates a throwing worker instead of failing the batch', async () => {
    const got = []
    for await (const { item, res, error } of mapPool([1, 2, 3, 4], 2, async (i) => {
      if (i === 2) throw new Error('boom')
      return i
    })) got.push({ item, res, error: error?.message })
    got.sort((a, b) => a.item - b.item)
    expect(got).toEqual([
      { item: 1, res: 1, error: undefined },
      { item: 2, res: undefined, error: 'boom' },
      { item: 3, res: 3, error: undefined },
      { item: 4, res: 4, error: undefined },
    ])
  })

  it('clamps a nonsense limit to 1 (sequential) instead of hanging', async () => {
    for (const limit of [0, -2, Number.NaN, undefined]) {
      let live = 0
      let peak = 0
      const out = []
      for await (const { res } of mapPool([1, 2, 3], limit, async (i) => {
        live++
        peak = Math.max(peak, live)
        await tick(1)
        live--
        return i
      })) out.push(res)
      expect(peak).toBe(1)
      expect(out).toEqual([1, 2, 3])
    }
  })

  it('handles an empty list and a limit larger than the list', async () => {
    const empty = []
    for await (const x of mapPool([], 4, async () => 1)) empty.push(x)
    expect(empty).toEqual([])
    const all = []
    for await (const { res } of mapPool([1, 2], 99, async (i) => i)) all.push(res)
    expect(all).toEqual([1, 2])
  })

  it('starts each worker lazily, so a slow first item does not block the rest', async () => {
    const started = []
    const it = mapPool([100, 1, 1, 1], 2, async (ms) => {
      started.push(ms)
      await tick(ms)
      return ms
    })[Symbol.asyncIterator]()
    /* pull one result: the pool must have started the second slot already, it
       must not be waiting for the slow first item to finish first */
    await it.next()
    expect(started.length).toBeGreaterThanOrEqual(2)
    for (;;) {
      const { done } = await it.next()
      if (done) break
    }
    expect(started.length).toBe(4)
  })
})
