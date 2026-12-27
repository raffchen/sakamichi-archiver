// @vitest-environment node
/* digest-db.test.mjs — schema v16 migration (digest tables + month-grouped
   notable_months) and the canonical input hashes that gate digest/card
   regeneration (docs/digests.md §1). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SCHEMA_VERSION,
  cardInputHash,
  digestInputHash,
  factsInputHash,
  openDigestStore,
  openSearchDb,
} from './db.mjs'

let tmp = null
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  tmp = null
})

const newDbPath = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-db-'))
  return path.join(tmp, 'search.sqlite')
}

const tables = (dbPath) => {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => r.name)
  } finally {
    db.close()
  }
}

describe('schema v16 — digest tables + notable_months', () => {
  it('fresh DB creates the digest tables and notable_months (no legacy notable_weeks)', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.close()
    expect(SCHEMA_VERSION).toBe(16)
    const names = tables(p)
    for (const t of ['member_facts', 'member_digests', 'member_cards', 'notable_months']) {
      expect(names).toContain(t)
    }
    expect(names).not.toContain('notable_weeks')
    const raw = new DatabaseSync(p, { readOnly: true })
    expect(raw.prepare('PRAGMA user_version').get().user_version).toBe(SCHEMA_VERSION)
    raw.close()
  })

  it('v14 DB gets the digest tables on reopen and logs both migrations', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.close()
    const raw = new DatabaseSync(p)
    for (const t of ['member_facts', 'member_digests', 'member_cards', 'notable_weeks', 'notable_months']) {
      raw.exec(`DROP TABLE IF EXISTS ${t}`)
    }
    raw.exec('PRAGMA user_version = 14')
    raw.close()

    const logs = []
    const db2 = await openSearchDb(p, (m) => logs.push(m))
    db2.close()
    const names = tables(p)
    for (const t of ['member_facts', 'member_digests', 'member_cards', 'notable_months']) {
      expect(names).toContain(t)
    }
    expect(names).not.toContain('notable_weeks')
    expect(logs.join('\n')).toContain('search schema v14 → v15')
    expect(logs.join('\n')).toContain('search schema v15 → v16')
    const raw2 = new DatabaseSync(p, { readOnly: true })
    expect(raw2.prepare('PRAGMA user_version').get().user_version).toBe(SCHEMA_VERSION)
    raw2.close()
  })

  it('v15 DB gains notable_months and drops legacy notable_weeks on reopen without touching digest rows', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.upsertDigest({
      member_key: 'm_a',
      month: '2026/11',
      post_count: 1,
      title: 'T',
      summary: 'S',
      bullets: [],
      notable: [],
      src: 'gemma4',
      prompt: 'md-v1',
      input_hash: 'h1',
      generated_at: 't',
    })
    db.close()
    const raw = new DatabaseSync(p)
    raw.exec('DROP TABLE IF EXISTS notable_months')
    raw.exec('CREATE TABLE notable_weeks (week TEXT PRIMARY KEY, payload TEXT NOT NULL, src TEXT, prompt TEXT, input_hash TEXT NOT NULL, generated_at TEXT NOT NULL)')
    raw.exec('PRAGMA user_version = 15')
    raw.close()

    const logs = []
    const db2 = await openSearchDb(p, (m) => logs.push(m))
    expect(db2.getDigest('m_a', '2026/11').title).toBe('T')
    db2.close()
    const names = tables(p)
    expect(names).toContain('notable_months')
    expect(names).not.toContain('notable_weeks')
    expect(logs.join('\n')).toContain('search schema v15 → v16')
    const raw2 = new DatabaseSync(p, { readOnly: true })
    expect(raw2.prepare('PRAGMA user_version').get().user_version).toBe(16)
    raw2.close()
  })

  it('notable_months uses (site, month) as primary key + month index', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.close()
    const raw = new DatabaseSync(p, { readOnly: true })
    const pk = raw
      .prepare("PRAGMA table_info('notable_months')")
      .all()
      .filter((c) => c.pk > 0)
      .map((c) => c.name)
    expect(pk).toEqual(['site', 'month'])
    const idx = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'notable_months_month'").get()
    expect(idx?.name).toBe('notable_months_month')
    raw.close()
  })

  it('member_digests uses (member_key, month) as primary key + month index', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.close()
    const raw = new DatabaseSync(p, { readOnly: true })
    const pk = raw
      .prepare("PRAGMA table_info('member_digests')")
      .all()
      .filter((c) => c.pk > 0)
      .map((c) => c.name)
    expect(pk).toEqual(['member_key', 'month'])
    const idx = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'member_digests_month'").get()
    expect(idx?.name).toBe('member_digests_month')
    raw.close()
  })
})

describe('digestInputHash', () => {
  const rows = [
    { post_id: '2', at: '2026/01/02 00:00:00', title: 'B', body_md5: 'bbb' },
    { post_id: '1', at: '2026/01/01 00:00:00', title: 'A', body_md5: 'aaa' },
  ]
  it('is order-independent, accepts {id} and trims titles', () => {
    expect(digestInputHash(rows)).toBe(digestInputHash([...rows].reverse()))
    expect(digestInputHash([{ id: '1', at: 'x', title: 't', body_md5: 'm' }])).toBe(
      digestInputHash([{ post_id: '1', at: 'x', title: 't', body_md5: 'm' }]),
    )
    expect(digestInputHash([{ post_id: '1', at: 'x', title: ' t ', body_md5: 'm' }])).toBe(
      digestInputHash([{ post_id: '1', at: 'x', title: 't', body_md5: 'm' }]),
    )
  })
  it('changes when any covered field or post membership changes', () => {
    const base = digestInputHash(rows)
    expect(digestInputHash([{ ...rows[0], title: 'B2' }, rows[1]])).not.toBe(base)
    expect(digestInputHash([{ ...rows[0], body_md5: 'bbb2' }, rows[1]])).not.toBe(base)
    expect(digestInputHash([{ ...rows[0], at: '2026/01/03 00:00:00' }, rows[1]])).not.toBe(base)
    expect(digestInputHash([{ ...rows[0], post_id: '3' }, rows[1]])).not.toBe(base)
    expect(digestInputHash([rows[0]])).not.toBe(base)
  })
})

describe('factsInputHash', () => {
  const facts = { joined: '2019-09-07', generation: '2nd', blood_type: 'A' }
  it('is stable across object key order', () => {
    expect(factsInputHash({ source: 'wiki', sourceRev: 10, facts })).toBe(
      factsInputHash({ facts: { blood_type: 'A', generation: '2nd', joined: '2019-09-07' }, sourceRev: 10, source: 'wiki' }),
    )
  })
  it('changes with revision, source or facts', () => {
    const base = factsInputHash({ source: 'wiki', sourceRev: 10, facts })
    expect(factsInputHash({ source: 'wiki', sourceRev: 11, facts })).not.toBe(base)
    expect(factsInputHash({ source: 'other', sourceRev: 10, facts })).not.toBe(base)
    expect(factsInputHash({ source: 'wiki', sourceRev: 10, facts: { ...facts, blood_type: 'O' } })).not.toBe(base)
    expect(factsInputHash({ source: 'wiki', sourceRev: 10, facts: null })).not.toBe(base)
  })
})

describe('cardInputHash', () => {
  const base = {
    digests: [
      { month: '2026/01', input_hash: 'h1' },
      { month: '2025/12', input_hash: 'h0' },
    ],
    stats: { total_posts: 10, top_co: ['a', 'b'] },
    factsHash: 'fh',
    asOf: '2026/01',
  }
  it('is independent of digest order and accepts inputHash', () => {
    expect(cardInputHash(base)).toBe(cardInputHash({ ...base, digests: [...base.digests].reverse() }))
    expect(cardInputHash(base)).toBe(
      cardInputHash({
        ...base,
        digests: [
          { month: '2025/12', inputHash: 'h0' },
          { month: '2026/01', inputHash: 'h1' },
        ],
      }),
    )
  })
  it('changes when a digest hash, stats, facts hash or as_of changes', () => {
    const h = cardInputHash(base)
    expect(cardInputHash({ ...base, digests: [{ month: '2026/01', input_hash: 'changed' }, base.digests[1]] })).not.toBe(h)
    expect(cardInputHash({ ...base, stats: { ...base.stats, total_posts: 11 } })).not.toBe(h)
    expect(cardInputHash({ ...base, factsHash: 'fh2' })).not.toBe(h)
    expect(cardInputHash({ ...base, asOf: '2026/02' })).not.toBe(h)
  })
})


async function seededDb() {
  const p = newDbPath()
  const db = await openSearchDb(p, () => {})
  await db.syncBlogPosts(
    new Map([
      [
        'member_a',
        {
          site: 'nogizaka46',
          uuid: 'u1',
          name: 'Member A',
          src_mtime: 1,
          posts: [
            { id: 1, title: 'A1', at: '2026/01/02 10:00:00', body: 'Body one', thumb: null },
            { id: 2, title: 'A2', at: '2026/01/15 10:00:00', body: 'Body two', thumb: null },
          ],
        },
      ],
      [
        'member_b',
        {
          site: 'sakurazaka46',
          uuid: 'u2',
          name: 'Member B',
          src_mtime: 2,
          posts: [{ id: 3, title: ' B1 ', at: '2025/12/01 09:30:00', body: 'Body three', thumb: null }],
        },
      ],
    ]),
  )
  db.syncTranslations(new Map([['member_a/1', { en: 'Translated title\n\nTranslated body', src: 'gemma4' }]]))
  db.close()
  return p
}

describe('digest store helpers', () => {
  it('digestBuckets groups compact post fields by member/month', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    expect(store).not.toBeNull()
    const buckets = store.digestBuckets()
    expect(buckets.map((b) => [b.member_key, b.month, b.post_count, b.site])).toEqual([
      ['member_a', '2026/01', 2, 'nogizaka46'],
      ['member_b', '2025/12', 1, 'sakurazaka46'],
    ])
    expect(buckets[0].posts).toHaveLength(2)
    expect(Object.keys(buckets[0].posts[0]).sort()).toEqual(['at', 'body_md5', 'post_id', 'title'])
    expect(digestInputHash(buckets[0].posts)).toMatch(/^[0-9a-f]{64}$/)
    store.close()
  })

  it('digestBucketPosts prefers translated EN and falls back to title + body', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    const posts = store.digestBucketPosts('member_a', '2026/01')
    expect(posts.map((x) => x.post_id)).toEqual(['1', '2'])
    expect(posts[0].en).toBe('Translated title\n\nTranslated body')
    expect(posts[0].en_src).toBe('gemma4')
    expect(posts[1].en).toBe('A2\n\nBody two')
    expect(posts[1].en_src).toBeNull()
    expect(store.digestBucketPosts('member_a', '1999/01')).toEqual([])
    /* whitespace-padded titles must hash identically in the compact bucket
       list (used for pending checks) and the full post list (stored hash) */
    const bPosts = store.digestBucketPosts('member_b', '2025/12')
    expect(bPosts[0].title).toBe(' B1 ')
    expect(bPosts[0].en).toBe('B1\n\nBody three')
    const bBucket = store.digestBuckets().find((b) => b.member_key === 'member_b')
    expect(digestInputHash(bBucket.posts)).toBe(digestInputHash(bPosts))
    store.close()
  })

  it('upsertDigest inserts/updates and get/listDigests round-trip JSON fields', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    expect(store.getDigest('member_a', '2026/01')).toBeNull()
    const row = {
      member_key: 'member_a',
      month: '2026/01',
      post_count: 2,
      title: 'January',
      summary: 'Things happened.',
      bullets: [{ text: 'b1', post_ids: ['1'] }],
      notable: [{ post_id: '2', kind: 'promo', blurb: 'why' }],
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: 'hash1',
      generated_at: '2026-01-31T00:00:00.000Z',
    }
    expect(store.upsertDigest(row)).toBe('added')
    expect(store.upsertDigest({ ...row, title: 'January v2', bullets: [{ text: 'b2', post_ids: ['2'] }] })).toBe(
      'updated',
    )
    const got = store.getDigest('member_a', '2026/01')
    expect(got.title).toBe('January v2')
    expect(got.bullets).toEqual([{ text: 'b2', post_ids: ['2'] }])
    expect(got.notable).toEqual(row.notable)
    expect(store.upsertDigest({ ...row, member_key: 'member_b', month: '2025/12', input_hash: 'hash2' })).toBe(
      'added',
    )
    expect(store.digestRows().map((r) => r.member_key)).toEqual(expect.arrayContaining(['member_a', 'member_b']))
    expect(store.listDigests().map((r) => `${r.member_key}/${r.month}`)).toEqual([
      'member_a/2026/01',
      'member_b/2025/12',
    ])
    expect(store.listDigests({ memberKey: 'member_a' })).toHaveLength(1)
    expect(store.listDigests({ site: 'sakurazaka46' }).map((r) => r.member_key)).toEqual(['member_b'])
    expect(store.listDigests({ from: '2026/01' }).map((r) => r.member_key)).toEqual(['member_a'])
    expect(store.listDigests({ to: '2025/12' }).map((r) => r.member_key)).toEqual(['member_b'])
    expect(() => store.upsertDigest({ month: '2026/01' })).toThrow(/member_key and month required/)
    store.close()
  })

  it('openDigestStore returns null for a missing DB and reopens an existing one', async () => {
    const p = await seededDb()
    const before = newDbPath()
    expect(openDigestStore(before)).toBeNull()
    expect(fs.existsSync(before)).toBe(false)
    const a = openDigestStore(p)
    a.upsertDigest({
      member_key: 'member_a',
      month: '2026/01',
      post_count: 2,
      title: 't',
      summary: 's',
      bullets: [],
      notable: [],
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: 'h',
      generated_at: 'now',
    })
    a.close()
    const b = openDigestStore(p)
    expect(b.getDigest('member_a', '2026/01').title).toBe('t')
    expect(b.digestBuckets()).toHaveLength(2)
    b.close()
  })

  it('notableMonths round-trip payload/provenance, stay unchanged, and prune', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    const payload = {
      storylines: [
        {
          id: 'nogizaka46:1',
          kind: 'release',
          title: 'Formation announced',
          summary: 'The formation was revealed.',
          significance: 'Single formation reveal',
          anchor_post_id: '1',
          post_ids: ['1'],
          key_posts: [{ post_id: '1', member_name: 'Member A', angle: 'Center' }],
        },
      ],
      attachments: [],
    }
    const row = {
      site: 'nogizaka46',
      month: '2026/01',
      payload,
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'nh1',
      generated_at: '2026-01-31T00:00:00Z',
    }
    expect(store.upsertNotableMonth(row)).toBe('added')
    expect(store.upsertNotableMonth({ ...row, month: '2026-01', generated_at: 'later' })).toBe('unchanged')
    expect(store.upsertNotableMonth({ ...row, prompt: 'notable-pass-v2' })).toBe('updated')
    expect(store.upsertNotableMonth({ ...row, input_hash: 'nh2' })).toBe('updated')
    expect(store.upsertNotableMonth({ ...row, site: 'sakurazaka46', month: '2025/12', payload: { storylines: [], attachments: [] } })).toBe('added')

    const all = store.notableMonthRows()
    expect(all.map((r) => `${r.site}/${r.month}`)).toEqual(['nogizaka46/2026/01', 'sakurazaka46/2025/12'])
    expect(all[0].payload.storylines[0].title).toBe('Formation announced')
    expect(store.notableMonthRows({ site: 'nogizaka46' })).toHaveLength(1)
    expect(store.notableMonthRows({ month: '2026-01' }).map((r) => r.site)).toEqual(['nogizaka46'])
    expect(store.notableMonthRows({ month: '1999-01' })).toEqual([])
    expect(() => store.upsertNotableMonth({ month: '2026/01' })).toThrow(/site and month required/)

    expect(store.pruneNotableMonths([{ site: 'nogizaka46', month: '2026-01' }])).toBe(1)
    expect(store.notableMonthRows().map((r) => `${r.site}/${r.month}`)).toEqual(['nogizaka46/2026/01'])
    expect(store.pruneNotableMonths([])).toBe(1)
    expect(store.notableMonthRows()).toEqual([])
    store.close()
  })

  it('digestNotables supports site and month filters', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    for (const [member_key, month, post_id] of [
      ['member_a', '2026/01', '1'],
      ['member_b', '2025/12', '3'],
    ]) {
      store.upsertDigest({
        member_key,
        month,
        post_count: 1,
        title: 'T',
        summary: 'S',
        bullets: [],
        notable: [{ post_id, kind: 'announcement', blurb: 'why' }],
        src: 'gemma4',
        prompt: 'md-v1',
        input_hash: `h-${member_key}`,
        generated_at: 't',
      })
    }
    expect(store.digestNotables()).toHaveLength(2)
    expect(store.digestNotables({ site: 'nogizaka46' }).map((r) => r.member_key)).toEqual(['member_a'])
    expect(store.digestNotables({ site: 'sakurazaka46' })[0].notable[0].post_id).toBe('3')
    expect(store.digestNotables({ month: '2026-01' }).map((r) => r.member_key)).toEqual(['member_a'])
    expect(store.digestNotables({ site: 'nogizaka46', month: '2025/12' })).toEqual([])
    store.close()
  })
})


