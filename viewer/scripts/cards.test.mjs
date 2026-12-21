// @vitest-environment node
/* Member card synthesis: recency-weighted preparation (recent window full,
   older condensed, evidence metadata, stale-current dropping), tier/hash
   pending checks, store pending selection, and the retrying generator. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import { CARD_PROMPT_ID, INSTR_CARD } from './digest-llm.mjs'
import { cardInputHash } from './db.mjs'
import {
  CardGenerationError,
  createCardGenerator,
  enrichCardSections,
  isCardPending,
  pendingCardsFromStore,
  prepareCardData,
} from './cards.mjs'

let tmp = null
let handles = []
afterEach(() => {
  for (const h of handles) {
    try {
      h.close()
    } catch {}
  }
  handles = []
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const roster = [
  { slug: '上村_ひなの', roman: 'Hinano Kamimura', site: 'hinatazaka46' },
  { slug: '丹生_明里', roman: 'Akari Nibu', site: 'hinatazaka46' },
  { slug: '浅井_恋乃未', roman: 'Konomi Asai', site: 'sakurazaka46' },
]

const posts = [
  { post_id: '1', at: '2026/11/01 10:00:00', title: 'A', body: '丹生明里ちゃんとゲスト' },
  { post_id: '2', at: '2026/12/01 10:00:00', title: 'B', body: '普通の日記' },
  { post_id: '3', at: '2025/06/01 10:00:00', title: 'C', body: '古い投稿' },
]
const digests = [
  {
    month: '2026/12',
    post_count: 1,
    title: 'December title',
    summary: 'December summary',
    bullets: [{ text: 'Recent bullet', post_ids: ['2'] }],
    notable: [{ post_id: '2', kind: 'promo', blurb: 'Recent notable' }],
    src: 'e4b',
    prompt: 'md-v1',
    input_hash: 'dh2',
    generated_at: '2026-12-20T00:00:00Z',
  },
  {
    month: '2025/06',
    post_count: 1,
    title: 'Old title',
    summary: 'Old summary',
    bullets: [{ text: 'Old bullet', post_ids: ['3'] }],
    notable: [{ post_id: '3', kind: 'milestone', blurb: 'Old milestone' }],
    src: 'e4b',
    prompt: 'md-v1',
    input_hash: 'dh1',
    generated_at: '2025-06-30T00:00:00Z',
  },
]
const facts = {
  member_key: '上村_ひなの',
  site: 'hinatazaka46',
  facts: { birthdate: '2004-04-12', born: 'Tokyo' },
  source: 'akb48.fandom.com',
  source_rev: 10,
  fetched_at: '2026-12-01T00:00:00Z',
  input_hash: 'fh1',
}
const member = { member_key: '上村_ひなの', member_name: '上村 ひなの', site: 'hinatazaka46' }

describe('prepareCardData', () => {
  it('keeps recent months full, condenses older months, and computes stats/hash/evidence', () => {
    const p = prepareCardData({ member, digests, facts, posts, roster, asOf: '2026-12' })
    expect(p.stats.total_posts).toBe(3)
    expect(p.stats.recent_posts).toBe(2) // 2025-06 is outside 2026-01..2026-12
    expect(p.stats.top_co_mentioners).toEqual([{ name: '丹生 明里', roman: 'Akari Nibu', posts: 1 }])
    expect(p.recentStart).toBe('2026-01')
    const [recent, old] = p.promptDigests
    expect(recent.month).toBe('2026-12')
    expect(recent.condensed).toBe(false)
    expect(recent.bullets).toHaveLength(1)
    expect(old.month).toBe('2025-06')
    expect(old.condensed).toBe(true)
    expect(old.summary).toBe('')
    expect(old.bullets).toEqual([])
    expect(old.notable).toEqual([{ post_id: '3', kind: 'milestone', blurb: 'Old milestone' }])
    expect([...p.allowedIds].sort()).toEqual(['2', '3']) // old bullet id 3 is not shown
    expect(p.evidenceMonths.get('2')).toEqual(new Set(['2026-12']))
    expect(p.sourceText).toContain('Recent bullet')
    expect(p.sourceText).toContain('birthdate')
    expect(p.inputHash).toBe(
      cardInputHash({
        digests: [
          { month: '2026-12', input_hash: 'dh2' },
          { month: '2025-06', input_hash: 'dh1' },
        ],
        stats: p.stats,
        factsHash: 'fh1',
        asOf: '2026-12',
      }),
    )
  })

  it('handles a member with no facts and a single digest', () => {
    const p = prepareCardData({
      member,
      digests: [digests[0]],
      facts: null,
      posts: posts.slice(0, 2),
      roster,
      asOf: '2026-12',
    })
    expect(p.factsPayload).toBeNull()
    expect(p.promptDigests).toHaveLength(1)
    expect(p.recentStart).toBe('2026-01')
  })
})

describe('enrichCardSections', () => {
  it('adds class/first_seen/last_seen and drops stale current items but keeps timeless milestones', () => {
    const s = enrichCardSections(
      {
        themes: [
          { text: 'Old theme', evidence: ['3'] },
          { text: 'Recent theme', evidence: ['2'] },
        ],
        milestones: [{ text: 'Old milestone', evidence: ['3'] }],
      },
      {
        evidenceMonths: new Map([
          ['3', new Set(['2025-06'])],
          ['2', new Set(['2026-12', '2026-10'])],
        ]),
        recentStart: '2026-01',
      },
    )
    expect(s.dropped).toBe(1)
    expect(s.sections.themes).toEqual([
      { text: 'Recent theme', evidence: ['2'], class: 'current', first_seen: '2026-10', last_seen: '2026-12' },
    ])
    expect(s.sections.milestones).toEqual([
      { text: 'Old milestone', evidence: ['3'], class: 'timeless', first_seen: '2025-06', last_seen: '2025-06' },
    ])
  })
})

describe('isCardPending', () => {
  const base = { src: 'e4b', prompt: CARD_PROMPT_ID, input_hash: 'h' }
  it('applies hash/prompt/src tier rules', () => {
    expect(isCardPending(null, 'h', { src: 'e4b' })).toBe(true)
    expect(isCardPending(base, 'h', { src: 'e4b' })).toBe(false)
    expect(isCardPending(base, 'h', { src: 'e2b' })).toBe(false)
    expect(isCardPending({ ...base, src: 'e2b' }, 'h', { src: 'e4b' })).toBe(true)
    expect(isCardPending({ ...base, prompt: 'card-v1' }, 'h', { src: 'e4b' })).toBe(true)
    expect(isCardPending(base, 'changed', { src: 'e4b' })).toBe(true)
  })
})

const validCard = (over = {}) =>
  JSON.stringify({
    themes: [{ text: 'Music and tours', evidence: ['2'] }],
    milestones: [{ text: 'Joined the group', evidence: ['3'] }],
    ...over,
  })

describe('createCardGenerator', () => {
  const job = { member, digests, facts, posts, asOf: '2026-12' }

  it('generates and enriches a card row', async () => {
    const calls = []
    const gen = createCardGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      roster,
      now: () => '2026-12-22T00:00:00Z',
      call: async (endpoint, messages, opts) => {
        calls.push({ endpoint, messages, opts })
        return validCard()
      },
    })
    const row = await gen.cardForMember(job)
    expect(calls).toHaveLength(1)
    expect(calls[0].opts.schema.properties).toHaveProperty('themes')
    expect(calls[0].messages[0].content).toBe(INSTR_CARD)
    expect(calls[0].messages[1].content).toContain('As of: 2026-12')
    expect(calls[0].messages[1].content).toContain('birthdate')
    expect(row).toMatchObject({
      member_key: '上村_ひなの',
      src: 'e4b',
      prompt: 'card-v2',
      generated_at: '2026-12-22T00:00:00Z',
    })
    expect(row.card.as_of).toBe('2026-12')
    expect(row.card.stats.total_posts).toBe(3)
    expect(row.card.sections.themes[0]).toMatchObject({
      text: 'Music and tours',
      evidence: ['2'],
      class: 'current',
      first_seen: '2026-12',
      last_seen: '2026-12',
    })
    expect(row.card.sections.milestones[0]).toMatchObject({
      class: 'timeless',
      first_seen: '2025-06',
      last_seen: '2025-06',
    })
  })

  it('retries once on an unknown evidence id', async () => {
    let n = 0
    const logs = []
    const gen = createCardGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      roster,
      log: (m) => logs.push(m),
      call: async () => {
        n++
        return n === 1 ? validCard({ themes: [{ text: 'Bad cite', evidence: ['999'] }] }) : validCard()
      },
    })
    const row = await gen.cardForMember(job)
    expect(n).toBe(2)
    expect(logs[0]).toMatch(/retrying once/)
    expect(row.card.sections.themes[0].text).toBe('Music and tours')
  })

  it('retries once on a wrong-site name', async () => {
    let n = 0
    const gen = createCardGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      roster,
      call: async () => {
        n++
        return n === 1
          ? validCard({ themes: [{ text: 'Konomi Asai appeared', evidence: ['2'] }] })
          : validCard()
      },
    })
    const row = await gen.cardForMember(job)
    expect(n).toBe(2)
    expect(row.card.sections.themes[0].text).toBe('Music and tours')
  })

  it('throws CardGenerationError after the retry budget', async () => {
    let n = 0
    const gen = createCardGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      roster,
      call: async () => {
        n++
        return validCard({ themes: [{ text: 'Bad cite', evidence: ['999'] }] })
      },
    })
    await expect(gen.cardForMember(job)).rejects.toBeInstanceOf(CardGenerationError)
    expect(n).toBe(2)
  })
})

async function seededStore() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-'))
  const p = path.join(tmp, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  db.close()
  const raw = new DatabaseSync(p)
  const ins = raw.prepare(
    'INSERT INTO posts (member_key, site, post_id, member_name, title, at, body, body_md5, content_html, content_md5) VALUES (?,?,?,?,?,?,?,?,?,?)',
  )
  for (const post of posts) ins.run('上村_ひなの', 'hinatazaka46', post.post_id, '上村 ひなの', post.title, post.at, post.body, `m${post.post_id}`, null, null)
  ins.run('丹生_明里', 'hinatazaka46', '9', '丹生 明里', 'T', '2026/10/01 10:00:00', 'x', 'm9', null, null)
  raw.close()
  const store = openDigestStore(p)
  handles.push(store)
  store.upsertFact(facts)
  store.upsertFact({ ...facts, member_key: '丹生_明里', facts: { birthdate: '2001-02-15' }, input_hash: 'fh-nibu', site: 'hinatazaka46' })
  store.upsertDigest({ member_key: '上村_ひなの', month: '2026/12', ...digests[0], input_hash: 'dh2' })
  store.upsertDigest({ member_key: '上村_ひなの', month: '2025/06', ...digests[1], input_hash: 'dh1' })
  store.upsertDigest({ member_key: '丹生_明里', month: '2026/10', ...digests[0], month: '2026/10', input_hash: 'nih' })
  return { p, store }
}

describe('pendingCardsFromStore', () => {
  it('finds members with digests, generates a row, and goes quiet until inputs change', async () => {
    const { store } = await seededStore()
    expect(store.latestPostMonth()).toBe('2026-12')
    expect(store.memberInfo('上村_ひなの')).toEqual({
      member_key: '上村_ひなの',
      site: 'hinatazaka46',
      member_name: '上村 ひなの',
    })
    expect(store.memberPosts('上村_ひなの')).toHaveLength(3)
    const pending = pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b' })
    expect(pending.map((j) => j.member.member_key)).toEqual(['上村_ひなの', '丹生_明里'])

    const gen = createCardGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      roster,
      call: async () =>
        JSON.stringify({ themes: [{ text: 'Theme', evidence: ['2'] }] }),
    })
    for (const job of pending) {
      const row = await gen.cardForMember(job)
      expect(store.upsertCard(row)).toBe('added')
    }
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b' })).toEqual([])

    // input change reopens only that member
    store.upsertDigest({ member_key: '上村_ひなの', month: '2026/12', ...digests[0], input_hash: 'dh2b' })
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b' }).map((j) => j.member.member_key)).toEqual([
      '上村_ひなの',
    ])
    // filters + force + src tier
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b', site: 'sakurazaka46' })).toEqual([])
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b', member: ['丹生_明里'] })).toEqual([])
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b', force: true, limit: 1 })).toHaveLength(1)
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'gemma4' }).length).toBe(2)
    // a fact refresh reopens the card even with unchanged digests
    store.upsertCard({ ...(await gen.cardForMember(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b', force: true, limit: 1 })[0])), member_key: '上村_ひなの' })
    store.upsertFact({ ...facts, facts: { birthdate: '2004-04-12', born: 'Kanagawa' }, input_hash: 'fh2' })
    expect(pendingCardsFromStore({ store, roster, asOf: '2026-12', src: 'e4b' }).map((j) => j.member.member_key)).toEqual([
      '上村_ひなの',
    ])
  })
})
