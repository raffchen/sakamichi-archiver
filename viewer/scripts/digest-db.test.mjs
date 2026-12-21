// @vitest-environment node
/* digest-db.test.mjs — schema v15 migration (digest tables) + the canonical
   input hashes that gate digest/card regeneration (docs/digests.md §1). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { SCHEMA_VERSION, cardInputHash, digestInputHash, factsInputHash, openSearchDb } from './db.mjs'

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

describe('schema v15 — digest tables', () => {
  it('fresh DB creates member_facts/member_digests/member_cards/notable_weeks', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.close()
    expect(SCHEMA_VERSION).toBe(15)
    const names = tables(p)
    for (const t of ['member_facts', 'member_digests', 'member_cards', 'notable_weeks']) {
      expect(names).toContain(t)
    }
    const raw = new DatabaseSync(p, { readOnly: true })
    expect(raw.prepare('PRAGMA user_version').get().user_version).toBe(SCHEMA_VERSION)
    raw.close()
  })

  it('v14 DB gets the tables on reopen and logs the migration', async () => {
    const p = newDbPath()
    const db = await openSearchDb(p, () => {})
    db.close()
    const raw = new DatabaseSync(p)
    for (const t of ['member_facts', 'member_digests', 'member_cards', 'notable_weeks']) {
      raw.exec(`DROP TABLE IF EXISTS ${t}`)
    }
    raw.exec('PRAGMA user_version = 14')
    raw.close()

    const logs = []
    const db2 = await openSearchDb(p, (m) => logs.push(m))
    db2.close()
    const names = tables(p)
    for (const t of ['member_facts', 'member_digests', 'member_cards', 'notable_weeks']) {
      expect(names).toContain(t)
    }
    expect(logs.join('\n')).toContain('search schema v14 → v15')
    const raw2 = new DatabaseSync(p, { readOnly: true })
    expect(raw2.prepare('PRAGMA user_version').get().user_version).toBe(SCHEMA_VERSION)
    raw2.close()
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
  it('is order-independent and accepts {id}', () => {
    expect(digestInputHash(rows)).toBe(digestInputHash([...rows].reverse()))
    expect(digestInputHash([{ id: '1', at: 'x', title: 't', body_md5: 'm' }])).toBe(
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
