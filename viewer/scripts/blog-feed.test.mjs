// @vitest-environment node
/* blog-feed.test.mjs — unit tests for the extracted feed machinery
   (scripts/blog-feed.mjs): the file scan, the at-ordering, feed neighbor
   lookup, and the site-scope neighbor resolution behind the post-detail
   route's ?scope=site context (DB first, file-scan fallback, null when the
   post can't be placed). Fixtures are real temp dirs + a real SQLite file,
   so both of the module's data paths are exercised. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  blogLead,
  blogMonths,
  blogPage,
  blogPostMonth,
  byAt,
  feedNeighbors,
  filterBlogMonth,
  scanBlogPosts,
  siteNeighbors,
  withLead,
} from './blog-feed.mjs'

let tmp = null

afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  tmp = null
})

/* build a media tree the way grab-blog.py lays it out:
   media/<site>/blogs/<key>/blog/_blogs.json (entries oldest-first) */
function mediaTree() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-feed-'))
  const member = (site, key, entries, withSiteField = true) => {
    const dir = path.join(tmp, site, 'blogs', key, 'blog')
    fs.mkdirSync(dir, { recursive: true })
    const state = { member: key.replace(/_/g, ' '), entries }
    if (withSiteField) state.site = site
    fs.writeFileSync(path.join(dir, '_blogs.json'), JSON.stringify(state))
  }
  member('sakurazaka46', 'memberA', [
    { id: 101, title: 'A1', at: '2025/01/01 09:00:00', content: '<p>hello</p>' },
    { id: 102, title: 'A2', at: '2025/02/01 09:00:00', content: '<style>p.p1{margin:0}</style>body text' },
    { id: 103, title: 'A3', at: '2025/03/01 09:00:00', content: '' },
  ])
  member('sakurazaka46', 'memberB', [
    { id: '201', title: 'B1', at: '2025/01/15 12:00:00', content: 'B lead' },
    { id: '202', title: 'B2', at: '2025/02/15 12:00:00', content: 'B2 lead' },
  ])
  member('nogizaka46', 'memberC', [{ id: '301', title: 'C1', at: '2025/01/20 08:00:00', content: 'C lead' }], false)
  return tmp
}

/* minimal posts table with just the columns the feed queries touch —
   the real schema (scripts/db.mjs) carries more, but the module only
   selects member_key/post_id/title/at and filters site/member_key */
