// @vitest-environment node
/* Notable-week feed: ISO-week math, deterministic aggregation/filtering,
   store rebuild/invalidation/pruning, and the read API cache. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import {
  NOTABLE_FEED_KINDS,
  buildNotableWeeks,
  createNotableApi,
  emptyNotablePayload,
  isoWeekOf,
  normalizeWeekParam,
  rebuildNotableWeeks,
  weekBounds,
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

describe('ISO weeks', () => {
  it('computes week keys and Monday–Sunday bounds across year boundaries', () => {
    expect(isoWeekOf('2025/12/29 10:00:00')).toEqual({
      week: '2026-W01',
      start: '2025-12-29',
      end: '2026-01-04',
    })
    expect(isoWeekOf('2021/01/01 00:00:00')).toEqual({
      week: '2020-W53',
      start: '2020-12-28',
      end: '2021-01-03',
    })
    expect(isoWeekOf('2021/01/04 00:00:00')).toEqual({
      week: '2021-W01',
      start: '2021-01-04',
      end: '2021-01-10',
    })
    expect(isoWeekOf('2026/02/30 00:00:00')).toBeNull()
    expect(isoWeekOf('not a date')).toBeNull()
  })
  it('validates week keys including W53 only in 53-week years', () => {
    expect(weekBounds('2026-W01')).toEqual({ week: '2026-W01', start: '2025-12-29', end: '2026-01-04' })
    expect(weekBounds('2020-W53')).toEqual({ week: '2020-W53', start: '2020-12-28', end: '2021-01-03' })
    expect(weekBounds('2025-W53')).toBeNull()
    expect(weekBounds('2026-W54')).toBeNull()
    expect(weekBounds('2026-01')).toBeNull()
    expect(normalizeWeekParam(' 2026-W01 ')).toBe('2026-W01')
    expect(normalizeWeekParam('2026-W1')).toBeNull()
    expect(normalizeWeekParam('')).toBeNull()
  })
})

const posts = [
  { member_key: 'm_a', post_id: '1', at: '2026/12/01 10:00:00', title: 'A1', site: 'nogizaka46', member_name: 'Member A' },
  { member_key: 'm_a', post_id: '2', at: '2026/12/02 10:00:00', title: 'A2', site: 'nogizaka46', member_name: 'Member A' },
  { member_key: 'm_b', post_id: '3', at: '2026/12/03 10:00:00', title: 'B1', site: 'sakurazaka46', member_name: 'Member B' },
  { member_key: 'm_b', post_id: '4', at: '2025/12/30 10:00:00', title: 'B2', site: 'sakurazaka46', member_name: 'Member B' },
]
const digests = [
  {
    member_key: 'm_a',
    month: '2026/12',
    notable: [
      { post_id: '1', kind: 'promo', blurb: 'Promo from A' },
      { post_id: '2', kind: 'milestone', blurb: 'Milestone from A' },
      { post_id: '404', kind: 'milestone', blurb: 'Missing post' },
    ],
  },
  {
    member_key: 'm_b',
    month: '2026/12',
    notable: [
      { post_id: '3', kind: 'announcement', blurb: 'Announcement from B' },
      { post_id: '3', kind: 'milestone', blurb: 'Duplicate citation ignored' },
    ],
  },
  {
    member_key: 'm_b',
    month: '2025/12',
    notable: [
      { post_id: '4', kind: 'milestone', blurb: 'Previous year milestone' },
      { post_id: '4', kind: 'other', blurb: 'Other dropped' },
    ],
  },
  { member_key: 'm_a', month: '2026/11', notable: [{ post_id: '1', kind: 'other', blurb: 'Daily chatter' }] },
]

describe('buildNotableWeeks', () => {
  it('keeps only milestone/announcement/promo, resolves posts, ranks kinds then newest', () => {
    expect(NOTABLE_FEED_KINDS).toEqual(['milestone', 'announcement', 'promo'])
    const built = buildNotableWeeks({ digests, posts })
    expect(built.weeks.map((w) => w.week)).toEqual(['2026-W49', '2026-W01'])
    expect(built.entries).toBe(4)
    const current = built.weeks[0]
    expect(current.start).toBe('2026-11-30')
    expect(current.end).toBe('2026-12-06')
    expect(current.entries.map((e) => `${e.kind}:${e.post_id}`)).toEqual([
      'milestone:2',
      'announcement:3',
      'promo:1',
    ])
    expect(current.entries[1]).toMatchObject({
      member_key: 'm_b',
      member_name: 'Member B',
      site: 'sakurazaka46',
      post_id: '3',
      title: 'B1',
      at: '2026/12/03 10:00:00',
      from_month: '2026-12',
    })
    const older = built.weeks[1]
    expect(older.start).toBe('2025-12-29')
    expect(older.end).toBe('2026-01-04')
    expect(older.entries.map((e) => e.post_id)).toEqual(['4'])
  })

  it('is order-independent and hashes blurb/content changes', () => {
    const a = buildNotableWeeks({ digests, posts })
    const b = buildNotableWeeks({ digests: [...digests].reverse(), posts: [...posts].reverse() })
    expect(a.weeks.map((w) => w.input_hash)).toEqual(b.weeks.map((w) => w.input_hash))
    const changed = buildNotableWeeks({
      digests: [
        digests[0],
        { member_key: 'm_b', month: '2026/12', notable: [{ post_id: '3', kind: 'announcement', blurb: 'Edited blurb' }] },
        digests[2],
        digests[3],
      ],
      posts,
    })
    expect(changed.weeks[0].input_hash).not.toBe(a.weeks[0].input_hash)
  })
})

async function seededStore() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notables-'))
  const p = path.join(tmp, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  db.close()
  const raw = new DatabaseSync(p)
  const ins = raw.prepare(
    'INSERT INTO posts (member_key, site, post_id, member_name, title, at, body, body_md5, content_html, content_md5) VALUES (?,?,?,?,?,?,?,?,?,?)',
  )
  for (const post of posts) ins.run(post.member_key, post.site, post.post_id, post.member_name, post.title, post.at, '', `m${post.post_id}`, null, null)
  raw.close()
  const store = openDigestStore(p)
  handles.push(store)
  for (const d of digests.slice(0, 3)) {
    store.upsertDigest({
      member_key: d.member_key,
      month: d.month,
      post_count: 1,
      title: 'T',
      summary: 'S',
      bullets: [],
      notable: d.notable,
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: `h-${d.member_key}-${d.month}`,
      generated_at: '2026-12-20T00:00:00Z',
    })
  }
  return { p, store }
}

describe('rebuildNotableWeeks + notable store', () => {
  it('adds, stays unchanged, updates on digest edits and prunes emptied weeks', async () => {
    const { store } = await seededStore()
    const a = rebuildNotableWeeks(store, { now: () => '2026-12-21T00:00:00Z' })
    expect(a).toMatchObject({ weeks: 2, entries: 4, added: 2, updated: 0, unchanged: 0, pruned: 0 })
    const rows = store.notableRows()
    expect(rows.map((r) => r.week)).toEqual(['2026-W49', '2026-W01'])
    expect(rows[0].payload.entries).toHaveLength(3)
    expect(rows[0].generated_at).toBe('2026-12-21T00:00:00Z')

    const b = rebuildNotableWeeks(store, { now: () => '2026-12-22T00:00:00Z' })
    expect(b).toMatchObject({ added: 0, updated: 0, unchanged: 2, pruned: 0 })
    expect(store.notableRows()[0].generated_at).toBe('2026-12-21T00:00:00Z')

    // edit one digest notable -> only that week updates
    store.upsertDigest({
      member_key: 'm_a',
      month: '2026/12',
      post_count: 1,
      title: 'T',
      summary: 'S',
      bullets: [],
      notable: [{ post_id: '1', kind: 'promo', blurb: 'Changed promo' }],
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: 'h-a-new',
      generated_at: '2026-12-23T00:00:00Z',
    })
    const c = rebuildNotableWeeks(store, { now: () => '2026-12-23T00:00:00Z' })
    expect(c).toMatchObject({ added: 0, updated: 1, unchanged: 1, pruned: 0 })
    expect(store.notableRows()[0].payload.entries.map((e) => e.blurb)).toEqual([
      'Announcement from B',
      'Changed promo',
    ])

    // clear the older week -> pruned
    store.upsertDigest({
      member_key: 'm_b',
      month: '2025/12',
      post_count: 1,
      title: 'T',
      summary: 'S',
      bullets: [],
      notable: [],
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: 'h-old-empty',
      generated_at: '2026-12-24T00:00:00Z',
    })
    const d = rebuildNotableWeeks(store, { now: () => '2026-12-24T00:00:00Z' })
    expect(d).toMatchObject({ weeks: 1, added: 0, updated: 0, unchanged: 1, pruned: 1 })
    expect(store.notableRows().map((r) => r.week)).toEqual(['2026-W49'])
  })
})

describe('createNotableApi', () => {
  it('serves all weeks, one week, missing weeks and absent DB', async () => {
    const { p, store } = await seededStore()
    rebuildNotableWeeks(store, { now: () => '2026-12-21T00:00:00Z' })
    const reader = new DatabaseSync(p, { readOnly: true })
    handles.push(reader)
    const api = createNotableApi({ getDb: () => reader })

    const all = api.getNotable()
    expect(all.weeks.map((w) => w.week)).toEqual(['2026-W49', '2026-W01'])
    expect(all.generated).toEqual({ weeks: 2, entries: 4, latest_at: '2026-12-21T00:00:00Z' })
    expect(all.weeks[0]).toMatchObject({
      week: '2026-W49',
      start: '2026-11-30',
      end: '2026-12-06',
      generated_at: '2026-12-21T00:00:00Z',
    })
    expect(api.getNotable()).toBe(all) // cached

    const one = api.getNotable('2026-W49')
    expect(one.week).toBe('2026-W49')
    expect(one.entries.map((e) => e.kind)).toEqual(['milestone', 'announcement', 'promo'])
    expect(api.getNotable('2026-W49')).toBe(one)

    const empty = api.getNotable('2026-W40')
    expect(empty).toEqual({
      week: '2026-W40',
      start: '2026-09-28',
      end: '2026-10-04',
      entries: [],
      generated_at: null,
    })
    expect(api.getNotable('bad')).toBeNull()
    expect(createNotableApi({ getDb: () => null }).getNotable()).toBeNull()
    expect(emptyNotablePayload()).toEqual({ weeks: [], generated: { weeks: 0, entries: 0, latest_at: null } })
  })

  it('invalidates cached payloads when notable_weeks changes and tolerates malformed payloads', async () => {
    const { p, store } = await seededStore()
    rebuildNotableWeeks(store, { now: () => '2026-12-21T00:00:00Z' })
    const reader = new DatabaseSync(p, { readOnly: true })
    handles.push(reader)
    const api = createNotableApi({ getDb: () => reader })
    const a = api.getNotable('2026-W49')

    store.upsertNotableWeek({
      week: '2026-W49',
      payload: { entries: [{ member_key: 'm_a', post_id: '2', kind: 'milestone', blurb: 'Edited' }] },
      input_hash: 'newhash',
      src: null,
      prompt: null,
      generated_at: '2026-12-22T00:00:00Z',
    })
    const b = api.getNotable('2026-W49')
    expect(b).not.toBe(a)
    expect(b.entries).toEqual([
      { member_key: 'm_a', member_name: 'm a', site: null, post_id: '2', at: '', title: null, kind: 'milestone', blurb: 'Edited' },
    ])

    store.upsertNotableWeek({
      week: '2026-W40',
      payload: '{broken',
      input_hash: 'badjson',
      src: null,
      prompt: null,
      generated_at: '2026-12-22T00:00:00Z',
    })
    expect(api.getNotable('2026-W40').entries).toEqual([])
  })

  it('evicts old query caches at the cap', async () => {
    const { p, store } = await seededStore()
    rebuildNotableWeeks(store, { now: () => '2026-12-21T00:00:00Z' })
    const reader = new DatabaseSync(p, { readOnly: true })
    handles.push(reader)
    const api = createNotableApi({ getDb: () => reader, maxEntries: 1 })
    const all1 = api.getNotable()
    const week = api.getNotable('2026-W49')
    const all2 = api.getNotable()
    expect(week.week).toBe('2026-W49')
    expect(all2).not.toBe(all1)
    expect(all2).toEqual(all1)
  })
})
