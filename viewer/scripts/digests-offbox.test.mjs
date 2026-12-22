// @vitest-environment node
/* Phase 5 off-box digest pipeline: export -> off-box generation -> import.
   Exercises hash-gated stale rejection, tier no-downgrade, partial-month
   invalidation, malformed/citation failures and sidecar-down behaviour over
   real temp SQLite DBs. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDigestStore, openSearchDb, digestInputHash } from './db.mjs'
import { runCli as exportCli } from './export-digests.mjs'
import { runCli as offboxCli } from './generate-digests-offbox.mjs'
import { runCli as importCli } from './import-digests.mjs'
import { runCli as generateCli } from './generate-digests.mjs'

let tmp = null
afterEach(() => {
  vi.unstubAllGlobals()
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const mkTmp = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-offbox-'))
  return tmp
}

function postRows({ extraA = false, missingB = false, editB = false } = {}) {
  const postsA = [
    { id: 101, title: 'A1', at: '2026/01/02 10:00:00', body: 'Airi Taniguchi wrote about tea.', thumb: null },
  ]
  if (extraA)
    postsA.push({ id: 102, title: 'A2', at: '2026/01/05 10:00:00', body: 'Airi Taniguchi wrote again.', thumb: null })
  const rows = new Map([
    ['member_a', { site: 'nogizaka46', uuid: 'u1', name: 'Member A', src_mtime: 1, posts: postsA }],
  ])
  if (!missingB)
    rows.set('member_b', {
      site: 'sakurazaka46',
      uuid: 'u2',
      name: 'Member B',
      src_mtime: 2,
      posts: [{ id: 201, title: 'B1', at: '2025/12/01 10:00:00', body: editB ? 'Konomi Asai edited the cake post.' : 'Konomi Asai wrote about cake.', thumb: null }],
    })
  return rows
}

async function seededDb(dir, opts = {}) {
  const p = path.join(dir, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  await db.syncBlogPosts(postRows(opts))
  db.close()
  return p
}

async function resyncDb(dbPath, opts = {}) {
  const db = await openSearchDb(dbPath, () => {})
  await db.syncBlogPosts(postRows(opts))
  db.close()
}

function writeConfig(dir) {
  const cfg = path.join(dir, 'archive.config.json')
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      members: {
        member_a: { site: 'nogizaka46', roman: 'Airi Taniguchi', kana: 'あ' },
        member_b: { site: 'sakurazaka46', roman: 'Konomi Asai', kana: 'い' },
      },
    }),
  )
  return cfg
}

const validCompletion = (body) => {
  const id = /### post_id=(\d+) \|/.exec(body.messages[1].content)[1]
  return JSON.stringify({
    title: `Summary ${id}`,
    summary: 'A day in the archive.',
    bullets: [{ text: 'Something happened', post_ids: [id] }],
    notable: [],
  })
}

function installFetch(completion = validCompletion) {
  const calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const u = String(url)
      const body = init?.body ? JSON.parse(init.body) : null
      calls.push({ url: u, body })
      if (u.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
      const content = completion(body)
      if (content instanceof Error) throw content
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }),
  )
  return calls
}

const exportRun = (args) => {
  const logs = []
  const errors = []
  const code = exportCli(args, { log: (...a) => logs.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')) })
  return { code, logs, errors }
}

const importRun = (args) => importCli(args, { log: () => {}, error: () => {} })

const offboxRun = (args) => {
  const logs = []
  const errors = []
  return offboxCli(args, {
    log: (...a) => logs.push(a.join(' ')),
    error: (...a) => errors.push(a.join(' ')),
  }).then((code) => ({ code, logs, errors }))
}

const genRun = (args) => {
  const logs = []
  const errors = []
  return generateCli(args, {
    log: (...a) => logs.push(a.join(' ')),
    error: (...a) => errors.push(a.join(' ')),
  }).then((code) => ({ code, logs, errors }))
}

describe('Phase 5 export → off-box generator → import', () => {
  it('exports pending buckets with resolved posts and matching input hashes', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const out = path.join(dir, 'buckets.jsonl')
    const r = exportRun(['--db', db, '--out', out])
    expect(r.code).toBe(0)
    expect(r.logs.join('\n')).toMatch(/wrote 2 bucket\(s\)/)
    const rows = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows.map((x) => `${x.member_key}/${x.month}`)).toEqual(['member_a/2026/01', 'member_b/2025/12'])
    for (const b of rows) {
      expect(b.post_count).toBe(b.posts.length)
      expect(b.input_hash).toBe(digestInputHash(b.posts))
      expect(b.posts[0].en).toBeTruthy()
    }
    const dry = exportRun(['--db', db, '--dry-run'])
    expect(dry.code).toBe(0)
    expect(dry.logs.join('\n')).toMatch(/2 pending bucket\(s\)/)
  })

  it('generates off-box rows, resumes without re-fetching, imports idempotently, and respects tiers', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const buckets = path.join(dir, 'buckets.jsonl')
    const rowsFile = path.join(dir, 'rows.jsonl')
    expect(exportRun(['--db', db, '--out', buckets]).code).toBe(0)

    const calls = installFetch()
    const genArgs = [
      '--input', buckets,
      '--output', rowsFile,
      '--url', 'http://box/v1/chat/completions',
      '--src', 'gemma4',
      '--config', cfg,
      '--public-dir', path.join(dir, 'no-public'),
      '--concurrency', '1',
    ]
    const first = await offboxRun(genArgs)
    expect(first.code).toBe(0)
    expect(first.logs.join('\n')).toMatch(/2 written, 0 failed/)
    expect(calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(2)
    const rows = fs.readFileSync(rowsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.src === 'gemma4' && r.prompt === 'md-v1')).toBe(true)

    calls.length = 0
    const second = await offboxRun(genArgs)
    expect(second.code).toBe(0)
    expect(second.logs.join('\n')).toMatch(/nothing to do/)
    expect(calls).toHaveLength(0)

    const imp = importRun([rowsFile, '--db', db])
    expect(imp.code).toBe(0)
    expect(imp.stat).toMatchObject({ rows: 2, added: 2, updated: 0, unchanged: 0, stale: 0, invalid: 0 })
    const store = openDigestStore(db)
    expect(store.digestRows().map((r) => `${r.member_key}/${r.month}:${r.src}`)).toEqual([
      'member_a/2026/01:gemma4',
      'member_b/2025/12:gemma4',
    ])
    store.close()

    const again = importRun([rowsFile, '--db', db])
    expect(again.code).toBe(0)
    expect(again.stat).toMatchObject({ unchanged: 2, added: 0, updated: 0 })

    // Already satisfied at gemma4, and a weaker e4b generator must not downgrade.
    expect(exportRun(['--db', db, '--out', path.join(dir, 'again.jsonl')]).logs.join('\n')).toMatch(/wrote 0 bucket\(s\)/)
    const e4b = await genRun([
      '--db', db, '--url', 'http://box/v1/chat/completions', '--config', cfg, '--src', 'e4b', '--dry-run',
    ])
    expect(e4b.code).toBe(0)
    expect(e4b.logs.join('\n')).toMatch(/0 pending bucket\(s\)/)
    const g4 = await genRun([
      '--db', db, '--url', 'http://box/v1/chat/completions', '--config', cfg, '--src', 'gemma4', '--dry-run',
    ])
    expect(g4.logs.join('\n')).toMatch(/0 pending bucket\(s\)/)

    // A weaker row in an import file cannot replace the stronger stored row.
    const weakFile = path.join(dir, 'weak.jsonl')
    fs.writeFileSync(
      weakFile,
      rows.map((r) => JSON.stringify({ ...r, src: 'e4b' })).join('\n') + '\n',
    )
    const weak = importRun([weakFile, '--db', db])
    expect(weak.stat).toMatchObject({ weak: 2, added: 0, updated: 0 })
    const check = openDigestStore(db)
    expect(check.digestRows().every((r) => r.src === 'gemma4')).toBe(true)
    check.close()
  })

  it('rejects stale rows after partial-month churn and invalid citations', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const buckets = path.join(dir, 'buckets.jsonl')
    const rowsFile = path.join(dir, 'rows.jsonl')
    exportRun(['--db', db, '--out', buckets])
    installFetch()
    const gen = await offboxRun([
      '--input', buckets, '--output', rowsFile, '--url', 'http://box/v1/chat/completions',
      '--src', 'gemma4', '--config', cfg, '--public-dir', path.join(dir, 'no-public'), '--concurrency', '1',
    ])
    expect(gen.code).toBe(0)
    const rows = fs.readFileSync(rowsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l))

    // partial-month churn: a new post changes member_a's hash; member_b still imports
    await resyncDb(db, { extraA: true })
    const imp = importRun([rowsFile, '--db', db])
    expect(imp.stat).toMatchObject({ stale: 1, added: 1 })
    const store = openDigestStore(db)
    expect(store.getDigest('member_a', '2026/01')).toBeNull()
    expect(store.getDigest('member_b', '2025/12')).not.toBeNull()
    store.close()
    const pending = exportRun(['--db', db, '--dry-run'])
    expect(pending.logs.join('\n')).toMatch(/1 pending bucket\(s\)/)
    expect(pending.logs.join('\n')).toMatch(/member_a 2026\/01/)

    // edited post invalidates member_b's stored row too
    await resyncDb(db, { extraA: true, editB: true })
    const editedPending = exportRun(['--db', db, '--dry-run', '--member', 'member_b'])
    expect(editedPending.logs.join('\n')).toMatch(/1 pending bucket\(s\)/)

    // invalid citation in an otherwise fresh row is rejected
    const invalidFile = path.join(dir, 'invalid.jsonl')
    const freshBuckets = path.join(dir, 'fresh.jsonl')
    exportRun(['--db', db, '--out', freshBuckets])
    installFetch()
    const badRows = path.join(dir, 'bad-rows.jsonl')
    const badCalls = installFetch((body) => {
      const id = /### post_id=(\d+) \|/.exec(body.messages[1].content)[1]
      return JSON.stringify({
        title: 'Bad',
        summary: 'Bad cite.',
        bullets: [{ text: 'Bad', post_ids: [id, '999'] }],
        notable: [],
      })
    })
    const badGen = await offboxRun([
      '--input', freshBuckets, '--output', badRows, '--url', 'http://box/v1/chat/completions',
      '--src', 'gemma4', '--config', cfg, '--public-dir', path.join(dir, 'no-public'),
      '--concurrency', '1', '--limit', '1',
    ])
    expect(badGen.code).toBe(1)
    expect(badCalls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(2) // retry budget
    expect(!fs.existsSync(badRows) || fs.readFileSync(badRows, 'utf8').trim() === '').toBe(true) // failures not written
    // valid hash/count but one broken citation written by hand
    const checkStore = openDigestStore(db)
    const bucketA = checkStore.digestBuckets().find((b) => b.member_key === 'member_a')
    checkStore.close()
    const hand = {
      ...rows[1],
      member_key: 'member_a',
      month: '2026/01',
      input_hash: digestInputHash(bucketA.posts),
      post_count: bucketA.posts.length,
      bullets: [{ text: 'Bad', post_ids: ['999'] }],
    }
    fs.writeFileSync(invalidFile, JSON.stringify(hand) + '\n')
    const badImport = importRun([invalidFile, '--db', db])
    expect(badImport.stat.invalid).toBe(1)
    const after = openDigestStore(db)
    expect(after.getDigest('member_a', '2026/01')).toBeNull()
    after.close()
  })

  it('off-box returns 1 and writes nothing when the model server is unreachable or malformed', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const buckets = path.join(dir, 'buckets.jsonl')
    exportRun(['--db', db, '--out', buckets])
    const out = path.join(dir, 'out.jsonl')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })))
    const down = await offboxRun([
      '--input', buckets, '--output', out, '--url', 'http://box/v1/chat/completions',
      '--config', cfg, '--public-dir', path.join(dir, 'no-public'), '--probe-ms', '200',
    ])
    expect(down.code).toBe(1)
    expect(down.errors.join('\n')).toMatch(/not reachable/)
    expect(fs.existsSync(out)).toBe(false)

    let n = 0
    const calls = installFetch((body) => {
      n++
      return n === 1 ? 'not json at all' : validCompletion(body)
    })
    const retried = await offboxRun([
      '--input', buckets, '--output', out, '--url', 'http://box/v1/chat/completions',
      '--config', cfg, '--public-dir', path.join(dir, 'no-public'), '--concurrency', '1', '--limit', '1',
    ])
    expect(retried.code).toBe(0)
    expect(calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(2)
    expect(fs.readFileSync(out, 'utf8').trim().split('\n')).toHaveLength(1)
  })
})
