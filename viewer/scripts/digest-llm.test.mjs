// @vitest-environment node
/* digest-llm.mjs — contracts for the monthly digest / notes / member card
   prompts (docs/digests.md). Phase 0 freezes these so the generator and any
   off-box backfill cannot drift silently:
   - prompt text hashes + schema ids (editing a prompt is a deliberate bump),
   - the post header format and bare-post-id citation rule (E4B copied the old
     "### POST <id>" header into citations as "POST 40319"),
   - strict JSON extraction/validation: citations must be bucket post ids,
     count overflow is clamped (a retry costs minutes on the sidecar),
   - chunking for the map-reduce path, and
   - the grammar-constrained request body (llama.cpp json_schema). */
import { createHash } from 'node:crypto'
import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  CARD_PROMPT_ID,
  CARD_SCHEMA,
  CARD_SECTIONS,
  DIGEST_CHUNK_CHARS,
  DIGEST_KINDS,
  DIGEST_PROMPT_ID,
  DIGEST_SCHEMA,
  DigestValidationError,
  INSTR_CARD,
  INSTR_DIGEST,
  INSTR_NOTES,
  INSTR_REDUCE,
  NOTES_SCHEMA,
  cardMessages,
  chatCompletion,
  chunkDigestPosts,
  digestMessages,
  extractJsonObject,
  looksJapanese,
  looksLikeThinking,
  normalizePostId,
  notesMessages,
  reduceMessages,
  validateCard,
  validateDigest,
  validateNotes,
} from './digest-llm.mjs'

const sha = (s) => createHash('sha256').update(s).digest('hex')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('frozen prompt + schema ids', () => {
  it('schema ids are fixed', () => {
    expect(DIGEST_PROMPT_ID).toBe('md-v5')
    expect(CARD_PROMPT_ID).toBe('card-v2')
  })

  /* A failure here means the prompt text changed. That is fine when
     deliberate — update the hash AND bump the prompt id + re-check the
     prototype sample (prompt edits are not free: existing rows only refill
     when the prompt id changes). */
  it('prompt texts are pinned', () => {
    expect(sha(INSTR_DIGEST)).toBe('3608e53b8bcd10e0c4c750c0e3774834aa27e51873b8e0d775c6419ae83824bc')
    expect(sha(INSTR_NOTES)).toBe('fdd77ef0625c94a9fa7d3e60fa517cc8be15d18fa838e6e1f710da74ffbde50d')
    expect(sha(INSTR_REDUCE)).toBe('2d4e59f700e705c36bca205362b2295ea424fa9b6836ade2597f1ce81bd01e84')
    expect(sha(INSTR_CARD)).toBe('01488024e8408b5f87c99f636cc8c83a65bc831ec99f29a04dffe686ddaed5c3')
  })

  it('all digest-stage prompts carry the domain rubric and quiet-month empty guidance', () => {
    for (const p of [INSTR_DIGEST, INSTR_NOTES, INSTR_REDUCE]) {
      expect(p).toContain('release|live|roster|solo|milestone')
      expect(p).toContain('Classify each notable by domain kind')
      expect(p).toContain('release = single/album/song/music-video')
      expect(p).toContain('return an empty "notable" array; never force filler entries')
      expect(p).toMatch(/never upgrade a dance practice, teaser or other clip to a music video/i)
      expect(p).toMatch(/Preserve exact show\/program titles/i)
      expect(p).toMatch(/attribute MC\/host roles to the show rather than its network or channel/i)
      expect(p).toMatch(/Distinguish "Nth year" \(N年目, currently in that year\) from an Nth anniversary/i)
      expect(p).toMatch(/never turn it into an Nth anniversary/i)
    }
  })

  it('all digest-stage prompts demand bare post ids (no POST prefix)', () => {
    for (const p of [INSTR_DIGEST, INSTR_NOTES, INSTR_REDUCE]) {
      expect(p).toContain('bare post_id value only')
      expect(p).toContain('never a prefixed form like "POST 40319"')
    }
  })

  it('the card prompt carries the recency-weighting rules', () => {
    expect(INSTR_CARD).toMatch(/weight recent months much more heavily/i)
    expect(INSTR_CARD).toMatch(/newer digests contradict/i)
    expect(INSTR_CARD).toMatch(/last 12 months/i)
    expect(INSTR_CARD).toMatch(/never contradict/i)
  })

  it('JSON schemas cover the required structure and kinds', () => {
    expect(DIGEST_SCHEMA.required).toEqual(['title', 'summary', 'bullets', 'notable'])
    expect(DIGEST_SCHEMA.properties.notable.items.properties.kind.enum).toEqual(DIGEST_KINDS)
    expect(DIGEST_SCHEMA.additionalProperties).toBe(false)
    expect(NOTES_SCHEMA.required).toEqual(['points', 'notable'])
    expect(NOTES_SCHEMA.properties.points.items.properties.post_ids.minItems).toBe(1)
    expect(Object.keys(CARD_SCHEMA.properties)).toEqual(CARD_SECTIONS)
    expect(CARD_SCHEMA.additionalProperties).toBe(false)
    expect(DIGEST_KINDS).toEqual(['release', 'live', 'roster', 'solo', 'milestone'])
  })
})

