#!/usr/bin/env node
/* Import off-box generated notable-month rows into the viewer search DB
   (Phase 2). Revalidates every row against the CURRENT store: month must
   exist, prompt/hash must match (with earlier rows in the same file applied
   ascending so cross-month attachments chain), citations/attachments must be
   valid, and a weaker src never downgrades a stronger stored row.

   Usage: node scripts/import-notables.mjs <rows.jsonl> [options] */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { digestSrcRank } from './digests.mjs'
import { loadRoster } from './generate-digests.mjs'
import {
  enrichNotablePayload,
  prepareNotableMonth,
} from './notables-generate.mjs'
import {
  NOTABLE_PROMPT_ID,
  guardNotablePass,
  validateNotablePass,
} from './notables-llm.mjs'
import { loadSongRoster } from './songs.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/import-notables.mjs <rows.jsonl> [options]
  --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --config <path>    archive.config.json
  --public-dir <dir> public dir for blog-generations.json + song-titles.json
  --force            accept rows even when an existing row has a stronger src
  --dry-run          validate and report without writing
  -h, --help         print this message`

const normMonth = (s) => String(s ?? '').trim().replace('-', '/')
const parseMaybeJson = (v) => {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v)
  } catch {
    return null
  }
}
const payloadKey = (p) => JSON.stringify(p ?? { storylines: [], attachments: [] })

export function parseArgs(argv, env = process.env) {
  const opts = {
    file: '',
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    config: env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'),
    publicDir: env.PUBLIC_DIR || path.join(VIEWER, 'public'),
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
    else if (a === '--config') opts.config = next()
    else if (a === '--public-dir') opts.publicDir = next()
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!opts.file) opts.file = a
    else throw new Error(`unexpected argument: ${a}`)
  }
  return opts
}

export function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a), now = () => new Date().toISOString() } = {},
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
    e(`import-notables: ${err.message}`)
    return { code: 2, stat: {}, logs, errors }
  }
  if (opts.help) {
    l(USAGE)
    return { code: 0, stat: {}, logs, errors }
  }
  if (!opts.file) {
    e('import-notables: JSONL file required')
    return { code: 2, stat: {}, logs, errors }
  }
  if (opts.file !== '-' && !fs.existsSync(opts.file)) {
    e(`import-notables: file not found: ${opts.file}`)
    return { code: 2, stat: {}, logs, errors }
  }
  if (!fs.existsSync(opts.db)) {
    e(`import-notables: search DB not found: ${opts.db}`)
    return { code: 2, stat: {}, logs, errors }
  }
  const rawInput = opts.file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(opts.file, 'utf8')
  const latest = new Map()
  let malformed = 0
  for (const line of rawInput.split('\n')) {
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      malformed++
      continue
    }
    if (!row || !row.site || !row.month) {
      malformed++
      continue
    }
    const site = String(row.site).trim().toLowerCase()
    const month = normMonth(row.month)
    latest.set(`${site}\u0000${month}`, { ...row, site, month })
  }
  const store = openDigestStore(opts.db, (m) => l(m))
  if (!store) {
    e('import-notables: could not open the search DB')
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
    const roster = loadRoster(opts.config, opts.publicDir, l)
    const songs = loadSongRoster(path.join(opts.publicDir, 'song-titles.json'))
    const existingMap = new Map(store.notableMonthRows().map((r) => [`${r.site}\u0000${r.month}`, r]))
    const ordered = [...latest.values()].sort((a, b) => {
      if (a.month !== b.month) return a.month < b.month ? -1 : 1
      return a.site < b.site ? -1 : a.site > b.site ? 1 : 0
    })
    for (const raw of ordered) {
      const { site, month } = raw
      if (raw.prompt !== NOTABLE_PROMPT_ID) {
        stat.stale++
        continue
      }
      const job = prepareNotableMonth({ store, site, month, roster })
      if (!job.candidates.length || raw.input_hash !== job.inputHash) {
        stat.stale++
        continue
      }
      const payload = parseMaybeJson(raw.payload)
      if (!payload || !Array.isArray(payload.storylines) || !Array.isArray(payload.attachments ?? [])) {
        stat.invalid++
        continue
      }
      let clean
      try {
        clean = validateNotablePass(
          { storylines: payload.storylines, attachments: payload.attachments ?? [] },
          { allowedPostIds: job.allowedPostIds, openStorylineIds: job.openStorylineIds },
        )
        clean = guardNotablePass(clean, {
          sourceText: job.sourceText,
          members: roster,
          site,
          songs,
          candidates: job.candidates,
        })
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
        site,
        month,
        payload: enrichNotablePayload(clean, { site, candidates: job.candidates }),
        src,
        prompt: raw.prompt,
        input_hash: job.inputHash,
        generated_at: String(raw.generated_at ?? now()),
      }
      const key = `${site}\u0000${month}`
      const existing = existingMap.get(key) ?? null
      if (existing && !opts.force && digestSrcRank(existing.src) > digestSrcRank(row.src)) {
        stat.weak++
        continue
      }
      if (
        existing &&
        existing.src === row.src &&
        existing.prompt === row.prompt &&
        existing.input_hash === row.input_hash &&
        payloadKey(existing.payload) === payloadKey(row.payload)
      ) {
        stat.unchanged++
        continue
      }
      if (opts.dryRun) {
        if (existing) stat.updated++
        else stat.added++
        continue
      }
      const action = store.upsertNotableMonth(row)
      existingMap.set(key, row)
      if (action === 'added') stat.added++
      else if (action === 'updated') stat.updated++
      else stat.unchanged++
    }
    l(
      `import-notables: ${stat.rows} rows — +${stat.added}/~${stat.updated} (${stat.unchanged} unchanged, ` +
        `${stat.stale} stale, ${stat.weak} weak, ${stat.invalid} invalid, ${stat.malformed} malformed)`,
    )
    return { code: 0, stat, logs, errors }
  } catch (err) {
    e(`import-notables: ${err.message}`)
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