describe('member facts store helpers', () => {
  it('inserts once, leaves an unchanged crawl untouched, and updates on new facts/revision', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    const row = {
      member_key: 'member_a',
      site: 'nogizaka46',
      facts: { birthdate: '1999-04-17', height_cm: 163.3 },
      source: 'akb48.fandom.com',
      source_rev: 10,
      fetched_at: '2026-12-01T00:00:00Z',
      input_hash: 'fh1',
    }
    expect(store.upsertFact(row)).toBe('added')
    expect(store.upsertFact({ ...row })).toBe('unchanged')
    expect(store.getFact('member_a').facts).toEqual({ birthdate: '1999-04-17', height_cm: 163.3 })
    expect(store.upsertFact({ ...row, facts: { birthdate: '1999-04-17' }, input_hash: 'fh2' })).toBe('updated')
    expect(store.getFact('member_a').facts).toEqual({ birthdate: '1999-04-17' })
    expect(store.factsRows().map((f) => f.member_key)).toEqual(['member_a'])
    expect(store.getFact('nobody')).toBeNull()
    store.close()
  })

  it('stores a card object and skips rewrites for an unchanged hash/src/prompt', async () => {
    const p = await seededDb()
    const store = openDigestStore(p)
    const row = {
      member_key: 'member_a',
      card: { as_of: '2026-12', stats: { total_posts: 2 }, sections: { themes: [] } },
      src: 'e4b',
      prompt: 'card-v2',
      input_hash: 'ch1',
      generated_at: '2026-12-01T00:00:00Z',
    }
    expect(store.upsertCard(row)).toBe('added')
    expect(store.upsertCard({ ...row, generated_at: '2026-12-02T00:00:00Z' })).toBe('unchanged')
    expect(store.upsertCard({ ...row, card: { ...row.card, as_of: '2026-11' } })).toBe('unchanged') // same hash/prompt/src
    expect(store.upsertCard({ ...row, input_hash: 'ch2', generated_at: '2026-12-03T00:00:00Z' })).toBe('updated')
    expect(store.getCard('member_a').card.as_of).toBe('2026-12')
    expect(store.getCard('member_a').generated_at).toBe('2026-12-03T00:00:00Z')
    expect(store.cardsRows().map((c) => [c.member_key, c.input_hash])).toEqual([['member_a', 'ch2']])
    expect(store.getCard('nobody')).toBeNull()
    store.close()
  })
})
