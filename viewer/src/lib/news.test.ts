import { describe, expect, it } from 'vitest'
import { fillNewsMonth, jstYearMonth } from './news'

describe('jstYearMonth', () => {
  it('formats the Tokyo year and month as yyyyMM', () => {
    expect(jstYearMonth(new Date('2026-11-30T14:59:59Z'))).toBe('202611') // 23:59:59 JST
  })

  it('rolls over at Tokyo midnight, not UTC midnight', () => {
    expect(jstYearMonth(new Date('2026-11-30T15:00:00Z'))).toBe('202612') // 00:00 JST
    expect(jstYearMonth(new Date('2026-12-31T15:00:00Z'))).toBe('202701')
  })

  it('zero-pads the month', () => {
    expect(jstYearMonth(new Date('2026-01-15T03:00:00Z'))).toBe('202601')
  })
})

describe('fillNewsMonth', () => {
  it('substitutes the dy placeholder', () => {
    expect(
      fillNewsMonth('https://www.nogizaka46.com/s/n46/news/list?ima=5330&dy={dy}', new Date('2026-12-01T00:00:00Z')),
    ).toBe('https://www.nogizaka46.com/s/n46/news/list?ima=5330&dy=202612')
  })

  it('leaves a template without the placeholder alone', () => {
    expect(fillNewsMonth('https://example.com/news', new Date('2026-12-01T00:00:00Z'))).toBe(
      'https://example.com/news',
    )
  })
})
