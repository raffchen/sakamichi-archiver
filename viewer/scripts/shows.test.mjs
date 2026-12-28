// @vitest-environment node
/* shows.mjs — canonical show titles, glossary/guard helpers and role attribution. */
import { describe, expect, it } from 'vitest'
import {
  SHOW_TITLES,
  canonicalShowsInText,
  canonicalizeShowStrings,
  canonicalizeShowTitles,
  findShowSpans,
  findShowsInJapanese,
  misattributesShowRoleToChannel,
  missingShowTitles,
  romanizeDetectedShows,
  showGlossary,
  showTitlesHint,
} from './shows.mjs'

describe('show titles', () => {
  it('canonicalizes Nogizaka Otameshichuu variants without double-prefixing', () => {
    expect(canonicalizeShowTitles('TBS Channel 1\'s "Nogizaka Oshimeshi-chu"')).toBe(
      'TBS Channel 1\'s "Nogizaka Otameshichuu"',
    )
    expect(canonicalizeShowTitles('I watched Oshimeshi-chu yesterday.')).toBe(
      'I watched Nogizaka Otameshichuu yesterday.',
    )
    expect(canonicalizeShowTitles('乃木坂お試し中 is on TBS Channel 1.')).toBe(
      'Nogizaka Otameshichuu is on TBS Channel 1.',
    )
    expect(canonicalizeShowTitles('Nogizaka Otameshichuu')).toBe('Nogizaka Otameshichuu')
    expect(canonicalizeShowStrings({ summary: ['On Oshimeshi-chu'] })).toEqual({
      summary: ['On Nogizaka Otameshichuu'],
    })
  })

  it('builds a translation glossary and detects missing canonical titles', () => {
    const spans = findShowSpans('TBSチャンネル1「乃木坂お試し中」のMC')
    expect(spans).toHaveLength(1)
    expect(findShowsInJapanese('乃木坂お試し中').map((s) => s.title)).toEqual(['Nogizaka Otameshichuu'])
    expect(showGlossary(spans)).toContain('乃木坂お試し中 = Nogizaka Otameshichuu')
    expect(missingShowTitles('乃木坂お試し中', 'Nogizaka Oshimeshi-chu')).toEqual([
      {
        title: 'Nogizaka Otameshichuu',
        alias: '乃木坂お試し中',
        message: 'show title "乃木坂お試し中" should be rendered as Nogizaka Otameshichuu',
      },
    ])
    expect(missingShowTitles('乃木坂お試し中', 'Nogizaka Otameshichuu')).toEqual([])
    expect(romanizeDetectedShows('乃木坂お試し中')).toBe('Nogizaka Otameshichuu')
  })

  it('adds a prompt hint and detects channel-vs-show role misattribution', () => {
    expect(canonicalShowsInText('MC of TBS Channel 1\'s Nogizaka Oshimeshi-chu')).toHaveLength(1)
    expect(showTitlesHint([SHOW_TITLES[0]])).toContain('Nogizaka Otameshichuu')
    expect(misattributesShowRoleToChannel('Rio Nagashima appointed as TBS Channel 1 MC')).toMatchObject({
      title: 'Nogizaka Otameshichuu',
    })
    expect(
      misattributesShowRoleToChannel('Rio Nagashima appointed MC of Nogizaka Otameshichuu'),
    ).toBeNull()
  })
})
