import { describe, expect, it } from 'vitest'
import { readerNameQuery } from './search-name.mjs'

describe('readerNameQuery', () => {
  it('rewrites exact names and names adjacent to other text', () => {
    expect(readerNameQuery('Mio', 'Mio')).toBe('%%%')
    expect(readerNameQuery('  mio  ', 'Mio')).toBe('  %%%  ')
    expect(readerNameQuery('raffおつかれさま', 'raff')).toBe('%%%おつかれさま')
    expect(readerNameQuery('おつかれraff', 'raff')).toBe('おつかれ%%%')
    expect(readerNameQuery('今日raffおつかれ', 'raff')).toBe('今日%%%おつかれ')
    expect(readerNameQuery('raffさんとraff', 'raff')).toBe('%%%さんと%%%')
  })

  it('preserves internal whitespace exactly', () => {
    expect(readerNameQuery('raff おつかれさま', 'raff')).toBe('%%% おつかれさま')
    expect(readerNameQuery('raff\nおつかれさま', 'raff')).toBe('%%%\nおつかれさま')
    expect(readerNameQuery('おつかれ raff', 'raff')).toBe('おつかれ %%%')
  })

  it('does not rewrite a Latin name inside a larger Latin word', () => {
    expect(readerNameQuery('traffic', 'raff')).toBe('traffic')
    expect(readerNameQuery('Raffy', 'Raff')).toBe('Raffy')
    expect(readerNameQuery('xraff', 'raff')).toBe('xraff')
    expect(readerNameQuery('raffX', 'raff')).toBe('raffX')
  })

  it('handles names with regex characters', () => {
    expect(readerNameQuery('A.B', 'A.B')).toBe('%%%')
    expect(readerNameQuery('AxB', 'A.B')).toBe('AxB')
  })

  it('rewrites names with other terms, and leaves non-matching/empty/blog queries alone', () => {
    expect(readerNameQuery('Mio おやすみ', 'Mio')).toBe('%%% おやすみ')
    expect(readerNameQuery('Raff', 'Mio')).toBe('Raff')
    expect(readerNameQuery('', 'Mio')).toBe('')
    expect(readerNameQuery('Mio', '')).toBe('Mio')
    expect(readerNameQuery('Mio', 'Mio', 'blog')).toBe('Mio')
    expect(readerNameQuery('Mio', 'Mio', 'message')).toBe('%%%')
    expect(readerNameQuery('Mio', 'Mio', null)).toBe('%%%')
  })
})