describe('post rendering', () => {
  const post = { id: '40319', at: '2021/08/01 22:07:30', en: 'Hello everyone!' }

  it('digestMessages uses the unambiguous post_id= header', () => {
    const [sys, user] = digestMessages({
      member_name: '上村 ひなの',
      site: 'hinatazaka46',
      month: '2021/08',
      posts: [post],
    })
    expect(sys).toEqual({ role: 'system', content: INSTR_DIGEST })
    expect(user.content).toContain('Member: 上村 ひなの (hinatazaka46)')
    expect(user.content).toContain('Month: 2021/08')
    expect(user.content).toContain('### post_id=40319 | 2021/08/01 22:07:30')
    expect(user.content).not.toContain('### POST 40319')
    expect(user.content).toContain('Hello everyone!')
  })

  it('notesMessages labels the chunk position', () => {
    const [sys, user] = notesMessages({ member_name: 'M', site: 's', month: '2021/08', chunk: 1, chunks: 4, posts: [post] })
    expect(sys.content).toBe(INSTR_NOTES)
    expect(user.content).toContain('Part: 2/4')
    expect(user.content).toContain('### post_id=40319')
  })

  it('reduceMessages renders points and notables with their citations', () => {
    const [sys, user] = reduceMessages({
      member_name: 'M',
      site: 's',
      month: '2021/08',
      notes: [
        { points: [{ text: 'Did a thing', post_ids: ['1', '2'] }], notable: [{ post_id: '2', kind: 'live', blurb: 'Why' }] },
      ],
    })
    expect(sys.content).toBe(INSTR_REDUCE)
    expect(user.content).toContain('- Did a thing [1, 2]')
    expect(user.content).toContain('- NOTABLE live: Why [2]')
  })

  it('cardMessages puts digests newest-first even if the caller passes them unsorted', () => {
    const [, user] = cardMessages({
      member_name: 'M',
      site: 's',
      facts: { joined: '2019-09-07' },
      stats: { total_posts: 10 },
      asOf: '2026/12',
      digests: [
        { month: '2024/05', title: 'Old', summary: 'old one', bullets: [], notable: [] },
        { month: '2026/11', title: 'New', summary: 'new one', bullets: [], notable: [] },
        { month: '2025/09', title: 'Mid', summary: 'mid one', bullets: [], notable: [] },
      ],
    })
    const content = user.content
    expect(content.indexOf('[2026/11]')).toBeGreaterThan(-1)
    expect(content.indexOf('[2026/11]')).toBeLessThan(content.indexOf('[2025/09]'))
    expect(content.indexOf('[2025/09]')).toBeLessThan(content.indexOf('[2024/05]'))
    expect(content).toContain('Wiki facts: {"joined":"2019-09-07"}')
    expect(content).toContain('As of: 2026/12')
  })

  it('adds a canonical song-title hint to digest/notes/reduce/card prompts when songs appear', () => {
    const songs = [
      { title: 'Ichido Suki ni Natta Hito', sites: ['nogizaka46'], jp: ['一度好きになった人'] },
      { title: 'Kimi Loss', sites: ['nogizaka46'], jp: ['君ロス'] },
    ]
    const p = { id: '40319', at: '2026/12/01 10:00:00', en: 'We released the Ichido Suki ni Natta Hito MV.' }
    const [sys] = digestMessages({ member_name: 'M', site: 'nogizaka46', month: '2026/12', posts: [p], songs })
    expect(sys.content).toContain(INSTR_DIGEST)
    expect(sys.content).toContain('Ichido Suki ni Natta Hito')
    expect(sys.content).toContain('never translate, shorten, or rephrase')
    const [nsys] = notesMessages({ member_name: 'M', month: '2026/12', posts: [p], songs })
    expect(nsys.content).toContain('Ichido Suki ni Natta Hito')
    expect(nsys.content).not.toContain('Kimi Loss')
    const [rsys] = reduceMessages({
      member_name: 'M',
      month: '2026/12',
      notes: [{ points: [{ text: 'Performed Kimi Loss', post_ids: ['1'] }], notable: [] }],
      songs,
    })
    expect(rsys.content).toContain('Kimi Loss')
    const [csys] = cardMessages({
      member_name: 'M',
      facts: null,
      stats: {},
      digests: [{ month: '2026/12', title: 'Kimi Loss release', summary: 'x', bullets: [], notable: [] }],
      songs,
    })
    expect(csys.content).toContain('Kimi Loss')
    const showPost = { id: '2', at: '2026/12/02', en: 'She is the new MC of Nogizaka Oshimeshi-chu.' }
    const [showSys] = digestMessages({ member_name: 'M', site: 'nogizaka46', month: '2026/12', posts: [showPost] })
    expect(showSys.content).toContain('Nogizaka Otameshichuu')
    expect(showSys.content).toMatch(/attribute MC\/host roles to the show/i)
  })
})

