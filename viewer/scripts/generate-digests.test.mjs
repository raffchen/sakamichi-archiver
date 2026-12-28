// @vitest-environment node
/* generate-digests.mjs — CLI selection/idempotency over a real temp search
   DB, with fetch mocked: health probe + schema-constrained chat responses.
   Covers the second-run no-op (hash/prompt/tier gate), limit/priority,
   dry-run, bad args/kind and a failed call leaving the row pending. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import { parseArgs, runCli } from './generate-digests.mjs'

let tmp = null
let tmpFiles = []

afterEach(() => {
  vi.unstubAllGlobals()
  for (const f of tmpFiles) {
    try {
      fs.rmSync(f, { force: true, maxRetries: 5, retryDelay: 50 })
    } catch {}
  }
  tmpFiles = []
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const mkTmp = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-cli-'))
  return tmp
}

async function seededDb(dir, { two = true } = {}) {
  const p = path.join(dir, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  const rows = new Map([
    [
      'member_a',
      {
        site: 'nogizaka46',
        uuid: 'u1',
        name: 'Member A',
        src_mtime: 1,
        posts: [{ id: 101, title: 'A1', at: '2026/01/02 10:00:00', body: 'Airi Taniguchi wrote about tea.', thumb: null }],
      },
    ],
  ])
  if (two)
    rows.set('member_b', {
      site: 'sakurazaka46',
      uuid: 'u2',
      name: 'Member B',
      src_mtime: 2,
      posts: [{ id: 201, title: 'B1', at: '2025/12/01 10:00:00', body: 'Konomi Asai wrote about cake.', thumb: null }],
    })
  await db.syncBlogPosts(rows)
  db.close()
  return p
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

function installFetch(completion) {
  const calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const u = String(url)
      const body = init?.body ? JSON.parse(init.body) : null
      calls.push({ url: u, body })
      if (u.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
      const content = completion(body)
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
    }),
  )
  return calls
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

const run = (argv, env = {}) => {
  const logs = []
  const errors = []
  return runCli(argv, {
    env: { PUBLIC_DIR: path.join(tmp || os.tmpdir(), '__no_public__'), ...env },
    log: (...a) => logs.push(a.join(' ')),
    error: (...a) => errors.push(a.join(' ')),
  }).then((code) => ({ code, logs, errors }))
}

describe('parseArgs', () => {
  it('normalizes month filters, comma members, negatives rejected', () => {
    const o = parseArgs(
      ['--db', '/x/db', '--url', 'http://u/v1/chat/completions', '--member', 'a,b', '--member', 'c', '--site', 'nogizaka46', '--from', '2025-01', '--to=2026/12', '--limit', '5', '--force', '--dry-run', '--kind', 'digest'],
      {},
    )
    expect(o).toMatchObject({
      db: '/x/db',
      url: 'http://u/v1/chat/completions',
      members: ['a', 'b', 'c'],
      site: 'nogizaka46',
      from: '2025/01',
      to: '2026/12',
      limit: 5,
      force: true,
      dryRun: true,
      kind: 'digest',
    })
    expect(() => parseArgs(['--from', '2025-13'], {})).toThrow(/--from/)
    expect(() => parseArgs(['--limit', '0'], {})).toThrow(/positive integer/)
    expect(() => parseArgs(['--bogus'], {})).toThrow(/unknown option/)
    expect(() => parseArgs(['--from', '2026/02', '--to', '2026/01'], {})).toThrow(/after --to/)
  })
})

describe('runCli', () => {
  it('writes pending digests then is a no-op on the second run', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const argv = ['--db', db, '--url', 'http://sidecar/v1/chat/completions', '--config', cfg, '--src', 'e4b', '--concurrency', '1']
    const calls = installFetch(validCompletion)
    const first = await run(argv)
    expect(first.code).toBe(0)
    expect(first.errors).toEqual([])
    expect(first.logs.join('\n')).toMatch(/2 pending bucket\(s\)/)
    expect(first.logs.join('\n')).toMatch(/2 written, 0 failed/)
    expect(calls.filter((c) => c.url.endsWith('/health'))).toHaveLength(1)
    expect(calls.filter((c) => c.url === 'http://sidecar/v1/chat/completions')).toHaveLength(2)
    const store = openDigestStore(db)
    const rows = store.listDigests()
    expect(rows.map((r) => `${r.member_key}/${r.month}`)).toEqual(['member_a/2026/01', 'member_b/2025/12'])
    expect(rows.every((r) => r.prompt === 'md-v5' && r.src === 'e4b')).toBe(true)
    expect(rows.find((r) => r.member_key === 'member_a').title).toBe('Summary 101')
    store.close()

    // second run: same mock, now zero fetches
    calls.length = 0
    const second = await run(argv)
    expect(second.code).toBe(0)
    expect(second.logs.join('\n')).toMatch(/0 pending bucket\(s\)/)
    expect(second.logs.join('\n')).toMatch(/nothing to do/)
    expect(calls).toHaveLength(0)
    const store2 = openDigestStore(db)
    expect(store2.getDigest('member_a', '2026/01').title).toBe(rows.find((r) => r.member_key === 'member_a').title)
    store2.close()
  })

  it('dry-run lists selected buckets without touching the sidecar or DB', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    let fetched = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        fetched++
        throw new Error('should not fetch')
      }),
    )
    const r = await run(['--db', db, '--config', cfg, '--site', 'nogizaka46', '--from', '2026-01', '--dry-run'])
    expect(r.code).toBe(0)
    expect(r.logs.join('\n')).toMatch(/1 pending bucket\(s\)/)
    expect(r.logs.join('\n')).toMatch(/member_a 2026\/01 — 1 posts/)
    expect(fetched).toBe(0)
    const check = openDigestStore(db)
    expect(check.digestRows()).toEqual([])
    check.close()
  })

  it('respects --limit and picks the open month first', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const calls = installFetch(validCompletion)
    const r = await run(['--db', db, '--url', 'http://sidecar/v1/chat/completions', '--config', cfg, '--limit', '1'])
    expect(r.code).toBe(0)
    expect(r.logs.join('\n')).toMatch(/capping at 1\/2/)
    expect(calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(1)
    const store = openDigestStore(db)
    expect(store.listDigests().map((d) => `${d.member_key}/${d.month}`)).toEqual(['member_a/2026/01'])
    store.close()
  })

  it('model switch drill: stronger src refills once, then no-op and no downgrade', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir, { two: false })
    const cfg = writeConfig(dir)
    const base = ['--db', db, '--url', 'http://sidecar/v1/chat/completions', '--config', cfg, '--concurrency', '1']
    const calls = installFetch(validCompletion)
    const e2b = await run([...base, '--src', 'e2b'])
    expect(e2b.code).toBe(0)
    expect(e2b.logs.join('\n')).toMatch(/1 written, 0 failed/)
    let store = openDigestStore(db)
    expect(store.digestRows()[0].src).toBe('e2b')
    store.close()

    calls.length = 0
    const noop = await run([...base, '--src', 'e2b'])
    expect(noop.code).toBe(0)
    expect(noop.logs.join('\n')).toMatch(/0 pending bucket\(s\)/)
    expect(calls).toHaveLength(0)

    // Switching to e4b refills the weaker row once ...
    const up = await run([...base, '--src', 'e4b'])
    expect(up.code).toBe(0)
    expect(up.logs.join('\n')).toMatch(/1 pending bucket\(s\)/)
    expect(calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(1)
    store = openDigestStore(db)
    expect(store.digestRows()[0].src).toBe('e4b')
    store.close()

    // ... then settles; a weaker tier never downgrades it.
    calls.length = 0
    const settled = await run([...base, '--src', 'e4b'])
    expect(settled.logs.join('\n')).toMatch(/0 pending bucket\(s\)/)
    const lower = await run([...base, '--src', 'e2b'])
    expect(lower.logs.join('\n')).toMatch(/0 pending bucket\(s\)/)
    expect(calls).toHaveLength(0)
  })

  it('returns 1 and leaves the bucket pending when the generator fails', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir, { two: false })
    const cfg = writeConfig(dir)
    let chatCalls = 0
    installFetch((body) => {
      chatCalls++
      if (body) return 'not json at all'
      return validCompletion(body)
    })
    const r = await run(['--db', db, '--url', 'http://sidecar/v1/chat/completions', '--config', cfg, '--concurrency', '1'])
    expect(r.code).toBe(1)
    expect(chatCalls).toBe(2) // one retry
    expect(r.errors.join('\n')).toMatch(/! digest: member_a 2026\/01/)
    expect(r.logs.join('\n')).toMatch(/0 written, 1 failed/)
    const check = openDigestStore(db)
    expect(check.digestRows()).toEqual([])
    check.close()
  })

  it('reports bad usage, missing DB and unsupported kinds', async () => {
    const dir = mkTmp()
    const missing = await run(['--db', path.join(dir, 'nope.sqlite'), '--url', 'http://x/v1/chat/completions'])
    expect(missing.code).toBe(2)
    expect(missing.errors[0]).toMatch(/search DB not found/)

    const noUrl = await run(['--db', path.join(dir, 'nope.sqlite')])
    expect(noUrl.code).toBe(2)

    const badOpt = await run(['--limit', 'abc'])
    expect(badOpt.code).toBe(2)
    expect(badOpt.errors[0]).toMatch(/positive integer/)

    const db = await seededDb(dir, { two: false })
    const badKind = await run(['--db', db, '--url', 'http://x/v1/chat/completions', '--kind', 'bogus'])
    expect(badKind.code).toBe(2)
    expect(badKind.errors[0]).toMatch(/unsupported --kind "bogus"/)

    const help = await run(['--help'])
    expect(help.code).toBe(0)
    expect(help.logs[0]).toMatch(/Usage: node scripts\/generate-digests\.mjs/)
  })

  it('generates a card with --kind card and is a no-op on the second run', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir, { two: false })
    const cfg = writeConfig(dir)
    const store = openDigestStore(db)
    store.upsertDigest({
      member_key: 'member_a',
      month: '2026/01',
      post_count: 1,
      title: 'January',
      summary: 'Summary',
      bullets: [{ text: 'Something', post_ids: ['101'] }],
      notable: [],
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: 'h1',
      generated_at: '2026-01-31T00:00:00Z',
    })
    store.close()
    const calls = installFetch(() =>
      JSON.stringify({ themes: [{ text: 'Music', evidence: ['101'] }] }),
    )
    const argv = [
      '--db',
      db,
      '--url',
      'http://sidecar/v1/chat/completions',
      '--config',
      cfg,
      '--kind',
      'card',
      '--concurrency',
      '1',
    ]
    const first = await run(argv)
    expect(first.code).toBe(0)
    expect(first.logs.join('\n')).toMatch(/cards: 1 pending member\(s\)/)
    expect(first.logs.join('\n')).toMatch(/cards: 1 written, 0 failed/)
    expect(calls.filter((c) => c.url.endsWith('/health'))).toHaveLength(1)
    const check = openDigestStore(db)
    const card = check.getCard('member_a')
    expect(card.card.as_of).toBe('2026-01')
    expect(card.card.sections.themes[0]).toMatchObject({
      text: 'Music',
      evidence: ['101'],
      class: 'current',
      first_seen: '2026-01',
      last_seen: '2026-01',
    })
    expect(card.prompt).toBe('card-v2')
    check.close()
    calls.length = 0
    const second = await run(argv)
    expect(second.code).toBe(0)
    expect(second.logs.join('\n')).toMatch(/cards: 0 pending member\(s\)/)
    expect(calls).toHaveLength(0)
  })

  it('syncs/prunes notable months with --kind notable without needing a sidecar', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir, { two: false })
    const cfg = writeConfig(dir)
    const store = openDigestStore(db)
    store.upsertDigest({
      member_key: 'member_a',
      month: '2026/01',
      post_count: 1,
      title: 'January',
      summary: 'Summary',
      bullets: [{ text: 'Thing', post_ids: ['101'] }],
      notable: [{ post_id: '101', kind: 'milestone', blurb: 'Big milestone' }],
      src: 'e4b',
      prompt: 'md-v1',
      input_hash: 'h-notable',
      generated_at: '2026-01-31T00:00:00Z',
    })
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2026/01',
      payload: { storylines: [], attachments: [] },
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h-keep',
      generated_at: 't',
    })
    store.upsertNotableMonth({
      site: 'nogizaka46',
      month: '2025/12',
      payload: { storylines: [], attachments: [] },
      src: 'e4b',
      prompt: 'notable-pass-v1',
      input_hash: 'h-orphan',
      generated_at: 't',
    })
    store.close()
    const r = await run(['--db', db, '--config', cfg, '--kind', 'notable'])
    expect(r.code).toBe(0)
    expect(r.logs.join('\n')).toMatch(/notables: 1 month\(s\), -1 pruned/)
    const check = openDigestStore(db)
    expect(check.notableMonthRows().map((w) => `${w.site}/${w.month}:${w.input_hash}`)).toEqual([
      'nogizaka46/2026/01:h-keep',
    ])
    check.close()
    const again = await run(['--db', db, '--config', cfg, '--kind', 'notable'])
    expect(again.code).toBe(0)
    expect(again.logs.join('\n')).toMatch(/notables: 1 month\(s\), -0 pruned/)
  })

  it('returns 1 when the sidecar is unreachable', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir, { two: false })
    const cfg = writeConfig(dir)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 503 })),
    )
    const r = await run([
      '--db',
      db,
      '--url',
      'http://sidecar/v1/chat/completions',
      '--config',
      cfg,
      '--probe-ms',
      '200',
    ])
    expect(r.code).toBe(1)
    expect(r.errors.join('\n')).toMatch(/sidecar not reachable/)
  })
})
