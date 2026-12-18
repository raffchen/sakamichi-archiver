/* Export the message corpus for off-box translation (search-db.md §7 item 8).
   Writes JSONL { k: "<slug>/<msg_id>", kind, at, type, text } for every message
   of a slug, chronologically, keyed exactly like the viewer's translation
   loader expects. Feed this to the same Gemma pipeline used for the posts
   backfill and drop the result ({ k, en } lines) at ./translations/messages.jsonl
   — the boot build mirrors it into message_trans, where file rows win over
   the FuguMT filler.

   Every message is exported, including media-only and sub-2-char rows: the
   translator only targets rows with >= 2 chars of text, but the rest are the
   context window — a burst message reads very differently next to the photo
   or 「ん」 it followed. `at` keeps the per-slug chronological order explicit
   (the tool sorts on it; _messages.json is already ordered).

   Usage: node scripts/export-messages.mjs [out.jsonl]
   Reads MEDIA_DIR (defaults to ../media relative to this script). */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')
const MEDIA = process.env.MEDIA_DIR ?? path.join(VIEWER, 'media')
const OUT = process.argv[2] ?? 'messages-export.jsonl'
const JAPANESE_RE = /[\u3041-\u3096\u30a1-\u30fa\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9d]/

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
let targets = 0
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
    // count like the Python client (code points, not UTF-16 units): an
    // emoji-only message is one character and stays context, not a target.
    // The client also skips no-Japanese rows (URLs/ASCII/emoji/numerals).
    if ([...text].length >= 2 && JAPANESE_RE.test(text)) targets++
    out.write(JSON.stringify({
      k: `${slug}/${m.id}`,
      kind: 'message',
      at: m.published_at ?? null,
      type: m.type ?? 'text',
      text,
    }) + '\n')
    n++
  }
}
out.end()
console.log(`exported ${n} messages (${targets} translatable, ${n - targets} context-only) from ${slugDirs.size} slugs → ${OUT}`)
