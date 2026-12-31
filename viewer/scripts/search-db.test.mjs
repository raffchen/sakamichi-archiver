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
import { EMBED_DIM, EN_DIM } from './embed.mjs'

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

/* v12: the detail route reads the archived HTML out of `posts` instead of
   parsing the member's whole _blogs.json (one indexed row vs 28 ms of parse
   on a 1,568-post file). The copy is gated by content_md5 — deliberately NOT
   body_md5, which is the translation/vector staleness key: an image or markup
   edit must refresh the render copy without invalidating translations. */
describe('posts.content_html — schema v12', () => {
  const blog = (content) =>
    new Map([
      [
        'member_a',
        {
          site: 'nogizaka46',
          uuid: '1',
          name: 'A',
          src_mtime: 1000,
          posts: [{ id: 1, title: 't', at: '2026/11/01 10:00:00', body: 'hello', content, thumb: null }],
        },
      ],
    ])
  const row = (p) => all(p, 'SELECT content_html, content_md5, body_md5, src_mtime FROM posts')[0]

  it('stores the archived HTML with its own digest, separate from body_md5', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    const stat = await db.syncBlogPosts(blog('<p>hello</p>'))
    db.close()

    const r = row(p)
    expect(stat.added).toBe(1)
    expect(r.content_html).toBe('<p>hello</p>')
    expect(r.content_md5).toMatch(/^[0-9a-f]{32}$/)
    expect(r.content_md5).not.toBe(r.body_md5)
  })

  it('a markup-only edit refreshes the render copy and leaves body_md5 alone', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('<p>hello</p>'))
    const first = row(p)
    /* same stripped body, different HTML: what an image swap looks like */
    const stat = await db.syncBlogPosts(blog('<p>hello</p><img src="files/1.jpg">'))
    db.close()

    const second = row(p)
    expect(stat.updated).toBe(1)
    expect(second.content_html).toBe('<p>hello</p><img src="files/1.jpg">')
    expect(second.body_md5).toBe(first.body_md5) // translations + vectors untouched
    expect(second.content_md5).not.toBe(first.content_md5)
  })

  it('an unchanged post writes nothing (no WAL churn on a warm boot)', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('<p>hello</p>'))
    const stat = await db.syncBlogPosts(blog('<p>hello</p>'))
    db.close()

    expect(stat).toMatchObject({ added: 0, updated: 0, unchanged: 1 })
  })

  it('a byte-identical rewrite still advances src_mtime (the detail route\'s freshness stamp)', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('<p>hello</p>')) // src_mtime 1000
    const first = row(p)
    /* grab-blog writes tmp+rename on every sync, even when nothing changed:
       the file mtime moves, the bytes do not. Without this stamp the detail
       route would keep treating the DB copy as stale and parse the file. */
    const rewritten = blog('<p>hello</p>')
    rewritten.get('member_a').src_mtime = 2000
    const stat = await db.syncBlogPosts(rewritten)
    const second = row(p)
    const again = await db.syncBlogPosts(rewritten) // same stamp: nothing to write
    db.close()

    expect(first.src_mtime).toBe(1000)
    expect(stat.unchanged).toBe(1)
    expect(second.src_mtime).toBe(2000)
    expect(again.unchanged).toBe(1)
    expect(row(p).src_mtime).toBe(2000)
  })

  it('unifies stamps that drifted apart across builds (no single-row sample)', async () => {
    const p = newDb()
    const two = (mtime) => {
      const m = blog('<p>hello</p>')
      const member = m.get('member_a')
      member.src_mtime = mtime
      member.posts = [
        { ...member.posts[0], id: 1 },
        { ...member.posts[0], id: 2, title: 't2' },
      ]
      return m
    }
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(two(1000))
    db.close()

    /* rows only get a stamp when the sync writes them, so a member that was
       partly edited ends up with mixed stamps — the first rowid already current,
       the second stale (the "sampled row" bug this replaced) */
    const raw = new DatabaseSync(p)
    /* the FIRST row (the one a single-row probe would sample) is already
       current; only the second is stale — which is exactly how a member ends
       up half-stamped in production */
    raw.prepare('UPDATE posts SET src_mtime = 2000 WHERE post_id = ?').run('1')
    raw.prepare('UPDATE posts SET src_mtime = 999 WHERE post_id = ?').run('2')
    raw.close()

    const again = await openSearchDb(p, noop)
    const stat = await again.syncBlogPosts(two(2000))
    again.close()

    expect(stat.unchanged).toBe(2)
    expect(all(p, 'SELECT DISTINCT src_mtime FROM posts').map((r) => r.src_mtime)).toEqual([2000])
  })

  it('a caller that supplies no content leaves NULL — the route falls back to the file', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog(undefined))
    const stat = await db.syncBlogPosts(blog(undefined))
    db.close()

    expect(row(p).content_html).toBe(null)
    expect(row(p).content_md5).toBe(null)
    expect(stat).toMatchObject({ updated: 0, unchanged: 1 }) // NULL == NULL, no churn
  })

  it('v11 DB: the columns are added in place and existing rows stay NULL', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('<p>hello</p>'))
    db.close()

    /* rewind to the v11 shape: no content columns, old user_version */
    const raw = new DatabaseSync(p)
    raw.exec('ALTER TABLE posts DROP COLUMN content_html')
    raw.exec('ALTER TABLE posts DROP COLUMN content_md5')
    raw.exec('PRAGMA user_version = 11')
    const before = raw.prepare('SELECT rowid, post_id FROM posts').all()
    raw.close()

    const migrated = await openSearchDb(p, noop)
    await migrated.syncBlogPosts(blog('<p>hello</p>')) // the next build fills it
    migrated.close()

    expect(all(p, 'PRAGMA user_version')[0].user_version).toBe(SCHEMA_VERSION)
    expect(all(p, 'SELECT rowid, post_id FROM posts')).toEqual(before) // in place
    expect(row(p).content_html).toBe('<p>hello</p>')
  })
})

