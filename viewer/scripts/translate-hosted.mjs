#!/usr/bin/env node
/* Hosted-model translation backfill client (docs/runbook.md §6, docs/search-db.md §7.1).

   Consumes the JSONL exported by export-posts.mjs / export-messages.mjs, calls
   a hosted OpenAI-compatible chat-completions API (bearer key + optional extra
   headers, `model` in the body — unlike the local llama.cpp filler), and
   appends `{k, en, src}` rows ready for translations/en.jsonl or
   translations/messages.jsonl. The viewer boot build mirrors and embeds them
   on the next restart.

   It reuses the production prompts and guards from translate-llm.mjs via
   buildLlmFiller's injected call adapter, so hosted rows get the same
   name/song/show glossary, placeholder repair, leak/echo checks and retry
   behaviour as the server filler. Resumable: keys already in the output file
   are skipped unless --force; failures are not written and retry next run.

   Example (GLM via OpenCode Go):
     node viewer/scripts/translate-hosted.mjs /tmp/posts-export.jsonl /tmp/posts-hosted.jsonl \
       --endpoint https://opencode.ai/inference/go/openai/v1/chat/completions \
       --model glm-5.3-flash \
       --api-key "$HOSTED_API_KEY" \
       --header "x-opencode-session: translate-backfill" \
       --src glm-5.3-flash --concurrency 4
*/
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildTranslationRoster } from './names.mjs'
import { mapPool } from './pool.mjs'
import { loadSongRoster } from './songs.mjs'
import { isTranslationFillerSrc } from './translation-src.mjs'
import { buildLlmFiller, hasTranslatableJapanese } from './translate-llm.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/translate-hosted.mjs <input.jsonl> <output.jsonl> [options]
  --endpoint <url>        OpenAI-compatible chat-completions URL (default: $HOSTED_TRANSLATE_URL)
  --model <id>            model id sent in the request body (default: $HOSTED_TRANSLATE_MODEL)
  --api-key <key>         bearer token (default: $HOSTED_TRANSLATE_API_KEY or $OPENAI_API_KEY)
  --header <Name: Value>  extra request header, repeatable (e.g. x-opencode-session)
  --src <label>           row src label (default: $HOSTED_TRANSLATE_SRC or --model)
  --context <n>           message neighbour window ±N (default: $TRANSLATE_CONTEXT or 2)
  --context-chars <n>     cap message context chars (default: $TRANSLATE_CONTEXT_CHARS or 2500)
  --max-chars <n>         split long posts at sentence boundaries (default: $TRANSLATE_MAX_CHARS or 5000)
  --max-tokens <n>        completion max tokens (default: $HOSTED_TRANSLATE_MAX_TOKENS or 4096)
  --timeout-ms <n>        per-request timeout (default: $HOSTED_TRANSLATE_TIMEOUT_MS or 180000)
  --concurrency <n>       in-flight requests (default: $HOSTED_TRANSLATE_CONCURRENCY or 4)
  --retries <n>           attempts per translation unit (default: 3)
  --temperature <n>       sampling temperature (default: 0)
  --no-temperature        omit the temperature field (APIs that reject it with reasoning)
  --extra-body <json>     extra JSON object merged into every request body
  --config <path>         archive.config.json (default: viewer/archive.config.json)
  --public-dir <dir>      public dir holding blog-generations.json/song-titles.json
  --limit <n>             cap pending rows this run
  --force                 redo rows already present in the output file
  --dry-run               print pending counts without calling the model
  -h, --help              print this message

Input can mix post and message rows, but normally you pass one exporter's file.
Output rows are {k, en, src}; append them to translations/en.jsonl (posts) or
translations/messages.jsonl (messages), then restart the viewer to mirror/embed.`

const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}
const nonNegativeInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} needs a non-negative integer`)
  return n
}
const finiteNumber = (v, name) => {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`${name} needs a number`)
  return n
}

