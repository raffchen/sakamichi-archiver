// @vitest-environment node
/* Canonical nickname/alias rewriting for digest prose. */
import { describe, expect, it } from 'vitest'
import {
  buildAliasMap,
  nicknameVariants,
  replaceMemberAliases,
} from './member-aliases.mjs'

describe('member aliases', () => {
  it('expands common romanization variants of wiki nicknames', () => {
    const variants = nicknameVariants('Ririan').map((v) => v.toLowerCase())
    expect(variants).toContain('ririan')
    expect(variants).toContain('riryan')
    expect(nicknameVariants('Rentai')).toContain('Rentai')
  })

  it('maps nickname variants to the canonical full roman name and skips short/common ones', () => {
    const aliases = buildAliasMap({
      members: [
        { slug: '伊藤_理々杏', roman: 'Riria Ito' },
        { slug: '井上_和', roman: 'Nagi Inoue' },
        { slug: '岩本_蓮加', roman: 'Renka Iwamoto' },
      ],
      facts: [
        { member_key: '伊藤_理々杏', facts: { nicknames: ['Ririan'] } },
        { member_key: '井上_和', facts: { nicknames: ['Nagi'] } },
        { member_key: '岩本_蓮加', facts: { nicknames: ['Rentan'] } },
      ],
    })
    expect(aliases.get('ririan')).toBe('Riria Ito')
    expect(aliases.get('riryan')).toBe('Riria Ito')
    expect(aliases.get('rentan')).toBe('Renka Iwamoto')
    expect(aliases.has('nagi')).toBe(false)
  })

  it('replaces word-bounded aliases case-insensitively without touching canonical text', () => {
    const aliases = buildAliasMap({
      members: [{ slug: '伊藤_理々杏', roman: 'Riria Ito' }],
      facts: [{ member_key: '伊藤_理々杏', facts: { nicknames: ['Ririan'] } }],
    })
    expect(replaceMemberAliases('The centers are Riryan and Renka.', aliases)).toBe(
      'The centers are Riria Ito and Renka.',
    )
    expect(replaceMemberAliases('Ririan-san shared it.', aliases)).toBe('Riria Ito-san shared it.')
    expect(replaceMemberAliases('Riria Ito shared it.', aliases)).toBe('Riria Ito shared it.')
    expect(replaceMemberAliases('MyRiryanName is not a word match', aliases)).toBe('MyRiryanName is not a word match')
  })
})