describe('chunk→post join index — schema v13', () => {
  /* The related section resolves every KNN hit through post_chunks by
     vec_rowid, and the sync path selects/deletes chunk rows by post_rowid.
     Only the UNIQUE(post_rowid, idx) autoindex existed, so each of the 450-800
     resolves per query scanned the whole chunk table: 1.8 s per search on the
     211k-row prod DB, 16 ms with this index. */
  const stub = (dim) => ({ passage: async () => new Float32Array(dim), query: async () => new Float32Array(dim) })
  const plan = (p, sql) => {
    const d = new DatabaseSync(p, { readOnly: true })
    try {
      return d.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ')
    } finally {
      d.close()
    }
  }
  const blog = () =>
    new Map([
      [
        'member_a',
        {
          site: 'nogizaka46',
          uuid: '1',
          name: 'A',
          src_mtime: 1000,
          posts: [
            { id: 1, title: 't1', at: '2026/11/01 10:00:00', body: 'hello world', content: null, thumb: null },
            { id: 2, title: 't2', at: '2026/11/02 10:00:00', body: 'goodbye world', content: null, thumb: null },
          ],
        },
      ],
    ])

  it('fresh DB: the vec_rowid lookup rides an index, not a table scan', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, stub(EMBED_DIM))
    await db.syncBlogPosts(blog())
    db.close()

    const names = all(p, 'PRAGMA index_list(post_chunks)').map((r) => r.name)
    expect(names).toContain('post_chunks_vec_rowid')
    const d = plan(p, 'SELECT p.rowid FROM post_chunks c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = 1')
    expect(d).toContain('USING INDEX post_chunks_vec_rowid')
    expect(d).not.toContain('SCAN c')
  })

  it('resolving a chunk rowid still lands on the right post', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, stub(EMBED_DIM))
    await db.syncBlogPosts(blog())
    db.close()

    const rows = all(
      p,
      `SELECT c.vec_rowid, p.post_id FROM post_chunks c JOIN posts p ON p.rowid = c.post_rowid ORDER BY c.vec_rowid`,
    )
    expect(rows.length).toBeGreaterThan(1)
    expect(new Set(rows.map((r) => r.post_id)).size).toBeGreaterThan(1) // both posts chunked
    for (const r of rows) {
      const hit = all(p, `SELECT p.post_id AS id FROM post_chunks c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = ${r.vec_rowid}`)
      expect(hit).toEqual([{ id: r.post_id }])
    }
  })

  it('a v12 DB gets the index on the next open (the prod upgrade path)', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop, null, stub(EMBED_DIM))
    await db.syncBlogPosts(blog())
    db.close()

    const raw = new DatabaseSync(p) // rewind to the v12 shape
    raw.exec('DROP INDEX post_chunks_vec_rowid')
    raw.exec('DROP INDEX post_chunks_en_vec_rowid')
    raw.exec('PRAGMA user_version = 12')
    const chunkRows = raw.prepare('SELECT id, vec_rowid, post_rowid FROM post_chunks ORDER BY id').all()
    raw.close()

    const migrated = await openSearchDb(p, noop, null, stub(EMBED_DIM), null, stub(EN_DIM))
    migrated.close()

    expect(all(p, 'PRAGMA user_version')[0].user_version).toBe(SCHEMA_VERSION)
    expect(all(p, 'PRAGMA index_list(post_chunks)').map((r) => r.name)).toContain('post_chunks_vec_rowid')
    /* derived rows are untouched: the index is a new structure, not a rebuild */
    expect(all(p, 'SELECT id, vec_rowid, post_rowid FROM post_chunks ORDER BY id')).toEqual(chunkRows)
    expect(plan(p, 'SELECT p.rowid FROM post_chunks c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = 1')).toContain(
      'post_chunks_vec_rowid',
    )
  })
})

