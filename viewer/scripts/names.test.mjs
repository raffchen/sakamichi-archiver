// @vitest-environment node
/* name.mjs — the FuguMT filler's kanji→romaji substitution. Pins the
   conservative rules (full names everywhere, only the author's own surname /
   given, 1-char given names left alone) that keep 愛季 from becoming "season"
   without turning 桜-as-cherry-blossom into a person. */
import { describe, expect, it } from 'vitest'
import { buildNameForms, buildTranslationRoster, missingNames, romanizeNames } from './names.mjs'
import { nameGlossary, postMessages } from './translate-llm.mjs'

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

describe('buildTranslationRoster / blog-only members', () => {
  const roster = buildTranslationRoster({
    config: { members: { 池田_瑛紗: { site: 'nogizaka46', roman: 'Teresa Ikeda' } } },
    members: [{ slug: '池田_瑛紗', roman: 'Teresa Ikeda', site: 'nogizaka46' }],
    blogMembers: [
      { key: '佐藤_愛桜', roman: 'Neo Sato', site: 'sakurazaka46' },
      { key: '下田_衣珠季', roman: 'Izuki Shimoda', site: 'hinatazaka46' },
      { key: '5期生_リレー', roman: '5th Generation', site: 'nogizaka46', relay: true },
      { key: null, roman: 'No Archive', site: 'sakurazaka46' },
    ],
  })

  it('treats blog-generation names as canonical over config/members and splits multiword given names', () => {
    const r = buildTranslationRoster({
      config: { members: { 佐藤_愛桜: { site: 'sakurazaka46', roman: 'Aio Sato' } } },
      members: [{ slug: '佐藤_愛桜', roman: 'Mio Sato', site: 'sakurazaka46' }],
      blogMembers: [{ key: '佐藤_愛桜', roman: 'Neo Sato', site: 'sakurazaka46' }],
    })
    expect(r).toEqual([{ slug: '佐藤_愛桜', roman: 'Neo Sato', site: 'sakurazaka46' }])
    const f = buildNameForms([
      { slug: '吉田_綾乃クリスティー', roman: 'Ayano Christie Yoshida' },
      { slug: '佐藤_愛桜', roman: 'Neo Sato' },
    ])('吉田_綾乃クリスティー')
    expect(romanizeNames('吉田 綾乃クリスティーです', f)).toBe('Ayano Christie Yoshidaです')
    expect(romanizeNames('吉田です', f)).toBe('Yoshidaです')
    expect(romanizeNames('綾乃クリスティーです', f)).toBe('Ayano Christieです')
    expect(f.some(([k]) => k === '吉田')).toBe(true)
  })

  it('merges config, archived members and blog-only archived members', () => {
    expect(roster).toEqual([
      { slug: '池田_瑛紗', roman: 'Teresa Ikeda', site: 'nogizaka46' },
      { slug: '佐藤_愛桜', roman: 'Neo Sato', site: 'sakurazaka46' },
      { slug: '下田_衣珠季', roman: 'Izuki Shimoda', site: 'hinatazaka46' },
    ])
  })

  it('gives blog-only authors a glossary and catches wrong readings', () => {
    const forms = buildNameForms(roster)('佐藤_愛桜')
    expect(romanizeNames('佐藤 愛桜です', forms)).toBe('Neo Satoです')
    expect(romanizeNames('愛桜です', forms)).toBe('Neoです')
    expect(missingNames('佐藤愛桜です', 'Aio Sato', forms)).toEqual(
      expect.arrayContaining([
        ['佐藤愛桜', 'Neo Sato'],
        ['愛桜', 'Neo'],
      ]),
    )
    expect(missingNames('佐藤愛桜です', 'I am Neo Sato', forms)).toEqual([])
    const g = nameGlossary(roster, '下田_衣珠季')
    expect(g).toContain('The author is 下田 衣珠季 = Izuki Shimoda')
    expect(g).toContain('下田 = Shimoda, 衣珠季 = Izuki')
    expect(g).not.toContain('Neo Sato')
    const [prompt] = postMessages({ title: '', text: '下田衣珠季です', slug: '下田_衣珠季', members: roster, romanize: true })
    expect(prompt.content).toContain('Izuki Shimodaです')
  })
})
