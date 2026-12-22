#!/usr/bin/env node
/* Export existing post/message translations whose Japanese source references
   a canonical song title but whose English translation lacks that wiki
   romanized title (docs — song standardization).

   Output is a JSONL compatible with tools/gemma-translate.py:
     posts    {k:"<member_key>/<post_id>", kind:"post", title, text}
     messages {k:"<slug>/<msg_id>", kind:"message", at, type, text, target}
   For affected message slugs all neighbouring messages are included with
   target:false so the translator keeps its ±N context window. The result can
   be re-translated off-box and appended to translations/en.jsonl (+
   messages.jsonl); the viewer's file tier then mirrors it.

   Usage: node scripts/export-song-repair.mjs [out.jsonl] [options]
     --db <path>       search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --songs <path>    canonical song JSON (default: public/song-titles.json)
     --kind <post|message|all>  default all
     --member <keys>   comma-separated member keys (posts/messages)
     --site <site>     restrict to archive site
     --limit <n>       cap affected posts/messages exported
     --dry-run         report counts/samples without writing
     -h, --help        print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { loadSongRoster } from './songs.mjs'
import { missingSongTitles, findSongSpans } from './songs.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/export-song-repair.mjs [out.jsonl] [options]
  --db <path>       search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --songs <path>    canonical song JSON (default: public/song-titles.json)
  --kind <post|message|all>  default all
  --member <keys>   comma-separated member keys
  --site <site>     restrict to archive site
  --limit <n>       cap affected posts/messages exported
  --enriched        include current en/src + song refs for repair-song-variants.mjs
  --dry-run         report counts/samples without writing
  -h, --help        print this message`

const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    songs: path.join(VIEWER, 'public', 'song-titles.json'),
    out: 'song-repair.jsonl',
    kind: 'all',
    members: null,
    site: null,
    limit: 0,
    enriched: false,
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
    else if (a === '--songs') opts.songs = next()
    else if (a === '--out') opts.out = next()
    else if (a === '--kind') opts.kind = next()
    else if (a === '--member') {
      for (const k of String(next()).split(',').map((s) => s.trim()).filter(Boolean)) memberSet.add(k)
    } else if (a === '--site') opts.site = next()
    else if (a === '--limit') opts.limit = positiveInt(next(), '--limit')
    else if (a === '--enriched') opts.enriched = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!outSet) {
      opts.out = a
      outSet = true
    } else throw new Error(`unexpected argument: ${a}`)
  }
  if (!['post', 'message', 'all'].includes(opts.kind)) throw new Error('--kind must be post, message or all')
  if (memberSet.size) opts.members = [...memberSet]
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
    error(`export-song-repair: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!fs.existsSync(opts.db)) {
    error(`export-song-repair: search DB not found: ${opts.db}`)
    return 2
  }
  const songs = loadSongRoster(opts.songs)
  if (!songs.length) {
    error(`export-song-repair: no canonical songs loaded from ${opts.songs}`)
    return 2
  }
  const memberSet = opts.members ? new Set(opts.members.map(String)) : null
  const db = new DatabaseSync(opts.db, { readOnly: true })
  const affectedPosts = []
  const affectedMsgs = []
  const songStats = new Map()
  try {
    if (opts.kind === 'post' || opts.kind === 'all') {
      const sql = `SELECT p.member_key, p.post_id, p.site, p.title, p.body, p.at,
                          t.body_en, t.src
                   FROM posts p LEFT JOIN post_trans t ON t.post_rowid = p.rowid
                   WHERE trim(coalesce(p.title, '')) <> '' OR trim(coalesce(p.body, '')) <> ''`
      for (const row of db.prepare(sql).iterate()) {
        if (opts.site && row.site !== opts.site) continue
        if (memberSet && !memberSet.has(row.member_key)) continue
        const src = `${row.title ?? ''}\n${row.body ?? ''}`
        const hits = findSongSpans(src, songs, { site: row.site })
        if (!hits.length) continue
        const missing = missingSongTitles(src, row.body_en ?? '', songs, { site: row.site })
        if (!missing.length) continue
        for (const m of missing) {
          const st = songStats.get(m.title) ?? { title: m.title, posts: 0, messages: 0, sample: [] }
          st.posts++
          if (st.sample.length < 2)
            st.sample.push({ id: `${row.member_key}/${row.post_id}`, src: row.body_en?.slice(0, 220) ?? '' })
          songStats.set(m.title, st)
        }
        const rec = {
          member_key: row.member_key,
          post_id: row.post_id,
          site: row.site,
          title: String(row.title ?? ''),
          body: String(row.body ?? '').trim(),
          missing: missing.map((m) => m.title),
        }
        if (opts.enriched) {
          rec.en = String(row.body_en ?? '')
          rec.src = row.src ?? 'gemma4'
          rec.refs = missing.map((m) => {
            const sp = hits.find((h) => h.song.title === m.title)
            const i = sp?.start ?? 0
            return {
              title: m.title,
              alias: m.alias,
              ctx: src.slice(Math.max(0, i - 70), (sp?.end ?? i) + 110).replace(/\s+/g, ' '),
            }
          })
        }
        affectedPosts.push(rec)
      }
    }
    if (opts.kind === 'message' || opts.kind === 'all') {
      const sql = `SELECT m.slug, m.msg_id, m.site, m.at, m.type, m.text,
                          t.body_en, t.src
                   FROM messages m LEFT JOIN message_trans t ON t.message_rowid = m.rowid`
      for (const row of db.prepare(sql).iterate()) {
        if (opts.site && row.site !== opts.site) continue
        if (memberSet && !memberSet.has(row.slug)) continue
        const src = String(row.text ?? '')
        if (!src.trim()) continue
        const missing = missingSongTitles(src, row.body_en ?? '', songs, { site: row.site })
        if (!missing.length) continue
        for (const m of missing) {
          const st = songStats.get(m.title) ?? { title: m.title, posts: 0, messages: 0, sample: [] }
          st.messages++
          if (st.sample.length < 2)
            st.sample.push({ id: `${row.slug}/${row.msg_id}`, src: row.body_en?.slice(0, 220) ?? '' })
          songStats.set(m.title, st)
        }
        const mrec = { slug: row.slug, msg_id: row.msg_id, site: row.site, at: row.at, type: row.type, text: src }
        if (opts.enriched) {
          const spans = findSongSpans(src, songs, { site: row.site })
          mrec.en = String(row.body_en ?? '')
          mrec.src = row.src ?? 'gemma4'
          mrec.refs = missing.map((m) => {
            const sp = spans.find((h) => h.song.title === m.title)
            const i = sp?.start ?? 0
            return {
              title: m.title,
              alias: m.alias,
              ctx: src.slice(Math.max(0, i - 60), (sp?.end ?? i) + 90).replace(/\s+/g, ' '),
            }
          })
        }
        affectedMsgs.push(mrec)
      }
    }
    const workPosts = opts.limit > 0 ? affectedPosts.slice(0, opts.limit) : affectedPosts
    const workMsgs = opts.limit > 0 ? affectedMsgs.slice(0, opts.limit) : affectedMsgs
    const top = [...songStats.values()].sort((a, b) => b.posts + b.messages - (a.posts + a.messages) || a.title.localeCompare(b.title))
    log(
      `export-song-repair: ${workPosts.length} post(s), ${workMsgs.length} message(s) need song re-translation` +
        (opts.limit ? ` (capped from ${affectedPosts.length}/${affectedMsgs.length})` : ''),
    )
    if (opts.dryRun) {
      for (const st of top.slice(0, 25)) log(`  ${st.posts}p/${st.messages}m  ${st.title}`)
      return 0
    }
    if (!workPosts.length && !workMsgs.length) {
      log('export-song-repair: nothing to export')
      return 0
    }
    if (opts.out !== '-') fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true })
    const out = opts.out === '-' ? process.stdout : fs.openSync(opts.out, 'w')
    const write = (line) => {
      if (opts.out === '-') process.stdout.write(`${line}\n`)
      else fs.writeSync(out, `${line}\n`)
    }
    try {
      for (const p of workPosts) {
        write(
          JSON.stringify({
            k: `${p.member_key}/${p.post_id}`,
            kind: 'post',
            title: p.title,
            text: p.body,
            ...(opts.enriched ? { en: p.en, src: p.src, refs: p.refs } : {}),
          }),
        )
      }
      if (workMsgs.length) {
        const affectedKeys = new Set(workMsgs.map((m) => `${m.slug}/${m.msg_id}`))
        const slugSet = new Set(workMsgs.map((m) => m.slug))
        const all = []
        const msgSql = `SELECT slug, msg_id, site, at, type, text FROM messages ORDER BY at, msg_id`
        for (const row of db.prepare(msgSql).iterate()) {
          if (!slugSet.has(row.slug)) continue
          if (opts.site && row.site !== opts.site) continue
          if (memberSet && !memberSet.has(row.slug)) continue
          all.push(row)
        }
        all.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')) || Number(a.msg_id) - Number(b.msg_id))
        for (const row of all) {
          const key = `${row.slug}/${row.msg_id}`
          const target = affectedKeys.has(key)
          if (!target && !affectedKeys.has(key)) {
            // context-only neighbour
          }
          const mAffected = workMsgs.find((m) => `${m.slug}/${m.msg_id}` === key)
          write(
            JSON.stringify({
              k: key,
              kind: 'message',
              at: row.at ?? null,
              type: row.type ?? 'text',
              text: String(row.text ?? ''),
              target,
              ...(opts.enriched && target
                ? { en: mAffected?.en ?? '', src: mAffected?.src ?? 'gemma4', refs: mAffected?.refs ?? [] }
                : {}),
            }),
          )
        }
      }
    } finally {
      if (opts.out !== '-') fs.closeSync(out)
    }
    if (opts.out !== '-') log(`export-song-repair: wrote JSONL → ${opts.out}`)
    return 0
  } catch (e) {
    error(`export-song-repair: ${e.message}`)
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