describe('site-partitioned vectors — schema v14', () => {
  /* The related section's KNN is a brute-force scan of every vector: 211k
     chunks x 768 floats = 648 MB, 424 ms per query on prod, and it is the one
     step no yield can interrupt. vec0's PARTITION KEY lets a site-scoped query
     scan only that site (112 ms measured, identical served top-20). */
  const stub = (dim) => ({
    passage: async (text) => Float32Array.from({ length: dim }, (_, i) => Math.sin(i + String(text).length)),
    query: async (text) => Float32Array.from({ length: dim }, (_, i) => Math.sin(i + String(text).length)),
  })
  const member = (key, site, id = 1) => [
    key,
    {
      site,
      uuid: key,
      name: key.toUpperCase(),
      src_mtime: 1000,
      posts: [{ id, title: `t${id}`, at: '2026/11/01 10:00:00', body: 'hello world', content: null, thumb: null }],
    },
  ]
  const open = (p) => openSearchDb(p, noop, null, stub(EMBED_DIM))
  /* vec0 tables need the extension on the reading connection too */
  const withVec = async (p, fn) => {
    const vec = await import('sqlite-vec')
    const d = new DatabaseSync(p, { allowExtension: true })
    vec.load(d)
    try {
      return await fn(d)
    } finally {
      d.close()
    }
  }

  it('fresh DB: vec_posts carries the partition key and vectors record their site', async () => {
    const p = newDb()
    const db = await open(p)
    await db.syncBlogPosts(new Map([member('member_a', 'sakurazaka46')]))
    db.close()

    const cols = await withVec(p, (d) => d.prepare('PRAGMA table_info(vec_posts)').all().map((c) => c.name))
    expect(cols).toEqual(expect.arrayContaining(['rowid', 'site', 'embedding']))
    const sites = await withVec(p, (d) => d.prepare('SELECT DISTINCT site FROM vec_posts').all())
    expect(sites).toEqual([{ site: 'sakurazaka46' }])
  })

  it('a site-scoped KNN sees only that site; without the filter it sees all', async () => {
    const p = newDb()
    const db = await open(p)
    /* one call with both members: a sync sweeps members that are absent from
       its source (build-index always passes the whole archive) */
    await db.syncBlogPosts(new Map([member('member_a', 'nogizaka46', 1), member('member_b', 'sakurazaka46', 2)]))
    db.close()

    await withVec(p, (d) => {
      const probe = d.prepare('SELECT embedding FROM vec_posts LIMIT 1').get().embedding
      const q = Buffer.from(probe.buffer, probe.byteOffset, probe.byteLength)
      const filtered = d.prepare('SELECT rowid FROM vec_posts WHERE embedding MATCH ? AND site = ? ORDER BY distance LIMIT 20').all(q, 'nogizaka46')
      const unfiltered = d.prepare('SELECT rowid FROM vec_posts WHERE embedding MATCH ? ORDER BY distance LIMIT 20').all(q)
      const siteOf = d.prepare('SELECT p.site FROM post_chunks c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = ?')
      expect(filtered.length).toBeGreaterThan(0)
      expect(filtered.length).toBeLessThan(unfiltered.length) // the other site's rows are excluded
      expect(new Set(filtered.map((r) => siteOf.get(r.rowid).site))).toEqual(new Set(['nogizaka46']))
      expect(new Set(unfiltered.map((r) => siteOf.get(r.rowid).site))).toEqual(new Set(['nogizaka46', 'sakurazaka46']))
    })
  })

  it('a v13 DB is repartitioned in place: rowids and vectors survive, no re-embed', async () => {
    const p = newDb()
    const db = await open(p)
    await db.syncBlogPosts(new Map([member('member_a', 'hinatazaka46')]))
    db.close()

    /* rewind to the v13 shape: an unpartitioned vec_posts, old user_version */
    const before = await withVec(p, (d) => {
      d.exec('BEGIN')
      d.exec('CREATE TABLE stage AS SELECT rowid AS rid, embedding AS emb FROM vec_posts')
      d.exec('DROP TABLE vec_posts')
      d.exec(`CREATE VIRTUAL TABLE vec_posts USING vec0(embedding float[${EMBED_DIM}] distance_metric=cosine)`)
      d.exec('INSERT INTO vec_posts(rowid, embedding) SELECT rid, emb FROM stage')
      d.exec('DROP TABLE stage')
      d.exec('PRAGMA user_version = 13')
      d.exec('COMMIT')
      return d.prepare('SELECT rowid, embedding FROM vec_posts ORDER BY rowid').all().map((r) => [r.rowid, Buffer.from(r.embedding).toString('hex')])
    })
    expect(await withVec(p, (d) => d.prepare('PRAGMA table_info(vec_posts)').all().map((c) => c.name))).not.toContain('site')

    const migrated = await open(p)
    const stat = await migrated.syncBlogPosts(new Map([member('member_a', 'hinatazaka46')]))
    migrated.close()

    /* the sync found every post unchanged: the partition migration copied the
       vectors, it did not re-embed them */
    expect(stat).toMatchObject({ added: 0, updated: 0, embedded: 0 })
    const after = await withVec(p, (d) => d.prepare('SELECT rowid, embedding FROM vec_posts ORDER BY rowid').all().map((r) => [r.rowid, Buffer.from(r.embedding).toString('hex')]))
    expect(after).toEqual(before)
    expect(await withVec(p, (d) => d.prepare('SELECT DISTINCT site FROM vec_posts').all())).toEqual([{ site: 'hinatazaka46' }])
    expect(await withVec(p, (d) => d.prepare('PRAGMA user_version').get().user_version)).toBe(SCHEMA_VERSION)
    /* and the KNN still answers, now partition-filtered */
    await withVec(p, (d) => {
      const probe = d.prepare('SELECT embedding FROM vec_posts LIMIT 1').get().embedding
      const q = Buffer.from(probe.buffer, probe.byteOffset, probe.byteLength)
      expect(d.prepare('SELECT rowid FROM vec_posts WHERE embedding MATCH ? AND site = ? ORDER BY distance LIMIT 5').all(q, 'hinatazaka46').length).toBeGreaterThan(0)
    })
  })
})

