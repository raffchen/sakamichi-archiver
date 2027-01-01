#!/usr/bin/env node
/* Off-box monthly Editor Pass generator (Phase 2).

   Consumes the JSONL exported by export-notables.mjs and calls any
   OpenAI-compatible llama.cpp server (e.g. 26B on the 3090), appending
   validated rows to an output JSONL. Maintains per-site prior-month storyline
   state across jobs (and resumes from an existing output file), so later
   months see freshly generated storylines as attachment targets even on a
   full backfill. No search DB is needed; import-notables.mjs revalidates each
   row against the live store before writing.

   Usage: node scripts/generate-notables-offbox.mjs [options] */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { digestSrcRank } from './digests.mjs'
import { normalizeMonth, shiftMonth } from './member-stats.mjs'
import { loadRoster } from './generate-digests.mjs'
import {
  canonicalOpenStorylines,
  createNotableGenerator,
  normalizeOpenStorylines,
  prepareNotableMonthFromCandidates,
} from './notables-generate.mjs'
import { NOTABLE_PROMPT_ID } from './notables-llm.mjs'
import { mapPool } from './pool.mjs'
import { loadSongRoster } from './songs.mjs'
import { probeTranslator } from './translate-llm.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/generate-notables-offbox.mjs [options]
  --input <file>     jobs JSONL from export-notables.mjs (required)
  --output <file>    rows JSONL, appended/resumable (required)
  --url <endpoint>   llama.cpp chat URL (default: $TRANSLATE_URL)
  --src <label>      row src label (default: gemma4)
  --config <path>    archive.config.json
  --public-dir <dir> public dir for blog-generations.json + song-titles.json
  --site <site>      restrict to one archive site
  --month <YYYY/MM>  restrict to one exact month
  --from <YYYY/MM>   first month inclusive
  --to <YYYY/MM>     last month inclusive
  --limit <n>        cap months generated this run
  --concurrency <n>  in-flight calls (default: $TRANSLATE_CONCURRENCY or 4)
  --timeout-ms <n>   per-request timeout (default: $TRANSLATE_TIMEOUT_MS or 900000)
  --max-tokens <n>   completion max tokens per request (default: $NOTABLES_MAX_TOKENS or 4096)
  --probe-ms <n>     sidecar /health wait budget (default: $TRANSLATE_PROBE_MS or 60000)
  --force            regenerate rows even if the output already has the hash
  --dry-run          print pending months without calling the model
  -h, --help         print this message`

const MONTH_RE = /^\d{4}[-/](0[1-9]|1[0-2])$/
const normMonth = (s) => String(s).trim().replace('-', '/')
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
    site: null,
    month: null,
    from: null,
    to: null,
    limit: 0,
    concurrency: positiveInt(env.TRANSLATE_CONCURRENCY ?? env.TRANSLATE_SLOTS ?? 4, 'TRANSLATE_CONCURRENCY'),
    timeoutMs: positiveInt(env.TRANSLATE_TIMEOUT_MS ?? 900000, 'TRANSLATE_TIMEOUT_MS'),
    maxTokens: positiveInt(env.NOTABLES_MAX_TOKENS ?? 4096, 'NOTABLES_MAX_TOKENS'),
    probeMs: positiveInt(env.TRANSLATE_PROBE_MS ?? 60000, 'TRANSLATE_PROBE_MS'),
    force: false,
    dryRun: false,
    help: false,
  }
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
    else if (a === '--site') opts.site = next()
    else if (a === '--month') {
      const v = next()
      if (!MONTH_RE.test(v)) throw new Error('--month needs YYYY/MM or YYYY-MM')
      opts.month = normMonth(v)
    } else if (a === '--from') {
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
    else if (a === '--max-tokens') opts.maxTokens = positiveInt(next(), '--max-tokens')
    else if (a === '--probe-ms') opts.probeMs = positiveInt(next(), '--probe-ms')
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (!opts.src) opts.src = 'gemma4'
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
    if (!rec || !rec.site || !rec.month || !Array.isArray(rec.candidates))
      throw new Error(`input line ${i + 1}: month job needs site, month and candidates`)
    out.push({
      ...rec,
      site: String(rec.site).trim().toLowerCase(),
      month: normMonth(rec.month),
      open_storylines: Array.isArray(rec.open_storylines)
        ? rec.open_storylines
        : Array.isArray(rec.openStorylines)
          ? rec.openStorylines
          : [],
    })
  }
  return out
}

function readExistingRows(file) {
  const map = new Map()
  if (!file || !fs.existsSync(file)) return map
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (row?.site && row?.month) {
        const site = String(row.site).trim().toLowerCase()
        const month = normMonth(row.month)
        map.set(`${site}\u0000${month}`, { ...row, site, month })
      }
    } catch {
      /* tolerate a torn final line; resumable append */
    }
  }
  return map
}

function rowsBySiteFrom(map) {
  const bySite = new Map()
  for (const row of map.values()) {
    if (!bySite.has(row.site)) bySite.set(row.site, new Map())
    bySite.get(row.site).set(normMonth(row.month), row)
  }
  return bySite
}

/** Merge exported baseline open storylines with this run/output's fresh rows
 *  for the previous two months (fresh rows override baseline months). */
function openStorylinesForJob(job, siteRows) {
  const target = normalizeMonth(job.month)
  const start = target ? shiftMonth(target, -2) : null
  const state = []
  const stateIds = new Set()
  const stateMonths = new Set()
  for (const [rowMonth, row] of siteRows ?? []) {
    const mm = normalizeMonth(rowMonth)
    if (!mm || !target) continue
    if (mm >= target || mm < start) continue
    stateMonths.add(mm)
    const cs = canonicalOpenStorylines([row], { site: job.site, month: job.month, lookbackMonths: 2 })
    for (const s of cs) {
      state.push(s)
      stateIds.add(s.id)
    }
  }
  const baseline = normalizeOpenStorylines(job.open_storylines ?? []).filter((s) => {
    if (stateIds.has(s.id)) return false
    if (s.month && stateMonths.has(s.month)) return false
    if (s.month && target) {
      if (s.month >= target || s.month < start) return false
    }
    return true
  })
  return normalizeOpenStorylines([...baseline, ...state])
}

function prepareOffboxJob(job, siteRows, roster) {
  const openStorylines = openStorylinesForJob(job, siteRows)
  return prepareNotableMonthFromCandidates({
    site: job.site,
    month: job.month,
    candidates: job.candidates,
    openStorylines,
    roster,
  })
}

function isOutputSatisfied(existing, prepared, { src, force }) {
  if (force) return false
  if (!existing) return false
  if (existing.prompt !== NOTABLE_PROMPT_ID) return false
  if (existing.input_hash !== prepared.inputHash) return false
  return digestSrcRank(existing.src) >= digestSrcRank(src)
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a), call } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`generate-notables-offbox: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!opts.input || !opts.output) {
    error('generate-notables-offbox: --input and --output are required')
    return 2
  }
  if (!fs.existsSync(opts.input)) {
    error(`generate-notables-offbox: input not found: ${opts.input}`)
    return 2
  }
  if (!opts.dryRun && !opts.url && !call) {
    error('generate-notables-offbox: no model URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  let jobs
  try {
    jobs = readInput(opts.input)
  } catch (e) {
    error(`generate-notables-offbox: ${e.message}`)
    return 2
  }
  const filtered = jobs
    .filter((j) => !opts.site || j.site === opts.site)
    .filter((j) => !opts.month || j.month === opts.month)
    .filter((j) => (!opts.from || j.month >= opts.from) && (!opts.to || j.month <= opts.to))
  const roster = loadRoster(opts.config, opts.publicDir, log)
  const existingMap = readExistingRows(opts.output)
  const siteRows = rowsBySiteFrom(existingMap)

  /* Pre-pass (using current output state) to identify pending jobs and avoid a
     probe/start when everything is already generated. */
  const bySite = new Map()
  for (const job of filtered) {
    if (!bySite.has(job.site)) bySite.set(job.site, [])
    bySite.get(job.site).push(job)
  }
  for (const list of bySite.values())
    list.sort((a, b) => (a.month === b.month ? 0 : a.month < b.month ? -1 : 1))

  const pendingPrepass = []
  for (const [site, list] of bySite) {
    let flagged = false
    for (const job of list) {
      if (opts.limit > 0 && pendingPrepass.length >= opts.limit) break
      const prepared = prepareOffboxJob(job, siteRows.get(site), roster)
      const existing = existingMap.get(`${job.site}\u0000${job.month}`) ?? null
      if (!flagged && isOutputSatisfied(existing, prepared, { src: opts.src, force: opts.force })) continue
      flagged = true // later months may need re-eval once this one regenerates
      pendingPrepass.push({ job, prepared })
    }
  }
  if (opts.dryRun) {
    log(`generate-notables-offbox: ${pendingPrepass.length} pending month(s)`)
    for (const { job, prepared } of pendingPrepass)
      log(
        `  ${job.site} ${job.month} — ${prepared.candidates.length} candidates, ${prepared.openStorylines.length} open`,
      )
    return 0
  }
  if (!pendingPrepass.length) {
    log('generate-notables-offbox: nothing to do')
    return 0
  }
  const ready = call
    ? true
    : await probeTranslator(opts.url, (m) => log(m), {
        budgetMs: opts.probeMs,
        everyMs: Math.min(1500, opts.probeMs),
      })
  if (!ready) {
    error('generate-notables-offbox: model server not reachable')
    return 1
  }
  const songs = loadSongRoster(path.join(opts.publicDir, 'song-titles.json'))
  const gen = createNotableGenerator({
    endpoint: opts.url,
    src: opts.src,
    roster,
    songs,
    concurrency: opts.concurrency,
    timeoutMs: opts.timeoutMs,
    maxTokens: opts.maxTokens,
    log,
    call,
  })
  fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true })
  let attempted = 0
  let ok = 0
  let failed = 0
  const t0 = Date.now()
  const pendingBudget = pendingPrepass.length
  const sites = [...bySite.keys()].sort()
  for await (const _ of mapPool(sites, opts.concurrency, async (site) => {
    const rows = siteRows.get(site) ?? new Map()
    siteRows.set(site, rows)
    for (const job of bySite.get(site) ?? []) {
      if (opts.limit > 0 && attempted >= opts.limit) break
      const prepared = prepareOffboxJob(job, rows, roster)
      const existing = existingMap.get(`${job.site}\u0000${job.month}`) ?? null
      if (isOutputSatisfied(existing, prepared, { src: opts.src, force: opts.force })) continue
      attempted++
      try {
        const row = await gen.notableMonth(prepared)
        fs.appendFileSync(opts.output, JSON.stringify(row) + '\n')
        existingMap.set(`${row.site}\u0000${row.month}`, row)
        rows.set(row.month, row)
        ok++
        log(
          `notable-offbox: ${row.site} ${row.month} — ${row.payload.storylines.length} storyline(s), ${row.payload.attachments.length} attachment(s) (${attempted}/${pendingBudget})`,
        )
      } catch (e) {
        failed++
        error(`! notable ${job.site} ${job.month}: ${e.message}`)
      }
    }
  })) {
    /* drain */
  }
  log(
    `generate-notables-offbox: ${ok} written, ${failed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s (${opts.src}, prompt ${NOTABLE_PROMPT_ID})`,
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
      console.error(`generate-notables-offbox: ${e.message}`)
      process.exitCode = 1
    })
}
