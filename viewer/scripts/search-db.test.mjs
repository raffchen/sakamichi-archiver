// @vitest-environment node
/* search-db.test.mjs — the schema-v10 migration (messages.site).
   Site-scoped search filters the message corpus by an archive site, but the
   search DB only carried `slug`. The column is added IN PLACE (a table
   rebuild would remap rowids and orphan messages_fts, message_trans and
   vec_messages) and backfilled from the caller's member→site map, because
   this module has no archive access. These tests pin the migration, the
   rowid preservation, and the two ways a site is kept current (sync and the
   re-open self-heal for config-driven re-attribution). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { openSearchDb, SCHEMA_VERSION } from './db.mjs'

let tmp = null

afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  tmp = null
})

const noop = () => {}
const newDb = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'search-db-'))
  return path.join(tmp, 'search.sqlite')
}

const rows = () =>
  new Map([
    ['member_a', [{ id: 1, at: '2026/11/01 10:00:00', type: 'text', text: 'こんにちは' }]],
    ['member_b', [{ id: 2, at: '2026/11/02 10:00:00', type: 'text', text: 'hello there' }]],
  ])
const sites = () =>
  new Map([
    ['member_a', 'nogizaka46'],
    ['member_b', 'sakurazaka46'],
  ])

/* read through a throwaway connection: the handle owns the write connection */
function all(dbPath, sql) {
  const d = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return d.prepare(sql).all()
  } finally {
    d.close()
  }
}

const siteRows = (dbPath) =>
  all(dbPath, 'SELECT slug, site FROM messages ORDER BY slug').map((r) => [r.slug, r.site])

describe('messages.site — schema v10', () => {
  it('fresh DB: the column exists and syncMessages writes each member site', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, null, sites())
    await db.syncMessages(rows(), sites())
    db.close()

    expect(all(p, 'PRAGMA user_version')[0].user_version).toBe(SCHEMA_VERSION)
    expect(siteRows(p)).toEqual([
      ['member_a', 'nogizaka46'],
      ['member_b', 'sakurazaka46'],
    ])
  })

  it('v9 DB: migrates in place, backfills from the map, and keeps rowids', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, null, sites())
    await db.syncMessages(rows(), sites())
    db.close()

    /* rewind to the v9 shape: no site column, old user_version */
    const raw = new DatabaseSync(p)
    raw.exec('ALTER TABLE messages DROP COLUMN site')
    raw.exec('PRAGMA user_version = 9')
    const before = raw.prepare('SELECT rowid, slug, msg_id FROM messages ORDER BY rowid').all()
    raw.close()

    const migrated = await openSearchDb(p, noop, null, null, sites())
    migrated.close()

    expect(all(p, 'PRAGMA user_version')[0].user_version).toBe(SCHEMA_VERSION)
    expect(all(p, 'SELECT rowid, slug, msg_id FROM messages ORDER BY rowid')).toEqual(before)
    expect(siteRows(p)).toEqual([
      ['member_a', 'nogizaka46'],
      ['member_b', 'sakurazaka46'],
    ])
  })

  it('a moved member counts as a change on the next sync (no body edit needed)', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, null, sites())
    await db.syncMessages(rows(), sites())
    const moved = new Map([...sites(), ['member_a', 'hinatazaka46']])
    const stat = await db.syncMessages(rows(), moved)
    db.close()

    expect(stat.updated).toBe(1)
    expect(siteRows(p)).toEqual([
      ['member_a', 'hinatazaka46'],
      ['member_b', 'sakurazaka46'],
    ])
  })

  it('re-opening with a changed map re-attributes without any sync (config edit)', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, null, sites())
    await db.syncMessages(rows(), sites())
    db.close()

    const moved = new Map([...sites(), ['member_a', 'hinatazaka46']])
    const again = await openSearchDb(p, noop, null, null, moved)
    again.close()

    expect(siteRows(p)).toEqual([
      ['member_a', 'hinatazaka46'],
      ['member_b', 'sakurazaka46'],
    ])
  })

  it('a missing map leaves rows unsited (and counts them) rather than guessing', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, null, null)
    const stat = await db.syncMessages(rows())
    db.close()

    expect(stat.unsited).toBe(2)
    expect(siteRows(p)).toEqual([
      ['member_a', null],
      ['member_b', null],
    ])
  })
})
