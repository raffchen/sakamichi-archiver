/* Export blog posts for off-box translation (docs/search-db.md §7).
   Writes JSONL {k: "<member_key>/<post_id>", kind, title, text} for the
   off-box clients (tools/gemma-translate.py or translate-hosted.mjs). Queries
   the viewer's search DB, where the full archive already has HTML-stripped
   bodies and post_trans coverage — run it in the viewer container on the
   server for the full corpus.

   Default selection is the blog backlog the file tier should replace: posts
   with no post_trans row, a stale body_md5 (including stale file-tier rows),
   or a server-filler row (fugumt/e2b/e4b). File-tier rows from any model
   (gemma4, hosted labels) are left alone while current. The file tier wins in
   the DB, so keep the model's src label when appending to translations/en.jsonl.

   Usage: node scripts/export-posts.mjs [out.jsonl] [options]
     --db <path>    search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --all          every post with a non-empty body, ignoring post_trans
     --src <a,b>    only posts currently translated by these src values (e.g. e4b)
     --limit <n>    cap exported rows (smoke tests)
     --help         print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { TRANSLATION_FILLER_SRCS, isTranslationFillerSrc } from './translation-src.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')
const USAGE = `Usage: node scripts/export-posts.mjs [out.jsonl] [options]
  --db <path>    search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --all          every post with a non-empty body, ignoring post_trans
  --src <a,b>    only posts currently translated by these src values (e.g. e4b)
  --limit <n>    cap exported rows (smoke tests)
  --help         print this message`

let dbPath = process.env.DB_PATH ?? path.join(VIEWER, 'public', 'index.sqlite')
let outFile = 'posts-export.jsonl'
let outSet = false
let mode = 'backlog' // backlog | all | src
let srcs = []
let limit = 0

const die = (msg) => {
  console.error(`export-posts: ${msg}`)
  process.exit(2)
}

const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '-h' || a === '--help') {
    console.log(USAGE)
    process.exit(0)
  } else if (a === '--all') {
    mode = 'all'
  } else if (a === '--src' || a.startsWith('--src=')) {
    const value = a === '--src' ? args[++i] : a.slice('--src='.length)
    srcs = String(value ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!srcs.length) die('--src needs at least one value (e.g. --src e4b)')
    mode = 'src'
  } else if (a === '--db' || a.startsWith('--db=')) {
    const value = a === '--db' ? args[++i] : a.slice('--db='.length)
    if (!value) die('--db needs a path')
    dbPath = value
  } else if (a === '--limit' || a.startsWith('--limit=')) {
    const value = a === '--limit' ? args[++i] : a.slice('--limit='.length)
    const n = Number(value)
    if (!Number.isInteger(n) || n <= 0) die('--limit needs a positive integer')
    limit = n
  } else if (a.startsWith('--')) {
    die(`unknown option: ${a}`)
  } else if (!outSet) {
    outFile = a
    outSet = true
  } else {
    die(`unexpected argument: ${a}`)
  }
}

if (!fs.existsSync(dbPath)) die(`search DB not found: ${dbPath} (run npm run index or pass --db)`)
const db = new DatabaseSync(dbPath, { readOnly: true })

let where
let params = []
if (mode === 'all') {
  where = '1=1'
} else if (mode === 'src') {
  where = `t.src IN (${srcs.map(() => '?').join(',')})`
  params = srcs
} else {
  where =
    `(t.post_rowid IS NULL OR t.body_md5 IS NOT p.body_md5 ` +
    `OR t.src IN (${TRANSLATION_FILLER_SRCS.map(() => '?').join(',')}))`
  params = [...TRANSLATION_FILLER_SRCS]
}

let sql = `SELECT p.member_key, p.post_id, p.title, p.body,
                  t.src AS trans_src, (t.body_md5 IS NOT p.body_md5) AS stale
           FROM posts p LEFT JOIN post_trans t ON t.post_rowid = p.rowid
           WHERE trim(coalesce(p.body, '')) <> '' AND ${where}
           ORDER BY p.member_key, p.at, p.post_id`
if (limit) {
  sql += ' LIMIT ?'
  params = [...params, limit]
}
const rows = db.prepare(sql).all(...params)
db.close()

let missing = 0
let filler = 0
let stale = 0
const out = fs.createWriteStream(outFile)
for (const r of rows) {
  const text = String(r.body ?? '').trim()
  if (!text) continue // defensive: WHERE already excludes blank bodies
  if (r.trans_src == null) missing++
  else if (Number(r.stale)) stale++
  else if (isTranslationFillerSrc(r.trans_src)) filler++
  else stale++
  out.write(
    JSON.stringify({
      k: `${r.member_key}/${r.post_id}`,
      kind: 'post',
      title: String(r.title ?? ''),
      text,
    }) + '\n',
  )
}
out.end()
const n = missing + filler + stale
if (mode === 'all') console.log(`exported ${n} posts (all) → ${outFile}`)
else if (mode === 'src') console.log(`exported ${n} posts with src in [${srcs.join(', ')}] → ${outFile}`)
else
  console.log(
    `exported ${n} posts needing backfill (${missing} missing, ${filler} server filler, ${stale} stale file tier) → ${outFile}`,
  )
