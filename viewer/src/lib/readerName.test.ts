import { describe, expect, it } from 'vitest'
import { expandReaderName } from './readerName'

describe('expandReaderName', () => {
  it('expands both placeholder forms', () => {
    expect(expandReaderName('%%%さん、こんにちは', 'Mio')).toBe('Mioさん、こんにちは')
    expect(expandReaderName('％％％おやすみ', 'Mio')).toBe('Mioおやすみ')
    expect(expandReaderName('a %%% b ％％％ c', 'Mio')).toBe('a Mio b Mio c')
  })

  it('leaves null/empty/name-less text alone', () => {
    expect(expandReaderName(null, 'Mio')).toBe('')
    expect(expandReaderName(undefined, 'Mio')).toBe('')
    expect(expandReaderName('', 'Mio')).toBe('')
    expect(expandReaderName('%%%', '')).toBe('%%%')
  })

  it('treats $ in the name literally', () => {
    expect(expandReaderName('hi %%%', 'A$&B$1$$')).toBe('hi A$&B$1$$')
  })

  it('only replaces complete triple placeholders', () => {
    expect(expandReaderName('%% %% ％％％％', 'Mio')).toBe('%% %% Mio％')
  })
})
