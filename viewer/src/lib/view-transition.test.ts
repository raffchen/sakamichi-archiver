import { afterEach, describe, expect, it, vi } from 'vitest'
import { runViewTransition, supportsViewTransitions } from './view-transition.svelte'

/* the app's routing wrapper: what has to hold is "the state change always
   happens, the animation only when the browser and the user allow it, and a
   parse that lands on the same screen leaves nothing to animate". */

type FakeVt = {
  skipTransition: ReturnType<typeof vi.fn>
  updateCallbackDone: Promise<void>
  finished: Promise<void>
}

function stubStart(): {
  start: ReturnType<typeof vi.fn>
  vts: FakeVt[]
  run: () => void
  finish: () => Promise<void>
} {
  const vts: FakeVt[] = []
  let pending: (() => void) | null = null
  let settle: (() => void) | null = null
  const start = vi.fn((cb: () => void) => {
    const vt: FakeVt = {
      skipTransition: vi.fn(),
      updateCallbackDone: Promise.resolve(),
      finished: new Promise<void>((r) => (settle = r)),
    }
    vts.push(vt)
    pending = cb
    return vt
  })
  ;(document as any).startViewTransition = start
  /* the snapshot waits for the update callback, exactly like the real API */
  return {
    start,
    vts,
    run: () => pending?.(),
    finish: async () => {
      settle?.()
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

afterEach(() => {
  delete (document as any).startViewTransition
  delete document.documentElement.dataset.vtDir
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('view transitions', () => {
  it('runs the state change alone when the browser has no API', () => {
    expect(supportsViewTransitions()).toBe(false)
    const apply = vi.fn()
    runViewTransition(apply)
    expect(apply).toHaveBeenCalledOnce()
  })

  it('runs the state change alone when motion is reduced', async () => {
    const { start } = stubStart()
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    vi.resetModules()
    const fresh = await import('./view-transition.svelte')
    const apply = vi.fn()
    fresh.runViewTransition(apply)
    expect(apply).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
  })

  it('applies the change inside the transition and animates it', async () => {
    const { start, vts, run } = stubStart()
    let screen = 'thread'
    const apply = vi.fn(() => {
      screen = 'blog'
    })
    runViewTransition(apply, { key: () => screen })
    expect(start).toHaveBeenCalledOnce()
    expect(apply).not.toHaveBeenCalled() // deferred to the snapshot callback
    run()
    expect(apply).toHaveBeenCalledOnce()
    await Promise.resolve()
    await Promise.resolve()
    expect(vts[0]!.skipTransition).not.toHaveBeenCalled()
  })

  it('skips the animation when the parse lands on the same screen', async () => {
    const { vts, run } = stubStart()
    const key = vi.fn(() => 'thread')
    runViewTransition(() => {}, { key })
    run()
    await Promise.resolve()
    await Promise.resolve()
    expect(vts[0]!.skipTransition).toHaveBeenCalledOnce()
  })

  it('skips the animation when another layer owns the change', async () => {
    const { vts, run } = stubStart()
    runViewTransition(() => {}, { key: () => 'thread', skip: () => true })
    run()
    await Promise.resolve()
    await Promise.resolve()
    expect(vts[0]!.skipTransition).toHaveBeenCalledOnce()
  })

  it('skips a transition still running before starting the next', () => {
    const { vts, run } = stubStart()
    runViewTransition(() => {}, { key: () => 'a' })
    run()
    runViewTransition(() => {}, { key: () => 'b' })
    expect(vts[0]!.skipTransition).toHaveBeenCalled()
    expect(vts).toHaveLength(2)
  })

  it('publishes the travel direction for the CSS and clears it after', async () => {
    const { run, finish } = stubStart()
    runViewTransition(() => {}, { key: () => 'blog', direction: () => 'fwd' })
    run()
    expect(document.documentElement.dataset.vtDir).toBe('fwd')
    await finish()
    expect(document.documentElement.dataset.vtDir).toBeUndefined()
  })

  it('clears a stale direction when the parse does not travel', async () => {
    const { run, finish } = stubStart()
    document.documentElement.dataset.vtDir = 'fwd'
    runViewTransition(() => {}, { key: () => 'thread', direction: () => null })
    run()
    expect(document.documentElement.dataset.vtDir).toBeUndefined()
    await finish()
  })
})
