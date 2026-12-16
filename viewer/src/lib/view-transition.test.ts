import { afterEach, describe, expect, it, vi } from 'vitest'

/* the app's routing wrapper: what has to hold is "the state change always
   happens, the animation only when the browser and the user allow it, and a
   parse that lands on the same screen leaves nothing to animate".

   The module holds the running transition in a module variable, so every test
   imports a fresh copy (vi.resetModules + import) — otherwise the "one
   transition at a time" guard would see the previous test's transition. */

type Mod = typeof import('./view-transition.svelte')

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

/* a fresh module instance per test (matchMedia is read at import time) */
async function load(opts: { reduced?: boolean } = {}): Promise<Mod> {
  if (opts.reduced) {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
  }
  vi.resetModules()
  return import('./view-transition.svelte')
}

afterEach(() => {
  delete (document as any).startViewTransition
  delete document.documentElement.dataset.vtDir
  delete document.documentElement.dataset.vtRoute
  delete document.documentElement.dataset.vtKind
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('view transitions', () => {
  it('runs the state change alone when the browser has no API', async () => {
    const { runViewTransition, supportsViewTransitions } = await load()
    expect(supportsViewTransitions()).toBe(false)
    expect(typeof runViewTransition).toBe('function')
    const apply = vi.fn()
    runViewTransition(apply)
    expect(apply).toHaveBeenCalledOnce()
  })

  it('runs the state change alone when motion is reduced', async () => {
    const { start } = stubStart()
    const { runViewTransition, canAnimate } = await load({ reduced: true })
    expect(canAnimate()).toBe(false)
    const apply = vi.fn()
    runViewTransition(apply)
    expect(apply).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
  })

  it('applies the change inside the transition and animates it', async () => {
    const { start, vts, run } = stubStart()
    const { runViewTransition } = await load()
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
    const { runViewTransition } = await load()
    const key = vi.fn(() => 'thread')
    runViewTransition(() => {}, { key })
    run()
    await Promise.resolve()
    await Promise.resolve()
    expect(vts[0]!.skipTransition).toHaveBeenCalledOnce()
  })

  it('skips the animation when another layer owns the change', async () => {
    const { vts, run } = stubStart()
    const { runViewTransition } = await load()
    runViewTransition(() => {}, { key: () => 'thread', skip: () => true })
    run()
    await Promise.resolve()
    await Promise.resolve()
    expect(vts[0]!.skipTransition).toHaveBeenCalledOnce()
  })

  it('replaces a running route transition with the next navigation', async () => {
    const { vts, run } = stubStart()
    const { runViewTransition } = await load()
    runViewTransition(() => {}, { key: () => 'a' })
    run() // first transition's update callback ran; it is still animating
    let screen = 'b'
    const second = vi.fn(() => {
      screen = 'c'
    })
    runViewTransition(second, { key: () => screen })
    // the old snapshot is the live DOM (the screen the first parse painted),
    // so the replacement animates where the user just went
    expect(vts[0]!.skipTransition).toHaveBeenCalled()
    expect(vts).toHaveLength(2)
  })

  it('never supersedes a protected (media) transition', async () => {
    const { vts, run } = stubStart()
    const { runViewTransition } = await load()
    runViewTransition(() => {}, { key: () => 'a', protect: true })
    run()
    const second = vi.fn()
    /* the history pop that follows closing the viewer: a parse that lands on
       the screen already showing, arriving while the morph is still running */
    runViewTransition(second, { key: () => 'a' })
    expect(second).toHaveBeenCalledOnce()
    expect(vts).toHaveLength(1)
    expect(vts[0]!.skipTransition).not.toHaveBeenCalled()
  })

  it('publishes the travel direction for the CSS and clears it after', async () => {
    const { run, finish } = stubStart()
    const { runViewTransition } = await load()
    runViewTransition(() => {}, { key: () => 'blog', direction: () => 'fwd' })
    run()
    expect(document.documentElement.dataset.vtDir).toBe('fwd')
    await finish()
    expect(document.documentElement.dataset.vtDir).toBeUndefined()
  })

  it('clears a stale direction when the parse does not travel', async () => {
    const { run, finish } = stubStart()
    const { runViewTransition } = await load()
    document.documentElement.dataset.vtDir = 'fwd'
    runViewTransition(() => {}, { key: () => 'thread', direction: () => null })
    run()
    expect(document.documentElement.dataset.vtDir).toBeUndefined()
    await finish()
  })

  it('marks route transitions for the desktop shell CSS and clears after', async () => {
    const { run, finish } = stubStart()
    const { runViewTransition } = await load()
    runViewTransition(() => {}, { key: () => 'thread', route: true })
    // present before the old snapshot is taken
    expect(document.documentElement.dataset.vtRoute).toBe('1')
    run()
    await finish()
    expect(document.documentElement.dataset.vtRoute).toBeUndefined()
  })

  it('keeps the route flag off media transitions', async () => {
    const { run, finish } = stubStart()
    const { runViewTransition } = await load()
    document.documentElement.dataset.vtRoute = '1'
    document.documentElement.dataset.vtKind = 'site'
    runViewTransition(() => {}, { media: 'open' })
    expect(document.documentElement.dataset.vtRoute).toBeUndefined()
    expect(document.documentElement.dataset.vtKind).toBeUndefined()
    run()
    await finish()
    expect(document.documentElement.dataset.vtRoute).toBeUndefined()
  })

  it('marks a site switch for the wipe choreography before the snapshot and clears after', async () => {
    const { run, finish } = stubStart()
    const { runViewTransition } = await load()
    runViewTransition(() => {}, { key: () => 'home', route: true, kind: 'site' })
    expect(document.documentElement.dataset.vtRoute).toBe('1')
    expect(document.documentElement.dataset.vtKind).toBe('site')
    run()
    await finish()
    expect(document.documentElement.dataset.vtRoute).toBeUndefined()
    expect(document.documentElement.dataset.vtKind).toBeUndefined()
  })

  it('names the media source, hands the name over, and calls onFinish', async () => {
    const { vts, run, finish } = stubStart()
    const { runMediaTransition, MEDIA_NAME } = await load()
    const source = document.createElement('img')
    document.body.append(source)
    const onFinish = vi.fn()
    let viewerName = ''
    runMediaTransition(
      source,
      () => {
        // the new state's media takes the name; the source must not keep it
        viewerName = MEDIA_NAME
        expect(source.style.viewTransitionName).toBe('')
      },
      { onFinish },
    )
    // the old snapshot sees the source holding the name
    expect(source.style.viewTransitionName).toBe(MEDIA_NAME)
    run()
    expect(viewerName).toBe(MEDIA_NAME)
    expect(source.style.viewTransitionName).toBe('')
    expect(vts).toHaveLength(1)
    expect(onFinish).not.toHaveBeenCalled()
    await finish()
    expect(onFinish).toHaveBeenCalledOnce()
    source.remove()
  })

  it('runs a media open plainly when there is no source or no API', async () => {
    const { runMediaTransition } = await load()
    const apply = vi.fn()
    runMediaTransition(null, apply)
    expect(apply).toHaveBeenCalledOnce()
  })

  it('marks the media transition (and its direction) for the CSS, then clears it', async () => {
    const { run, finish } = stubStart()
    const { runViewTransition, runMediaTransition } = await load()
    const source = document.createElement('img')
    document.body.append(source)
    runMediaTransition(source, () => {})
    // the flag has to be on <html> before the old snapshot is taken
    expect(document.documentElement.dataset.vtMedia).toBe('open')
    run()
    await finish()
    expect(document.documentElement.dataset.vtMedia).toBeUndefined()

    // the close side sets its own value
    runViewTransition(() => {}, { media: 'close', protect: true })
    expect(document.documentElement.dataset.vtMedia).toBe('close')
    run()
    await finish()
    expect(document.documentElement.dataset.vtMedia).toBeUndefined()
    source.remove()
  })
})
