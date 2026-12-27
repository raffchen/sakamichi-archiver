#!/usr/bin/env node
/* Targeted song-title repair for existing monthly digests / member cards.

   After translations are canonicalized, existing summaries/cards may still
   carry the old translated song-title variants. Instead of re-running the
   expensive full digest/card generation, ask the model for the exact phrase
   each existing summary/card used for a song referenced by its source posts,
   then substitute the canonical wiki page title in-place. Rows without any
   source songs are skipped; failures are logged for a full regenerate pass.
   Unchanged rows keep their src/prompt/input_hash; only the prose is patched.
   Notables are pruned deterministically after digest updates; affected
   notable months regenerate their prose via generate-notables.mjs.

   Usage: node scripts/repair-digest-songs.mjs [options]
     --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --songs <path>     canonical song JSON (default: public/song-titles.json)
     --url <endpoint>   chat-completions URL (default: $TRANSLATE_URL)
     --concurrency <n>  in-flight requests (default: 4)
     --kind <digest|card|all>  default all
     --limit <n>        cap rows this run
     --state <file>     resumable completed-keys log (optional)
     --export <file>    write candidate jobs JSONL for local model repair (no calls)
     --import <file>    import locally repaired job fields back into the DB
     --dry-run          report candidates without calling the model
     -h, --help         print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { chatCompletion } from './digest-llm.mjs'
import { mapPool } from './pool.mjs'
import { canonicalSongsInText, loadSongRoster } from './songs.mjs'
import { replaceVariantPhrase } from './repair-song-variants.mjs'
import { syncNotableMonths } from './notables.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/repair-digest-songs.mjs [options]
  --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --songs <path>     canonical song JSON (default: public/song-titles.json)
  --url <endpoint>   chat-completions URL (default: $TRANSLATE_URL)
  --concurrency <n>  in-flight requests (default: 4)
  --kind <digest|card|all>  default all
  --limit <n>        cap rows this run
  --state <file>     resumable completed-keys log (optional)
  --dry-run          report candidates without calling the model
  -h, --help         print this message`

const VARIANTS_SCHEMA = {
  type: 'object',
  properties: {
    variants: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, phrase: { type: 'string' } },
        required: ['title', 'phrase'],
        additionalProperties: false,
      },
    },
  },
  required: ['variants'],
  additionalProperties: false,
}

export const SYSTEM_DIGEST =
  'You identify translated song-title variants in an existing English monthly summary of Japanese idol blog posts. ' +
  'You are given the summary text and canonical romanized wiki titles of songs referenced in its source posts, ' +
  'each with the Japanese title and a snippet of the source post. For EVERY listed canonical title, return the ' +
  'exact English phrase the SUMMARY uses for that song if the summary mentions it. If the summary already uses the ' +
  'canonical title, or does not mention that song, return an empty phrase. Copy the phrase exactly as it appears in ' +
  'the summary. Return only the JSON object.'

export const SYSTEM_CARD =
  'You identify translated song-title variants in an existing English member profile card for a Japanese idol blog archive. ' +
  'You are given the card text and canonical romanized wiki titles of songs referenced in the member posts, each with the ' +
  'Japanese title and a snippet of the source post. For EVERY listed canonical title, return the exact English phrase the ' +
  'CARD uses for that song if the card mentions it. If the card already uses the canonical title, or does not mention ' +
  'that song, return an empty phrase. Copy the phrase exactly as it appears in the card. Return only the JSON object.'

export function jobText(job) {
  if (job.kind === 'digest') return digestTextFieldList(job.fields).join('\n')
  return cardTextList(job.fields).join('\n')
}

export function buildJobMessages(job) {
  const lines = (job.refs ?? [])
    .map((r) => `- Japanese ${r.alias} -> canonical title "${r.title}"\n  source context: ${r.ctx}`)
    .join('\n')
  return [
    { role: 'system', content: job.kind === 'digest' ? SYSTEM_DIGEST : SYSTEM_CARD },
    { role: 'user', content: `${job.kind === 'digest' ? 'Summary' : 'Card'} text:\n${jobText(job)}\n\nSong references:\n${lines}` },
  ]
}

/** Apply model variants to an exported job's fields in place. */
export function applyVariantsToJob(job, variants) {
  const map = new Map((variants ?? []).map((v) => [String(v.title || ''), cleanPhrase(v.phrase)]))
  let changed = false
  for (const ref of job.refs ?? []) {
    const phrase = map.get(ref.title) ?? ''
    if (!phrase || phrase === ref.title) continue
    const n =
      job.kind === 'digest'
        ? replaceInDigest(job.fields, phrase, ref.title)
        : replaceInCard(job.fields, phrase, ref.title)
    if (!n) return { changed, error: `phrase not found for ${ref.title}: ${phrase}` }
    changed = true
    if (!jobText(job).includes(ref.title)) return { changed, error: `canonical still absent for ${ref.title}` }
  }
  return { changed, error: null }
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    songs: path.join(VIEWER, 'public', 'song-titles.json'),
    url: env.TRANSLATE_URL || '',
    concurrency: Math.max(1, Number(env.TRANSLATE_CONCURRENCY ?? 4) || 4),
    kind: 'all',
    limit: 0,
    state: '',
    exportFile: '',
    importFile: '',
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
    else if (a === '--url') opts.url = next()
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Number(next()) || 4)
    else if (a === '--kind') opts.kind = next()
    else if (a === '--limit') opts.limit = Math.max(0, Number(next()) || 0)
    else if (a === '--state') opts.state = next()
    else if (a === '--export') opts.exportFile = next()
    else if (a === '--import') opts.importFile = next()
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (!['digest', 'card', 'all'].includes(opts.kind)) throw new Error('--kind must be digest, card or all')
  return opts
}

