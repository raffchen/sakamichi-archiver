// @vitest-environment node
/* name.mjs — the FuguMT filler's kanji→romaji substitution. Pins the
   conservative rules (full names everywhere, only the author's own surname /
   given, 1-char given names left alone) that keep 愛季 from becoming "season"
   without turning 桜-as-cherry-blossom into a person. */
import { describe, expect, it } from 'vitest'
import { buildNameForms, romanizeNames } from './names.mjs'

const members = [
  { slug: '谷口_愛季', roman: 'Airi Taniguchi' },
  { slug: '川﨑_桜', roman: 'Sakura Kawasaki' },
  { slug: '山川_宇衣', roman: 'Ui Yamakawa' },
]
const formsFor = buildNameForms(members)

describe('buildNameForms / romanizeNames', () => {
  it('replaces the author’s full name in every spacing variant', () => {
    const f = formsFor('谷口_愛季')
    expect(romanizeNames('谷口愛季です', f)).toBe('Airi Taniguchiです')
    expect(romanizeNames('谷口 愛季です', f)).toBe('Airi Taniguchiです')
    expect(romanizeNames('谷口　愛季です', f)).toBe('Airi Taniguchiです')
  })

  it('replaces the author’s standalone surname and given name', () => {
    const f = formsFor('谷口_愛季')
    expect(romanizeNames('まつげの調子良かった昨日の愛季', f)).toBe('まつげの調子良かった昨日のAiri')
    expect(romanizeNames('谷口です', f)).toBe('Taniguchiです')
  })

  it('replaces other members’ full names but not their bare parts', () => {
    const f = formsFor('谷口_愛季')
    expect(romanizeNames('川﨑桜と山川宇衣と写真', f)).toBe('Sakura KawasakiとUi Yamakawaと写真')
    expect(romanizeNames('桜が咲いた', f)).toBe('桜が咲いた')
    expect(romanizeNames('山川がきれい', f)).toBe('山川がきれい')
  })

  it('never rewrites a 1-char author given name (桜 is also cherry blossom)', () => {
    const f = formsFor('川﨑_桜')
    expect(romanizeNames('桜が咲いた', f)).toBe('桜が咲いた')
    expect(romanizeNames('川﨑 桜です', f)).toBe('Sakura Kawasakiです')
  })

  it('still applies full names when the author is not in the config', () => {
    const f = formsFor('unknown_member')
    expect(romanizeNames('谷口愛季', f)).toBe('Airi Taniguchi')
  })

  it('leaves unknown members and text without names untouched', () => {
    const f = formsFor('谷口_愛季')
    expect(romanizeNames('今日は楽しかった', f)).toBe('今日は楽しかった')
    expect(romanizeNames('', f)).toBe('')
    expect(romanizeNames(null, f)).toBe('')
  })
})
