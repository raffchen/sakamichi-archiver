// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildVariantPrompt, parseArgs, repairRow, replaceVariantPhrase } from './repair-song-variants.mjs'

describe('replaceVariantPhrase', () => {
  it('replaces bounded occurrences case-insensitively and leaves substrings alone', () => {
    expect(replaceVariantPhrase('The "Editing" MV; editing is fun.', 'Editing', 'Henshuu')).toEqual({
      text: 'The "Henshuu" MV; editing is fun.',
      n: 1,
    })
    expect(replaceVariantPhrase('Kimiloss and Kimiloss!', 'Kimiloss', 'Kimi Loss')).toEqual({
      text: 'Kimi Loss and Kimi Loss!',
      n: 2,
    })
    expect(replaceVariantPhrase('editing', 'edit', 'Henshuu').n).toBe(0)
    expect(replaceVariantPhrase('x', '', 'Henshuu').n).toBe(0)
  })
})

describe('repairRow', () => {
  const row = {
    k: 'member/1',
    en: 'The "Azatoka kawaii" MV is out and I love "Desire for Recognition".',
    src: 'gemma4',
    refs: [
      { title: 'Azato Kawaii', alias: 'アザトカワイイ', ctx: '「アザトカワイイ」のMV' },
      { title: 'Shoninyokkyu', alias: '承認欲求', ctx: '「承認欲求」のMV' },
    ],
  }
  it('builds the extraction prompt with canonical title and source refs', () => {
    const [sys, user] = buildVariantPrompt(row.refs)
    expect(sys.content).toContain('identify translated song-title variants')
    expect(user.content).toContain('アザトカワイイ')
    expect(user.content).toContain('Azato Kawaii')
  })
  it('substitutes model-found phrases and returns original src', async () => {
    const out = await repairRow(row, {
      endpoint: 'http://x',
      call: async (_url, messages) => {
        expect(messages[1].content).toContain('The "Azatoka kawaii" MV')
        return JSON.stringify({
          variants: [
            { title: 'Azato Kawaii', phrase: 'Azatoka kawaii' },
            { title: 'Shoninyokkyu', phrase: 'Desire for Recognition' },
          ],
        })
      },
    })
    expect(out).toEqual({
      k: 'member/1',
      en: 'The "Azato Kawaii" MV is out and I love "Shoninyokkyu".',
      src: 'gemma4',
      kind: 'post',
    })
  })
  it('fails when the model cannot find the variant (caller retranslates)', async () => {
    await expect(
      repairRow(row, { endpoint: 'http://x', retries: 1, call: async () => JSON.stringify({ variants: [] }) }),
    ).rejects.toThrow(/empty phrase for Azato Kawaii/)
  })
  it('parses CLI options', () => {
    expect(parseArgs(['in.jsonl', 'out.jsonl', '--concurrency', '8', '--limit', '5'])).toMatchObject({
      input: 'in.jsonl',
      output: 'out.jsonl',
      concurrency: 8,
      limit: 5,
    })
  })
})
