#!/usr/bin/env node
/* Import off-box generated digest rows into the viewer search DB
   (docs/digests.md Phase 5). Every row is revalidated against the CURRENT
   bucket: member/month must still exist, input_hash and post_count must match
   the live bucket (so a stale export is ignored), citations must belong to
   the bucket, and a weaker src may never downgrade a stronger stored row.
   Applies last row per (member, month) like the translation file tier and
   rebuilds deterministic notable weeks after changes.

   Usage: node scripts/import-digests.mjs <digests.jsonl> [options]
     --db <path>   search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --force       accept rows even when an existing row has a stronger src
     --dry-run     validate and report without writing
     -h, --help    print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { digestInputHash } from './db.mjs'
import { DIGEST_PROMPT_ID, validateDigest } from './digest-llm.mjs'
import { digestSrcRank } from './digests.mjs'
import { rebuildNotableWeeks } from './notables.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/import-digests.mjs <digests.jsonl> [options]
  --db <path>   search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --force       accept rows even when an existing row has a stronger src
  --dry-run     validate and report without writing
  -h, --help    print this message`

const normMonth = (s) => String(s ?? '').trim().replace('-', '/')
const parseMaybeJson = (v) => {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v)
  } catch {
    return null
  }
}
const digestContentKey = (r) =>
  JSON.stringify({
    post_count: Number(r.post_count ?? 0),
    title: String(r.title ?? ''),
    summary: String(r.summary ?? ''),
    bullets: r.bullets ?? [],
    notable: r.notable ?? [],
  })

export function parseArgs(argv, env = process.env) {
  const opts = {
    file: '',
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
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
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!opts.file) opts.file = a
    else throw new Error(`unexpected argument: ${a}`)
  }
  return opts
}

/**
 * Import rows from a JSONL file. Exported for tests and reusable by tooling.
 * @returns {{code:number, stat:object, logs:string[], errors:string[]}}
 */
export function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {},
) {
  const logs = []
  const errors = []
  const l = (...a) => {
    const s = a.join(' ')
    logs.push(s)
    log(...a)
  }
  const e = (...a) => {
    const s = a.join(' ')
    errors.push(s)
    error(...a)
  }
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (err) {
    e(`import-digests: ${err.message}`)
    return { code: 2, stat: {}, logs, errors }
  }
  if (opts.help) {
    l(USAGE)
    return { code: 0, stat: {}, logs, errors }
  }
  if (!opts.file) {
    e('import-digests: JSONL file required')
    return { code: 2, stat: {}, logs, errors }
  }
  if (opts.file !== '-' && !fs.existsSync(opts.file)) {
    e(`import-digests: file not found: ${opts.file}`)
    return { code: 2, stat: {}, logs, errors }
  }
  if (!fs.existsSync(opts.db)) {
    e(`import-digests: search DB not found: ${opts.db}`)
    return { code: 2, stat: {}, logs, errors }
  }
  const rawInput = opts.file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(opts.file, 'utf8')
  const lines = rawInput.split('\n')
  const latest = new Map()
  let malformed = 0
  for (const line of lines) {
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      malformed++
      continue
    }
    if (!row || !row.member_key || !row.month) {
      malformed++
      continue
    }
    latest.set(`${row.member_key}\u0000${normMonth(row.month)}`, row)
  }
  const store = openDigestStore(opts.db, (m) => l(m))
  if (!store) {
    e('import-digests: could not open the search DB')
    return { code: 1, stat: {}, logs, errors }
  }
  const stat = {
    rows: latest.size,
    malformed,
    added: 0,
    updated: 0,
    unchanged: 0,
    stale: 0,
    invalid: 0,
    weak: 0,
  }
  try {
    const buckets = new Map()
    for (const b of store.digestBuckets()) buckets.set(`${b.member_key}\u0000${b.month}`, b)
    for (const [key, raw] of latest) {
      const month = normMonth(raw.month)
      const bucket = buckets.get(`${raw.member_key}\u0000${month}`)
      if (!bucket) {
        stat.stale++
        continue
      }
      const currentHash = digestInputHash(bucket.posts)
      if (
        raw.prompt !== DIGEST_PROMPT_ID ||
        raw.input_hash !== currentHash ||
        Number(raw.post_count ?? 0) !== bucket.posts.length
      ) {
        stat.stale++
        continue
      }
      const bullets = parseMaybeJson(raw.bullets)
      const notable = parseMaybeJson(raw.notable)
      if (!Array.isArray(bullets) || !Array.isArray(notable)) {
        stat.invalid++
        continue
      }
      let clean
      try {
        clean = validateDigest(
          { title: raw.title, summary: raw.summary, bullets, notable },
          { allowedIds: new Set(bucket.posts.map((p) => String(p.post_id))) },
        )
      } catch {
        stat.invalid++
        continue
      }
      const src = String(raw.src ?? '').trim()
      if (!src) {
        stat.invalid++
        continue
      }
      const row = {
        member_key: raw.member_key,
        month,
        post_count: bucket.posts.length,
        title: clean.title,
        summary: clean.summary,
        bullets: clean.bullets,
        notable: clean.notable,
        src,
        prompt: raw.prompt,
        input_hash: currentHash,
        generated_at: String(raw.generated_at ?? new Date().toISOString()),
      }
      const existing = store.getDigest(row.member_key, row.month)
      if (existing && !opts.force && digestSrcRank(existing.src) > digestSrcRank(row.src)) {
        stat.weak++
        continue
      }
      if (
        existing &&
        existing.src === row.src &&
        existing.prompt === row.prompt &&
        existing.input_hash === row.input_hash &&
        digestContentKey(existing) === digestContentKey(row)
      ) {
        stat.unchanged++
        continue
      }
      if (opts.dryRun) {
        if (existing) stat.updated++
        else stat.added++
        continue
      }
      const action = store.upsertDigest(row)
      if (action === 'added') stat.added++
      else stat.updated++
    }
    if (!opts.dryRun && (stat.added || stat.updated)) {
      const ns = rebuildNotableWeeks(store)
      l(
        `notables: ${ns.weeks} weeks, +${ns.added}/~${ns.updated}/-${ns.pruned} (${ns.entries} entries, ${ns.unchanged} unchanged)`,
      )
    }
    l(
      `import-digests: ${stat.rows} rows — +${stat.added}/~${stat.updated} (${stat.unchanged} unchanged, ` +
        `${stat.stale} stale, ${stat.weak} weak, ${stat.invalid} invalid, ${stat.malformed} malformed)`,
    )
    return { code: 0, stat, logs, errors }
  } catch (err) {
    e(`import-digests: ${err.message}`)
    return { code: 1, stat, logs, errors }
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
  const res = runCli(process.argv.slice(2))
  process.exitCode = res.code
}
