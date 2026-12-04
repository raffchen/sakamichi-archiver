import { afterEach, describe, expect, it, vi } from 'vitest'

describe('motion preference', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('reads prefers-reduced-motion and collapses durations', async () => {
    let change: ((e: { matches: boolean }) => void) | undefined
    const mql = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => {
        change = fn
      },
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => mql))

    const motion = await import('./motion.svelte')
    expect(motion.prefersReducedMotion()).toBe(true)
    expect(motion.motionDuration(200)).toBe(0)

    change?.({ matches: false })
    expect(motion.prefersReducedMotion()).toBe(false)
    expect(motion.motionDuration(200)).toBe(200)
  })

  it('treats a missing matchMedia as motion-allowed', async () => {
    vi.stubGlobal('matchMedia', undefined)
    const motion = await import('./motion.svelte')
    expect(motion.prefersReducedMotion()).toBe(false)
    expect(motion.motionDuration(90)).toBe(90)
  })
})
