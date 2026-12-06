// @vitest-environment node
/* slim-index.test.mjs — the served /api/index payload (stage 4).
   Guards the rules that keep the anonymous boot working: truncation limits,
   the anon variant emptying talk data, and the input never being mutated.
   (The inline server version once threw on every anonymous request.) */
import { describe, expect, it } from 'vitest'
import { SLIM_TEXT_KEEP, slimIndex } from './slim-index.mjs'

const msg = (id) => ({ id, at: '2026/11/01 10:00:00Z', type: 'text', text: `m${id}` })

const fixture = () =>
  ({
    generated_at: '2026-11-03T12:00:00Z',
    sites: { nogizaka46: { name: '乃木坂46' } },
    members: [
      { slug: 'long', name: 'Long', site: 'nogizaka46', messages: [1, 2, 3, 4, 5, 6, 7].map(msg) },
      { slug: 'short', name: 'Short', site: 'nogizaka46', messages: [1, 2].map(msg) },
      { slug: 'exact', name: 'Exact', site: 'nogizaka46', messages: [1, 2, 3, 4, 5].map(msg) },
    ],
    blogs: { members: [{ key: 'long', site: 'nogizaka46' }] },
  })

describe('slimIndex', () => {
  it('keeps only the newest SLIM_TEXT_KEEP texts, flagging truncation', () => {
    const { full } = slimIndex(fixture())
    const idx = JSON.parse(full)
    const long = idx.members.find((m) => m.slug === 'long')
    expect(SLIM_TEXT_KEEP).toBe(5)
    expect(long.messages.map((m) => m.text)).toEqual([null, null, 'm3', 'm4', 'm5', 'm6', 'm7'])
    expect(long.textsTruncated).toBe(true)
    expect(idx.textsTruncated).toBe(true)
  })

  it('leaves short and exactly-at-the-limit lists alone', () => {
    const idx = JSON.parse(slimIndex(fixture()).full)
    const short = idx.members.find((m) => m.slug === 'short')
    const exact = idx.members.find((m) => m.slug === 'exact')
    expect(short.messages.map((m) => m.text)).toEqual(['m1', 'm2'])
    expect(short.textsTruncated).toBeUndefined()
    expect(exact.messages.map((m) => m.text)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])
    expect(exact.textsTruncated).toBeUndefined()
  })

  it('the anonymous variant empties talk data but keeps the public directory', () => {
    const anon = JSON.parse(slimIndex(fixture()).anon)
    for (const m of anon.members) expect(m.messages).toEqual([])
    /* the flag would advertise a truncation that no longer exists */
    expect(anon.textsTruncated).toBeUndefined()
    expect(anon.members[0].textsTruncated).toBe(true) // per-member flag is harmless
    expect(anon.sites.nogizaka46.name).toBe('乃木坂46')
    expect(anon.blogs.members[0].key).toBe('long')
  })

  it('never mutates the parsed input (the index cache stays full)', () => {
    const parsed = fixture()
    slimIndex(parsed)
    expect(parsed.members[0].messages.map((m) => m.text)).toEqual([
      'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7',
    ])
    expect(parsed.textsTruncated).toBeUndefined()
    expect(parsed.members[0].textsTruncated).toBeUndefined()
  })

  it('tolerates an index without members', () => {
    const { full, anon } = slimIndex({ sites: {} })
    expect(JSON.parse(full).textsTruncated).toBeUndefined()
    expect(JSON.parse(anon)).toEqual({ sites: {} })
  })
})
