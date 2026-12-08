import { describe, expect, it } from 'vitest'
import { readerNameQuery } from './search-name.mjs'

describe('readerNameQuery', () => {
  it('rewrites an exact preferred name to the placeholder', () => {
    expect(readerNameQuery('Mio', 'Mio')).toBe('%%%')
    expect(readerNameQuery('  mio  ', 'Mio')).toBe('%%%')
    expect(readerNameQuery('Test Reader', 'Test Reader')).toBe('%%%')
    expect(readerNameQuery('テスト', 'テスト')).toBe('%%%')
  })

  it('leaves non-matching, empty and mixed queries alone', () => {
    expect(readerNameQuery('Mio おやすみ', 'Mio')).toBe('Mio おやすみ')
    expect(readerNameQuery('Mio!', 'Mio')).toBe('Mio!')
    expect(readerNameQuery('Raff', 'Mio')).toBe('Raff')
    expect(readerNameQuery('', 'Mio')).toBe('')
    expect(readerNameQuery('Mio', '')).toBe('Mio')
  })

  it('never rewrites blog search', () => {
    expect(readerNameQuery('Mio', 'Mio', 'blog')).toBe('Mio')
    expect(readerNameQuery('Mio', 'Mio', 'message')).toBe('%%%')
    expect(readerNameQuery('Mio', 'Mio', null)).toBe('%%%')
  })
})
