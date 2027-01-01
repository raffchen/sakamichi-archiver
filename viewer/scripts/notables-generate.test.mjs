// @vitest-environment node
/* Group Digest Editor Pass preparation, pending selection, generator and
   guards over a real temp SQLite store. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import {
  canonicalOpenStorylines,
  collectNotableCandidates,
  createNotableGenerator,
  enrichNotablePayload,
  isNotableMonthPending,
  NotableGenerationError,
  openStorylinesForMonth,
  prepareNotableMonth,
  selectPendingNotableMonths,
  sourceNotableMonths,
} from './notables-generate.mjs'
import { NOTABLE_PROMPT_ID, notableMonthInputHash } from './notables-llm.mjs'

let tmp = null
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  tmp = null
})

const roster = [
  { slug: 'member_a', roman: 'Airi Taniguchi', site: 'nogizaka46' },
  { slug: 'member_b', roman: 'Konomi Asai', site: 'nogizaka46' },
  { slug: 'member_c', roman: 'Kira Masumoto', site: 'sakurazaka46' },
]

const digestRow = (member_key, month, notable) => ({
  member_key,
  month,
  post_count: 1,
  title: 'T',
  summary: 'S',
  bullets: [],
  notable,
  src: 'gemma4',
  prompt: 'md-v1',
  input_hash: `h-${member_key}-${month}`,
  generated_at: '2026-12-01T00:00:00Z',
})

async function seeded() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notable-gen-'))
  const p = path.join(tmp, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  await db.syncBlogPosts(
    new Map([
      [
        'member_a',
        {
          site: 'nogizaka46',
          uuid: 'u1',
          name: 'Airi Taniguchi',
          src_mtime: 1,
          posts: [
            { id: 101, title: 'Formation', at: '2026/10/19 10:00:00', body: 'b', thumb: null },
            { id: 102, title: 'Kohaku', at: '2026/11/13 10:00:00', body: 'b', thumb: null },
            { id: 103, title: 'Reflection', at: '2026/12/01 10:00:00', body: 'b', thumb: null },
            { id: 104, title: 'Chatter', at: '2026/09/01 10:00:00', body: 'b', thumb: null },
          ],
        },
      ],
      [
        'member_b',
        {
          site: 'nogizaka46',
          uuid: 'u2',
          name: 'Konomi Asai',
          src_mtime: 2,
          posts: [{ id: 201, title: 'Also Kohaku', at: '2026/11/14 10:00:00', body: 'b', thumb: null }],
        },
      ],
      [
        'member_c',
        {
          site: 'sakurazaka46',
          uuid: 'u3',
          name: 'Kira Masumoto',
          src_mtime: 3,
          posts: [{ id: 301, title: 'Anniversary', at: '2026/11/20 10:00:00', body: 'b', thumb: null }],
        },
      ],
    ]),
  )
  db.close()
  const store = openDigestStore(p)
  store.upsertDigest(
    digestRow('member_a', '2026/10', [
      {
        post_id: '101',
        kind: 'announcement',
        blurb: 'Nogizaka46 announced the 43rd single formation with Airi Taniguchi as center.',
      },
    ]),
  )
  store.upsertDigest(
    digestRow('member_a', '2026/11', [
      { post_id: '102', kind: 'milestone', blurb: 'Nogizaka46 was selected for the 77th Kohaku Uta Gassen.' },
      { post_id: '999', kind: 'announcement', blurb: 'Missing post should be skipped.' },
      { post_id: '102', kind: 'other', blurb: 'Daily chatter should be skipped.' },
    ]),
  )
  store.upsertDigest(
    digestRow('member_b', '2026/11', [
      { post_id: '201', kind: 'announcement', blurb: 'Nogizaka46 will perform at the 77th Kohaku Uta Gassen.' },
    ]),
  )
  store.upsertDigest(
    digestRow('member_a', '2026/12', [
      { post_id: '103', kind: 'announcement', blurb: 'Airi Taniguchi reflected on the Kohaku Uta Gassen selection.' },
    ]),
  )
  store.upsertDigest(
    digestRow('member_a', '2026/09', [
      { post_id: '104', kind: 'other', blurb: 'Only daily chatter in this month.' },
    ]),
  )
  store.upsertDigest(
    digestRow('member_c', '2026/11', [
      { post_id: '301', kind: 'milestone', blurb: 'Sakurazaka46 celebrated its 6th anniversary live.' },
    ]),
  )
  return { p, store }
}

describe('candidate preparation', () => {
  it('collects non-other notables, joins metadata, resolves romanized names and sorts chronologically', async () => {
    const { store } = await seeded()
    const candidates = collectNotableCandidates({
      notables: store.digestNotables({ site: 'nogizaka46', month: '2026/11' }),
      posts: store.postMetaRows({ site: 'nogizaka46', month: '2026/11' }),
      roster,
    })
    expect(candidates.map((c) => c.post_id)).toEqual(['102', '201'])
    expect(candidates[0]).toMatchObject({
      post_id: '102',
      at: '2026/11/13 10:00:00',
      title: 'Kohaku',
      member_key: 'member_a',
      member_name: 'Airi Taniguchi',
      kind: 'milestone',
      blurb: 'Nogizaka46 was selected for the 77th Kohaku Uta Gassen.',
    })
    expect(candidates[1].member_name).toBe('Konomi Asai')
    store.close()
  })

  it('resolves relay accounts to English labels and prefers individual posts on duplicate post_id', () => {
    const cands = collectNotableCandidates({
      notables: [
        { member_key: '5期生リレー', month: '2026/11', notable: [{ post_id: '5', kind: 'announcement', blurb: 'Relay post' }] },
        { member_key: 'member_a', month: '2026/11', notable: [{ post_id: '5', kind: 'announcement', blurb: 'Member post' }] },
      ],
      posts: [
        { member_key: '5期生リレー', post_id: '5', at: '2026/11/01 10:00:00', title: 'R', site: 'nogizaka46', member_name: '5期生' },
        { member_key: 'member_a', post_id: '5', at: '2026/11/01 10:00:00', title: 'M', site: 'nogizaka46', member_name: 'Airi' },
      ],
      roster,
    })
    expect(cands).toHaveLength(1)
    expect(cands[0].member_key).toBe('member_a')
    expect(cands[0].member_name).toBe('Airi Taniguchi')

    const relayOnly = collectNotableCandidates({
      notables: [{ member_key: '5期生リレー', month: '2026/11', notable: [{ post_id: '6', kind: 'promo', blurb: 'Relay post' }] }],
      posts: [{ member_key: '5期生リレー', post_id: '6', at: '2026/11/01 10:00:00', title: 'R', site: 'nogizaka46', member_name: '5期生' }],
      roster,
    })
    expect(relayOnly[0].member_name).toBe('5th Generation')
  })

  it('rewrites nickname variants in candidate blurbs via member facts', () => {
    const cands = collectNotableCandidates({
      notables: [
        {
          member_key: '柴田_柚菜',
          month: '2026/11',
          notable: [
            {
              post_id: '1',
              kind: 'release',
              blurb: 'The formation was announced with Riryan and Renka as centers.',
            },
          ],
        },
      ],
      posts: [
        { member_key: '柴田_柚菜', post_id: '1', at: '2026/11/01 10:00:00', title: 'Post', site: 'nogizaka46', member_name: '柴田 柚菜' },
      ],
      roster: [
        { slug: '伊藤_理々杏', roman: 'Riria Ito', site: 'nogizaka46' },
        { slug: '柴田_柚菜', roman: 'Yuna Shibata', site: 'nogizaka46' },
      ],
      facts: [{ member_key: '伊藤_理々杏', facts: { nicknames: ['Ririan'] } }],
    })
    expect(cands[0].blurb).toBe('The formation was announced with Riria Ito and Renka as centers.')
  })

  it('canonicalizes show titles in candidate blurbs', () => {
    const cands = collectNotableCandidates({
      notables: [
        {
          member_key: 'member_a',
          notable: [
            {
              post_id: '105033',
              kind: 'solo',
              blurb: "Rio Nagashima will become the third MC for TBS Channel 1's Nogizaka Oshimeshi-chu.",
            },
          ],
        },
      ],
      posts: [{ member_key: 'member_a', post_id: '105033', at: '2026/11/29 11:10:28', title: 'T', member_name: '長嶋 凛桜' }],
      roster,
    })
    expect(cands[0].blurb).toBe(
      "Rio Nagashima will become the third MC for TBS Channel 1's Nogizaka Otameshichuu.",
    )
  })

  it('prepares a job with allowed ids, source text, open storylines and stable input hash', async () => {
    const { store } = await seeded()
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/10',
      payload: {
        storylines: [
          {
            id: 'nogizaka46:101',
            kind: 'release',
            title: '43rd Single Formation',
            summary: 'The formation was revealed.',
            significance: 'New single formation reveal',
            anchor_post_id: '101',
            anchor_at: '2026/10/19 10:00:00',
            post_ids: ['101'],
            key_posts: [{ post_id: '101', member_name: 'Airi Taniguchi', angle: 'Named center' }],
          },
        ],
        attachments: [],
      },
      src: 'e4b',
      prompt: NOTABLE_PROMPT_ID,
      input_hash: 'old',
      generated_at: 't',
    })
    const oct = openStorylinesForMonth(store, 'nogizaka46', '2026/12')
    expect(oct.map((s) => s.id)).toEqual(['nogizaka46:101'])
    expect(oct[0]).toMatchObject({
      month: '2026-10',
      kind: 'release',
      anchor_date: '2026/10/19 10:00:00',
      title: '43rd Single Formation',
      post_ids: ['101'],
    })
    const job = prepareNotableMonth({ store, site: 'nogizaka46', month: '2026/12', roster })
    expect(job.candidates.map((c) => c.post_id)).toEqual(['103'])
    expect([...job.allowedPostIds]).toEqual(['103'])
    expect([...job.openStorylineIds]).toEqual(['nogizaka46:101'])
    expect(job.sourceText).toContain('Airi Taniguchi')
    expect(job.sourceText).toContain('43rd Single Formation')
    expect(job.inputHash).toBe(
      notableMonthInputHash('nogizaka46', '2026/12', job.candidates, job.openStorylines),
    )
    const same = prepareNotableMonth({ store, site: 'nogizaka46', month: '2026/12', roster })
    expect(same.inputHash).toBe(job.inputHash)
    store.close()
  })

  it('limits open storylines to the previous two months and excludes current/later months', () => {
    const rows = [
      {
        site: 'nogizaka46',
        month: '2026/09',
        payload: { storylines: [{ id: 'nogizaka46:9', kind: 'live', title: 'Old', anchor_at: '2026/09/01' }] },
      },
      {
        site: 'nogizaka46',
        month: '2026/10',
        payload: { storylines: [{ id: 'nogizaka46:10', kind: 'release', title: 'Oct', anchor_at: '2026/10/01' }] },
      },
      {
        site: 'nogizaka46',
        month: '2026/11',
        payload: { storylines: [{ id: 'nogizaka46:11', kind: 'live', title: 'Nov', anchor_at: '2026/11/01' }] },
      },
      {
        site: 'nogizaka46',
        month: '2026/12',
        payload: { storylines: [{ id: 'nogizaka46:12', kind: 'live', title: 'Dec', anchor_at: '2026/12/01' }] },
      },
      {
        site: 'sakurazaka46',
        month: '2026/11',
        payload: { storylines: [{ id: 'sakurazaka46:11', kind: 'live', title: 'Other site', anchor_at: '2026/11/01' }] },
      },
    ]
    expect(canonicalOpenStorylines(rows, { site: 'nogizaka46', month: '2026/12' }).map((s) => s.id)).toEqual([
      'nogizaka46:10',
      'nogizaka46:11',
    ])
  })
})

describe('pending selection + tier rules', () => {
  it('enumerates source months excluding other-only units, sorted oldest-first', async () => {
    const { store } = await seeded()
    expect(sourceNotableMonths(store).map((u) => `${u.site}/${u.month}`)).toEqual([
      'nogizaka46/2026/10',
      'nogizaka46/2026/11',
      'sakurazaka46/2026/11',
      'nogizaka46/2026/12',
    ])
    const pending = selectPendingNotableMonths({ store, src: 'e4b', roster })
    expect(pending.map((j) => `${j.site}/${j.month}`)).toEqual([
      'nogizaka46/2026/10',
      'nogizaka46/2026/11',
      'sakurazaka46/2026/11',
      'nogizaka46/2026/12',
    ])
    expect(
      selectPendingNotableMonths({ store, src: 'e4b', roster, site: 'nogizaka46', from: '2026/11' }).map(
        (j) => `${j.site}/${j.month}`,
      ),
    ).toEqual(['nogizaka46/2026/11', 'nogizaka46/2026/12'])
    expect(selectPendingNotableMonths({ store, src: 'e4b', roster, month: '2026-11', limit: 1 }).map((j) => j.month)).toEqual([
      '2026/11',
    ])
    store.close()
  })

  it('is pending on missing row, hash change, prompt bump or stronger src only', () => {
    const ex = { src: 'e4b', prompt: NOTABLE_PROMPT_ID, input_hash: 'h1' }
    expect(isNotableMonthPending(null, 'h1', { src: 'e4b' })).toBe(true)
    expect(isNotableMonthPending(ex, 'h1', { src: 'e4b' })).toBe(false)
    expect(isNotableMonthPending({ ...ex, src: 'e2b' }, 'h1', { src: 'e4b' })).toBe(true)
    expect(isNotableMonthPending(ex, 'h2', { src: 'e4b' })).toBe(true)
    expect(isNotableMonthPending({ ...ex, prompt: 'old' }, 'h1', { src: 'e4b' })).toBe(true)
    expect(isNotableMonthPending({ ...ex, src: 'e2b' }, 'h1', { src: 'e4b' })).toBe(true)
    expect(isNotableMonthPending(ex, 'h1', { src: 'e2b' })).toBe(false)
  })

  it('changes the later month hash when a prior month storyline row appears', async () => {
    const { store } = await seeded()
    const before = prepareNotableMonth({ store, site: 'nogizaka46', month: '2026/12', roster })
    expect(before.openStorylines).toEqual([])
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/11',
      payload: {
        storylines: [
          {
            id: 'nogizaka46:102',
            kind: 'live',
            title: '77th Kohaku Uta Gassen',
            summary: 'Nogizaka46 was selected.',
            significance: 'Kohaku selection',
            anchor_post_id: '102',
            anchor_at: '2026/11/13 10:00:00',
            post_ids: ['102', '201'],
            key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: '' }],
          },
        ],
        attachments: [],
      },
      src: 'e4b',
      prompt: NOTABLE_PROMPT_ID,
      input_hash: 'prior',
      generated_at: 't',
    })
    const after = prepareNotableMonth({ store, site: 'nogizaka46', month: '2026/12', roster })
    expect(after.openStorylines.map((s) => s.id)).toEqual(['nogizaka46:102'])
    expect(after.inputHash).not.toBe(before.inputHash)
    const pending = selectPendingNotableMonths({ store, src: 'e4b', roster })
    expect(pending.find((j) => j.site === 'nogizaka46' && j.month === '2026/12').inputHash).toBe(after.inputHash)
    store.close()
  })
})

describe('createNotableGenerator', () => {
  const candidate = (id, name, at = '2026/11/13 10:00:00', key = 'member_a') => ({
    post_id: id,
    at,
    title: `T${id}`,
    member_key: key,
    member_name: name,
    kind: 'announcement',
    blurb: `${name} announced something important.`,
  })

  const jobFor = (overrides = {}) => {
    const candidates = overrides.candidates ?? [
      candidate('102', 'Airi Taniguchi'),
      candidate('201', 'Konomi Asai', '2026/11/14 10:00:00', 'member_b'),
    ]
    const openStorylines = overrides.openStorylines ?? [
      {
        id: 'nogizaka46:101',
        month: '2026-10',
        kind: 'release',
        anchor_date: '2026/10/19 10:00:00',
        title: '43rd Single Formation',
        summary: 'Formation was revealed.',
        post_ids: ['101'],
      },
    ]
    const site = 'nogizaka46'
    const month = '2026/11'
    return {
      site,
      month,
      candidates,
      openStorylines,
      allowedPostIds: new Set(candidates.map((c) => c.post_id)),
      openStorylineIds: new Set(openStorylines.map((s) => s.id)),
      sourceText: candidates.map((c) => `${c.member_name} ${c.blurb}`).join('\n'),
      inputHash: notableMonthInputHash(site, month, candidates, openStorylines),
      ...overrides,
    }
  }

  const validPass = (overrides = {}) =>
    JSON.stringify({
      storylines: [
        {
          kind: 'live',
          title: 'Nogizaka46 Selected for 77th Kohaku Uta Gassen',
          summary: 'Nogizaka46 was selected for the 77th Kohaku Uta Gassen.',
          significance: 'Kohaku selection',
          anchor_post_id: '102',
          post_ids: ['102', '201'],
          post_angles: { '201': 'Also welcomed the selection' },
          key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: 'Shared the news' }],
        },
      ],
      attachments: [],
      ...overrides,
    })

  it('generates a stamped row with stable id, anchor_at and corrected attachment member_key', async () => {
    const calls = []
    const call = async (endpoint, messages, options) => {
      calls.push({ endpoint, messages, options })
      return JSON.stringify({
        storylines: [
          {
            kind: 'live',
            title: 'Nogizaka46 Selected for 77th Kohaku Uta Gassen',
            summary: 'Nogizaka46 was selected for the 77th Kohaku Uta Gassen.',
            significance: 'Kohaku selection',
            anchor_post_id: '102',
            post_ids: ['102'],
            post_angles: {},
            key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: 'Shared the news' }],
          },
        ],
        attachments: [
          {
            storyline_id: 'nogizaka46:101',
            post_id: '201',
            member_key: 'wrong_key',
            angle: 'Reacted to the formation',
          },
        ],
      })
    }
    const gen = createNotableGenerator({
      endpoint: 'http://sidecar/v1/chat/completions',
      src: 'e4b',
      roster: [
        { slug: 'member_a', roman: 'Airi Taniguchi', site: 'nogizaka46' },
        { slug: 'member_b', roman: 'Konomi Asai', site: 'nogizaka46' },
      ],
      now: () => '2026-12-01T00:00:00Z',
      call,
    })
    const job = jobFor()
    const row = await gen.notableMonth(job)
    expect(calls).toHaveLength(1)
    expect(calls[0].endpoint).toBe('http://sidecar/v1/chat/completions')
    expect(calls[0].options.schema.required).toEqual(['storylines', 'attachments'])
    expect(calls[0].messages[1].content).toContain('### post_id=102 | 2026/11/13 10:00:00 | Airi Taniguchi | member_a')
    expect(calls[0].messages[1].content).toContain('### storyline_id=nogizaka46:101 | release')
    expect(row).toMatchObject({
      site: 'nogizaka46',
      month: '2026/11',
      src: 'e4b',
      prompt: NOTABLE_PROMPT_ID,
      input_hash: job.inputHash,
      generated_at: '2026-12-01T00:00:00Z',
    })
    expect(row.payload.storylines[0]).toMatchObject({
      id: 'nogizaka46:102',
      anchor_at: '2026/11/13 10:00:00',
      kind: 'live',
      significance: 'Kohaku selection',
    })
    expect(row.payload.attachments[0]).toEqual({
      storyline_id: 'nogizaka46:101',
      post_id: '201',
      member_key: 'member_b',
      angle: 'Reacted to the formation',
    })
  })

  it('retries once on invalid output and can canonicalize song titles', async () => {
    let n = 0
    const gen = createNotableGenerator({
      endpoint: 'http://x/v1/chat/completions',
      songs: [{ title: 'Kimi Loss', sites: ['nogizaka46'], jp: ['君ロス'] }],
      call: async () => {
        n++
        return n === 1
          ? 'not json'
          : JSON.stringify({
              storylines: [
                {
                  kind: 'release',
                  title: '君ロス release announced',
                  summary: 'Nogizaka46 announced the release of 君ロス.',
                  significance: 'New single release',
                  anchor_post_id: '102',
                  post_ids: ['102'],
                  post_angles: {},
                  key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: '' }],
                },
              ],
              attachments: [],
            })
      },
    })
    const row = await gen.notableMonth(
      jobFor({ candidates: [candidate('102', 'Airi Taniguchi')], openStorylines: [] }),
    )
    expect(n).toBe(2)
    expect(row.payload.storylines[0].title).toBe('Kimi Loss release announced')
    expect(row.payload.storylines[0].summary).toContain('Kimi Loss')
  })

  it('does not replay truncated or HTTP 400 output on retry', async () => {
    const calls = []
    let n = 0
    const gen = createNotableGenerator({
      endpoint: 'http://x/v1/chat/completions',
      maxAttempts: 2,
      call: async (endpoint, messages) => {
        calls.push(messages)
        n++
        if (n === 1) throw new Error('http 400')
        return JSON.stringify({
          storylines: [
            {
              kind: 'live',
              title: 'Nogizaka46 Selected for 77th Kohaku Uta Gassen',
              summary: 'Nogizaka46 was selected for the 77th Kohaku Uta Gassen.',
              significance: 'Kohaku selection',
              anchor_post_id: '102',
              post_ids: ['102', '201'],
              post_angles: { '201': 'Also welcomed the selection' },
              key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: 'Shared the news' }],
            },
          ],
          attachments: [],
        })
      },
    })
    const row = await gen.notableMonth(jobFor())
    expect(row.payload.storylines).toHaveLength(1)
    expect(calls).toHaveLength(2)
    expect(calls[1].some((m) => m.role === 'assistant')).toBe(false)
    expect(calls[1].at(-1).content).toContain('http 400')

    const truncCalls = []
    let t = 0
    const truncGen = createNotableGenerator({
      endpoint: 'http://x/v1/chat/completions',
      maxAttempts: 2,
      call: async (endpoint, messages) => {
        truncCalls.push(messages)
        t++
        if (t === 1) return '{"storylines":[{"title":"cut off'
        return '{}'
      },
    })
    await expect(truncGen.notableMonth(jobFor())).rejects.toBeInstanceOf(NotableGenerationError)
    expect(truncCalls).toHaveLength(2)
    expect(truncCalls[1].some((m) => m.role === 'assistant')).toBe(false)
  })

  it('rejects ungrounded names / Japanese output after retry and throws NotableGenerationError', async () => {
    let n = 0
    const gen = createNotableGenerator({
      endpoint: 'http://x/v1/chat/completions',
      roster: [
        { slug: 'member_a', roman: 'Airi Taniguchi', site: 'nogizaka46' },
        { slug: 'member_b', roman: 'Konomi Asai', site: 'nogizaka46' },
        { slug: 'member_c', roman: 'Kira Masumoto', site: 'sakurazaka46' },
      ],
      call: async () => {
        n++
        return validPass({
          storylines: [
            {
              kind: 'live',
              title: 'Nogizaka46 Selected for Kohaku',
              summary: 'Kira Masumoto was mentioned despite not being in the posts.',
              significance: 'Kohaku selection',
              anchor_post_id: '102',
              post_ids: ['102', '201'],
              post_angles: { '201': 'Also welcomed the selection' },
              key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: '' }],
            },
          ],
        })
      },
    })
    await expect(gen.notableMonth(jobFor())).rejects.toBeInstanceOf(NotableGenerationError)
    expect(n).toBe(2)

    let japaneseCalls = 0
    const jpGen = createNotableGenerator({
      endpoint: 'http://x/v1/chat/completions',
      call: async () => {
        japaneseCalls++
        return validPass({
          storylines: [
            {
              kind: 'live',
              title: '紅白歌合戦 selection',
              summary: 'Nogizaka46 was selected.',
              significance: 'Kohaku selection',
              anchor_post_id: '102',
              post_ids: ['102', '201'],
              post_angles: { '201': 'Also welcomed the selection' },
              key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: '' }],
            },
          ],
        })
      },
    })
    await expect(jpGen.notableMonth(jobFor())).rejects.toThrow(/Japanese characters|retrying/)
    expect(japaneseCalls).toBe(2)
  })

  it('enrichNotablePayload stamps ids/anchor dates and corrects attachment keys', () => {
    const enriched = enrichNotablePayload(
      {
        storylines: [
          {
            kind: 'release',
            title: 'T',
            summary: 'S',
            significance: 'Why',
            anchor_post_id: '102',
            post_ids: ['102'],
            post_angles: {},
            key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: '' }],
          },
        ],
        attachments: [{ storyline_id: 'nogizaka46:101', post_id: '201', member_key: 'bad', angle: '' }],
      },
      {
        site: 'nogizaka46',
        candidates: [candidate('102', 'Airi Taniguchi'), candidate('201', 'Konomi Asai', '2026/11/14 10:00:00', 'member_b')],
      },
    )
    expect(enriched.storylines[0].id).toBe('nogizaka46:102')
    expect(enriched.storylines[0].anchor_at).toBe('2026/11/13 10:00:00')
    expect(enriched.attachments[0].member_key).toBe('member_b')
  })
})
