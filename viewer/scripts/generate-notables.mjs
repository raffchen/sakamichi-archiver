#!/usr/bin/env node
/* Group Digest Editor Pass CLI (Phase 2).

   Reads the viewer's search DB, finds (site, month) units with eligible
   member-digest notables, and runs one schema-constrained sidecar call per
   month to produce month-anchored happening storylines. Processes months
   ascending so each month sees freshly generated prior-month storylines as
   attachment targets. Commits each row as it finishes; a second run over an
   unchanged DB prints nothing to do and makes no requests.

   Usage: node scripts/generate-notables.mjs [options]   (see --help) */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { loadRoster } from './generate-digests.mjs'
import {
  createNotableGenerator,
  isNotableMonthPending,
  prepareNotableMonth,
  sourceNotableMonths,
} from './notables-generate.mjs'
import { NOTABLE_PROMPT_ID } from './notables-llm.mjs'
import { loadSongRoster } from './songs.mjs'
import { probeTranslator } from './translate-llm.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/generate-notables.mjs [options]
  --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --url <endpoint>   llama.cpp sidecar chat URL (default: $TRANSLATE_URL)
  --src <label>      src tier written to rows (default: $TRANSLATE_SRC or e4b)
  --site <site>      restrict to one archive site
  --month <YYYY/MM>  restrict to one exact month
  --from <YYYY/MM>   first month inclusive (YYYY-MM accepted)
  --to <YYYY/MM>     last month inclusive
  --limit <n>        cap months generated this run
  --concurrency <n>  in-flight sidecar requests (default: $TRANSLATE_CONCURRENCY or 4)
  --timeout-ms <n>   per-request timeout (default: $TRANSLATE_TIMEOUT_MS or 900000)
  --probe-ms <n>     sidecar /health wait budget (default: $TRANSLATE_PROBE_MS or 60000)
  --force            regenerate selected months even if hash/prompt/src match
  --dry-run          print pending months without calling the sidecar
  --config <path>    archive.config.json (default: viewer/archive.config.json)
  --public-dir <dir> public dir for blog-generations.json + song-titles.json
  --help             print this message`

const MONTH_RE = /^\d{4}[-/](0[1-9]|1[0-2])$/
const normMonth = (s) => String(s).trim().replace('-', '/')
const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    url: env.TRANSLATE_URL || '',
    src: String(env.TRANSLATE_SRC || 'e4b').trim() || 'e4b',
    concurrency: positiveInt(env.TRANSLATE_CONCURRENCY ?? env.TRANSLATE_SLOTS ?? 4, 'TRANSLATE_CONCURRENCY'),
    timeoutMs: positiveInt(env.TRANSLATE_TIMEOUT_MS ?? 900000, 'TRANSLATE_TIMEOUT_MS'),
    probeMs: positiveInt(env.TRANSLATE_PROBE_MS ?? 60000, 'TRANSLATE_PROBE_MS'),
    config: env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'),
    publicDir: env.PUBLIC_DIR || path.join(VIEWER, 'public'),
    site: null,
    month: null,
    from: null,
    to: null,
    limit: 0,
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
    else if (a === '--db') opts.db = next()
    else if (a === '--url') opts.url = next()
    else if (a === '--src') opts.src = String(next()).trim()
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
    else if (a === '--probe-ms') opts.probeMs = positiveInt(next(), '--probe-ms')
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--config') opts.config = next()
    else if (a === '--public-dir') opts.publicDir = next()
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (!opts.src) opts.src = 'e4b'
  if (opts.from && opts.to && opts.from > opts.to) throw new Error('--from is after --to')
  return opts
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a), call } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`generate-notables: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!fs.existsSync(opts.db)) {
    error(`generate-notables: search DB not found: ${opts.db} (run npm run index or pass --db)`)
    return 2
  }
  if (!opts.dryRun && !opts.url) {
    error('generate-notables: no sidecar URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  const store = openDigestStore(opts.db, (m) => log(m))
  if (!store) {
    error('generate-notables: could not open the search DB')
    return 1
  }
  try {
    const roster = loadRoster(opts.config, opts.publicDir, log)
    const songs = loadSongRoster(path.join(opts.publicDir, 'song-titles.json'))
    const units = sourceNotableMonths(store).filter((u) => {
      if (opts.site && u.site !== opts.site) return false
      if (opts.month && u.month !== opts.month) return false
      if (opts.from && u.month < opts.from) return false
      if (opts.to && u.month > opts.to) return false
      return true
    })

    const collectPending = () => {
      const out = []
      for (const unit of units) {
        if (opts.limit > 0 && out.length >= opts.limit) break
        const job = prepareNotableMonth({ store, site: unit.site, month: unit.month, roster })
        if (!job.candidates.length) continue
        const existing = store.notableMonthRows({ site: unit.site, month: unit.month })[0] ?? null
        if (!opts.force && !isNotableMonthPending(existing, job.inputHash, { src: opts.src })) continue
        out.push(job)
      }
      return out
    }

    const pending = collectPending()
    log(`notables: ${pending.length} pending month(s)`)
    if (opts.dryRun) {
      for (const job of pending)
        log(
          `  ${job.site} ${job.month} — ${job.candidates.length} candidates, ${job.openStorylines.length} open (${job.inputHash.slice(0, 12)})`,
        )
      return 0
    }
    if (!pending.length) {
      log('notables: nothing to do')
      return 0
    }

    const ready = await probeTranslator(opts.url, (m) => log(m), {
      budgetMs: opts.probeMs,
      everyMs: Math.min(1500, opts.probeMs),
    })
    if (!ready) {
      error('generate-notables: sidecar not reachable')
      return 1
    }

    const gen = createNotableGenerator({
      endpoint: opts.url,
      src: opts.src,
      roster,
      songs,
      concurrency: opts.concurrency,
      timeoutMs: opts.timeoutMs,
      log,
      call,
    })
    let attempted = 0
    let ok = 0
    let failed = 0
    const t0 = Date.now()
    for (const unit of units) {
      if (opts.limit > 0 && attempted >= opts.limit) break
      /* Re-prepare at execution time so earlier months generated in this same
         run are visible as open storyline attachment targets. */
      const job = prepareNotableMonth({ store, site: unit.site, month: unit.month, roster })
      if (!job.candidates.length) continue
      const existing = store.notableMonthRows({ site: unit.site, month: unit.month })[0] ?? null
      if (!opts.force && !isNotableMonthPending(existing, job.inputHash, { src: opts.src })) continue
      attempted++
      try {
        const row = await gen.notableMonth(job)
        const action = store.upsertNotableMonth(row)
        ok++
        log(
          `notable: ${row.site} ${row.month} ${action} — ${row.payload.storylines.length} storyline(s), ${row.payload.attachments.length} attachment(s) (${attempted}/${pending.length})`,
        )
      } catch (e) {
        failed++
        error(`! notable: ${unit.site} ${unit.month}: ${e.message}`)
      }
    }
    log(
      `notables: ${ok} written, ${failed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s (${opts.src}, prompt ${NOTABLE_PROMPT_ID})`,
    )
    return failed ? 1 : 0
  } catch (e) {
    error(`generate-notables: ${e.message}`)
    return 1
  } finally {
    store.close()
  }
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
      console.error(`generate-notables: ${e.message}`)
      process.exitCode = 1
    })
}