function parseHeader(raw) {
  const s = String(raw)
  const i = s.indexOf(':')
  if (i <= 0) throw new Error('--header needs "Name: Value"')
  return [s.slice(0, i).trim(), s.slice(i + 1).trim()]
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    input: '',
    output: '',
    endpoint: env.HOSTED_TRANSLATE_URL || env.TRANSLATE_URL || '',
    model: String(env.HOSTED_TRANSLATE_MODEL || '').trim(),
    apiKey: env.HOSTED_TRANSLATE_API_KEY || env.OPENAI_API_KEY || '',
    headers: {},
    src: String(env.HOSTED_TRANSLATE_SRC || '').trim(),
    context: nonNegativeInt(env.HOSTED_TRANSLATE_CONTEXT ?? env.TRANSLATE_CONTEXT ?? 2, 'TRANSLATE_CONTEXT'),
    contextChars: nonNegativeInt(env.HOSTED_TRANSLATE_CONTEXT_CHARS ?? env.TRANSLATE_CONTEXT_CHARS ?? 2500, 'TRANSLATE_CONTEXT_CHARS'),
    maxChars: positiveInt(env.HOSTED_TRANSLATE_MAX_CHARS ?? env.TRANSLATE_MAX_CHARS ?? 5000, 'TRANSLATE_MAX_CHARS'),
    maxTokens: positiveInt(env.HOSTED_TRANSLATE_MAX_TOKENS ?? 4096, 'HOSTED_TRANSLATE_MAX_TOKENS'),
    timeoutMs: positiveInt(env.HOSTED_TRANSLATE_TIMEOUT_MS ?? 180000, 'HOSTED_TRANSLATE_TIMEOUT_MS'),
    concurrency: positiveInt(env.HOSTED_TRANSLATE_CONCURRENCY ?? 4, 'HOSTED_TRANSLATE_CONCURRENCY'),
    retries: positiveInt(env.HOSTED_TRANSLATE_RETRIES ?? 3, 'HOSTED_TRANSLATE_RETRIES'),
    temperature: finiteNumber(env.HOSTED_TRANSLATE_TEMPERATURE ?? 0, 'HOSTED_TRANSLATE_TEMPERATURE'),
    omitTemperature: false,
    extraBody: env.HOSTED_TRANSLATE_EXTRA_BODY ? JSON.parse(env.HOSTED_TRANSLATE_EXTRA_BODY) : {},
    config: env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'),
    publicDir: env.PUBLIC_DIR || path.join(VIEWER, 'public'),
    limit: 0,
    force: false,
    dryRun: false,
    help: false,
  }
  if (!opts.extraBody || typeof opts.extraBody !== 'object' || Array.isArray(opts.extraBody))
    throw new Error('HOSTED_TRANSLATE_EXTRA_BODY must be a JSON object')
  for (let i = 0; i < argv.length; i++) {
    const raw = String(argv[i])
    const eq = raw.indexOf('=')
    const a = eq > 0 ? raw.slice(0, eq) : raw
    const inline = eq > 0 ? raw.slice(eq + 1) : null
    const next = () => {
      if (inline != null) return inline
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '-h' || a === '--help') opts.help = true
    else if (a === '--input') opts.input = next()
    else if (a === '--output') opts.output = next()
    else if (a === '--endpoint') opts.endpoint = next()
    else if (a === '--model') opts.model = String(next()).trim()
    else if (a === '--api-key') opts.apiKey = next()
    else if (a === '--header') {
      const [k, v] = parseHeader(next())
      opts.headers[k] = v
    } else if (a === '--src') opts.src = String(next()).trim()
    else if (a === '--context') opts.context = nonNegativeInt(next(), '--context')
    else if (a === '--context-chars') opts.contextChars = nonNegativeInt(next(), '--context-chars')
    else if (a === '--max-chars') opts.maxChars = positiveInt(next(), '--max-chars')
    else if (a === '--max-tokens') opts.maxTokens = positiveInt(next(), '--max-tokens')
    else if (a === '--timeout-ms') opts.timeoutMs = positiveInt(next(), '--timeout-ms')
    else if (a === '--concurrency') opts.concurrency = positiveInt(next(), '--concurrency')
    else if (a === '--retries') opts.retries = positiveInt(next(), '--retries')
    else if (a === '--temperature') opts.temperature = finiteNumber(next(), '--temperature')
    else if (a === '--no-temperature') opts.omitTemperature = true
    else if (a === '--extra-body') {
      let body
      try {
        body = JSON.parse(next())
      } catch (e) {
        throw new Error(`--extra-body is not valid JSON (${e.message})`)
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new Error('--extra-body must be a JSON object')
      opts.extraBody = { ...opts.extraBody, ...body }
    } else if (a === '--config') opts.config = next()
    else if (a === '--public-dir') opts.publicDir = next()
    else if (a === '--limit') opts.limit = positiveInt(next(), '--limit')
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!opts.input) opts.input = raw
    else if (!opts.output) opts.output = raw
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (!opts.src) opts.src = opts.model
  return opts
}

const kindOf = (r) => (r?.kind ? String(r.kind) : r?.at || r?.type ? 'message' : 'post')
const slugOf = (k) => String(k).slice(0, String(k).lastIndexOf('/'))
const idOf = (k) => String(k).slice(String(k).lastIndexOf('/') + 1)

