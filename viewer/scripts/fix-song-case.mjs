#!/usr/bin/env node
/* Deterministic case-only canonicalization of existing translations.

   For songs detected in the Japanese source, if the stored English already
   contains that title case-insensitively but with different casing (e.g.
   "Suki ni naru Crescendo" vs canonical "Suki ni Naru Crescendo"), rewrite
   just those occurrences to the exact wiki page title and write {k, en, src}
   JSONL for the translation file tier. This avoids re-translating posts whose
   only problem is capitalization; genuine variants stay for the LLM repair
   pass (export-song-repair.mjs).

   Usage: node scripts/fix-song-case.mjs [options]
     --db <path>       search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --songs <path>    canonical song JSON (default: public/song-titles.json)
     --kind <post|message|all>  default all
     --posts-out <file>  (default: song-case-posts.jsonl)
     --messages-out <file> (default: song-case-messages.jsonl)
     --dry-run         report only, write nothing
     -h, --help        print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { findSongsInJapanese, loadSongRoster } from './songs.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')
const WORD_RE = /[A-Za-z0-9_]/

export const USAGE = `Usage: node scripts/fix-song-case.mjs [options]
  --db <path>            search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --songs <path>         canonical song JSON (default: public/song-titles.json)
  --kind <post|message|all>  default all
  --posts-out <file>     output JSONL for post corrections (default: song-case-posts.jsonl)
  --messages-out <file>  output JSONL for message corrections (default: song-case-messages.jsonl)
  --dry-run              report only, write nothing
  -h, --help             print this message`

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/* Single short English words (Under, Intro, Cool, …) are too likely to be
   ordinary prose in a case-insensitive replacement; require a multi-word
   title, >=8 chars, or non-letter punctuation/length to be eligible. */
export function caseFixEligibleTitle(title) {
  const t = String(title ?? '').trim()
  if (!t) return false
  if (/\s/.test(t)) return true
  const core = t.replace(/[^A-Za-z0-9]/g, '')
  return core.length >= 8
}

/** Replace case-insensitive occurrences of one title with its canonical form. */
export function canonicalizeTitleCase(text, title) {
  if (!text || !title || !caseFixEligibleTitle(title)) return { text: String(text ?? ''), n: 0 }
  const re = new RegExp(escapeRe(title), 'gi')
  const src = String(text)
  const matches = []
  for (const m of src.matchAll(re)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    if (m[0] === title) continue
    if (WORD_RE.test(m[0][0]) && start > 0 && WORD_RE.test(src[start - 1])) continue
    if (WORD_RE.test(m[0][m[0].length - 1]) && end < src.length && WORD_RE.test(src[end])) continue
    matches.push([start, end])
  }
  if (!matches.length) return { text: src, n: 0 }
  let out = src
  for (let i = matches.length - 1; i >= 0; i--) {
    const [start, end] = matches[i]
    out = out.slice(0, start) + title + out.slice(end)
  }
  return { text: out, n: matches.length }
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    songs: path.join(VIEWER, 'public', 'song-titles.json'),
    kind: 'all',
    postsOut: 'song-case-posts.jsonl',
    messagesOut: 'song-case-messages.jsonl',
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
    else if (a === '--songs') opts.songs = next()
    else if (a === '--kind') opts.kind = next()
    else if (a === '--posts-out') opts.postsOut = next()
    else if (a === '--messages-out') opts.messagesOut = next()
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (!['post', 'message', 'all'].includes(opts.kind)) throw new Error('--kind must be post, message or all')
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
    error(`fix-song-case: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!fs.existsSync(opts.db)) {
    error(`fix-song-case: search DB not found: ${opts.db}`)
    return 2
  }
  const songs = loadSongRoster(opts.songs)
  if (!songs.length) {
    error(`fix-song-case: no canonical songs loaded from ${opts.songs}`)
    return 2
  }
  const db = new DatabaseSync(opts.db, { readOnly: true })
  const postRows = []
  const msgRows = []
  const stats = new Map()
  const bump = (title) => {
    const st = stats.get(title) ?? { title, posts: 0, messages: 0 }
    stats.set(title, st)
  }
  try {
    if (opts.kind === 'post' || opts.kind === 'all') {
      const sql = `SELECT p.member_key, p.post_id, p.site, p.title, p.body, t.src, t.body_en
                   FROM post_trans t JOIN posts p ON p.rowid = t.post_rowid`
      for (const row of db.prepare(sql).iterate()) {
        const en = String(row.body_en ?? '')
        if (!en) continue
        const src = `${row.title ?? ''}\n${row.body ?? ''}`
        const hits = findSongsInJapanese(src, songs, { site: row.site })
        let out = en
        const changedTitles = []
        for (const hit of hits) {
          const { text, n } = canonicalizeTitleCase(out, hit.song.title)
          if (n) {
            out = text
            changedTitles.push(hit.song.title)
            const st = stats.get(hit.song.title) ?? { title: hit.song.title, posts: 0, messages: 0 }
            st.posts++
            stats.set(hit.song.title, st)
          }
        }
        if (out !== en) postRows.push({ k: `${row.member_key}/${row.post_id}`, en: out, src: row.src ?? 'gemma4', titles: changedTitles })
      }
    }
    if (opts.kind === 'message' || opts.kind === 'all') {
      const sql = `SELECT m.slug, m.msg_id, m.site, m.text, t.src, t.body_en
                   FROM message_trans t JOIN messages m ON m.rowid = t.message_rowid`
      for (const row of db.prepare(sql).iterate()) {
        const en = String(row.body_en ?? '')
        if (!en) continue
        const hits = findSongsInJapanese(String(row.text ?? ''), songs, { site: row.site })
        let out = en
        const changedTitles = []
        for (const hit of hits) {
          const { text, n } = canonicalizeTitleCase(out, hit.song.title)
          if (n) {
            out = text
            changedTitles.push(hit.song.title)
            const st = stats.get(hit.song.title) ?? { title: hit.song.title, posts: 0, messages: 0 }
            st.messages++
            stats.set(hit.song.title, st)
          }
        }
        if (out !== en) msgRows.push({ k: `${row.slug}/${row.msg_id}`, en: out, src: row.src ?? 'gemma4', titles: changedTitles })
      }
    }
    const top = [...stats.values()].sort((a, b) => b.posts + b.messages - (a.posts + a.messages) || a.title.localeCompare(b.title))
    log(`fix-song-case: ${postRows.length} post(s), ${msgRows.length} message(s) need case-only normalization`)
    if (opts.dryRun) {
      for (const st of top.slice(0, 30)) log(`  ${st.posts}p/${st.messages}m  ${st.title}`)
      return 0
    }
    if (postRows.length) {
      fs.mkdirSync(path.dirname(path.resolve(opts.postsOut)), { recursive: true })
      fs.writeFileSync(
        opts.postsOut,
        postRows.map((r) => JSON.stringify({ k: r.k, en: r.en, src: r.src })).join('\n') + '\n',
      )
    }
    if (msgRows.length) {
      fs.mkdirSync(path.dirname(path.resolve(opts.messagesOut)), { recursive: true })
      fs.writeFileSync(
        opts.messagesOut,
        msgRows.map((r) => JSON.stringify({ k: r.k, en: r.en, src: r.src })).join('\n') + '\n',
      )
    }
    log(`fix-song-case: wrote ${postRows.length} post(s) → ${opts.postsOut}, ${msgRows.length} message(s) → ${opts.messagesOut}`)
    return 0
  } catch (e) {
    error(`fix-song-case: ${e.message}`)
    return 1
  } finally {
    db.close()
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
