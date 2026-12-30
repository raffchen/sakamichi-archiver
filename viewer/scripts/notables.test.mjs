// @vitest-environment node
/* Group Digest read model (schema v16 notable_months): month bounds,
   cross-month attachment folding, post/member enrichment, ordering, site/month
   filters, deterministic sync/prune and cached API behavior. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import {
  buildMemberNameMap,
  buildNotableFeed,
  createNotableApi,
  emptyNotablePayload,
  loadMemberNameMap,
  monthBounds,
  normalizeMonthParam,
  syncNotableMonths,
} from './notables.mjs'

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

describe('month helpers', () => {
  it('normalizes month params and computes calendar bounds', () => {
    expect(normalizeMonthParam(' 2026-11 ')).toBe('2026-11')
    expect(normalizeMonthParam('2026/11')).toBe('2026-11')
    expect(normalizeMonthParam('2026-13')).toBeNull()
    expect(normalizeMonthParam('2026-00')).toBeNull()
    expect(normalizeMonthParam('bad')).toBeNull()
    expect(monthBounds('2026-11')).toEqual({ month: '2026-11', start: '2026-11-01', end: '2026-11-30' })
    expect(monthBounds('2024-02')).toEqual({ month: '2024-02', start: '2024-02-01', end: '2024-02-29' })
    expect(monthBounds('2026/12').end).toBe('2026-12-31')
    expect(monthBounds('bad')).toBeNull()
  })

  it('builds and loads canonical romanized member-name maps', () => {
    const config = {
      members: {
        member_a: { roman: 'Airi Taniguchi' },
        member_b: { roman: 'Konomi Asai' },
      },
    }
    const generations = {
      nogizaka46: {
        1: { name: '井上 和', roman: 'Nagi Inoue' },
        2: { name: '5期生', roman: '5th Generation', relay: true },
      },
      _provenance: 'skipped',
    }
    const map = buildMemberNameMap({ config, generations })
    expect(map.get('membera')).toBe('Airi Taniguchi')
    expect(map.get('井上和')).toBe('Nagi Inoue')
    expect(map.get('5期生')).toBe('5th Generation')
    expect(map.get('')).toBeUndefined()
  })

  it('loads member names from files and tolerates missing files', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notables-names-'))
    const cfg = path.join(tmp, 'archive.config.json')
    const gen = path.join(tmp, 'blog-generations.json')
    fs.writeFileSync(cfg, JSON.stringify({ members: { member_a: { roman: 'Airi Taniguchi' } } }))
    fs.writeFileSync(gen, JSON.stringify({ nogizaka46: { 1: { name: '井上 和', roman: 'Nagi Inoue' } } }))
    const map = loadMemberNameMap({ configFile: cfg, generationsFile: gen })
    expect(map.get('membera')).toBe('Airi Taniguchi')
    expect(map.get('井上和')).toBe('Nagi Inoue')
    const missing = loadMemberNameMap({
      configFile: path.join(tmp, 'nope.json'),
      generationsFile: path.join(tmp, 'nope2.json'),
    })
    expect(missing.size).toBe(0)
  })
})

describe('buildNotableFeed', () => {
  const posts = [
    { member_key: 'member_a', post_id: '101', at: '2026/11/01 10:00:00', title: 'Formation', site: 'nogizaka46', member_name: '谷口 愛季' },
    { member_key: 'member_a', post_id: '102', at: '2026/11/13 10:00:00', title: 'Kohaku', site: 'nogizaka46', member_name: '谷口 愛季' },
    { member_key: 'member_a', post_id: '103', at: '2026/12/01 10:00:00', title: 'Reflection', site: 'nogizaka46', member_name: '谷口 愛季' },
    { member_key: 'member_b', post_id: '201', at: '2026/11/14 10:00:00', title: 'Also Kohaku', site: 'nogizaka46', member_name: '浅井 恋乃未' },
    { member_key: 'member_c', post_id: '301', at: '2026/11/20 10:00:00', title: 'Anniversary', site: 'sakurazaka46', member_name: '増本 綺良' },
  ]
  const memberNames = buildMemberNameMap({
    config: {
      members: {
        member_a: { roman: 'Airi Taniguchi' },
        member_b: { roman: 'Konomi Asai' },
        member_c: { roman: 'Kira Masumoto' },
      },
    },
  })

  const story = (extra = {}) => ({
    kind: 'release',
    title: 'Storyline',
    summary: 'Summary.',
    significance: 'Why chosen',
    anchor_post_id: '101',
    anchor_at: '2026/11/01 10:00:00',
    post_ids: ['101'],
    key_posts: [{ post_id: '101', member_name: 'Airi Taniguchi', angle: 'Named center' }],
    ...extra,
  })

  const rows = [
    {
      site: 'nogizaka46',
      month: '2026/11',
      generated_at: '2026-12-05T00:00:00Z',
      payload: {
        storylines: [
          story({
            id: 'nogizaka46:101',
            kind: 'release',
            title: '43rd Single Formation',
            significance: 'New single formation reveal',
          }),
          story({
            id: 'nogizaka46:102',
            kind: 'live',
            title: 'Nogizaka46 Selected for Kohaku',
            significance: 'Kohaku selection',
            anchor_post_id: '102',
            anchor_at: '2026/11/13 10:00:00',
            post_ids: ['102', '201'],
            post_angles: { '201': 'Also shared the news' },
            key_posts: [{ post_id: '102', member_name: 'Airi Taniguchi', angle: 'Shared the news' }],
          }),
        ],
        attachments: [],
      },
    },
    {
      site: 'sakurazaka46',
      month: '2026/11',
      generated_at: '2026-12-04T00:00:00Z',
      payload: {
        storylines: [
          story({
            id: 'sakurazaka46:301',
            kind: 'milestone',
            title: 'Sakurazaka46 6th Anniversary Live',
            significance: 'Group anniversary',
            anchor_post_id: '301',
            anchor_at: '2026/11/20 10:00:00',
            post_ids: ['301'],
            key_posts: [{ post_id: '301', member_name: 'Kira Masumoto', angle: 'Performed' }],
          }),
        ],
        attachments: [],
      },
    },
    {
      site: 'nogizaka46',
      month: '2026/12',
      generated_at: '2027-01-05T00:00:00Z',
      payload: {
        storylines: [],
        attachments: [
          { storyline_id: 'nogizaka46:102', post_id: '103', member_key: 'member_a', angle: 'Reflected on Kohaku' },
          { storyline_id: 'nogizaka46:102', post_id: '103', member_key: 'member_a', angle: 'Duplicate' },
          { storyline_id: 'nogizaka46:102', post_id: '201', member_key: 'member_b', angle: 'Dup base' },
          { storyline_id: 'nogizaka46:999', post_id: '103', member_key: 'member_a', angle: 'Orphan' },
        ],
      },
    },
    {
      site: 'nogizaka46',
      month: '2026/01',
      generated_at: '2026-02-01T00:00:00Z',
      payload: { storylines: [], attachments: [] },
    },
    { site: 'hinatazaka46', month: '2026/11', generated_at: '2026-12-01T00:00:00Z', payload: '{broken' },
  ]

  it('folds cross-month attachments, dedupes posts, enriches metadata and orders by notable date', () => {
    const feed = buildNotableFeed({ rows, posts, memberNames })
    expect(feed.months.map((m) => m.month)).toEqual(['2026-11'])
    const nov = feed.months[0]
    expect(nov).toMatchObject({ start: '2026-11-01', end: '2026-11-30', generated_at: '2026-12-05T00:00:00Z' })
    expect(nov.storylines.map((s) => s.id)).toEqual([
      'sakurazaka46:301',
      'nogizaka46:102',
      'nogizaka46:101',
    ])

    const byId = (id) => nov.storylines.find((s) => s.id === id)
    const release = byId('nogizaka46:101')
    expect(release).toMatchObject({
      site: 'nogizaka46',
      month: '2026-11',
      kind: 'release',
      title: '43rd Single Formation',
      summary: 'Summary.',
      significance: 'New single formation reveal',
      anchor_post_id: '101',
      anchor_at: '2026/11/01 10:00:00',
      first_at: '2026/11/01 10:00:00',
      last_at: '2026/11/01 10:00:00',
      date_range: { start: '2026/11/01 10:00:00', end: '2026/11/01 10:00:00' },
      post_count: 1,
      post_ids: ['101'],
    })
    expect(release.key_posts).toEqual([
      {
        post_id: '101',
        member_key: 'member_a',
        member_name: 'Airi Taniguchi',
        angle: 'Named center',
        site: 'nogizaka46',
        at: '2026/11/01 10:00:00',
        title: 'Formation',
      },
    ])
    expect(release.posts[0]).toMatchObject({
      post_id: '101',
      member_key: 'member_a',
      member_name: 'Airi Taniguchi',
      site: 'nogizaka46',
      at: '2026/11/01 10:00:00',
      title: 'Formation',
      angle: 'Named center',
      attached: false,
    })

    const live = byId('nogizaka46:102')
    expect(live.post_ids).toEqual(['102', '201', '103'])
    expect(live.post_count).toBe(3)
    expect(live.first_at).toBe('2026/11/13 10:00:00')
    expect(live.last_at).toBe('2026/12/01 10:00:00')
    expect(live.date_range).toEqual({ start: '2026/11/13 10:00:00', end: '2026/12/01 10:00:00' })
    expect(live.posts.map((p) => p.post_id)).toEqual(['102', '201', '103'])
    expect(live.posts.find((p) => p.post_id === '201')).toMatchObject({
      member_name: 'Konomi Asai',
      attached: false,
      angle: 'Also shared the news',
    })
    expect(live.posts.find((p) => p.post_id === '103')).toMatchObject({
      member_key: 'member_a',
      member_name: 'Airi Taniguchi',
      site: 'nogizaka46',
      at: '2026/12/01 10:00:00',
      title: 'Reflection',
      angle: 'Reflected on Kohaku',
      attached: true,
    })
    expect(live.key_posts).toEqual([
      {
        post_id: '102',
        member_key: 'member_a',
        member_name: 'Airi Taniguchi',
        angle: 'Shared the news',
        site: 'nogizaka46',
        at: '2026/11/13 10:00:00',
        title: 'Kohaku',
      },
    ])

    expect(feed.generated).toEqual({
      months: 1,
      storylines: 3,
      entries: 5,
      latest_at: '2026-12-05T00:00:00Z',
    })
  })

  it('keeps old rows without post_angles readable with blank related angles', () => {
    const feed = buildNotableFeed({
      rows: [
        {
          site: 'nogizaka46',
          month: '2026/11',
          generated_at: 't',
          payload: {
            storylines: [
              story({
                id: 'nogizaka46:101',
                post_ids: ['101', '201'],
                key_posts: [{ post_id: '101', member_name: 'Airi Taniguchi', angle: 'Named center' }],
              }),
            ],
            attachments: [],
          },
        },
      ],
      posts,
      memberNames,
    })
    const related = feed.months[0].storylines[0].posts.find((p) => p.post_id === '201')
    expect(related).toMatchObject({ post_id: '201', angle: '' })
  })

  it('orders storylines by notable date newest first regardless of kind', () => {
    const dup = buildNotableFeed({
      rows: [
        {
          site: 'nogizaka46',
          month: '2026/11',
          generated_at: 't',
          payload: {
            storylines: [
              story({
                id: 'nogizaka46:1',
                kind: 'release',
                anchor_post_id: '1',
                post_ids: ['1'],
                key_posts: [{ post_id: '1', member_name: 'M', angle: '' }],
                anchor_at: '2026/11/01 10:00:00',
                first_at: '2026/11/01 10:00:00',
                last_at: '2026/11/01 10:00:00',
              }),
              story({
                id: 'nogizaka46:2',
                kind: 'milestone',
                anchor_post_id: '2',
                post_ids: ['2'],
                key_posts: [{ post_id: '2', member_name: 'M', angle: '' }],
                anchor_at: '2026/11/20 10:00:00',
                first_at: '2026/11/20 10:00:00',
                last_at: '2026/11/20 10:00:00',
              }),
              story({
                id: 'nogizaka46:3',
                kind: 'roster',
                anchor_post_id: '3',
                post_ids: ['3'],
                key_posts: [{ post_id: '3', member_name: 'M', angle: '' }],
                anchor_at: '2026/11/10 10:00:00',
                first_at: '2026/11/10 10:00:00',
                last_at: '2026/11/10 10:00:00',
              }),
            ],
            attachments: [],
          },
        },
      ],
    })
    expect(dup.months[0].storylines.map((s) => s.id)).toEqual([
      'nogizaka46:2',
      'nogizaka46:3',
      'nogizaka46:1',
    ])
  })

  it('rewrites known member nickname variants in storyline prose from member_facts', () => {
    const feed = buildNotableFeed({
      rows: [
        {
          site: 'nogizaka46',
          month: '2026/11',
          generated_at: 't',
          payload: {
            storylines: [
              story({
                id: 'nogizaka46:1',
                kind: 'release',
                title: 'Riryan and Renka announced as centers',
                summary: 'The formation features Riryan and Renka as centers.',
                significance: 'Center announcement',
                anchor_post_id: '1',
                post_ids: ['1'],
                key_posts: [{ post_id: '1', member_name: 'Yuna Shibata', angle: 'Shared Riryan news' }],
              }),
            ],
            attachments: [],
          },
        },
      ],
      posts: [
        { member_key: '柴田_柚菜', post_id: '1', at: '2026/11/01 10:00:00', title: 'Post', site: 'nogizaka46', member_name: '柴田 柚菜' },
      ],
      memberNames: buildMemberNameMap({
        config: {
          members: {
            '伊藤_理々杏': { roman: 'Riria Ito' },
            '柴田_柚菜': { roman: 'Yuna Shibata' },
          },
        },
      }),
      facts: [{ member_key: '伊藤_理々杏', facts: { nicknames: ['Ririan'] } }],
    })
    const st = feed.months[0].storylines[0]
    expect(st.title).toBe('Riria Ito and Renka announced as centers')
    expect(st.summary).toBe('The formation features Riria Ito and Renka as centers.')
    expect(st.key_posts[0].angle).toBe('Shared Riria Ito news')
  })

  it('filters by site and month, returns empty month shells, and tolerates malformed data', () => {
    const nogi = buildNotableFeed({ rows, posts, memberNames, site: 'nogizaka46' })
    expect(nogi.months.map((m) => m.month)).toEqual(['2026-11'])
    expect(nogi.months[0].storylines.map((s) => s.id)).toEqual(['nogizaka46:102', 'nogizaka46:101'])
    expect(nogi.months[0].generated_at).toBe('2026-12-05T00:00:00Z')

    const saka = buildNotableFeed({ rows, posts, memberNames, site: 'sakurazaka46' })
    expect(saka.months[0].storylines.map((s) => s.id)).toEqual(['sakurazaka46:301'])
    expect(saka.months[0].generated_at).toBe('2026-12-04T00:00:00Z')

    expect(buildNotableFeed({ rows, posts, memberNames, site: 'hinatazaka46' })).toEqual(emptyNotablePayload())

    const nov = buildNotableFeed({ rows, posts, memberNames, month: '2026-11' })
    expect(nov.months.map((m) => m.month)).toEqual(['2026-11'])
    expect(nov.months[0].storylines).toHaveLength(3)

    const dec = buildNotableFeed({ rows, posts, memberNames, month: '2026-12' })
    expect(dec.months).toEqual([
      {
        month: '2026-12',
        start: '2026-12-01',
        end: '2026-12-31',
        storylines: [],
        generated_at: '2027-01-05T00:00:00Z',
      },
    ])
    expect(dec.generated).toEqual({ months: 1, storylines: 0, entries: 0, latest_at: '2027-01-05T00:00:00Z' })

    const jan = buildNotableFeed({ rows, posts, memberNames, month: '2026-01' })
    expect(jan.months[0]).toMatchObject({ month: '2026-01', storylines: [], generated_at: '2026-02-01T00:00:00Z' })

    const missing = buildNotableFeed({ rows, posts, memberNames, month: '2026-09' })
    expect(missing.months[0]).toMatchObject({ month: '2026-09', storylines: [], generated_at: null })
    expect(missing.generated.latest_at).toBeNull()

    expect(buildNotableFeed({ rows, posts, memberNames, month: 'bad' })).toEqual(emptyNotablePayload())
  })
})

async function seededStore() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notables-'))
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
            { id: 101, title: 'Formation', at: '2026/11/01 10:00:00', body: 'b', thumb: null },
            { id: 102, title: 'Kohaku', at: '2026/11/13 10:00:00', body: 'b', thumb: null },
            { id: 103, title: 'Reflection', at: '2026/12/01 10:00:00', body: 'b', thumb: null },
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
    digestRow('member_a', '2026/11', [{ post_id: '101', kind: 'announcement', blurb: 'Big reveal' }]),
  )
  store.upsertDigest(
    digestRow('member_a', '2026/12', [{ post_id: '103', kind: 'other', blurb: 'Daily chatter' }]),
  )
  store.upsertDigest(
    digestRow('member_c', '2026/11', [{ post_id: '301', kind: 'milestone', blurb: 'Anniversary live' }]),
  )
  return { p, store }
}

const storyPayload = (id, anchor = '101', extra = {}) => ({
  storylines: [
    {
      id,
      kind: 'release',
      title: '43rd Single Formation',
      summary: 'The formation was revealed.',
      significance: 'New single formation reveal',
      anchor_post_id: anchor,
      anchor_at: '2026/11/01 10:00:00',
      post_ids: [anchor],
      key_posts: [{ post_id: anchor, member_name: 'Airi Taniguchi', angle: 'Named center' }],
      ...extra,
    },
  ],
  attachments: [],
})

describe('syncNotableMonths', () => {
  it('prunes months whose source candidates vanished and keeps stale-but-present rows', async () => {
    const { store } = await seededStore()
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/11',
      payload: storyPayload('nogizaka46:101'),
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'old-hash',
      generated_at: '2026-12-01T00:00:00Z',
    })
    store.upsertNotableMonth({
      site: 'sakurazaka46',
      month: '2026/11',
      payload: storyPayload('sakurazaka46:301', '301'),
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h2',
      generated_at: '2026-12-01T00:00:00Z',
    })
    // member_a 2026/12 has only an `other` notable -> prune
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/12',
      payload: { storylines: [], attachments: [] },
      input_hash: 'h3',
      src: 'e4b',
      prompt: 'notable-pass-v1',
      generated_at: 't',
    })
    // no digest source at all -> prune
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/10',
      payload: { storylines: [], attachments: [] },
      input_hash: 'h4',
      src: 'e4b',
      prompt: 'notable-pass-v1',
      generated_at: 't',
    })
    expect(syncNotableMonths(store)).toEqual({ months: 2, pruned: 2 })
    const left = store.notableMonthRows()
    expect(left.map((r) => `${r.site}/${r.month}:${r.input_hash}`)).toEqual([
      'nogizaka46/2026/11:old-hash',
      'sakurazaka46/2026/11:h2',
    ])
    expect(syncNotableMonths(store)).toEqual({ months: 2, pruned: 0 })
    store.close()
  })
})

describe('createNotableApi', () => {
  it('serves months/site queries, caches per query, invalidates on change, and tolerates bad payloads', async () => {
    const { p, store } = await seededStore()
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/11',
      payload: storyPayload('nogizaka46:101'),
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h1',
      generated_at: '2026-12-05T00:00:00Z',
    })
    store.upsertNotableMonth({
      site: 'sakurazaka46',
      month: '2026/11',
      payload: storyPayload('sakurazaka46:301', '301'),
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h2',
      generated_at: '2026-12-04T00:00:00Z',
    })
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/12',
      payload: storyPayload('nogizaka46:102', '102', {
        kind: 'live',
        anchor_at: '2026/11/13 10:00:00',
      }),
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h3',
      generated_at: '2027-01-05T00:00:00Z',
    })
    store.upsertNotableMonth({
      site: 'hinatazaka46',
      month: '2026/11',
      payload: '{broken',
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h4',
      generated_at: '2026-12-01T00:00:00Z',
    })
    const reader = new DatabaseSync(p, { readOnly: true })
    handles.push(reader)
    const memberNames = buildMemberNameMap({
      config: {
        members: {
          member_a: { roman: 'Airi Taniguchi' },
          member_b: { roman: 'Konomi Asai' },
          member_c: { roman: 'Kira Masumoto' },
        },
      },
    })
    const api = createNotableApi({ getDb: () => reader, memberNames })

    const all = api.getNotable()
    expect(all.months.map((m) => m.month)).toEqual(['2026-12', '2026-11'])
    expect(all.generated.storylines).toBe(3)
    expect(all.generated.months).toBe(2)
    expect(api.getNotable()).toBe(all) // cached per query

    const nov = api.getNotable({ month: '2026-11' })
    expect(nov.months.map((m) => m.month)).toEqual(['2026-11'])
    expect(nov.months[0].storylines.map((s) => s.id)).toEqual(['sakurazaka46:301', 'nogizaka46:101'])
    expect(api.getNotable({ month: '2026/11' })).toBe(nov) // normalized cache key
    expect(api.getNotable({ month: '2026-11', site: 'nogizaka46' }).months[0].storylines.map((s) => s.id)).toEqual([
      'nogizaka46:101',
    ])
    expect(api.getNotable({ site: 'sakurazaka46' }).months[0].storylines.map((s) => s.id)).toEqual([
      'sakurazaka46:301',
    ])
    expect(api.getNotable({ month: '2026-09' }).months).toEqual([
      {
        month: '2026-09',
        start: '2026-09-01',
        end: '2026-09-30',
        storylines: [],
        generated_at: null,
      },
    ])
    expect(api.getNotable({ month: 'bad' })).toBeNull()
    expect(createNotableApi({ getDb: () => null }).getNotable()).toBeNull()
    expect(emptyNotablePayload()).toEqual({
      months: [],
      generated: { months: 0, storylines: 0, entries: 0, latest_at: null },
    })

    // changing a notable_months row invalidates the cached entry
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/11',
      payload: storyPayload('nogizaka46:101', '101', { title: 'Edited Formation' }),
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h1b',
      generated_at: '2026-12-06T00:00:00Z',
    })
    const after = api.getNotable({ month: '2026-11' })
    expect(after).not.toBe(nov)
    expect(after.months[0].storylines.find((s) => s.id === 'nogizaka46:101')?.title).toBe('Edited Formation')

    const evictApi = createNotableApi({ getDb: () => reader, maxEntries: 1, memberNames })
    const a1 = evictApi.getNotable()
    const m1 = evictApi.getNotable({ month: '2026-11' })
    const a2 = evictApi.getNotable()
    expect(m1.months[0].month).toBe('2026-11')
    expect(a2).not.toBe(a1)
    expect(a2).toEqual(a1)
    store.close()
  })
})
