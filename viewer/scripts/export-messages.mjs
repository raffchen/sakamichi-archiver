/* Export the message corpus for off-box translation (search-db.md §7 item 8).
   Writes JSONL { k: "<slug>/<msg_id>", text } for every text-bearing message,
   keyed exactly like the viewer's translation loader expects. Feed this to
   the same Gemma pipeline used for the posts backfill and drop the result
   ({ k, en } lines) at ./translations/messages.jsonl — the boot build
   mirrors it into message_trans, where file rows win over the FuguMT filler.

   Usage: node scripts/export-messages.mjs [out.jsonl]
   Reads MEDIA_DIR (defaults to ../media relative to this script). */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')
const MEDIA = process.env.MEDIA_DIR ?? path.join(VIEWER, 'media')
const OUT = process.argv[2] ?? 'messages-export.jsonl'

// slug discovery mirrors build-index.mjs: group-first layout
// media/<site>/messages/<slug>/_messages.json, plus the legacy flat
// media/<slug>/_messages.json
const slugDirs = new Map() // slug -> dir (dedup: DB keys messages by slug alone)
for (const d of fs.readdirSync(MEDIA, { withFileTypes: true })) {
  if (!d.isDirectory()) continue
  const dir = path.join(MEDIA, d.name)
  if (fs.existsSync(path.join(dir, '_messages.json'))) slugDirs.set(d.name, dir)
  const msgs = path.join(dir, 'messages')
  if (fs.existsSync(msgs)) {
    for (const s of fs.readdirSync(msgs, { withFileTypes: true })) {
      if (s.isDirectory() && fs.existsSync(path.join(msgs, s.name, '_messages.json')))
        slugDirs.set(s.name, path.join(msgs, s.name))
    }
  }
}

const out = fs.createWriteStream(OUT)
let n = 0
for (const [slug, dir] of slugDirs) {
  let messages = null
  try {
    messages = JSON.parse(fs.readFileSync(path.join(dir, '_messages.json'), 'utf8'))
  } catch {
    console.error(`  ! ${slug}: unreadable _messages.json — skipped`)
    continue
  }
  if (!Array.isArray(messages)) continue
  for (const m of messages) {
    const text = String(m.text ?? '').trim()
    if (text.length < 2) continue // matches the filler's floor: no retrieval value
    out.write(JSON.stringify({ k: `${slug}/${m.id}`, text }) + '\n')
    n++
  }
}
out.end()
console.log(`exported ${n} messages from ${slugDirs.size} slugs → ${OUT}`)
