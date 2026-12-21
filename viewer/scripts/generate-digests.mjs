#!/usr/bin/env node
/* Monthly digest generator CLI (docs/digests.md Phase 1).

   Reads the viewer's search DB, selects pending (member, month) buckets using
   the same hash/prompt/tier rules as the build hook, generates them through a
   llama.cpp sidecar (schema-constrained JSON), and commits each digest as it
   finishes — a killed run keeps finished rows and the next run picks up the
   rest. A second run over an unchanged DB prints 0 pending and makes no
   requests.

   Usage: node scripts/generate-digests.mjs [options]   (see --help)

   Run inside the viewer container on the server for the full archive:
     docker exec sakamichiarchive-viewer-1 node --no-warnings \
       /app/scripts/generate-digests.mjs --limit 8 --site nogizaka46

   Off-box: point --url at any OpenAI-compatible llama.cpp server and pass the
   DB path with --db (the DB is the full corpus; large enough that the 3090
   tier prefers an exported input file — added with the backfill tier). */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { DigestGenerationError, buildRoster, createDigestGenerator, selectPendingDigests } from './digests.mjs'
import { mapPool } from './pool.mjs'
import { probeTranslator } from './translate-llm.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/generate-digests.mjs [options]
  --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --url <endpoint>   llama.cpp sidecar chat URL (default: $TRANSLATE_URL)
  --src <label>      src tier written to rows (default: $TRANSLATE_SRC or e4b)
  --member <key>     restrict to member key(s), comma-separated
  --site <site>      restrict to archive site (nogizaka46/sakurazaka46/hinatazaka46)
  --from <YYYY/MM>   first month inclusive (YYYY-MM accepted)
  --to <YYYY/MM>     last month inclusive
  --kind <digest>    what to generate (only "digest" in Phase 1)
  --limit <n>        cap buckets selected this run
  --concurrency <n>  in-flight sidecar requests (default: $TRANSLATE_CONCURRENCY or 4)
  --timeout-ms <n>   per-request timeout (default: $TRANSLATE_TIMEOUT_MS or 900000)
  --probe-ms <n>     sidecar /health wait budget (default: $TRANSLATE_PROBE_MS or 60000)
  --force            regenerate selected buckets even if hash/prompt/src match
  --dry-run          print pending buckets without calling the sidecar
  --help             print this message`

const MONTH_RE = /^\d{4}[-/](0[1-9]|1[0-2])$/
const normMonth = (s) => String(s).replace('-', '/')
const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}

export function parseArgs(argv, env = process.env) {
  const defaults = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    url: env.TRANSLATE_URL || '',
    src: String(env.TRANSLATE_SRC || 'e4b').trim() || 'e4b',
    concurrency: positiveInt(env.TRANSLATE_CONCURRENCY ?? env.TRANSLATE_SLOTS ?? 4, 'TRANSLATE_CONCURRENCY'),
    timeoutMs: positiveInt(env.TRANSLATE_TIMEOUT_MS ?? 900000, 'TRANSLATE_TIMEOUT_MS'),
    probeMs: positiveInt(env.TRANSLATE_PROBE_MS ?? 60000, 'TRANSLATE_PROBE_MS'),
    config: env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'),
    publicDir: env.PUBLIC_DIR || path.join(VIEWER, 'public'),
    members: null,
    site: null,
    from: null,
    to: null,
    kind: 'digest',
    limit: 0,
    force: false,
    dryRun: false,
    help: false,
  }
  const opts = { ...defaults }
  const memberSet = new Set()
  const setMember = (value) => {
    for (const k of String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean)) memberSet.add(k)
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
    else if (a === '--member') setMember(next())
    else if (a === '--site') opts.site = next()
    else if (a === '--from') {
      const v = next()
      if (!MONTH_RE.test(v)) throw new Error('--from needs YYYY/MM or YYYY-MM')
      opts.from = normMonth(v)
    } else if (a === '--to') {
      const v = next()
      if (!MONTH_RE.test(v)) throw new Error('--to needs YYYY/MM or YYYY-MM')
      opts.to = normMonth(v)
    } else if (a === '--kind') opts.kind = next()
    else if (a === '--limit') opts.limit = positiveInt(next(), '--limit')
    else if (a === '--concurrency') opts.concurrency = positiveInt(next(), '--concurrency')
    else if (a === '--timeout-ms') opts.timeoutMs = positiveInt(next(), '--timeout-ms')
    else if (a === '--probe-ms') opts.probeMs = positiveInt(next(), '--probe-ms')
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--config') opts.config = next()
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (opts.src == null || opts.src === '') opts.src = 'e4b'
  if (memberSet.size) opts.members = [...memberSet]
  if (opts.from && opts.to && opts.from > opts.to) throw new Error('--from is after --to')
  return opts
}

function loadRoster(configFile, publicDir, log = () => {}) {
  let config = null
  try {
    config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  } catch (e) {
    log(`! generate-digests: roster config unreadable (${e.message}) — using the generation map only`)
  }
  let generations = null
  try {
    generations = JSON.parse(fs.readFileSync(path.join(publicDir, 'blog-generations.json'), 'utf8'))
  } catch {
    /* optional: production has the full roster; minimal dev/test setups may not */
  }
  return buildRoster({ config, generations })
}

/**
 * Run the CLI without touching process.exitCode; returns the exit code.
 * `log`/`error` are injectable so tests can capture output.
 */
export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`generate-digests: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (opts.kind !== 'digest') {
    error(`generate-digests: unsupported --kind "${opts.kind}" (only "digest" is implemented)`)
    return 2
  }
  if (!fs.existsSync(opts.db)) {
    error(`generate-digests: search DB not found: ${opts.db} (run npm run index or pass --db)`)
    return 2
  }
  if (!opts.dryRun && !opts.url) {
    error('generate-digests: no sidecar URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  const store = openDigestStore(opts.db, (m) => log(m))
  if (!store) {
    error('generate-digests: could not open the search DB')
    return 1
  }
  try {
    const buckets = store.digestBuckets()
    const existing = store.digestRows()
    const pendingAll = selectPendingDigests({
      buckets,
      existing,
      src: opts.src,
      member: opts.members,
      site: opts.site,
      from: opts.from,
      to: opts.to,
      force: opts.force,
    })
    log(`digests: ${pendingAll.length} pending bucket(s)`)
    if (opts.dryRun) {
      const shown = opts.limit > 0 ? pendingAll.slice(0, opts.limit) : pendingAll
      for (const job of shown)
        log(
          `  ${job.bucket.member_key} ${job.bucket.month} — ${job.bucket.post_count} posts (${job.hash.slice(0, 12)})`,
        )
      return 0
    }
    if (!pendingAll.length) {
      log('digests: nothing to do')
      return 0
    }
    const work = opts.limit > 0 ? pendingAll.slice(0, opts.limit) : pendingAll
    if (work.length < pendingAll.length) log(`digests: capping at ${work.length}/${pendingAll.length} this run`)
    const ready = await probeTranslator(opts.url, (m) => log(m), { budgetMs: opts.probeMs, everyMs: Math.min(1500, opts.probeMs) })
    if (!ready) {
      error('generate-digests: sidecar not reachable')
      return 1
    }
    const members = loadRoster(opts.config, opts.publicDir, log)
    const gen = createDigestGenerator({
      endpoint: opts.url,
      src: opts.src,
      members,
      concurrency: opts.concurrency,
      timeoutMs: opts.timeoutMs,
      log,
    })
    let done = 0
    let ok = 0
    let failed = 0
    const t0 = Date.now()
    for await (const { item: job, res: row, error: err } of mapPool(work, opts.concurrency, async (job) => {
      const posts = store.digestBucketPosts(job.bucket.member_key, job.bucket.month)
      if (!posts.length) throw new DigestGenerationError(`${job.bucket.member_key}/${job.bucket.month}: no posts`)
      return gen.digestBucket({ ...job.bucket, posts })
    })) {
      done++
      if (err) {
        failed++
        error(`! digest: ${job.bucket.member_key} ${job.bucket.month}: ${err.message}`)
      } else {
        try {
          const action = store.upsertDigest(row)
          ok++
          log(`digest: ${job.bucket.member_key} ${job.bucket.month} ${action} — "${row.title}" (${done}/${work.length})`)
        } catch (e) {
          failed++
          error(`! digest: ${job.bucket.member_key} ${job.bucket.month}: ${e.message}`)
        }
      }
    }
    log(`digests: ${ok} written, ${failed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    return failed ? 1 : 0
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
      console.error(`generate-digests: ${e.message}`)
      process.exitCode = 1
    })
}