export function makeRefs(source, songs) {
  const found = canonicalSongsInText(source, songs)
  const refs = []
  for (const song of found) {
    let idx = source.indexOf(song.title)
    if (idx < 0) {
      for (const jp of song.jp ?? []) {
        idx = source.indexOf(jp)
        if (idx >= 0) break
      }
    }
    if (idx < 0) idx = 0
    const len = source.startsWith(song.title, idx) ? song.title.length : 1
    refs.push({
      title: song.title,
      alias: song.jp?.[0] ?? song.title,
      ctx: source.slice(Math.max(0, idx - 70), idx + len + 110).replace(/\s+/g, ' '),
    })
  }
  return refs
}

export function digestTextFieldList(fields) {
  const out = [fields.title, fields.summary]
  for (const b of fields.bullets ?? []) out.push(b.text)
  for (const n of fields.notable ?? []) out.push(n.blurb)
  return out.map((s) => String(s ?? ''))
}

export function replaceInDigest(fields, phrase, canonical) {
  let total = 0
  const r1 = replaceVariantPhrase(fields.title, phrase, canonical)
  fields.title = r1.text
  total += r1.n
  const r2 = replaceVariantPhrase(fields.summary, phrase, canonical)
  fields.summary = r2.text
  total += r2.n
  for (const b of fields.bullets ?? []) {
    const r = replaceVariantPhrase(b.text, phrase, canonical)
    b.text = r.text
    total += r.n
  }
  for (const n of fields.notable ?? []) {
    const r = replaceVariantPhrase(n.blurb, phrase, canonical)
    n.blurb = r.text
    total += r.n
  }
  return total
}

export function cardTextList(card) {
  const out = []
  for (const items of Object.values(card?.sections ?? {})) {
    if (!Array.isArray(items)) continue
    for (const it of items) out.push(String(it?.text ?? ''))
  }
  return out
}

export function replaceInCard(card, phrase, canonical) {
  let total = 0
  for (const items of Object.values(card?.sections ?? {})) {
    if (!Array.isArray(items)) continue
    for (const it of items) {
      const r = replaceVariantPhrase(it.text, phrase, canonical)
      it.text = r.text
      total += r.n
    }
  }
  return total
}

