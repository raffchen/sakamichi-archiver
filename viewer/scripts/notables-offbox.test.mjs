// @vitest-environment node
/* Phase 2 off-box notable pipeline: export -> off-box Editor Pass generator
   (with cross-month state chaining) -> import (revalidating hash, prompt,
   citations, name guards and src tier). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDigestStore, openSearchDb } from './db.mjs'
import { runCli as exportCli } from './export-notables.mjs'
import { runCli as offboxCli } from './generate-notables-offbox.mjs'
import { runCli as hostedCli, parseHostedArgs } from './generate-notables-hosted.mjs'
import { runCli as importCli } from './import-notables.mjs'

let tmp = null
afterEach(() => {
  vi.unstubAllGlobals()
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const mkTmp = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notable-offbox-'))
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
      [
        'member_c',
        {
          site: 'sakurazaka46',
          uuid: 'u3',
          name: 'Kira Masumoto',
          src_mtime: 3,
          posts: [{ id: 301, title: 'Anniversary', at: '2026/11/20 10:00:00', body: 'b', thumb: null }],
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
  store.upsertDigest(
    digestRow('member_c', '2026/11', [
      { post_id: '301', kind: 'milestone', blurb: 'Sakurazaka46 celebrated its 6th anniversary live.' },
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
        member_c: { site: 'sakurazaka46', roman: 'Kira Masumoto', kana: 'う' },
      },
    }),
  )
  return cfg
}

const memberNames = { member_a: 'Airi Taniguchi', member_b: 'Konomi Asai', member_c: 'Kira Masumoto' }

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
  const saka = content.includes('Site: sakurazaka46')
  return JSON.stringify({
    storylines: [
      {
        kind: saka ? 'milestone' : first.id === '101' ? 'release' : 'live',
        title: saka
          ? 'Sakurazaka46 6th Anniversary Live'
          : first.id === '101'
            ? '43rd Single Formation Announced'
            : 'Nogizaka46 Selected for Kohaku',
        summary: saka
          ? 'Sakurazaka46 celebrated its 6th anniversary live.'
          : first.id === '101'
            ? 'The 43rd single formation was revealed.'
            : 'Nogizaka46 was selected for Kohaku.',
        significance: saka ? 'Group anniversary' : first.id === '101' ? 'New single formation reveal' : 'Kohaku selection',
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

describe('off-box notable pipeline', () => {
  it('exports pending jobs, generates with cross-month chaining, resumes and imports idempotently', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const pub = path.join(dir, 'public')
    fs.mkdirSync(pub)
    const buckets = path.join(dir, 'notable-jobs.jsonl')
    const out = path.join(dir, 'notable-rows.jsonl')

    const exp = exportRun(['--db', db, '--out', buckets, '--config', cfg, '--public-dir', pub])
    expect(exp.code).toBe(0)
    expect(exp.logs.join('\n')).toMatch(/wrote 4 month\(s\)/)
    const jobs = fs.readFileSync(buckets, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(jobs.map((j) => `${j.site}/${j.month}`)).toEqual([
      'nogizaka46/2026/10',
      'nogizaka46/2026/11',
      'sakurazaka46/2026/11',
      'nogizaka46/2026/12',
    ])
    expect(jobs.every((j) => j.prompt === 'notable-pass-v6' && j.input_hash && Array.isArray(j.candidates))).toBe(true)
    expect(exportRun(['--db', db, '--config', cfg, '--public-dir', pub, '--dry-run']).logs.join('\n')).toMatch(
      /4 pending month\(s\)/,
    )

    const calls = installFetch()
    const genArgs = [
      '--input', buckets,
      '--output', out,
      '--url', 'http://box/v1/chat/completions',
      '--src', 'gemma4',
      '--config', cfg,
      '--public-dir', pub,
      '--concurrency', '1',
    ]
    const gen = await offboxRun(genArgs)
    expect(gen.code).toBe(0)
    expect(gen.errors).toEqual([])
    expect(gen.logs.join('\n')).toMatch(/4 written, 0 failed/)
    const chats = calls.filter((c) => c.url === 'http://box/v1/chat/completions')
    expect(chats).toHaveLength(4)
    const prompts = chats.map((c) => c.body.messages[1].content)
    expect(prompts.some((p) => p.includes('### storyline_id=nogizaka46:101'))).toBe(true)
    expect(prompts.some((p) => p.includes('### storyline_id=nogizaka46:102'))).toBe(true)

    const rows = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows).toHaveLength(4)
    expect(rows.every((r) => r.src === 'gemma4' && r.prompt === 'notable-pass-v6')).toBe(true)
    const dec = rows.find((r) => r.site === 'nogizaka46' && r.month === '2026/12')
    expect(dec.payload.storylines).toEqual([])
    expect(dec.payload.attachments).toEqual([
      {
        storyline_id: 'nogizaka46:102',
        post_id: '103',
        member_key: 'member_a',
        angle: 'Reflected on Kohaku',
      },
    ])
    const nov = rows.find((r) => r.site === 'nogizaka46' && r.month === '2026/11')
    expect(nov.payload.storylines[0]).toMatchObject({ id: 'nogizaka46:102', anchor_at: '2026/11/13 10:00:00' })

    calls.length = 0
    const second = await offboxRun(genArgs)
    expect(second.code).toBe(0)
    expect(second.logs.join('\n')).toMatch(/nothing to do/)
    expect(calls).toHaveLength(0)

    const imp = importRun([out, '--db', db, '--config', cfg, '--public-dir', pub])
    expect(imp.code).toBe(0)
    expect(imp.stat).toMatchObject({ rows: 4, added: 4, updated: 0, unchanged: 0, stale: 0, invalid: 0, weak: 0 })
    const store = openDigestStore(db)
    const storedDec = store.notableMonthRows({ site: 'nogizaka46', month: '2026/12' })[0]
    expect(storedDec.payload.attachments[0].storyline_id).toBe('nogizaka46:102')
    const storedNov = store.notableMonthRows({ site: 'nogizaka46', month: '2026/11' })[0]
    expect(storedNov.payload.storylines[0].id).toBe('nogizaka46:102')
    store.close()

    const again = importRun([out, '--db', db, '--config', cfg, '--public-dir', pub])
    expect(again.code).toBe(0)
    expect(again.stat).toMatchObject({ unchanged: 4, added: 0, updated: 0 })

    // Weaker src cannot replace stronger stored rows.
    const weakFile = path.join(dir, 'weak.jsonl')
    fs.writeFileSync(weakFile, rows.map((r) => JSON.stringify({ ...r, src: 'e4b' })).join('\n') + '\n')
    const weak = importRun([weakFile, '--db', db, '--config', cfg, '--public-dir', pub])
    expect(weak.stat).toMatchObject({ weak: 4, added: 0, updated: 0 })
    const check = openDigestStore(db)
    expect(check.notableMonthRows().every((r) => r.src === 'gemma4')).toBe(true)
    check.close()
  })

  it('rejects stale hashes, invalid citations and malformed rows on import', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const pub = path.join(dir, 'public')
    fs.mkdirSync(pub)
    const buckets = path.join(dir, 'jobs.jsonl')
    const out = path.join(dir, 'rows.jsonl')
    exportRun(['--db', db, '--out', buckets, '--config', cfg, '--public-dir', pub])
    installFetch()
    const gen = await offboxRun([
      '--input', buckets,
      '--output', out,
      '--url', 'http://box/v1/chat/completions',
      '--src', 'gemma4',
      '--config', cfg,
      '--public-dir', pub,
      '--concurrency', '1',
    ])
    expect(gen.code).toBe(0)
    const rows = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))

    // Change a source candidate blurb -> that month's stored export is stale.
    const store = openDigestStore(db)
    store.upsertDigest(
      digestRow('member_a', '2026/12', [
        { post_id: '103', kind: 'announcement', blurb: 'Airi Taniguchi reflected on the Kohaku selection in more detail.' },
      ]),
    )
    store.close()
    const firstImp = importRun([out, '--db', db, '--config', cfg, '--public-dir', pub])
    expect(firstImp.stat.stale).toBe(1)
    expect(firstImp.stat.added).toBe(3) // other months still import
    const check = openDigestStore(db)
    expect(check.notableMonthRows({ site: 'nogizaka46', month: '2026/12' })).toEqual([])
    check.close()

    // Corrupt one citation on an otherwise hash-valid row -> rejected as invalid.
    const target = rows.find((r) => r.site === 'nogizaka46' && r.month === '2026/10')
    const bad = {
      ...target,
      payload: {
        storylines: [{ ...target.payload.storylines[0], post_ids: ['999'], key_posts: [{ post_id: '999', member_name: 'Airi Taniguchi', angle: '' }] }],
        attachments: [],
      },
    }
    const badFile = path.join(dir, 'bad.jsonl')
    fs.writeFileSync(badFile, JSON.stringify(bad) + '\n{broken\n')
    const badImp = importRun([badFile, '--db', db, '--config', cfg, '--public-dir', pub])
    expect(badImp.stat.invalid).toBe(1)
    expect(badImp.stat.malformed).toBe(1)

    // Dry-run validates without writing and missing DB/file handled.
    const dry = importRun([out, '--db', db, '--config', cfg, '--public-dir', pub, '--dry-run'])
    expect(dry.code).toBe(0)
    const missing = importRun([path.join(dir, 'nope.jsonl'), '--db', db])
    expect(missing.code).toBe(2)
  })

  it('off-box returns 1 when the model server is down or output is malformed', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const pub = path.join(dir, 'public')
    fs.mkdirSync(pub)
    const buckets = path.join(dir, 'jobs.jsonl')
    exportRun(['--db', db, '--out', buckets, '--config', cfg, '--public-dir', pub])
    const out = path.join(dir, 'out.jsonl')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })))
    const down = await offboxRun([
      '--input', buckets,
      '--output', out,
      '--url', 'http://box/v1/chat/completions',
      '--config', cfg,
      '--public-dir', pub,
      '--probe-ms', '200',
    ])
    expect(down.code).toBe(1)
    expect(down.errors.join('\n')).toMatch(/not reachable/)
    expect(fs.existsSync(out)).toBe(false)

    let n = 0
    const calls = installFetch((body) => {
      n++
      return n === 1 ? 'not json at all' : makeCompletion(body)
    })
    const retried = await offboxRun([
      '--input', buckets,
      '--output', out,
      '--url', 'http://box/v1/chat/completions',
      '--config', cfg,
      '--public-dir', pub,
      '--site', 'nogizaka46',
      '--month', '2026/10',
      '--concurrency', '1',
      '--limit', '1',
    ])
    expect(retried.code).toBe(0)
    expect(calls.filter((c) => c.url.endsWith('/chat/completions'))).toHaveLength(2)
    expect(fs.readFileSync(out, 'utf8').trim().split('\n')).toHaveLength(1)
  })
})

describe('hosted notable wrapper', () => {
  it('separates hosted flags, injects src and calls the hosted API without /health', async () => {
    const dir = mkTmp()
    const db = await seededDb(dir)
    const cfg = writeConfig(dir)
    const pub = path.join(dir, 'public')
    fs.mkdirSync(pub)
    const buckets = path.join(dir, 'notable-jobs.jsonl')
    const out = path.join(dir, 'hosted-rows.jsonl')
    expect(exportRun(['--db', db, '--out', buckets, '--config', cfg, '--public-dir', pub]).code).toBe(0)
    const parsed = parseHostedArgs(
      ['--input', buckets, '--output', out, '--endpoint', 'https://api.example/v1/chat/completions', '--model', 'glm-5.3-flash', '--api-key', 'k', '--header', 'x-opencode-session: t', '--limit', '1'],
      {},
    )
    expect(parsed.hosted.model).toBe('glm-5.3-flash')
    expect(parsed.hosted.src).toBe('glm-5.3-flash')
    expect(parsed.rest).toEqual(['--input', buckets, '--output', out, '--limit', '1'])

    const calls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        const body = JSON.parse(init.body)
        calls.push({ url: String(url), init, body })
        return new Response(JSON.stringify({ choices: [{ message: { content: makeCompletion(body) } }] }), { status: 200 })
      }),
    )
    const logs = []
    const errors = []
    const code = await hostedCli(
      [
        '--input', buckets,
        '--output', out,
        '--endpoint', 'https://api.example/v1/chat/completions',
        '--model', 'glm-5.3-flash',
        '--api-key', 'secret',
        '--header', 'x-opencode-session: hosted-test',
        '--extra-body', '{"reasoning_effort":"low"}',
        '--concurrency', '1',
        '--limit', '1',
        '--config', cfg,
        '--public-dir', pub,
      ],
      { env: {}, log: (...a) => logs.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')) },
    )
    expect(code).toBe(0)
    expect(errors).toEqual([])
    expect(calls).toHaveLength(1) // no /health probe
    expect(calls[0].url).toBe('https://api.example/v1/chat/completions')
    expect(calls[0].body.model).toBe('glm-5.3-flash')
    expect(calls[0].body.temperature).toBe(0)
    expect(calls[0].body.max_tokens).toBe(12000)
    expect(calls[0].body.reasoning_effort).toBe('low')
    expect(calls[0].body.response_format).toMatchObject({ type: 'json_schema' })
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer secret', 'x-opencode-session': 'hosted-test' })
    const rows = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ src: 'glm-5.3-flash', prompt: 'notable-pass-v6' })

    const badErrors = []
    const bad = await hostedCli(['--input', buckets, '--output', out, '--model', 'glm-5.3-flash', '--src', 'e4b', '--dry-run'], {
      env: {},
      log: () => {},
      error: (...a) => badErrors.push(a.join(' ')),
    })
    expect(bad).toBe(2)
    expect(badErrors.join('\n')).toMatch(/server filler label/)
  })
})
