// @vitest-environment node
/* Hosted-model translation backfill client: OpenAI-compatible request shape,
   prompt/guard reuse through buildLlmFiller, resumable output, target filters
   and file-tier src validation. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHostedCaller, parseArgs, runCli } from './translate-hosted.mjs'

let tmp = null
afterEach(() => {
  vi.unstubAllGlobals()
  if (tmp) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    tmp = null
  }
})

const mkTmp = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'translate-hosted-'))
  return tmp
}
const writeJsonl = (file, rows) => fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
const readJsonl = (file) =>
  fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))

const baseOpts = (dir, overrides = {}) => ({
  config: path.join(dir, 'archive.config.json'),
  publicDir: path.join(dir, 'public'),
  ...overrides,
})

function setup(dir) {
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'archive.config.json'), JSON.stringify({ members: {} }))
}

const mockCompletion = (content = (body) => (/Title:/.test(body.messages.at(-1).content) ? 'A title\n\nHello.' : 'Hello')) => {
  const calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ url: String(url), init, body })
      const value = typeof content === 'function' ? content(body) : content
      if (value instanceof Error) throw value
      return new Response(JSON.stringify({ choices: [{ message: { content: value } }] }), { status: 200 })
    }),
  )
  return calls
}

describe('translate-hosted', () => {
  it('parses hosted options, headers and positional paths', () => {
    const opts = parseArgs(
      [
        'in.jsonl', 'out.jsonl',
        '--endpoint', 'https://api.example/v1/chat/completions',
        '--model', 'glm-5.3-flash',
        '--header', 'x-opencode-session: abc',
        '--header', 'X-Test:  1',
        '--no-temperature',
        '--extra-body', '{"reasoning_effort":"low"}',
        '--context', '0',
      ],
      {},
    )
    expect(opts.input).toBe('in.jsonl')
    expect(opts.output).toBe('out.jsonl')
    expect(opts.endpoint).toBe('https://api.example/v1/chat/completions')
    expect(opts.model).toBe('glm-5.3-flash')
    expect(opts.src).toBe('glm-5.3-flash')
    expect(opts.headers).toEqual({ 'x-opencode-session': 'abc', 'X-Test': '1' })
    expect(opts.omitTemperature).toBe(true)
    expect(opts.extraBody).toEqual({ reasoning_effort: 'low' })
    expect(opts.context).toBe(0)
  })

  it('calls the hosted endpoint with model/auth/headers and writes pipeline-shaped rows', async () => {
    const dir = mkTmp()
    setup(dir)
    const input = path.join(dir, 'input.jsonl')
    const output = path.join(dir, 'out.jsonl')
    writeJsonl(input, [
      { k: '谷口_愛季/1', kind: 'post', title: '題', text: 'こんにちは。' },
      { k: '谷口_愛季/10', kind: 'message', at: '2026-01-01T10:00:00', type: 'picture', text: '' },
      { k: '谷口_愛季/11', kind: 'message', at: '2026-01-01T10:01:00', type: 'text', text: 'こんにちは' },
      { k: '谷口_愛季/12', kind: 'message', at: '2026-01-01T10:02:00', type: 'text', text: 'こんにちは', target: false },
      { k: '谷口_愛季/13', kind: 'message', at: '2026-01-01T10:03:00', type: 'text', text: '✨✨' },
    ])
    const calls = mockCompletion((body) => (/Title:/.test(body.messages.at(-1).content) ? 'A title\n\nHello.' : 'Hello'))
    const args = [
      input, output,
      '--endpoint', 'https://api.example/v1/chat/completions',
      '--model', 'glm-5.3-flash',
      '--api-key', 'secret',
      '--header', 'x-opencode-session: translate-test',
      '--header', 'X-Org: org1',
      '--extra-body', '{"reasoning_effort":"low"}',
      '--concurrency', '1',
      ...Object.entries(baseOpts(dir)).flatMap(([k, v]) => [`--${k === 'publicDir' ? 'public-dir' : k}`, v]),
    ]
    const logs = []
    const errors = []
    const code = await runCli(args, { env: {}, log: (...a) => logs.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')) })
    expect(code).toBe(0)
    expect(errors).toEqual([])
    // context media row, target:false, and emoji-only row are not targets
    expect(calls).toHaveLength(2)
    const [postCall, msgCall] = calls
    expect(postCall.url).toBe('https://api.example/v1/chat/completions')
    expect(postCall.init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer secret',
      'x-opencode-session': 'translate-test',
      'X-Org': 'org1',
    })
    expect(postCall.body).toMatchObject({
      model: 'glm-5.3-flash',
      temperature: 0,
      stream: false,
      reasoning_effort: 'low',
    })
    expect(postCall.body.chat_template_kwargs).toBeUndefined()
    expect(postCall.body.top_k).toBeUndefined()
    expect(postCall.body.cache_prompt).toBeUndefined()
    expect(msgCall.body.messages.at(-1).content).toContain('[earlier] [picture]')
    expect(msgCall.body.messages.at(-1).content).toContain('---\nこんにちは')

    const rows = readJsonl(output)
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.k === '谷口_愛季/1')).toEqual({ k: '谷口_愛季/1', en: 'A title\n\nHello.', src: 'glm-5.3-flash' })
    expect(rows.find((r) => r.k === '谷口_愛季/11')).toEqual({ k: '谷口_愛季/11', en: 'Hello', src: 'glm-5.3-flash' })

    // second run skips every key already in the output file
    const before = calls.length
    const secondLogs = []
    expect(await runCli(args, { env: {}, log: (...a) => secondLogs.push(a.join(' ')), error: () => {} })).toBe(0)
    expect(calls).toHaveLength(before)
    expect(secondLogs.join('\n')).toMatch(/nothing to do/)
  })

  it('dry-run counts pending rows and rejects server filler labels', async () => {
    const dir = mkTmp()
    setup(dir)
    const input = path.join(dir, 'input.jsonl')
    writeJsonl(input, [
      { k: '谷口_愛季/1', kind: 'post', title: '題', text: 'こんにちは。' },
      { k: '谷口_愛季/11', kind: 'message', at: '2026-01-01T10:01:00', type: 'text', text: 'こんにちは' },
      { k: '谷口_愛季/12', kind: 'message', at: '2026-01-01T10:02:00', type: 'text', text: 'ん' },
    ])
    const logs = []
    expect(
      await runCli(
        [
          input,
          path.join(dir, 'out.jsonl'),
          '--model', 'glm-5.3-flash',
          '--dry-run',
          '--concurrency', '1',
          ...Object.entries(baseOpts(dir)).flatMap(([k, v]) => [`--${k === 'publicDir' ? 'public-dir' : k}`, v]),
        ],
        { env: {}, log: (...a) => logs.push(a.join(' ')), error: () => {} },
      ),
    ).toBe(0)
    expect(logs.join('\n')).toMatch(/2 pending row\(s\) \(1 post, 1 message\)/)

    const errors = []
    const code = await runCli(
      [
        input,
        path.join(dir, 'out.jsonl'),
        '--model', 'glm-5.3-flash',
        '--src', 'e4b',
        '--dry-run',
      ],
      { env: {}, log: () => {}, error: (...a) => errors.push(a.join(' ')) },
    )
    expect(code).toBe(2)
    expect(errors.join('\n')).toMatch(/server filler label/)
  })

  it('does not write failed rows and exits 1 when the API errors', async () => {
    const dir = mkTmp()
    setup(dir)
    const input = path.join(dir, 'input.jsonl')
    const output = path.join(dir, 'out.jsonl')
    writeJsonl(input, [{ k: '谷口_愛季/1', kind: 'post', title: '題', text: 'こんにちは。' }])
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('upstream exploded', { status: 503 })),
    )
    const logs = []
    const code = await runCli(
      [
        input, output,
        '--endpoint', 'https://api.example/v1/chat/completions',
        '--model', 'glm-5.3-flash',
        '--api-key', 'secret',
        '--retries', '1',
        '--concurrency', '1',
        ...Object.entries(baseOpts(dir)).flatMap(([k, v]) => [`--${k === 'publicDir' ? 'public-dir' : k}`, v]),
      ],
      { env: {}, log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    )
    expect(code).toBe(1)
    expect(fs.existsSync(output) ? fs.readFileSync(output, 'utf8').trim() : '').toBe('')
    expect(logs.join('\n')).toMatch(/http 503/)
  })

  it('createHostedCaller handles array content, custom headers, no temperature and errors', async () => {
    let seen
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        seen = { url: String(url), init, body: JSON.parse(init.body) }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'there' }] } }] }),
          { status: 200 },
        )
      }),
    )
    const call = createHostedCaller({
      endpoint: 'https://api.example/v1/chat/completions',
      model: 'm',
      headers: { Authorization: 'Custom x' },
      omitTemperature: true,
      extraBody: { reasoning_effort: 'low' },
    })
    expect(await call([{ role: 'user', content: 'hi' }], { maxTokens: 12 })).toBe('Hello there')
    expect(seen.body).toEqual({ model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: 12, stream: false, reasoning_effort: 'low' })
    expect(seen.init.headers.Authorization).toBe('Custom x')

    vi.stubGlobal('fetch', vi.fn(async (url, init) => new Response('bad key', { status: 401 })))
    await expect(call([{ role: 'user', content: 'hi' }], { maxTokens: 12 })).rejects.toThrow(/http 401: bad key/)
  })
})