function feedDb(file, rows) {
  const db = new DatabaseSync(file)
  db.exec(
    'CREATE TABLE posts (member_key TEXT, post_id TEXT, title TEXT, at TEXT, member_name TEXT, site TEXT, thumb TEXT, body TEXT)',
  )
  const ins = db.prepare('INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  /* post_id is TEXT and production writes String(p.id) (db.mjs syncBlogPosts)
     — binding a bare JS number here would land as '103.0' via REAL affinity */
  for (const r of rows) ins.run(r.key, String(r.id), r.title, r.at, r.member, r.site, null, null)
  return db
}

describe('blogLead', () => {
  it('strips tags and <style> CONTENT, not just the tags', () => {
    expect(blogLead('<style>p.p1{margin:0}</style>body text')).toBe('body text')
    expect(blogLead('<p>a<br>b</p>')).toMatch(/^a\s+b$/)
    expect(blogLead('')).toBe(null)
  })
  it('caps at 140 chars', () => {
    expect(blogLead('x'.repeat(300)).length).toBe(140)
  })
})

describe('byAt', () => {
  const rows = [{ at: '2025/02/01 09:00:00' }, { at: '2025/01/01 09:00:00' }, { at: '2025/03/01 09:00:00' }]
  it('sorts ascending (oldest-first) and descending', () => {
    expect([...rows].sort(byAt(false)).map((r) => r.at)[0]).toBe('2025/01/01 09:00:00')
    expect([...rows].sort(byAt(true)).map((r) => r.at)[0]).toBe('2025/03/01 09:00:00')
  })
  it('breaks at-ties by (id, key) — a total order, so files and SQL agree', () => {
    /* relay accounts post several entries in the same minute (840 (site, at)
       groups in the 2026-12 archive). Without the tie-break, which of two
       tied posts ranks first depends on which source answered. */
    const tied = [
      { key: 'mB', id: '201', at: '2025/01/01 09:00:00' },
      { key: 'mA', id: '102', at: '2025/01/01 09:00:00' },
      { key: 'mA', id: '101', at: '2025/01/01 09:00:00' },
    ]
    expect([...tied].sort(byAt(false)).map((r) => `${r.key}/${r.id}`)).toEqual(['mA/101', 'mA/102', 'mB/201'])
    expect([...tied].sort(byAt(true)).map((r) => `${r.key}/${r.id}`)).toEqual(['mB/201', 'mA/102', 'mA/101'])
  })
})

describe('blogPage', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))
  const ids = (page) => page.map((r) => r.id)
  it('asc is the stored (oldest-first) order; desc walks it backwards', () => {
    expect(ids(blogPage(rows, { offset: 1, limit: 2, order: 'asc' }).page)).toEqual(['b', 'c'])
    expect(ids(blogPage(rows, { offset: 0, limit: 2 }).page)).toEqual(['e', 'd'])
    expect(ids(blogPage(rows, { offset: 2, limit: 2 }).page)).toEqual(['c', 'b'])
  })
  it('total is the whole list and offsets past the end page empty in both orders', () => {
    expect(blogPage(rows, { offset: 99, limit: 25 })).toEqual({ total: 5, page: [] })
    expect(blogPage(rows, { offset: 99, limit: 25, order: 'asc' })).toEqual({ total: 5, page: [] })
  })
  it('successive windows are disjoint and cover the list exactly once', () => {
    const seen = []
    for (let offset = 0; offset < 5; offset += 2) seen.push(...ids(blogPage(rows, { offset, limit: 2 }).page))
    expect(seen).toEqual(['e', 'd', 'c', 'b', 'a'])
  })
  it('does not reorder the caller\'s array (the cache is shared)', () => {
    const input = [...rows]
    blogPage(input, { offset: 0, limit: 2 })
    expect(ids(input)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('blog month filter + counts', () => {
  const rows = [
    { id: 1, at: '2025/01/01 09:00:00' },
    { id: 2, at: '2025/02/01 09:00:00' },
    { id: 3, at: '2025/02/15 12:00:00' },
    { id: 4, at: '2025/03/01 00:00:00' },
  ]
  it('extracts YYYY-MM from slash and ISO stamps', () => {
    expect(blogPostMonth('2025/02/15 12:00:00')).toBe('2025-02')
    expect(blogPostMonth('2025-02-15T12:00:00Z')).toBe('2025-02')
    expect(blogPostMonth(null)).toBe(null)
  })
  it('counts months newest first', () => {
    expect(blogMonths(rows)).toEqual([
      { month: '2025-03', count: 1 },
      { month: '2025-02', count: 2 },
      { month: '2025-01', count: 1 },
    ])
  })
  it('filters rows before paging; absent month returns everything', () => {
    const feb = filterBlogMonth(rows, '2025-02')
    expect(feb.map((r) => r.id)).toEqual([2, 3])
    expect(blogPage(feb, { limit: 1 }).page.map((r) => r.id)).toEqual([3])
    expect(filterBlogMonth(rows, null)).toBe(rows)
    expect(filterBlogMonth(rows, '2030-01')).toEqual([])
  })
})

describe('scanBlogPosts', () => {
  it('flattens every member across sites; numeric and string ids pass through', () => {
    const rows = scanBlogPosts({ media: mediaTree(), site: null, exclude: new Set() })
    // sorted: the scan walks directories in fs order, which isn't ours to assume
    expect(rows.map((r) => `${r.key}/${r.id}`).sort()).toEqual([
      'memberA/101',
      'memberA/102',
      'memberA/103',
      'memberB/201',
      'memberB/202',
      'memberC/301',
    ])
  })
  it('site filter: state.site wins over the root dir name; a site-less file inherits its root', () => {
    const media = mediaTree()
    expect(scanBlogPosts({ media, site: 'sakurazaka46', exclude: new Set() }).map((r) => r.key)).toEqual([
      'memberA',
      'memberA',
      'memberA',
      'memberB',
      'memberB',
    ])
    // memberC's file has no site field — the tree it sits in names it
    expect(scanBlogPosts({ media, site: 'nogizaka46', exclude: new Set() }).map((r) => r.key)).toEqual(['memberC'])
  })
  it('exclude drops whole members', () => {
    const rows = scanBlogPosts({ media: mediaTree(), site: 'sakurazaka46', exclude: new Set(['memberA']) })
    expect(rows.map((r) => r.key)).toEqual(['memberB', 'memberB'])
  })
  it('row shape: rows carry the archived HTML, NOT the derived lead', () => {
    /* the lead is derived per PAGE (withLead): stripping tags is the most
       expensive step in this path, and a member can hold 1,500+ posts */
    const rows = scanBlogPosts({ media: mediaTree(), site: 'sakurazaka46', exclude: new Set() })
    const a1 = rows.find((r) => r.id === 101)
    expect(a1.member).toBe('memberA')
    expect(a1.site).toBe('sakurazaka46')
    expect(a1.content).toBe('<p>hello</p>')
    expect(a1.lead).toBeUndefined()
    expect(withLead(a1).lead).toBe('hello')
    const a2 = rows.find((r) => r.id === 102)
    expect(withLead(a2).lead).toBe('body text') // style content stripped
    expect(withLead(a2).content).toBeUndefined() // the body itself isn't shipped
  })
})

describe('feedNeighbors', () => {
  const rows = [
    { key: 'memberA', id: 101, title: 'A1' },
    { key: 'memberB', id: '201', title: 'B1' },
    { key: 'memberA', id: 102, title: 'A2' },
  ]
  it('rank is the 0-based reading-order position; prev/next are chronological with the owner key', () => {
    /* rows are in asc reading order: memberB/201 sits between 101 (older)
       and 102 (newer) — prev/next say so and name each post's member */
    expect(feedNeighbors(rows, 'memberB', '201', 'asc')).toEqual({
      rank: 1,
      prev: { id: '101', key: 'memberA', title: 'A1' },
      next: { id: '102', key: 'memberA', title: 'A2' },
    })
  })
  it('prev/next stay chronological when the rows are in desc (newest-first) order', () => {
    /* same rows reversed: rank flips with the reading order, but prev is
       still the OLDER post and next the NEWER — 前の投稿/次の投稿 mean the
       same thing whatever sort the feed was read in */
    expect(feedNeighbors([...rows].reverse(), 'memberB', '201', 'desc')).toEqual({
      rank: 1,
      prev: { id: '101', key: 'memberA', title: 'A1' },
      next: { id: '102', key: 'memberA', title: 'A2' },
    })
  })
  it('ends of the list get null neighbors; ids match across number/string', () => {
    expect(feedNeighbors(rows, 'memberA', '101', 'asc')).toEqual({
      rank: 0,
      prev: null,
      next: { id: '201', key: 'memberB', title: 'B1' },
    })
    expect(feedNeighbors(rows, 'memberA', '102', 'asc').next).toBe(null)
  })
  it('unknown post → null (caller falls back)', () => {
    expect(feedNeighbors(rows, 'memberA', '999')).toBe(null)
    expect(feedNeighbors(rows, 'memberC', '301')).toBe(null)
  })
})

describe('siteNeighbors', () => {
  it('DB path: neighbors cross members, chronological in both orders; exclude respected', () => {
    const media = mediaTree()
    const db = feedDb(path.join(media, 'db.sqlite'), [
      { key: 'memberA', id: '101', title: 'A1', at: '2025/01/01 09:00:00', member: 'memberA', site: 'sakurazaka46' },
      { key: 'memberB', id: '201', title: 'B1', at: '2025/01/15 12:00:00', member: 'memberB', site: 'sakurazaka46' },
      { key: 'memberA', id: '102', title: 'A2', at: '2025/02/01 09:00:00', member: 'memberA', site: 'sakurazaka46' },
      { key: 'memberC', id: '301', title: 'C1', at: '2025/02/10 08:00:00', member: 'memberC', site: 'nogizaka46' },
    ])
    // oldest-first: rank 0, next = the newer post across members
    expect(
      siteNeighbors({
        db,
        media,
        site: 'sakurazaka46',
        key: 'memberA',
        id: '101',
        order: 'asc',
        exclude: new Set(),
      }),
    ).toEqual({ rank: 0, prev: null, next: { id: '201', key: 'memberB', title: 'B1' } })
    // newest-first: same chronological chain, only the rank flips — prev
    // is STILL the older post (matching the member scope's 前の投稿)
    expect(
      siteNeighbors({
        db,
        media,
        site: 'sakurazaka46',
        key: 'memberA',
        id: '102',
        order: 'desc',
        exclude: new Set(),
      }),
    ).toEqual({ rank: 0, prev: { id: '201', key: 'memberB', title: 'B1' }, next: null })
    // excluded member's posts vanish from the chain
    expect(
      siteNeighbors({
        db,
        media,
        site: 'sakurazaka46',
        key: 'memberA',
        id: '102',
        order: 'asc',
        exclude: new Set(['memberB']),
      }),
    ).toEqual({ rank: 1, prev: { id: '101', key: 'memberA', title: 'A1' }, next: null })
    // site filter keeps other sites' posts out
    expect(
      siteNeighbors({
        db,
        media,
        site: 'sakurazaka46',
        key: 'memberA',
        id: '102',
        order: 'asc',
        exclude: new Set(),
      }).next,
    ).toBe(null)
    db.close()
  })
  it('same-minute ties resolve identically from the DB and from the files', () => {
    /* the two paths must agree on a total order, or the post's back-to-list
       page would depend on whether the DB happened to know the post */
    const media = mediaTree()
    const append = (key, entry) => {
      const file = path.join(media, 'sakurazaka46', 'blogs', key, 'blog', '_blogs.json')
      const state = JSON.parse(fs.readFileSync(file, 'utf8'))
      state.entries.push(entry)
      fs.writeFileSync(file, JSON.stringify(state))
    }
    append('memberA', { id: '104', title: 'A4', at: '2025/04/01 10:00:00', content: 'A4' })
    append('memberB', { id: '203', title: 'B3', at: '2025/04/01 10:00:00', content: 'B3' })
    const fileRows = scanBlogPosts({ media, site: 'sakurazaka46', exclude: new Set() })
    const db = feedDb(path.join(media, 'db.sqlite'), fileRows)
    try {
      for (const order of ['asc', 'desc'])
        for (const [key, id] of [
          ['memberA', '104'],
          ['memberB', '203'], // the tied pair, from both sides
          ['memberB', '201'], // an untied control
        ]) {
          const args = { media, site: 'sakurazaka46', key, id, order, exclude: new Set() }
          expect(siteNeighbors({ ...args, db })).toEqual(siteNeighbors({ ...args, db: null }))
        }
    } finally {
      db.close() // release the handle before afterEach's rmSync (Windows locks)
    }
  })
  it('stale DB (post missing) falls back to the file scan — files are authoritative', () => {
    const media = mediaTree()
    // DB predates memberB's second post and memberA's third entirely
    const db = feedDb(path.join(media, 'db.sqlite'), [
      { key: 'memberA', id: '101', title: 'A1', at: '2025/01/01 09:00:00', member: 'memberA', site: 'sakurazaka46' },
      { key: 'memberB', id: '201', title: 'B1', at: '2025/01/15 12:00:00', member: 'memberB', site: 'sakurazaka46' },
    ])
    // 103 exists only in _blogs.json — still placed in the feed from files
    // (asc feed: A1, B1, A2, B2, A3 → rank 4, prev = B2)
    const nb = siteNeighbors({
      db,
      media,
      site: 'sakurazaka46',
      key: 'memberA',
      id: '103',
      order: 'asc',
      exclude: new Set(),
    })
    db.close() // release the handle before afterEach's rmSync (Windows locks)
    expect(nb).toEqual({ rank: 4, prev: { id: '202', key: 'memberB', title: 'B2' }, next: null })
  })
  it('no DB at all: pure file-scan path', () => {
    const media = mediaTree()
    expect(
      siteNeighbors({
        db: null,
        media,
        site: 'sakurazaka46',
        key: 'memberB',
        id: '201',
        order: 'asc',
        exclude: new Set(),
      }),
    ).toEqual({ rank: 1, prev: { id: '101', key: 'memberA', title: 'A1' }, next: { id: '102', key: 'memberA', title: 'A2' } })
  })
  it('corrupt DB falls back to the file scan', () => {
    const media = mediaTree()
    fs.writeFileSync(path.join(media, 'db.sqlite'), 'this is not a database')
    let handle = null
    try {
      handle = new DatabaseSync(path.join(media, 'db.sqlite'), { readOnly: true })
    } catch {}
    // asc feed: A1, B1, A2, B2, A3 → 202 (B2) is index 3, prev = A2, next = A3
    const nb = siteNeighbors({
      db: handle,
      media,
      site: 'sakurazaka46',
      key: 'memberB',
      id: '202',
      order: 'asc',
      exclude: new Set(),
    })
    handle?.close()
    expect(nb).toEqual({ rank: 3, prev: { id: '102', key: 'memberA', title: 'A2' }, next: { id: '103', key: 'memberA', title: 'A3' } })
  })
  it('post unplaceable (member excluded) → null, so the route can fall back to member scope', () => {
    const media = mediaTree()
    expect(
      siteNeighbors({
        db: null,
        media,
        site: 'sakurazaka46',
        key: 'memberA',
        id: '102',
        order: 'asc',
        exclude: new Set(['memberA']),
      }),
    ).toBe(null)
  })
  it('site-less member (legacy flat tree) reads the all-sites feed', () => {
    const media = mediaTree()
    fs.mkdirSync(path.join(media, 'blogs', 'legacyMember', 'blog'), { recursive: true })
    fs.writeFileSync(
      path.join(media, 'blogs', 'legacyMember', 'blog', '_blogs.json'),
      JSON.stringify({ member: 'legacyMember', entries: [{ id: '401', title: 'L1', at: '2025/02/05 10:00:00', content: 'L' }] }),
    )
    // all-sites feed asc: A1, B1, C1, A2, L1, B2, A3 → L1 rank 4,
    // prev = A2 (02/01), next = B2 (02/15)
    expect(
      siteNeighbors({
        db: null,
        media,
        site: null,
        key: 'legacyMember',
        id: '401',
        order: 'asc',
        exclude: new Set(),
      }),
    ).toEqual({ rank: 4, prev: { id: '102', key: 'memberA', title: 'A2' }, next: { id: '202', key: 'memberB', title: 'B2' } })
  })
})
