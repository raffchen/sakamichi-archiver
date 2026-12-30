// @vitest-environment node
/* generate-notables.mjs — Editor Pass CLI over a real temp search DB with
   fetch mocked: ascending month chaining, attachments, idempotent second run,
   dry-run, limit and failure/retry behavior. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import { parseArgs, runCli } from './generate-notables.mjs'

let tmp = null
afterEach(() => {
  vi.unstubAllGlobals()
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const mkTmp = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notable-cli-'))
  return tmp
}

const digestRow = (member_key, month, notable) => ({
  member_key,
  month,
  post_count: 1,
  title: 'T',
  summary: 'S',
  bullets: [],
  notable,
  src: 'gemma4',
  prompt: 'md-v1',
  input_hash: `h-${member_key}-${month}`,
  generated_at: '2026-12-01T00:00:00Z',
})

async function seededDb(dir) {
  const p = path.join(dir, 'index.sqlite')
  const db = await openSearchDb(p, () => {})
  await db.syncBlogPosts(
    new Map([
      [
        'member_a',
        {
          site: 'nogizaka46',
          uuid: 'u1',
          name: 'Airi Taniguchi',
          src_mtime: 1,
          posts: [
            { id: 101, title: 'Formation', at: '2026/10/19 10:00:00', body: 'b', thumb: null },
            { id: 102, title: 'Kohaku', at: '2026/11/13 10:00:00', body: 'b', thumb: null },
            { id: 103, title: 'Reflection', at: '2026/12/01 10:00:00', body: 'b', thumb: null },
          ],
        },
      ],
      [
        'member_b',
        {
          site: 'nogizaka46',
          uuid: 'u2',
          name: 'Konomi Asai',
          src_mtime: 2,
          posts: [{ id: 201, title: 'Also Kohaku', at: '2026/11/14 10:00:00', body: 'b', thumb: null }],
        },
      ],
    ]),
  )
  db.close()
  const store = openDigestStore(p)
  store.upsertDigest(
    digestRow('member_a', '2026/10', [
      {
        post_id: '101',
        kind: 'announcement',
        blurb: 'Nogizaka46 announced the 43rd single formation with Airi Taniguchi as center.',
      },
    ]),
  )
  store.upsertDigest(
    digestRow('member_a', '2026/11', [
      { post_id: '102', kind: 'milestone', blurb: 'Nogizaka46 was selected for the 77th Kohaku Uta Gassen.' },
    ]),
  )
  store.upsertDigest(
    digestRow('member_b', '2026/11', [
      { post_id: '201', kind: 'announcement', blurb: 'Nogizaka46 will perform at the 77th Kohaku Uta Gassen.' },
    ]),
  )
  store.upsertDigest(
    digestRow('member_a', '2026/12', [
      { post_id: '103', kind: 'announcement', blurb: 'Airi Taniguchi reflected on the Kohaku Uta Gassen selection.' },
    ]),
  )
  store.close()
  return p
}

function writeConfig(dir) {
  const cfg = path.join(dir, 'archive.config.json')
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      members: {
        member_a: { site: 'nogizaka46', roman: 'Airi Taniguchi', kana: 'あ' },
        member_b: { site: 'nogizaka46', roman: 'Konomi Asai', kana: 'い' },
      },
    }),
  )
  return cfg
}

const memberNames = { member_a: 'Airi Taniguchi', member_b: 'Konomi Asai' }

function makeCompletion(body) {
  const content = body.messages[1].content
  const cands = [...content.matchAll(/### post_id=(\d+) \| [^|]+ \| ([^|]+) \| ([^|\n]+)/g)].map((m) => ({
    id: m[1],
    name: m[2].trim(),
    key: m[3].trim(),
  }))
  const open = [...content.matchAll(/### storyline_id=([^ |]+)/g)].map((m) => m[1])
  if (cands.some((c) => c.id === '103') && open.includes('nogizaka46:102')) {
    return JSON.stringify({
      storylines: [],
      attachments: [
        {
          storyline_id: 'nogizaka46:102',
          post_id: '103',
          member_key: 'member_a',
          angle: 'Reflected on Kohaku',
        },
      ],
    })
  }
  const first = cands[0]
  const kind = first.id === '101' ? 'release' : 'live'
  return JSON.stringify({
    storylines: [
      {
        kind,
        title: first.id === '101' ? '43rd Single Formation Announced' : 'Nogizaka46 Selected for Kohaku',
        summary: first.id === '101' ? 'The 43rd single formation was revealed.' : 'Nogizaka46 was selected for Kohaku.',
        significance: first.id === '101' ? 'New single formation reveal' : 'Kohaku selection',
        anchor_post_id: first.id,
        post_ids: cands.map((c) => c.id),
        post_angles: Object.fromEntries(cands.slice(1).map((c) => [c.id, 'Shared the news'])),
        key_posts: [{ post_id: first.id, member_name: memberNames[first.key] ?? first.name, angle: 'Named' }],
      },
    ],
    attachments: [],
  })
}

function installFetch(completion = makeCompletion) {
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
  it('parses month/site/limit/tier flags and rejects bad values', () => {
    const o = parseArgs(
      ['--db', '/x/db', '--url', 'http://u/v1/chat/completions', '--site', 'nogizaka46', '--month', '2026-11', '--from', '2025-01', '--to=2026/12', '--limit', '5', '--force', '--dry-run', '--src', 'gemma4'],
      {},
    )
    expect(o).toMatchObject({
      db: '/x/db',
      url: 'http://u/v1/chat/completions',
      site: 'nogizaka46',
      month: '2026/11',
      from: '2025/01',
      to: '2026/12',
      limit: 5,
      force: true,
      dryRun: true,
      src: 'gemma4',
    })
    expect(() => parseArgs(['--month', '2026/13'], {})).toThrow(/--month/)
    expect(() => parseArgs(['--from', '2025-13'], {})).toThrow(/--from/)
    expect(() => parseArgs(['--limit', '0'], {})).toThrow(/positive integer/)
    expect(() => parseArgs(['--bogus'], {})).toThrow(/unknown option/)
    expect(() => parseArgs(['--from', '2026/02', '--to', '2026/01'], {})).toThrow(/after --to/)
  })
})

describe('runCli', () => {
  it('generates months ascending with cross-month open storylines, then is a no-op', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const argv = ['--db', db, '--url', 'http://sidecar/v1/chat/completions', '--config', cfg, '--src', 'e4b']
    const calls = installFetch()
    const first = await run(argv)
    expect(first.code).toBe(0)
    expect(first.errors).toEqual([])
    expect(first.logs.join('\n')).toMatch(/notables: 3 pending month\(s\)/)
    expect(first.logs.join('\n')).toMatch(/notables: 3 written, 0 failed/)
    expect(calls.filter((c) => c.url.endsWith('/health'))).toHaveLength(1)
    const chats = calls.filter((c) => c.url === 'http://sidecar/v1/chat/completions')
    expect(chats).toHaveLength(3)
    expect(chats[0].body.messages[1].content).toContain('### post_id=101')
    expect(chats[1].body.messages[1].content).toContain('### storyline_id=nogizaka46:101')
    expect(chats[2].body.messages[1].content).toContain('### storyline_id=nogizaka46:102')

    const store = openDigestStore(db)
    const rows = store.notableMonthRows()
    expect(rows.map((r) => `${r.site}/${r.month}`)).toEqual([
      'nogizaka46/2026/12',
      'nogizaka46/2026/11',
      'nogizaka46/2026/10',
    ])
    const dec = store.notableMonthRows({ site: 'nogizaka46', month: '2026/12' })[0]
    expect(dec.payload.storylines).toEqual([])
    expect(dec.payload.attachments).toEqual([
      {
        storyline_id: 'nogizaka46:102',
        post_id: '103',
        member_key: 'member_a',
        angle: 'Reflected on Kohaku',
      },
    ])
    expect(dec.prompt).toBe('notable-pass-v6')
    expect(dec.src).toBe('e4b')
    const nov = store.notableMonthRows({ site: 'nogizaka46', month: '2026/11' })[0]
    expect(nov.payload.storylines[0]).toMatchObject({
      id: 'nogizaka46:102',
      kind: 'live',
      anchor_at: '2026/11/13 10:00:00',
      post_ids: ['102', '201'],
    })
    store.close()

    calls.length = 0
    const second = await run(argv)
    expect(second.code).toBe(0)
    expect(second.logs.join('\n')).toMatch(/notables: 0 pending month\(s\)/)
    expect(second.logs.join('\n')).toMatch(/notables: nothing to do/)
    expect(calls).toHaveLength(0)
  })

  it('dry-run lists pending months without sidecar calls or DB writes; limit caps selection', async () => {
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
    const dry = await run(['--db', db, '--config', cfg, '--dry-run'])
    expect(dry.code).toBe(0)
    expect(dry.logs.join('\n')).toMatch(/notables: 3 pending month\(s\)/)
    expect(dry.logs.join('\n')).toMatch(/nogizaka46 2026\/10 — 1 candidates, 0 open/)
    expect(dry.logs.join('\n')).toMatch(/nogizaka46 2026\/11 — 2 candidates, 0 open/)
    expect(fetched).toBe(0)
    const empty = openDigestStore(db)
    expect(empty.notableMonthRows()).toEqual([])
    empty.close()

    const limited = await run(['--db', db, '--config', cfg, '--dry-run', '--limit', '1'])
    expect(limited.logs.join('\n')).toMatch(/notables: 1 pending month\(s\)/)
    expect(limited.logs.join('\n')).toMatch(/nogizaka46 2026\/10/)
  })

  it('respects filters and leaves a failed month pending after retry', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    let chatCalls = 0
    installFetch((body) => {
      chatCalls++
      return body ? 'not json at all' : makeCompletion(body)
    })
    const r = await run([
      '--db', db,
      '--url', 'http://sidecar/v1/chat/completions',
      '--config', cfg,
      '--month', '2026/10',
      '--src', 'e4b',
    ])
    expect(r.code).toBe(1)
    expect(chatCalls).toBe(2) // retry budget
    expect(r.errors.join('\n')).toMatch(/! notable: nogizaka46 2026\/10/)
    expect(r.logs.join('\n')).toMatch(/notables: 0 written, 1 failed/)
    const check = openDigestStore(db)
    expect(check.notableMonthRows()).toEqual([])
    check.close()
  })

  it('tier rules: stronger src refills once, weaker src never downgrades; sidecar-down returns 1', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const base = ['--db', db, '--url', 'http://sidecar/v1/chat/completions', '--config', cfg, '--month', '2026/10']
    const calls = installFetch()
    const e2b = await run([...base, '--src', 'e2b'])
    expect(e2b.code).toBe(0)
    expect(e2b.logs.join('\n')).toMatch(/notables: 1 written, 0 failed/)
    let store = openDigestStore(db)
    expect(store.notableMonthRows()[0].src).toBe('e2b')
    store.close()

    calls.length = 0
    const up = await run([...base, '--src', 'e4b'])
    expect(up.code).toBe(0)
    expect(up.logs.join('\n')).toMatch(/notables: 1 written, 0 failed/)
    expect(calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(1)
    calls.length = 0
    const lower = await run([...base, '--src', 'e2b'])
    expect(lower.logs.join('\n')).toMatch(/notables: 0 pending month\(s\)/)
    expect(calls).toHaveLength(0)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })))
    const down = await run([
      '--db', db,
      '--url', 'http://sidecar/v1/chat/completions',
      '--config', cfg,
      '--month', '2026/11',
      '--probe-ms', '200',
    ])
    expect(down.code).toBe(1)
    expect(down.errors.join('\n')).toMatch(/sidecar not reachable/)
  })

  it('returns 2 for bad usage and missing DB/url', async () => {
    const dir = mkTmp()
    const missing = await run(['--db', path.join(dir, 'nope.sqlite'), '--url', 'http://x/v1/chat/completions'])
    expect(missing.code).toBe(2)
    expect(missing.errors[0]).toMatch(/search DB not found/)
    const noUrl = await run(['--db', path.join(dir, 'nope.sqlite')])
    expect(noUrl.code).toBe(2)
    const help = await run(['--help'])
    expect(help.code).toBe(0)
    expect(help.logs[0]).toMatch(/Usage: node scripts\/generate-notables\.mjs/)
  })
})
