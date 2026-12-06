import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dismissNotice, noticeState, showNotice } from './notice.svelte'

describe('notice toast state', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    dismissNotice()
    vi.useRealTimers()
  })

  it('shows the message and auto-dismisses after the ttl', () => {
    showNotice('No such member in Nogizaka46.', 1_000)
    expect(noticeState()).toBe('No such member in Nogizaka46.')
    vi.advanceTimersByTime(999)
    expect(noticeState()).toBe('No such member in Nogizaka46.')
    vi.advanceTimersByTime(1)
    expect(noticeState()).toBeNull()
  })

  it('a newer explanation replaces the older and restarts the timer', () => {
    showNotice('first', 1_000)
    vi.advanceTimersByTime(600)
    showNotice('second', 1_000)
    vi.advanceTimersByTime(600) // the first timer would have fired by now
    expect(noticeState()).toBe('second')
    vi.advanceTimersByTime(400)
    expect(noticeState()).toBeNull()
  })

  it('dismiss clears immediately', () => {
    showNotice('x')
    dismissNotice()
    expect(noticeState()).toBeNull()
  })
})
