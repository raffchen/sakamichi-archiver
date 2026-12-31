// @vitest-environment node
/* export-posts.mjs default backlog selection: missing rows, stale rows of
   any tier, and server-filler rows; fresh file-tier rows (gemma4 or hosted
   model labels) are left alone. */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { openSearchDb } from './db.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
let tmp = null
afterEach(() => {
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const blog = (posts) =>
  new Map([
    [
      'member_a',
      {
        site: 'nogizaka46',
        uuid: '1',
        name: 'A',
        src_mtime: 1000,
        posts: posts.map((p) => ({
          id: p.id,
          title: `t${p.id}`,
          at: '2026/01/01 10:00:00',
          body: p.body,
          content: `<p>${p.body}</p>`,
          thumb: null,
        })),
      },
    ],
  ])

describe('export-posts default backlog', () => {
  it('selects missing, stale and filler rows but skips fresh file-tier rows', async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'export-posts-'))
    const dbPath = path.join(tmp, 'index.sqlite')
    const db = await openSearchDb(dbPath, () => {})
    const bodies = { 1: 'missing', 2: 'filler', 3: 'gemma fresh', 4: 'hosted fresh', 5: 'hosted stale' }
    await db.syncBlogPosts(blog(Object.entries(bodies).map(([id, body]) => ({ id: Number(id), body }))))
    await db.syncTranslations(
      new Map([
        ['member_a/2', { en: 'filler en', src: 'e4b' }],
        ['member_a/3', { en: 'gemma en', src: 'gemma4' }],
        ['member_a/4', { en: 'hosted en', src: 'glm-5.3-flash' }],
        ['member_a/5', { en: 'hosted old', src: 'glm-5.3-flash' }],
      ]),
    )
    db.close()
    // Edit post 5 only; its hosted row becomes stale.
    const db2 = await openSearchDb(dbPath, () => {})
    const edited = Object.entries(bodies).map(([id, body]) => ({ id: Number(id), body: id === '5' ? 'hosted stale edit' : body }))
    await db2.syncBlogPosts(blog(edited))
    db2.close()

    const out = path.join(tmp, 'out.jsonl')
    const log = execFileSync(process.execPath, ['--no-warnings', path.join(HERE, 'export-posts.mjs'), out, '--db', dbPath], {
      encoding: 'utf8',
    })
    const rows = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows.map((r) => r.k).sort()).toEqual(['member_a/1', 'member_a/2', 'member_a/5'])
    expect(log).toMatch(/exported 3 posts needing backfill \(1 missing, 1 server filler, 1 stale file tier\)/)
  })
})
