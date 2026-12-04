import { describe, expect, it } from 'vitest'
import { announce, announcement } from './announce.svelte'

describe('global announcer', () => {
  it('sets a message, mutates on an identical repeat, and clears', () => {
    announce('one')
    const first = announcement()
    expect(first.startsWith('one')).toBe(true)

    /* track the same status twice: the zero-width suffix must differ so the
       live region sees a DOM change (screen readers ignore the character) */
    announce('one')
    const second = announcement()
    expect(second.startsWith('one')).toBe(true)
    expect(second).not.toBe(first)

    announce('')
    expect(announcement()).toBe('')
  })
})
