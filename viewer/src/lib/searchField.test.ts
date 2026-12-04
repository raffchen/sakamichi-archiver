import { describe, expect, it } from 'vitest'
import { enterOpensSearch, inputOpensSearch } from './searchField'

describe('search fields open the search screen on typing', () => {
  it('takes the committed input, but not an IME composition step', () => {
    expect(inputOpensSearch(new InputEvent('input'))).toBe(true)
    expect(inputOpensSearch(new InputEvent('input', { isComposing: true }))).toBe(false)
  })

  it('takes Enter with a query, and nothing else', () => {
    const enter = (init: KeyboardEventInit, value = 'abc') =>
      enterOpensSearch(new KeyboardEvent('keydown', init), value)
    expect(enter({ key: 'Enter' })).toBe(true)
    expect(enter({ key: 'Enter' }, '')).toBe(false)
    expect(enter({ key: 'Enter' }, '   ')).toBe(false)
    expect(enter({ key: 'a' })).toBe(false)
    // Enter that commits an IME composition is the IME's, not ours
    expect(enter({ key: 'Enter', isComposing: true })).toBe(false)
    const legacyIme = new KeyboardEvent('keydown', { key: 'Enter' })
    Object.defineProperty(legacyIme, 'keyCode', { value: 229 })
    expect(enterOpensSearch(legacyIme, 'abc')).toBe(false)
  })
})
