#!/usr/bin/env node
/* Export pending (site, month) Editor Pass jobs for the off-box 3090 backfill
   (Phase 2). Companion scripts: generate-notables-offbox.mjs and
   import-notables.mjs. Each JSONL record carries the candidates and the
   prior-month open storylines snapshot the DB currently has; the off-box
   generator maintains its own per-site state across months so full backfill
   chaining still works.

   Usage: node scripts/export-notables.mjs [out.jsonl] [options] */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { loadRoster } from './generate-digests.mjs'
import { selectPendingNotableMonths } from './notables-generate.mjs'
import { NOTABLE_PROMPT_ID } from './notables-llm.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/export-notables.mjs [out.jsonl] [options]
  --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --out <file>       output JSONL (default: notables-export.jsonl, '-' for stdout)
  --src <label>      target tier for pending selection (default: gemma4)
  --site <site>      restrict to one archive site
  --month <YYYY/MM>  restrict to one exact month
  --from <YYYY/MM>   first month inclusive
  --to <YYYY/MM>     last month inclusive
  --limit <n>        cap exported months
  --force            export every matching month regardless of stored rows
  --dry-run          print the count without writing
  --config <path>    archive.config.json
  --public-dir <dir> public dir for blog-generations.json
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
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    outFile: 'notables-export.jsonl',
    src: 'gemma4',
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
  let outSet = false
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
    else if (a === '--out') opts.outFile = next()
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
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!outSet) {
      opts.outFile = a
      outSet = true
    } else throw new Error(`unexpected argument: ${a}`)
  }
  if (!opts.src) opts.src = 'gemma4'
  if (opts.from && opts.to && opts.from > opts.to) throw new Error('--from is after --to')
  return opts
}

export function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`export-notables: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!fs.existsSync(opts.db)) {
    error(`export-notables: search DB not found: ${opts.db} (run npm run index or pass --db)`)
    return 2
  }
  const store = openDigestStore(opts.db, (m) => log(m))
  if (!store) {
    error('export-notables: could not open the search DB')
    return 1
  }
  try {
    const roster = loadRoster(opts.config, opts.publicDir, log)
    const jobs = selectPendingNotableMonths({
      store,
      src: opts.src,
      site: opts.site,
      month: opts.month,
      from: opts.from,
      to: opts.to,
      limit: opts.limit,
      force: opts.force,
      roster,
    })
    if (opts.dryRun) {
      log(`export-notables: ${jobs.length} pending month(s) at src=${opts.src}`)
      for (const job of jobs)
        log(
          `  ${job.site} ${job.month} — ${job.candidates.length} candidates, ${job.openStorylines.length} open (${job.inputHash.slice(0, 12)})`,
        )
      return 0
    }
    const toStdout = opts.outFile === '-'
    let out = null
    if (!toStdout) {
      fs.mkdirSync(path.dirname(path.resolve(opts.outFile)), { recursive: true })
      out = fs.openSync(opts.outFile, 'w')
    }
    let n = 0
    try {
      for (const job of jobs) {
        const line = JSON.stringify({
          v: 1,
          site: job.site,
          month: job.month,
          src: opts.src,
          prompt: NOTABLE_PROMPT_ID,
          input_hash: job.inputHash,
          candidates: job.candidates,
          open_storylines: job.openStorylines,
        })
        if (toStdout) process.stdout.write(`${line}\n`)
        else fs.writeSync(out, `${line}\n`)
        n++
      }
    } finally {
      if (out != null) fs.closeSync(out)
    }
    if (!toStdout) log(`export-notables: wrote ${n} month(s) to ${opts.outFile}`)
    return 0
  } catch (e) {
    error(`export-notables: ${e.message}`)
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
  process.exitCode = runCli(process.argv.slice(2))
}