function readInput(file) {
  const out = []
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    let rec
    try {
      rec = JSON.parse(line)
    } catch (e) {
      throw new Error(`input line ${i + 1}: invalid JSON (${e.message})`)
    }
    if (!rec || typeof rec.k !== 'string' || !rec.k.includes('/'))
      throw new Error(`input line ${i + 1}: row needs a k of the form "<slug>/<id>"`)
    out.push({ rec, kind: kindOf(rec), index: out.length })
  }
  return out
}

function readDone(file) {
  const done = new Set()
  if (!file || !fs.existsSync(file)) return done
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (typeof row?.k === 'string') done.add(row.k)
    } catch {
      /* tolerate a torn final line; resumable append */
    }
  }
  return done
}

function loadRoster(configFile, publicDir, log = () => {}) {
  let config = null
  let generations = null
  try {
    config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  } catch (e) {
    log(`! translate-hosted: roster config unreadable (${e.message})`)
  }
  try {
    generations = JSON.parse(fs.readFileSync(path.join(publicDir, 'blog-generations.json'), 'utf8'))
  } catch {
    /* optional: minimal deployments may not have the wiki roster */
  }
  const blogMembers = []
  for (const [site, map] of Object.entries(generations ?? {})) {
    if (site.startsWith('_') || !map || typeof map !== 'object') continue
    for (const [uuid, g] of Object.entries(map)) {
      if (!g || typeof g !== 'object') continue
      blogMembers.push({ key: g.name ?? uuid, roman: g.roman, site, relay: !!g.relay })
    }
  }
  return buildTranslationRoster({ config, blogMembers })
}

function isTarget(kind, rec) {
  if (rec?.target === false) return false
  const text = String(rec?.text ?? '').trim()
  if (kind === 'message') return [...text].length >= 2 && hasTranslatableJapanese(text)
  return Boolean(text)
}

function buildJobs(parsed, opts, done) {
  const groups = new Map()
  for (const row of parsed) {
    if (row.kind !== 'message') continue
    const slug = slugOf(row.rec.k)
    if (!groups.has(slug)) groups.set(slug, [])
    groups.get(slug).push(row)
  }
  const windows = new Map()
  for (const rows of groups.values()) {
    const sorted = [...rows].sort((a, b) => {
      const at = String(a.rec.at ?? '').localeCompare(String(b.rec.at ?? ''))
      return at || a.index - b.index
    })
    sorted.forEach((row, i) => {
      if (!opts.context) return
      windows.set(row.rec.k, {
        before: sorted.slice(Math.max(0, i - opts.context), i).map((x) => x.rec),
        after: sorted.slice(i + 1, i + 1 + opts.context).map((x) => x.rec),
      })
    })
  }
  const jobs = []
  const seen = new Set()
  for (const row of parsed) {
    const k = row.rec.k
    if (seen.has(k)) continue
    seen.add(k)
    if (!isTarget(row.kind, row.rec)) continue
    if (!opts.force && done.has(k)) continue
    if (row.kind === 'message') {
      jobs.push({
        k,
        kind: 'message',
        message: { slug: slugOf(k), msg_id: idOf(k), text: String(row.rec.text ?? '') },
        window: windows.get(k) ?? { before: [], after: [] },
      })
    } else {
      jobs.push({
        k,
        kind: 'post',
        post: {
          member_key: slugOf(k),
          post_id: idOf(k),
          title: String(row.rec.title ?? ''),
          body: String(row.rec.text ?? ''),
        },
      })
    }
  }
  return jobs
}

/** Build the hosted API transport used by buildLlmFiller's `call` hook. */
export function createHostedCaller({
  endpoint,
  model,
  apiKey = '',
  headers = {},
  temperature = 0,
  omitTemperature = false,
  extraBody = {},
  timeoutMs = 180000,
}) {
  const reqHeaders = { 'Content-Type': 'application/json', ...headers }
  if (apiKey && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'authorization'))
    reqHeaders.Authorization = `Bearer ${apiKey}`
  return async (messages, { maxTokens, schema } = {}) => {
    const body = { model, messages, max_tokens: maxTokens, stream: false }
    if (!omitTemperature) body.temperature = temperature
    if (schema)
      body.response_format = { type: 'json_schema', json_schema: { name: 'response', strict: true, schema } }
    Object.assign(body, extraBody)
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) {
      let detail = ''
      try {
        detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 300)
      } catch {
        /* body may be unreadable */
      }
      throw new Error(`http ${res.status}${detail ? `: ${detail}` : ''}`)
    }
    let json
    try {
      json = await res.json()
    } catch {
      throw new Error('invalid JSON response')
    }
    let content = json?.choices?.[0]?.message?.content
    if (Array.isArray(content))
      content = content.map((part) => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('')
    if (typeof content !== 'string' || !content.trim()) throw new Error('no completion')
    return content.trim()
  }
}