describe('normalizePostId', () => {
  it('keeps bare ids and strips small-model prefixes', () => {
    expect(normalizePostId('40319')).toBe('40319')
    expect(normalizePostId('POST 40319')).toBe('40319')
    expect(normalizePostId('post_id=40319')).toBe('40319')
    expect(normalizePostId('#40319')).toBe('40319')
    expect(normalizePostId('  post 40319 ')).toBe('40319')
  })
})

describe('extractJsonObject', () => {
  it('parses a plain JSON object', () => {
    expect(extractJsonObject('{"a": 1}')).toEqual({ a: 1 })
  })
  it('parses a fenced JSON object with surrounding prose', () => {
    expect(extractJsonObject('Here you go:\n```json\n{"a": {"b": "}"}}\n```\nThanks')).toEqual({
      a: { b: '}' },
    })
  })
  it('throws a DigestValidationError on empty/invalid output', () => {
    expect(() => extractJsonObject('')).toThrow(DigestValidationError)
    expect(() => extractJsonObject('not json')).toThrow(DigestValidationError)
    expect(() => extractJsonObject('{"a": 1')).toThrow(DigestValidationError)
    expect(() => extractJsonObject('{"a": }')).toThrow(DigestValidationError)
  })
})

const allowed = new Set(['100', '200', '300'])

describe('validateDigest', () => {
  const good = {
    title: 'A month',
    summary: 'It happened.',
    bullets: [{ text: 'Something happened', post_ids: ['100'] }],
    notable: [{ post_id: '200', kind: 'solo', blurb: 'A solo feature' }],
  }

  it('normalizes prefixed citation ids and keeps valid output', () => {
    const out = validateDigest(
      { ...good, bullets: [{ text: 'x', post_ids: ['POST 100', 'post_id=200'] }] },
      { allowedIds: allowed },
    )
    expect(out.bullets[0].post_ids).toEqual(['100', '200'])
    expect(out.notable).toEqual(good.notable)
  })

  it('clamps count overflow instead of failing', () => {
    const ids = new Set(['100', '200', '300', '400', '500', '600'])
    const bullets = Array.from({ length: 8 }, (_, i) => ({ text: `b${i}`, post_ids: ['100'] }))
    const notable = ['200', '300', '400', '500', '600'].map((id, i) => ({ post_id: id, kind: 'milestone', blurb: `n${i}` }))
    const out = validateDigest({ ...good, bullets, notable }, { allowedIds: ids })
    expect(out.bullets).toHaveLength(6)
    expect(out.notable).toHaveLength(4)
    expect(out.notable.map((n) => n.post_id)).toEqual(['200', '300', '400', '500'])
  })

  it('rejects unknown citations, bad kinds and missing required fields', () => {
    expect(() =>
      validateDigest({ ...good, bullets: [{ text: 'x', post_ids: ['999'] }] }, { allowedIds: allowed }),
    ).toThrow(/unknown post_id/)
    expect(() =>
      validateDigest({ ...good, bullets: [{ text: 'x', post_ids: [] }] }, { allowedIds: allowed }),
    ).toThrow(/missing post_ids/)
    expect(() =>
      validateDigest({ ...good, notable: [{ post_id: '200', kind: 'bogus', blurb: 'x' }] }, { allowedIds: allowed }),
    ).toThrow(/bad kind/)
    expect(() => validateDigest({ ...good, title: ' ' }, { allowedIds: allowed })).toThrow(/missing title/)
    expect(() => validateDigest({ ...good, bullets: [] }, { allowedIds: allowed })).toThrow(/non-empty/)
    expect(() => validateDigest('not json', { allowedIds: allowed })).toThrow(DigestValidationError)
  })
})

