#!/usr/bin/env node
/* Off-box monthly digest generator (docs/digests.md Phase 5).

   Consumes the JSONL exported by export-digests.mjs and calls any
   OpenAI-compatible llama.cpp server (e.g. 26B on the 3090), appending
   validated rows to an output JSONL. No search DB is needed; importer
   (`import-digests.mjs`) revalidates each row against the current bucket hash.
   Resumable: rows already present in the output for the same (member, month,
   input_hash) are skipped. Failures are not written and retry on the next run.
   Use `--src gemma4` (file/off-box tier; ranks above the server e4b sidecar). */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DIGEST_PROMPT_ID } from './digest-llm.mjs'
import { createDigestGenerator } from './digests.mjs'
import { loadRoster } from './generate-digests.mjs'
import { mapPool } from './pool.mjs'
import { probeTranslator } from './translate-llm.mjs'
import { loadSongRoster } from './songs.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/generate-digests-offbox.mjs [options]
  --input <file>     buckets JSONL from export-digests.mjs (required)
  --output <file>    rows JSONL, appended/resumable (required)
  --url <endpoint>   llama.cpp chat URL (default: $TRANSLATE_URL)
  --src <label>      row src label (default: gemma4)
  --config <path>    archive.config.json (default: viewer/archive.config.json)
  --public-dir <dir> public dir for blog-generations.json
  --member <keys>    comma-separated member keys
  --site <site>      restrict to one archive site
  --from <YYYY/MM>   first month inclusive
  --to <YYYY/MM>     last month inclusive
  --limit <n>        cap buckets generated this run
  --concurrency <n>  in-flight calls (default: $TRANSLATE_CONCURRENCY or 4)
  --timeout-ms <n>   per-request timeout (default: $TRANSLATE_TIMEOUT_MS or 900000)
  --probe-ms <n>     sidecar /health wait budget (default: $TRANSLATE_PROBE_MS or 60000)
  --force            redo rows even if output already has the bucket hash
  --dry-run          print pending buckets without calling the model
  -h, --help         print this message`

const MONTH_RE = /^\d{4}[-/](0[1-9]|1[0-2])$/
const normMonth = (s) => String(s).replace('-', '/')
const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    input: '',
    output: '',
    url: env.TRANSLATE_URL || '',
    src: 'gemma4',
    config: env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'),
    publicDir: env.PUBLIC_DIR || path.join(VIEWER, 'public'),
    members: null,
    site: null,
    from: null,
    to: null,
    limit: 0,
    concurrency: positiveInt(env.TRANSLATE_CONCURRENCY ?? env.TRANSLATE_SLOTS ?? 4, 'TRANSLATE_CONCURRENCY'),
    timeoutMs: positiveInt(env.TRANSLATE_TIMEOUT_MS ?? 900000, 'TRANSLATE_TIMEOUT_MS'),
    probeMs: positiveInt(env.TRANSLATE_PROBE_MS ?? 60000, 'TRANSLATE_PROBE_MS'),
    force: false,
    dryRun: false,
    help: false,
  }
  const memberSet = new Set()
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
    else if (a === '--url') opts.url = next()
    else if (a === '--src') opts.src = String(next()).trim()
    else if (a === '--config') opts.config = next()
    else if (a === '--public-dir') opts.publicDir = next()
    else if (a === '--member') {
      for (const k of String(next()).split(',').map((s) => s.trim()).filter(Boolean)) memberSet.add(k)
    } else if (a === '--site') opts.site = next()
    else if (a === '--from') {
      const v = next()
      if (!MONTH_RE.test(v)) throw new Error('--from needs YYYY/MM or YYYY-MM')
      opts.from = normMonth(v)
    } else if (a === '--to') {
      const v = next()
      if (!MONTH_RE.test(v)) throw new Error('--to needs YYYY/MM or YYYY-MM')
      opts.to = normMonth(v)
    } else if (a === '--limit') opts.limit = positiveInt(next(), '--limit')
    else if (a === '--concurrency') opts.concurrency = positiveInt(next(), '--concurrency')
    else if (a === '--timeout-ms') opts.timeoutMs = positiveInt(next(), '--timeout-ms')
    else if (a === '--probe-ms') opts.probeMs = positiveInt(next(), '--probe-ms')
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (!opts.src) opts.src = 'gemma4'
  if (memberSet.size) opts.members = [...memberSet]
  if (opts.from && opts.to && opts.from > opts.to) throw new Error('--from is after --to')
  return opts
}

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
    if (!rec || !rec.member_key || !rec.month || !Array.isArray(rec.posts) || !rec.posts.length)
      throw new Error(`input line ${i + 1}: bucket needs member_key, month and non-empty posts`)
    out.push(rec)
  }
  return out
}

function readDone(file) {
  const done = new Map()
  if (!file || !fs.existsSync(file)) return done
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (r?.member_key && r?.month) done.set(`${r.member_key}\u0000${normMonth(r.month)}`, r.input_hash ?? '')
    } catch {
      /* tolerate a torn final line; resumable append */
    }
  }
  return done
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`generate-digests-offbox: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!opts.input || !opts.output) {
    error('generate-digests-offbox: --input and --output are required')
    return 2
  }
  if (!fs.existsSync(opts.input)) {
    error(`generate-digests-offbox: input not found: ${opts.input}`)
    return 2
  }
  if (!opts.dryRun && !opts.url) {
    error('generate-digests-offbox: no model URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  let buckets
  try {
    buckets = readInput(opts.input)
  } catch (e) {
    error(`generate-digests-offbox: ${e.message}`)
    return 2
  }
  const memberSet = opts.members ? new Set(opts.members) : null
  const done = opts.force ? new Map() : readDone(opts.output)
  const todo = buckets
    .filter((b) => !memberSet || memberSet.has(b.member_key))
    .filter((b) => !opts.site || b.site === opts.site)
    .filter((b) => (!opts.from || b.month >= opts.from) && (!opts.to || b.month <= opts.to))
    .filter((b) => opts.force || done.get(`${b.member_key}\u0000${normMonth(b.month)}`) !== b.input_hash)
  const work = opts.limit > 0 ? todo.slice(0, opts.limit) : todo
  if (opts.dryRun) {
    log(`generate-digests-offbox: ${work.length} pending bucket(s)`)
    for (const b of work) log(`  ${b.member_key} ${b.month} — ${b.posts.length} posts`)
    return 0
  }
  if (!work.length) {
    log('generate-digests-offbox: nothing to do')
    return 0
  }
  const ready = await probeTranslator(opts.url, (m) => log(m), {
    budgetMs: opts.probeMs,
    everyMs: Math.min(1500, opts.probeMs),
  })
  if (!ready) {
    error('generate-digests-offbox: model server not reachable')
    return 1
  }
  const roster = loadRoster(opts.config, opts.publicDir, (m) => log(m))
  const gen = createDigestGenerator({
    endpoint: opts.url,
    src: opts.src,
    songs: loadSongRoster(path.join(opts.publicDir, 'song-titles.json')),
    members: roster,
    concurrency: opts.concurrency,
    timeoutMs: opts.timeoutMs,
    log,
  })
  fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true })
  let doneN = 0
  let ok = 0
  let failed = 0
  const t0 = Date.now()
  const chars = work.reduce((n, b) => n + b.posts.reduce((m, p) => m + String(p.en ?? p.body ?? '').length, 0), 0)
  for await (const { item: bucket, res: row, error: err } of mapPool(work, opts.concurrency, (b) =>
    gen.digestBucket({ ...b, member_key: b.member_key, month: normMonth(b.month) }),
  )) {
    doneN++
    if (err) {
      failed++
      error(`! digest: ${bucket.member_key} ${normMonth(bucket.month)}: ${err.message}`)
    } else {
      try {
        fs.appendFileSync(opts.output, JSON.stringify(row) + '\n')
        ok++
        log(
          `digest: ${row.member_key} ${row.month} — "${row.title}" (${doneN}/${work.length}, ${((chars * doneN) / Math.max(doneN, work.length) / Math.max((Date.now() - t0) / 1000, 1)).toFixed(0)} src chars/s)`,
        )
      } catch (e) {
        failed++
        error(`! write: ${row.member_key} ${row.month}: ${e.message}`)
      }
    }
  }
  log(`generate-digests-offbox: ${ok} written, ${failed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s (${opts.src}, prompt ${DIGEST_PROMPT_ID})`)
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
      console.error(`generate-digests-offbox: ${e.message}`)
      process.exitCode = 1
    })
}
