#!/usr/bin/env node
/* Export pending monthly digest buckets for the off-box 3090/26B backfill
   (docs/digests.md Phase 5; file-tier design).

   Reads the viewer's search DB and writes one JSON object per pending
   (member, month) bucket with the resolved EN posts the generator consumes
   (post_trans.jsonl already carries the whole current corpus). The companion
   client `generate-digests-offbox.mjs` generates rows without a DB, and
   `import-digests.mjs` validates every row against the current bucket hash
   before writing it back. Explicit import (not an append-only boot mirror)
   keeps a stale export from replacing newer rows.

   Usage: node scripts/export-digests.mjs [out.jsonl] [options]
     --db <path>      search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --src <label>    target tier for pending selection (default: gemma4)
     --member <keys>  comma-separated member keys
     --site <site>    restrict to one archive site
     --from <YYYY/MM> first month inclusive
     --to <YYYY/MM>   last month inclusive
     --limit <n>      cap exported buckets
     --force          export every matching bucket regardless of stored rows
     --dry-run        print the count without writing
     -h, --help       print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { digestInputHash } from './db.mjs'
import { DIGEST_PROMPT_ID } from './digest-llm.mjs'
import { selectPendingDigests } from './digests.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/export-digests.mjs [out.jsonl] [options]
  --db <path>      search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --src <label>    target tier for pending selection (default: gemma4)
  --member <keys>  comma-separated member keys
  --site <site>    restrict to one archive site
  --from <YYYY/MM> first month inclusive
  --to <YYYY/MM>   last month inclusive
  --limit <n>      cap exported buckets
  --force          export every matching bucket regardless of stored rows
  --dry-run        print the count without writing
  -h, --help       print this message`

const MONTH_RE = /^\d{4}[-/](0[1-9]|1[0-2])$/
const normMonth = (s) => String(s).replace('-', '/')
const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    outFile: 'digests-export.jsonl',
    src: 'gemma4',
    members: null,
    site: null,
    from: null,
    to: null,
    limit: 0,
    force: false,
    dryRun: false,
    help: false,
  }
  const memberSet = new Set()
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
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!outSet) {
      opts.outFile = a
      outSet = true
    } else throw new Error(`unexpected argument: ${a}`)
  }
  if (!opts.src) opts.src = 'gemma4'
  if (memberSet.size) opts.members = [...memberSet]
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
    error(`export-digests: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!fs.existsSync(opts.db)) {
    error(`export-digests: search DB not found: ${opts.db} (run npm run index or pass --db)`)
    return 2
  }
  const store = openDigestStore(opts.db, (m) => log(m))
  if (!store) {
    error('export-digests: could not open the search DB')
    return 1
  }
  try {
    const pending = selectPendingDigests({
      buckets: store.digestBuckets(),
      existing: store.digestRows(),
      src: opts.src,
      prompt: DIGEST_PROMPT_ID,
      member: opts.members,
      site: opts.site,
      from: opts.from,
      to: opts.to,
      limit: opts.limit,
      force: opts.force,
    })
    if (opts.dryRun) {
      log(`export-digests: ${pending.length} pending bucket(s) at src=${opts.src}`)
      for (const job of pending)
        log(
          `  ${job.bucket.member_key} ${job.bucket.month} — ${job.bucket.post_count} posts (${job.hash.slice(0, 12)})`,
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
      for (const job of pending) {
        const posts = store.digestBucketPosts(job.bucket.member_key, job.bucket.month)
        if (!posts.length) continue
        const hash = digestInputHash(posts)
        const line = JSON.stringify({
          v: 1,
          member_key: job.bucket.member_key,
          month: job.bucket.month,
          site: job.bucket.site ?? null,
          member_name: job.bucket.member_name ?? '',
          post_count: posts.length,
          input_hash: hash,
          posts,
        })
        if (toStdout) process.stdout.write(`${line}\n`)
        else fs.writeSync(out, `${line}\n`)
        n++
      }
    } finally {
      if (out != null) fs.closeSync(out)
    }
    if (!toStdout) log(`export-digests: wrote ${n} bucket(s) to ${opts.outFile}`)
    return 0
  } catch (e) {
    error(`export-digests: ${e.message}`)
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

if (isMain) process.exitCode = runCli(process.argv.slice(2))
