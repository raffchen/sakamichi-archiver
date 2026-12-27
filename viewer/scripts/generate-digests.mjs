#!/usr/bin/env node
/* Monthly digest generator CLI (docs/digests.md Phase 1).

   NOTE (Digest rework Phase 2): the group Digest happening Editor Pass has
   its own CLI, generate-notables.mjs. `--kind notable` here still rebuilds
   the legacy ISO-week rollup until the Phase 3 read-side cutover.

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
import { createCardGenerator, pendingCardsFromStore } from './cards.mjs'
import { rebuildNotableWeeks } from './notables.mjs'
import { mapPool } from './pool.mjs'
import { probeTranslator } from './translate-llm.mjs'
import { loadSongRoster } from './songs.mjs'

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
  --kind <digest|card|notable|all>  what to generate (default digest)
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

export function loadRoster(configFile, publicDir, log = () => {}) {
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
  if (!['digest', 'card', 'notable', 'all'].includes(opts.kind)) {
    error(`generate-digests: unsupported --kind "${opts.kind}" (use digest, card, notable or all)`)
    return 2
  }
  if (!fs.existsSync(opts.db)) {
    error(`generate-digests: search DB not found: ${opts.db} (run npm run index or pass --db)`)
    return 2
  }
  if (!opts.dryRun && opts.kind !== 'notable' && !opts.url) {
    error('generate-digests: no sidecar URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  const store = openDigestStore(opts.db, (m) => log(m))
  if (!store) {
    error('generate-digests: could not open the search DB')
    return 1
  }
  try {
    const wantDigests = opts.kind === 'digest' || opts.kind === 'all'
    const wantCards = opts.kind === 'card' || opts.kind === 'all'
    const wantNotables = opts.kind === 'notable' || opts.kind === 'all'
    const rebuildNotables = () => {
      if (!wantNotables) return 0
      try {
        const ns = rebuildNotableWeeks(store)
        if (ns.added || ns.updated || ns.pruned || opts.kind === 'notable')
          log(
            `notables: ${ns.weeks} weeks, +${ns.added}/~${ns.updated}/-${ns.pruned} (${ns.entries} entries, ${ns.unchanged} unchanged)`,
          )
        return 0
      } catch (e) {
        error(`! notables: ${e.message}`)
        return 1
      }
    }
    const asOf = store.latestPostMonth()
    const roster = wantCards ? loadRoster(opts.config, opts.publicDir, log) : []
    const songs = loadSongRoster(path.join(opts.publicDir, 'song-titles.json'))
    const pendingDigests = wantDigests
      ? selectPendingDigests({
          buckets: store.digestBuckets(),
          existing: store.digestRows(),
          src: opts.src,
          member: opts.members,
          site: opts.site,
          from: opts.from,
          to: opts.to,
          force: opts.force,
        })
      : []
    const pendingCards = wantCards
      ? pendingCardsFromStore({
          store,
          roster,
          asOf,
          src: opts.src,
          member: opts.members,
          site: opts.site,
          from: opts.from,
          to: opts.to,
          force: opts.force,
        })
      : []
    if (wantDigests) log(`digests: ${pendingDigests.length} pending bucket(s)`)
    if (wantCards) log(`cards: ${pendingCards.length} pending member(s)`)
    const digestWork = opts.limit > 0 ? pendingDigests.slice(0, opts.limit) : pendingDigests
    const cardWork = opts.limit > 0 ? pendingCards.slice(0, opts.limit) : pendingCards
    if (opts.dryRun) {
      for (const job of digestWork)
        log(
          `  ${job.bucket.member_key} ${job.bucket.month} — ${job.bucket.post_count} posts (${job.hash.slice(0, 12)})`,
        )
      for (const job of cardWork)
        log(
          `  ${job.member.member_key} ${job.member.site ?? ''} card — ${job.digests.length} month(s) (${job.inputHash.slice(0, 12)})`,
        )
      return 0
    }
    if (!digestWork.length && !cardWork.length) {
      if (opts.kind !== 'notable') log('digests: nothing to do')
      return rebuildNotables()
    }
    if (digestWork.length < pendingDigests.length)
      log(`digests: capping at ${digestWork.length}/${pendingDigests.length} this run`)
    if (cardWork.length < pendingCards.length)
      log(`cards: capping at ${cardWork.length}/${pendingCards.length} this run`)

    const ready = await probeTranslator(opts.url, (m) => log(m), {
      budgetMs: opts.probeMs,
      everyMs: Math.min(1500, opts.probeMs),
    })
    if (!ready) {
      error('generate-digests: sidecar not reachable')
      return 1
    }
    let failed = 0

    if (digestWork.length) {
      const gen = createDigestGenerator({
        endpoint: opts.url,
        src: opts.src,
        members: wantCards ? roster : loadRoster(opts.config, opts.publicDir, log),
        songs,
        concurrency: opts.concurrency,
        timeoutMs: opts.timeoutMs,
        log,
      })
      let done = 0
      let ok = 0
      let dfailed = 0
      const t0 = Date.now()
      for await (const { item: job, res: row, error: err } of mapPool(digestWork, opts.concurrency, async (job) => {
        const posts = store.digestBucketPosts(job.bucket.member_key, job.bucket.month)
        if (!posts.length) throw new DigestGenerationError(`${job.bucket.member_key}/${job.bucket.month}: no posts`)
        return gen.digestBucket({ ...job.bucket, posts })
      })) {
        done++
        if (err) {
          dfailed++
          error(`! digest: ${job.bucket.member_key} ${job.bucket.month}: ${err.message}`)
        } else {
          try {
            const action = store.upsertDigest(row)
            ok++
            log(`digest: ${job.bucket.member_key} ${job.bucket.month} ${action} — "${row.title}" (${done}/${digestWork.length})`)
          } catch (e) {
            dfailed++
            error(`! digest: ${job.bucket.member_key} ${job.bucket.month}: ${e.message}`)
          }
        }
      }
      log(`digests: ${ok} written, ${dfailed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      failed += dfailed
      failed += rebuildNotables()
    } else if (wantDigests) {
      failed += rebuildNotables()
    }

    if (cardWork.length) {
      const gen = createCardGenerator({
        endpoint: opts.url,
        src: opts.src,
        roster,
        songs,
        timeoutMs: opts.timeoutMs,
        log,
      })
      let done = 0
      let ok = 0
      let cfailed = 0
      const t0 = Date.now()
      for await (const { item: job, res: row, error: err } of mapPool(cardWork, opts.concurrency, (job) =>
        gen.cardForMember(job),
      )) {
        done++
        if (err) {
          cfailed++
          error(`! card: ${job.member.member_key}: ${err.message}`)
        } else {
          try {
            const action = store.upsertCard(row)
            ok++
            log(
              `card: ${job.member.member_key} ${action} — ${Object.keys(row.card.sections).length} section(s) (${done}/${cardWork.length})`,
            )
          } catch (e) {
            cfailed++
            error(`! card: ${job.member.member_key}: ${e.message}`)
          }
        }
      }
      log(`cards: ${ok} written, ${cfailed} failed — ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      failed += cfailed
    }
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
