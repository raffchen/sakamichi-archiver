import { describe, expect, it } from 'vitest'
import { translationSourceLabel } from './translationSource'

describe('translationSourceLabel', () => {
  it('names the two translation sources', () => {
    expect(translationSourceLabel('gemma4')).toBe('Gemma 4')
    expect(translationSourceLabel('fugumt')).toBe('FuguMT')
  })

  it('passes an unknown source through instead of hiding it', () => {
    expect(translationSourceLabel('nllb')).toBe('nllb')
  })

  it('returns null without a source', () => {
    expect(translationSourceLabel(null)).toBeNull()
    expect(translationSourceLabel(undefined)).toBeNull()
    expect(translationSourceLabel('  ')).toBeNull()
  })
})