function ensureTrailingNewline(file) {
  if (!fs.existsSync(file)) return
  const size = fs.statSync(file).size
  if (!size) return
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(1)
  fs.readSync(fd, buf, 0, 1, size - 1)
  fs.closeSync(fd)
  if (buf[0] !== 0x0a) fs.appendFileSync(file, '\n')
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`translate-hosted: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!opts.input || !opts.output) {
    error('translate-hosted: <input.jsonl> and <output.jsonl> are required')
    return 2
  }
  if (!fs.existsSync(opts.input)) {
    error(`translate-hosted: input not found: ${opts.input}`)
    return 2
  }
  if (!opts.src) {
    error('translate-hosted: pass --src <label> or --model <id>')
    return 2
  }
  if (isTranslationFillerSrc(opts.src)) {
    error(
      `translate-hosted: --src ${opts.src} is a server filler label; use a model-specific file-tier label ` +
        '(e.g. glm-5.3-flash)',
    )
    return 2
  }
  if (!opts.dryRun) {
    if (!opts.endpoint) {
      error('translate-hosted: no endpoint (pass --endpoint or set HOSTED_TRANSLATE_URL)')
      return 2
    }
    if (!opts.model) {
      error('translate-hosted: no model (pass --model or set HOSTED_TRANSLATE_MODEL)')
      return 2
    }
  }
  let parsed
  try {
    parsed = readInput(opts.input)
  } catch (e) {
    error(`translate-hosted: ${e.message}`)
    return 1
  }
  const done = opts.force ? new Set() : readDone(opts.output)
  const allPending = buildJobs(parsed, opts, done)
  const work = opts.limit > 0 ? allPending.slice(0, opts.limit) : allPending
  const posts = work.filter((j) => j.kind === 'post').length
  const messages = work.length - posts
  if (opts.dryRun) {
    log(`translate-hosted: ${work.length} pending row(s) (${posts} post, ${messages} message)`)
    return 0
  }
  if (!work.length) {
    log('translate-hosted: nothing to do')
    return 0
  }
  const members = loadRoster(opts.config, opts.publicDir, log)
  const songs = loadSongRoster(path.join(opts.publicDir, 'song-titles.json'))
  const caller = createHostedCaller({
    endpoint: opts.endpoint,
    model: opts.model,
    apiKey: opts.apiKey,
    headers: opts.headers,
    temperature: opts.temperature,
    omitTemperature: opts.omitTemperature,
    extraBody: opts.extraBody,
    timeoutMs: opts.timeoutMs,
  })
  const filler = buildLlmFiller({
    endpoint: opts.endpoint,
    src: opts.src,
    members,
    songs,
    contextChars: opts.contextChars,
    maxChars: opts.maxChars,
    maxTokens: opts.maxTokens,
    timeoutMs: opts.timeoutMs,
    retries: opts.retries,
    call: caller,
    log,
  })
  fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true })
  ensureTrailingNewline(opts.output)
  let written = 0
  let failed = 0
  let doneN = 0
  const t0 = Date.now()
  log(
    `translate-hosted: ${work.length} target(s) — ${posts} post, ${messages} message; ` +
      `model=${opts.model} src=${opts.src} concurrency=${opts.concurrency}`,
  )
  for await (const { item: job, res, error: err } of mapPool(work, opts.concurrency, (j) =>
    j.kind === 'post' ? filler.post(j.post) : filler.message(j.message, j.window),
  )) {
    doneN++
    if (err) {
      failed++
      error(`! ${job.k}: ${String(err?.message ?? err).slice(0, 140)}`)
    } else if (!res?.en) {
      failed++
    } else {
      try {
        fs.appendFileSync(opts.output, JSON.stringify({ k: job.k, en: res.en, src: res.src }) + '\n')
        written++
      } catch (e) {
        failed++
        error(`! write ${job.k}: ${e.message}`)
      }
    }
    if (doneN === work.length || doneN % 25 === 0 || failed && doneN <= 5)
      log(`translate-hosted: ${doneN}/${work.length} — ${written} written, ${failed} failed`)
  }
  log(
    `translate-hosted: ${written} written, ${failed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s ` +
      `(${opts.src}, model ${opts.model})`,
  )
  return failed ? 1 : 0
}

const isMain = (() => {
  try {
    return process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  } catch {
    return false
  }
})()

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((e) => {
      console.error(`translate-hosted: ${e.message}`)
      process.exitCode = 1
    })
}
