import { describe, expect, it } from 'vitest'
import { translationSourceLabel } from './translationSource'

describe('translationSourceLabel', () => {
  it('names every translation source', () => {
    expect(translationSourceLabel('gemma4')).toBe('Gemma 4 26B A4B')
    expect(translationSourceLabel('e2b')).toBe('Gemma 4 E2B')
    expect(translationSourceLabel('e4b')).toBe('Gemma 4 E4B')
    expect(translationSourceLabel('glm-5.3-flash')).toBe('GLM-5.3-Flash')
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
