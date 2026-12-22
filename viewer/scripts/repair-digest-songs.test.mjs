// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyDigestVariants, cleanPhrase } from './repair-digest-songs.mjs'

describe('repair-digest-songs helpers', () => {
  it('cleans model phrase punctuation', () => {
    expect(cleanPhrase(' "Editing" ')).toBe('Editing')
    expect(cleanPhrase('“Once I Fell”')).toBe('Once I Fell')
    expect(cleanPhrase('')).toBe('')
  })

  it('substitutes model-found phrases across title/summary/bullets/notable only', () => {
    const fields = {
      title: 'The "Editing" release',
      summary: 'The MV for "Desire for Recognition" is out.',
      bullets: [{ text: 'Sang "Editing" live.', post_ids: ['1'] }],
      notable: [{ post_id: '1', kind: 'promo', blurb: 'A new MV: Desire for Recognition.' }],
    }
    const refs = [
      { title: 'Henshuu', alias: '編集', ctx: '「編集」のMV' },
      { title: 'Shoninyokkyu', alias: '承認欲求', ctx: '「承認欲求」のMV' },
      { title: 'Kimi Loss', alias: '君ロス', ctx: '君ロスの発売' },
    ]
    const res = applyDigestVariants(fields, refs, [
      { title: 'Henshuu', phrase: 'Editing' },
      { title: 'Shoninyokkyu', phrase: 'Desire for Recognition' },
      { title: 'Kimi Loss', phrase: '' },
    ])
    expect(res).toEqual({ changed: true, error: null })
    expect(fields.title).toBe('The "Henshuu" release')
    expect(fields.summary).toBe('The MV for "Shoninyokkyu" is out.')
    expect(fields.bullets[0]).toEqual({ text: 'Sang "Henshuu" live.', post_ids: ['1'] })
    expect(fields.notable[0].blurb).toBe('A new MV: Shoninyokkyu.')
  })

  it('reports a phrase that the model claimed but is absent', () => {
    const fields = { title: 'My day', summary: 'Nothing about songs.', bullets: [], notable: [] }
    const refs = [{ title: 'Henshuu', alias: '編集', ctx: '編集' }]
    expect(applyDigestVariants(fields, refs, [{ title: 'Henshuu', phrase: 'Editing' }])).toEqual({
      changed: false,
      error: 'phrase not found for Henshuu: Editing',
    })
  })
})