describe('filler targets — src ranking and the message window (§7.1/§3.2)', () => {
  const blog = (body, extra = {}) =>
    new Map([
      [
        'member_a',
        {
          site: 'nogizaka46',
          uuid: '1',
          name: 'A',
          src_mtime: 1000,
          posts: [{ id: 1, title: 't', at: '2026/11/01 10:00:00', body, content: `<p>${body}</p>`, thumb: null, ...extra }],
        },
      ],
    ])
  const postKeys = () => new Map([['member_a/1', { en: 'hello', src: 'fugumt' }]])
  const msgRows = (texts) =>
    new Map([['member_a', texts.map((t, i) => ({ id: i + 1, at: `2026/11/0${i + 1} 10:00:00`, type: 'text', text: t }))]])

  it('a fresh post is a target; a current filler row is only re-translated when outranked', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('hello'))

    let targets = db.enFillerTargets().todo
    expect(targets.map((t) => t.post_id)).toEqual(['1'])

    await db.syncTranslations(postKeys())
    /* same filler ⇒ nothing to do; a stronger filler upgrades it */
    expect(db.enFillerTargets().todo).toHaveLength(0)
    expect(db.enFillerTargets({ upgradeFrom: ['fugumt'] }).todo.map((t) => t.post_id)).toEqual(['1'])
    db.close()
  })

  it('an edited post is a target again; an edited gemma4 row is left to the file tier', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('hello'))
    await db.syncTranslations(new Map([['member_a/1', { en: 'hello', src: 'gemma4' }]]))

    await db.syncBlogPosts(blog('hello again'))
    const r = db.enFillerTargets()
    /* the file row is stale, but the filler must not downgrade it */
    expect(r.todo).toHaveLength(0)
    expect(r.staleGemma).toBe(1)

    /* a filler-owned row IS re-translated when it goes stale */
    await db.syncTranslations(new Map([['member_a/1', { en: 'hello again', src: 'fugumt' }]]))
    await db.syncBlogPosts(blog('hello a third time'))
    expect(db.enFillerTargets().todo.map((t) => t.post_id)).toEqual(['1'])
    db.close()
  })

  it('treats hosted model srcs as file tier for both posts and messages', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncBlogPosts(blog('hello'))
    await db.syncTranslations(new Map([['member_a/1', { en: 'hello', src: 'glm-5.3-flash' }]]))
    /* fresh hosted row: not a filler target, and a filler cannot upgrade it */
    expect(db.enFillerTargets().todo).toHaveLength(0)
    expect(db.enFillerTargets({ upgradeFrom: ['fugumt', 'e2b', 'e4b'] }).todo).toHaveLength(0)

    /* edited post: stale hosted row waits for the next file refresh, not the filler */
    await db.syncBlogPosts(blog('hello again'))
    const r = db.enFillerTargets()
    expect(r.todo).toHaveLength(0)
    expect(r.staleGemma).toBe(1)

    await db.syncMessages(msgRows(['こんにちは']), sites())
    await db.syncMessageTranslations(new Map([['member_a/1', { en: 'hello', src: 'glm-5.3-flash' }]]))
    expect(db.msgFillerTargets()).toHaveLength(0)
    await db.syncMessages(msgRows(['こんにちは、またね']), sites())
    expect(db.msgFillerTargets()).toHaveLength(0)
    db.close()
  })

  it('message targets follow the same ranking, and 1-char / media-only rows never qualify', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncMessages(msgRows(['こんにちは', 'ん', '♡']), sites())
    /* syncMessages keeps only text-bearing rows the archive has; 「ん」 and ♡ are
       filtered by the filler query, not by the sync */
    const targets = db.msgFillerTargets()
    expect(targets.map((t) => t.msg_id)).toEqual([1])

    await db.syncMessageTranslations(new Map([['member_a/1', { en: 'hello', src: 'fugumt' }]]))
    expect(db.msgFillerTargets()).toHaveLength(0)
    expect(db.msgFillerTargets({ upgradeFrom: ['fugumt'] }).map((t) => t.msg_id)).toEqual([1])
    db.close()
  })

  it('message targets skip sources with no Japanese text (URLs, ASCII, emoji)', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncMessages(
      msgRows(['https://youtube.com/live/da-MhGLougA', '156', '✨✨✨', 'ｸﾋﾞｶﾞﾅｲ', 'こんにちは']),
      sites(),
    )
    expect(db.msgFillerTargets().map((t) => t.msg_id)).toEqual([4, 5])
    db.close()
  })

  it('messageWindow returns the ±N neighbours oldest-first and excludes the target', async () => {
    const p = newDb()
    const db = await openSearchDb(p, noop)
    await db.syncMessages(msgRows(['m1', 'm2', 'm3', 'm4', 'm5']), sites())
    const w = db.messageWindow('member_a', 3, 1)
    expect(w.before.map((r) => r.text)).toEqual(['m2'])
    expect(w.after.map((r) => r.text)).toEqual(['m4'])
    expect(db.messageWindow('member_a', 1, 6).before).toEqual([])
    expect(db.messageWindow('member_a', 1, 6).after.map((r) => r.text)).toEqual(['m2', 'm3', 'm4', 'm5'])
    expect(db.messageWindow('member_a', 3, 0)).toEqual({ before: [], after: [] })
    expect(db.messageWindow('member_a', 99, 2)).toEqual({ before: [], after: [] })
    db.close()
  })
})
