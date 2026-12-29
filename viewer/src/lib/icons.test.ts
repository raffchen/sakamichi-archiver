import { describe, expect, it } from 'vitest'
import { icon, icons } from './icons'

describe('5.4 inline stroke replacements', () => {
  const added = [
    'angles-left',
    'angles-right',
    'comment-dots',
    'images',
    'volume-xmark',
    'volume-low',
    'volume-medium',
    'volume-high',
  ]

  it('adds the eight replacement icons as 24-viewBox stroke SVGs', () => {
    for (const key of added) {
      const svg = icons[key] ?? ''
      expect(svg, key).toContain('viewBox="0 0 24 24"')
      expect(svg, key).toContain('fill="none"')
      expect(svg, key).toContain('stroke="currentColor"')
    }
  })

  it('marks every icon SVG aria-hidden when rendered', () => {
    for (const key of Object.keys(icons)) {
      const out = icon(key)
      expect(out, key).toMatch(/^<svg aria-hidden="true" /)
      expect(out.match(/aria-hidden=/g), key).toHaveLength(1)
    }
  })
})