export function cleanPhrase(raw) {
  return String(raw ?? '').trim().replace(/^["'“”](.*)["'“”]$/s, '$1').trim()
}

/** Pure application for unit tests: returns {changed, error} and mutates fields. */
export function applyDigestVariants(fields, refs, variants) {
  const map = new Map((variants ?? []).map((v) => [String(v.title || ''), cleanPhrase(v.phrase)]))
  let changed = false
  for (const ref of refs) {
    const phrase = map.get(ref.title) ?? ''
    if (!phrase) {
      if (!digestTextFieldList(fields).some((t) => t.includes(ref.title))) continue
      continue
    }
    if (phrase === ref.title) continue
    const n = replaceInDigest(fields, phrase, ref.title)
    if (!n) return { changed, error: `phrase not found for ${ref.title}: ${phrase}` }
    changed = true
    if (!digestTextFieldList(fields).some((t) => t.includes(ref.title)))
      return { changed, error: `canonical still absent for ${ref.title}` }
  }
  return { changed, error: null }
}

async function repairOne(row, { kind, endpoint, songs, store, call, now }) {
  let refs
  let fields
  let getText
  let replaceFn
  let system
  if (kind === 'digest') {
    const posts = store.digestBucketPosts(row.member_key, row.month)
    refs = makeRefs(posts.map((p) => String(p.en ?? '')).join('\n'), songs)
    if (!refs.length) return { refs: 0, changed: false, skipped: true }
    fields = {
      title: row.title ?? '',
      summary: row.summary ?? '',
      bullets: (row.bullets ?? []).map((b) => ({ ...b, post_ids: [...(b.post_ids ?? [])] })),
      notable: (row.notable ?? []).map((n) => ({ ...n })),
    }
    getText = () => digestTextFieldList(fields).join('\n')
    replaceFn = (phrase, canonical) => replaceInDigest(fields, phrase, canonical)
    system = SYSTEM_DIGEST
  } else {
    const digests = store.listDigests({ memberKey: row.member_key })
    const source = digests
      .map((d) =>
        store
          .digestBucketPosts(d.member_key, d.month)
          .map((p) => String(p.en ?? ''))
          .join('\n'),
      )
      .join('\n')
    refs = makeRefs(source, songs)
    if (!refs.length) return { refs: 0, changed: false, skipped: true }
    fields = row.card
    getText = () => cardTextList(fields).join('\n')
    replaceFn = (phrase, canonical) => replaceInCard(fields, phrase, canonical)
    system = SYSTEM_CARD
  }
  const baseRefs = refs
  const text = getText()
  const lines = refs
    .map((r) => `- Japanese ${r.alias} -> canonical title "${r.title}"\n  source context: ${r.ctx}`)
    .join('\n')
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: `${kind === 'digest' ? 'Summary' : 'Card'} text:\n${text}\n\nSong references:\n${lines}` },
  ]
  const raw = await call(endpoint, messages, { maxTokens: 500, timeoutMs: 600000, schema: VARIANTS_SCHEMA })
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { refs: refs.length, changed: false, error: 'invalid JSON response' }
  }
  const map = new Map((parsed.variants ?? []).map((v) => [String(v.title || ''), cleanPhrase(v.phrase)]))
  let changed = false
  for (const ref of baseRefs) {
    const phrase = map.get(ref.title) ?? ''
    if (!phrase || phrase === ref.title) continue
    const n = replaceFn(phrase, ref.title)
    if (!n) return { refs: refs.length, changed, error: `phrase not found for ${ref.title}: ${phrase}` }
    changed = true
    if (!getText().includes(ref.title)) return { refs: refs.length, changed, error: `canonical still absent for ${ref.title}` }
  }
  return { refs: refs.length, changed, skipped: false, fields }
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a), call = chatCompletion, now = () => new Date().toISOString() } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`repair-digest-songs: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!opts.dryRun && !opts.url) {
    error('repair-digest-songs: no model URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  if (!fs.existsSync(opts.db)) {
    error(`repair-digest-songs: search DB not found: ${opts.db}`)
    return 2
  }
  const songs = loadSongRoster(opts.songs)
  if (!songs.length) {
    error(`repair-digest-songs: no canonical songs loaded from ${opts.songs}`)
    return 2
  }
  const store = openDigestStore(opts.db, (m) => error(m))
  if (!store) {
    error('repair-digest-songs: could not open the search DB')
    return 1
  }
  try {
    const done = new Set()
    if (opts.state && fs.existsSync(opts.state)) {
      for (const l of fs.readFileSync(opts.state, 'utf8').split('\n')) {
        if (!l.trim()) continue
        try {
          done.add(JSON.parse(l).id)
        } catch {
          /* ignore torn line */
        }
      }
    }
    const jobs = []
    if (opts.kind === 'digest' || opts.kind === 'all') {
      for (const row of store.listDigests()) {
        const id = `digest:${row.member_key}/${row.month}`
        if (!done.has(id)) jobs.push({ id, kind: 'digest', row })
      }
    }
    if (opts.kind === 'card' || opts.kind === 'all') {
      for (const meta of store.cardsRows()) {
        const row = store.getCard(meta.member_key)
        if (!row) continue
        const id = `card:${row.member_key}`
        if (!done.has(id)) jobs.push({ id, kind: 'card', row })
      }
    }
    if (opts.exportFile) {
      const outRows = []
      for (const job of jobs) {
        if (job.kind === 'digest') {
          const refs = makeRefs(store.digestBucketPosts(job.row.member_key, job.row.month).map((p) => p.en ?? '').join('\n'), songs)
          if (!refs.length) continue
          const fields = {
            title: job.row.title ?? '',
            summary: job.row.summary ?? '',
            bullets: (job.row.bullets ?? []).map((b) => ({ ...b, post_ids: [...(b.post_ids ?? [])] })),
            notable: (job.row.notable ?? []).map((n) => ({ ...n })),
          }
          outRows.push({ id: job.id, kind: 'digest', member_key: job.row.member_key, month: job.row.month, refs, fields })
        } else {
          const digests = store.listDigests({ memberKey: job.row.member_key })
          const source = digests
            .map((d) => store.digestBucketPosts(d.member_key, d.month).map((p) => p.en ?? '').join('\n'))
            .join('\n')
          const refs = makeRefs(source, songs)
          if (!refs.length) continue
          outRows.push({ id: job.id, kind: 'card', member_key: job.row.member_key, refs, fields: job.row.card })
        }
        if (opts.limit > 0 && outRows.length >= opts.limit) break
      }
      fs.mkdirSync(path.dirname(path.resolve(opts.exportFile)), { recursive: true })
      fs.writeFileSync(opts.exportFile, outRows.map((r) => JSON.stringify(r)).join('\n') + (outRows.length ? '\n' : ''))
      log(`repair-digest-songs: exported ${outRows.length} candidate job(s) → ${opts.exportFile}`)
      return 0
    }
    if (opts.importFile) {
      if (!fs.existsSync(opts.importFile)) {
        error(`repair-digest-songs: import file not found: ${opts.importFile}`)
        return 2
      }
      let imported = 0
      let digestsUpdated = 0
      let failed = 0
      for (const line of fs.readFileSync(opts.importFile, 'utf8').split('\n')) {
        if (!line.trim()) continue
        let rec
        try {
          rec = JSON.parse(line)
        } catch {
          failed++
          continue
        }
        try {
          if (rec.kind === 'digest') {
            const existing = store.getDigest(rec.member_key, rec.month)
            if (!existing) throw new Error('digest row missing')
            store.upsertDigest({
              ...existing,
              title: rec.fields.title,
              summary: rec.fields.summary,
              bullets: rec.fields.bullets,
              notable: rec.fields.notable,
              generated_at: now(),
            })
            digestsUpdated++
          } else if (rec.kind === 'card') {
            store.updateCardContent({ member_key: rec.member_key, card: rec.fields, generated_at: now() })
          } else {
            throw new Error(`unknown kind ${rec.kind}`)
          }
          imported++
        } catch (e) {
          failed++
          error(`! import ${rec.id ?? rec.member_key}: ${e.message}`)
        }
      }
      let notables = ''
      if (digestsUpdated) {
        const ns = syncNotableMonths(store)
        notables = `; notables ${ns.months} month(s) -${ns.pruned} pruned (regenerate stale months with generate-notables.mjs)`
      }
      log(`repair-digest-songs: imported ${imported} row(s) (${failed} failed)${notables}`)
      return failed ? 1 : 0
    }
    const work = opts.limit > 0 ? jobs.slice(0, opts.limit) : jobs
    if (opts.dryRun) {
      let withRefs = 0
      const samples = []
      for (const job of work) {
        let refs
        if (job.kind === 'digest') {
          refs = makeRefs(store.digestBucketPosts(job.row.member_key, job.row.month).map((p) => p.en ?? '').join('\n'), songs)
        } else {
          const digests = store.listDigests({ memberKey: job.row.member_key })
          const source = digests
            .map((d) => store.digestBucketPosts(d.member_key, d.month).map((p) => p.en ?? '').join('\n'))
            .join('\n')
          refs = makeRefs(source, songs)
        }
        if (refs.length) {
          withRefs++
          if (samples.length < 5) samples.push({ id: job.id, refs: refs.map((r) => r.title).slice(0, 6) })
        }
      }
      log(`repair-digest-songs: ${withRefs}/${work.length} candidate row(s) have source songs`)
      for (const s of samples) log(`  ${s.id}: ${s.refs.join(', ')}`)
      return 0
    }
    if (!work.length) {
      log('repair-digest-songs: nothing to do')
      return 0
    }
    log(`repair-digest-songs: scanning ${work.length} row(s)`)
    let changed = 0
    let scanned = 0
    let failed = 0
    const stateStream = opts.state
      ? fs.createWriteStream(opts.state, { flags: 'a' })
      : null
    const record = (obj) => {
      if (stateStream) stateStream.write(`${JSON.stringify(obj)}\n`)
    }
    for await (const { item: job, res: out, error: err } of mapPool(work, opts.concurrency, async (job) => {
      const r = await repairOne(job.row, { kind: job.kind, endpoint: opts.url, songs, store, call, now })
      if (!r.error && !r.dryRun) {
        if (!r.skipped && r.changed) {
          if (job.kind === 'digest') {
            store.upsertDigest({
              ...job.row,
              title: r.fields.title,
              summary: r.fields.summary,
              bullets: r.fields.bullets,
              notable: r.fields.notable,
              generated_at: now(),
            })
          } else {
            store.updateCardContent({ member_key: job.row.member_key, card: r.fields, generated_at: now() })
          }
        }
      }
      return r
    })) {
      scanned++
      if (err || out?.error) {
        failed++
        const msg = String(err?.message ?? out?.error ?? 'failed').slice(0, 180)
        error(`! ${job.id}: ${msg}`)
        record({ id: job.id, ok: false, error: msg })
      } else {
        if (out?.changed) changed++
        record({ id: job.id, ok: true, changed: Boolean(out?.changed), refs: out?.refs ?? 0 })
        if (scanned % 25 === 0) log(`  ${scanned}/${work.length} (${changed} changed, ${failed} failed)`)
      }
    }
    if (stateStream) stateStream.end()
    log(`repair-digest-songs: ${changed} row(s) changed, ${failed} failed, ${scanned} scanned`)
    if (changed > 0) {
      try {
        const ns = syncNotableMonths(store)
        log(`notables: ${ns.months} month(s), -${ns.pruned} pruned — stale months regenerate via generate-notables.mjs`)
      } catch (e) {
        error(`! notables sync: ${e.message}`)
      }
    }
    return failed ? 1 : 0
  } catch (e) {
    error(`repair-digest-songs: ${e.message}`)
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
if (isMain) {
  runCli(process.argv.slice(2)).then((c) => {
    process.exitCode = c
  })
}