describe('validateNotes', () => {
  it('clamps overflowing points and validates citations', () => {
    const points = Array.from({ length: 12 }, (_, i) => ({ text: `p${i}`, post_ids: ['100'] }))
    const out = validateNotes({ points, notable: [] }, { allowedIds: allowed })
    expect(out.points).toHaveLength(10)
    expect(out.notable).toEqual([])
  })
  it('rejects unknown post ids and empty points', () => {
    expect(() => validateNotes({ points: [{ text: 'x', post_ids: ['999'] }] }, { allowedIds: allowed })).toThrow(
      /unknown post_id/,
    )
    expect(() => validateNotes({ points: [] }, { allowedIds: allowed })).toThrow(/non-empty/)
  })
})

describe('validateCard', () => {
  const valid = {
    themes: [{ text: 'Tour experiences', evidence: ['100', '200'] }],
    milestones: [{ text: 'Joined the group', evidence: ['300'] }],
  }
  it('accepts known sections and omits empty ones', () => {
    const out = validateCard(valid, { allowedIds: allowed })
    expect(out).toEqual(valid)
  })
  it('clamps >6 items and strips prefixed evidence ids', () => {
    const themes = Array.from({ length: 8 }, (_, i) => ({ text: `t${i}`, evidence: ['POST 100'] }))
    const out = validateCard({ themes }, { allowedIds: allowed })
    expect(out.themes).toHaveLength(6)
    expect(out.themes[0].evidence).toEqual(['100'])
  })
  it('rejects unknown sections, unknown evidence and empty cards', () => {
    expect(() => validateCard({ ...valid, bogus: [] }, { allowedIds: allowed })).toThrow(/unknown section/)
    expect(() =>
      validateCard({ ...valid, themes: [{ text: 'x', evidence: ['999'] }] }, { allowedIds: allowed }),
    ).toThrow(/unknown post_id/)
    expect(() =>
      validateCard({ ...valid, themes: [{ text: '', evidence: ['100'] }] }, { allowedIds: allowed }),
    ).toThrow(/empty text/)
    expect(() => validateCard({}, { allowedIds: allowed })).toThrow(/no sections/)
  })
})

describe('chunkDigestPosts', () => {
  const post = (id, len = 500) => ({ id: String(id), at: '2026/01/01 00:00:00', en: 'x'.repeat(len) })

  it('keeps a small bucket in one chunk', () => {
    const chunks = chunkDigestPosts([post(1), post(2), post(3)], 16000)
    expect(chunks).toHaveLength(1)
    expect(chunks[0].map((p) => p.id)).toEqual(['1', '2', '3'])
  })

  it('splits at post boundaries under the character budget', () => {
    const chunks = chunkDigestPosts(Array.from({ length: 10 }, (_, i) => post(i + 1, 4000)), 10000)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      const chars = chunk.reduce((s, p) => s + p.en.length, 0)
      expect(chars).toBeLessThanOrEqual(10000)
    }
    expect(chunks.flat().map((p) => p.id)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  })

  it('splits an oversized single post into segments that keep its id', () => {
    const chunks = chunkDigestPosts([post(7, 25000)], 10000)
    expect(chunks.length).toBeGreaterThan(1)
    const ids = chunks.flat().map((p) => p.id)
    expect(new Set(ids)).toEqual(new Set(['7']))
    expect(ids.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk[0].en.length).toBeLessThanOrEqual(10000)
    expect(DIGEST_CHUNK_CHARS).toBe(16000)
  })
})

describe('chatCompletion request shape', () => {
  it('sends thinking-off + json_schema response_format when a schema is given', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const out = await chatCompletion(
      'http://translate:8080/v1/chat/completions',
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 500, schema: DIGEST_SCHEMA },
    )
    expect(out).toBe('{"ok":true}')
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('http://translate:8080/v1/chat/completions')
    const body = JSON.parse(opts.body)
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(body.temperature).toBe(0)
    expect(body.max_tokens).toBe(500)
    expect(body.response_format.type).toBe('json_schema')
    expect(body.response_format.json_schema.schema).toEqual(DIGEST_SCHEMA)
  })

  it('omits response_format when no schema is given', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'hi' } }] }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    await chatCompletion('http://x/v1/chat/completions', [{ role: 'user', content: 'hi' }], {})
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.response_format).toBeUndefined()
  })
})

describe('completion guards', () => {
  it('flags thinking traces with the shared prefixes', () => {
    expect(looksLikeThinking('The user wants me to summarize...')).toBe(true)
    expect(looksLikeThinking('Let me write the JSON now.')).toBe(true)
    expect(looksLikeThinking('{"title":"Clean"}')).toBe(false)
  })
  it('flags Japanese-dominated output when the source was English', () => {
    expect(looksJapanese('これは日本語の出力です')).toBe(true)
    expect(looksJapanese('This is the English summary')).toBe(false)
  })
})
