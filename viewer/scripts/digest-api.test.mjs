// @vitest-environment node
/* digest-api.mjs — GET /api/digests/member/<key> response shape, month
   conversion, malformed-row tolerance, per-member cache + invalidation, and
   the path decoder. Runs against a real temp SQLite DB with the v15 schema. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { openSearchDb } from './db.mjs'
import {
  createDigestApi,
  emptyDigestPayload,
  memberKeyFromDigestPath,
} from './digest-api.mjs'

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

async function dbFile() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-api-'))
  const p = path.join(tmp, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  db.close()
  const writer = new DatabaseSync(p)
  handles.push(writer)
  return { p, writer }
}

const insDigest =
  (db) =>
  ({
    key,
    month,
    title = 'Title',
    summary = 'Summary',
    bullets = '[]',
    notable = '[]',
    src = 'e4b',
    prompt = 'md-v1',
    input_hash = 'h',
    generated_at = '2026-12-01T00:00:00Z',
    post_count = 1,
  }) => {
    db.prepare(
      `INSERT OR REPLACE INTO member_digests
         (member_key, month, post_count, title, summary, bullets, notable, src, prompt, input_hash, generated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(key, month, post_count, title, summary, bullets, notable, src, prompt, input_hash, generated_at)
  }

describe('memberKeyFromDigestPath', () => {
  it('decodes plain and percent-encoded member keys and tolerates a trailing slash', () => {
    expect(memberKeyFromDigestPath('/api/digests/member/test-member')).toBe('test-member')
    expect(memberKeyFromDigestPath('/api/digests/member/%E4%B8%8A%E6%9D%91_%E3%81%B2%E3%81%AA%E3%81%AE')).toBe(
      '上村_ひなの',
    )
    expect(memberKeyFromDigestPath('/api/digests/member/test-member/')).toBe('test-member')
  })
  it('rejects empty, malformed, encoded-slash and non-matching paths', () => {
    expect(memberKeyFromDigestPath('/api/digests/member/')).toBeNull()
    expect(memberKeyFromDigestPath('/api/digests/member')).toBeNull()
    expect(memberKeyFromDigestPath('/api/digests/member/%E0%A4%A')).toBeNull()
    expect(memberKeyFromDigestPath('/api/digests/member/a%2Fb')).toBeNull()
    expect(memberKeyFromDigestPath('/api/digests/member/a/b')).toBeNull()
    expect(memberKeyFromDigestPath('/api/digests/member/..')).toBeNull()
    expect(memberKeyFromDigestPath('/api/other/test-member')).toBeNull()
    expect(memberKeyFromDigestPath(null)).toBeNull()
  })
})

describe('createDigestApi', () => {
  it('returns the full member payload: newest-first months, parsed fields and card', async () => {
    const { writer } = await dbFile()
    const ins = insDigest(writer)
    ins({
      key: 'm1',
      month: '2026/11',
      post_count: 2,
      title: 'November',
      summary: 'Nov summary',
      bullets: JSON.stringify([{ text: 'b', post_ids: ['1', '2'] }]),
      notable: JSON.stringify([{ post_id: '2', kind: 'promo', blurb: 'why' }]),
      input_hash: 'h1',
      generated_at: '2026-11-30T10:00:00Z',
    })
    ins({
      key: 'm1',
      month: '2026/12',
      post_count: 3,
      title: 'December',
      summary: 'Dec summary',
      input_hash: 'h2',
      generated_at: '2026-12-15T10:00:00Z',
    })
    writer
      .prepare(
        `INSERT INTO member_cards (member_key, card, src, prompt, input_hash, generated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'm1',
        JSON.stringify({ as_of: '2026/12', stats: { total: 5 }, sections: { themes: [{ text: 'tea' }] } }),
        'e4b',
        'card-v1',
        'cardhash',
        '2026-12-16T10:00:00Z',
      )
    const reader = new DatabaseSync(path.join(tmp, 'index.sqlite'), { readOnly: true })
    handles.push(reader)
    const api = createDigestApi({ getDb: () => reader })
    const out = api.getMemberDigest('m1')
    expect(out.months.map((m) => m.month)).toEqual(['2026-12', '2026-11'])
    expect(out.months[1]).toMatchObject({
      post_count: 2,
      title: 'November',
      summary: 'Nov summary',
      bullets: [{ text: 'b', post_ids: ['1', '2'] }],
      notable: [{ post_id: '2', kind: 'promo', blurb: 'why' }],
      src: 'e4b',
      prompt: 'md-v1',
      generated_at: '2026-11-30T10:00:00Z',
    })
    expect(out.months[0].bullets).toEqual([])
    expect(out.months[0].notable).toEqual([])
    expect(out.card).toMatchObject({
      as_of: '2026/12',
      stats: { total: 5 },
      sections: { themes: [{ text: 'tea' }] },
      src: 'e4b',
      prompt: 'card-v1',
      generated_at: '2026-12-16T10:00:00Z',
    })
    expect(out.facts).toBeNull()
    expect(out.generated).toEqual({
      count: 2,
      newest_month: '2026-12',
      oldest_month: '2026-11',
      latest_at: '2026-12-16T10:00:00Z',
    })
  })

  it('returns an empty payload for a member with no rows, and null when the DB is absent', async () => {
    const { writer } = await dbFile()
    const api = createDigestApi({ getDb: () => writer })
    expect(api.getMemberDigest('nobody')).toEqual(emptyDigestPayload())
    const nodb = createDigestApi({ getDb: () => null })
    expect(nodb.getMemberDigest('m1')).toBeNull()
    expect(emptyDigestPayload()).not.toBe(emptyDigestPayload())
  })

  it('includes reference facts verbatim and invalidates the cache when facts change', async () => {
    const { p, writer } = await dbFile()
    const insFact = (hash, factsJson) =>
      writer
        .prepare(
          `INSERT INTO member_facts (member_key, site, facts, source, source_rev, fetched_at, input_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(member_key) DO UPDATE SET facts=excluded.facts, source=excluded.source,
             source_rev=excluded.source_rev, fetched_at=excluded.fetched_at, input_hash=excluded.input_hash`,
        )
        .run('m1', 'nogizaka46', factsJson, 'akb48.fandom.com', 7, '2026-12-01T00:00:00Z', hash)
    insFact('fh1', JSON.stringify({ birthdate: '1999-04-17', height_cm: 163.3 }))
    const reader = new DatabaseSync(p, { readOnly: true })
    handles.push(reader)
    const api = createDigestApi({ getDb: () => reader })
    const a = api.getMemberDigest('m1')
    expect(a.facts).toEqual({
      birthdate: '1999-04-17',
      height_cm: 163.3,
      source: 'akb48.fandom.com',
      source_rev: 7,
      fetched_at: '2026-12-01T00:00:00Z',
    })
    insFact('fh2', JSON.stringify({ birthdate: '1999-04-17', height_cm: 164 }))
    const b = api.getMemberDigest('m1')
    expect(b.facts.height_cm).toBe(164)
    expect(b).not.toBe(a)
  })

  it('tolerates malformed stored JSON / invalid months / bad card', async () => {
    const { writer } = await dbFile()
    const ins = insDigest(writer)
    ins({ key: 'bad', month: '2026/13', title: 'bogus month' })
    ins({
      key: 'bad',
      month: '2026/05',
      title: 'ok',
      bullets: 'not json',
      notable: JSON.stringify([null, { post_id: 5, kind: 'other', blurb: 'x' }, { post_id: 6 }]),
      generated_at: '2026-05-01T00:00:00Z',
    })
    writer
      .prepare(
        'INSERT INTO member_cards (member_key, card, src, prompt, input_hash, generated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run('bad', '{broken', 'e4b', 'card-v1', 'h', '2026-05-02T00:00:00Z')
    const api = createDigestApi({ getDb: () => writer })
    const out = api.getMemberDigest('bad')
    expect(out.months.map((m) => m.month)).toEqual(['2026-05'])
    expect(out.months[0].bullets).toEqual([])
    expect(out.months[0].notable).toEqual([{ post_id: '5', kind: 'other', blurb: 'x' }])
    expect(out.card).toBeNull()
    expect(out.generated.latest_at).toBe('2026-05-01T00:00:00Z')
  })

  it('caches per member until the table revision moves, then refreshes', async () => {
    const { p, writer } = await dbFile()
    const ins = insDigest(writer)
    ins({ key: 'm1', month: '2026/12', title: 'First', input_hash: 'h1', generated_at: '2026-12-01T00:00:00Z' })
    const reader = new DatabaseSync(p, { readOnly: true })
    handles.push(reader)
    const api = createDigestApi({ getDb: () => reader })
    const a = api.getMemberDigest('m1')
    const b = api.getMemberDigest('m1')
    expect(b).toBe(a) // cache hit
    expect(a.months[0].title).toBe('First')

    ins({ key: 'm1', month: '2026/12', title: 'Second', input_hash: 'h2', generated_at: '2026-12-02T00:00:00Z' })
    const c = api.getMemberDigest('m1')
    expect(c).not.toBe(a)
    expect(c.months[0].title).toBe('Second')
    expect(c.generated.latest_at).toBe('2026-12-02T00:00:00Z')

    writer.prepare('DELETE FROM member_digests WHERE member_key = ?').run('m1')
    const d = api.getMemberDigest('m1')
    expect(d.months).toEqual([])
    expect(d.generated.count).toBe(0)
  })

  it('evicts old entries when the per-member cache cap is reached', async () => {
    const { writer } = await dbFile()
    const ins = insDigest(writer)
    ins({ key: 'a', month: '2026/12', title: 'A' })
    ins({ key: 'b', month: '2026/12', title: 'B' })
    const api = createDigestApi({ getDb: () => writer, maxEntries: 1 })
    const a1 = api.getMemberDigest('a')
    const b1 = api.getMemberDigest('b')
    const a2 = api.getMemberDigest('a')
    expect(b1.months[0].title).toBe('B')
    expect(a2).not.toBe(a1) // evicted by b
    expect(a2).toEqual(a1)
    api.clearCache()
    expect(api.getMemberDigest('a')).not.toBe(a2)
  })
})
