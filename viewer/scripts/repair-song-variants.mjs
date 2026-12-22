#!/usr/bin/env node
/* Targeted song-title repair for existing translations.

   Instead of re-translating a whole affected post (minutes of GPU per long
   post), ask the local model only for the exact phrase the old translation
   used for each missing canonical song title, then substitute that phrase
   with the canonical wiki title in-place. The rest of the existing (often
   26B) translation is preserved. Failures are logged for a full
   gemma-translate.py retranslation pass; the output JSONL is resumable and
   directly appendable to the translation file tier.

   Input rows (see export-song-repair / enriched audit): {k, kind, en, src,
   refs:[{title, alias, ctx}]} where en is the current translation.
   Output: {k, en, src, kind} JSONL; failures: <out>.fail.jsonl.

   Usage: node scripts/repair-song-variants.mjs <input.jsonl> <output.jsonl> [options]
     --endpoint <url>   chat-completions URL (default: $TRANSLATE_URL or local llama-server)
     --concurrency <n>  in-flight calls (default 4)
     --limit <n>        cap rows this run (smoke tests)
     --retries <n>      attempts per row (default 2)
     -h, --help         print this message */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chatCompletion } from './digest-llm.mjs'

const WORD_RE = /[A-Za-z0-9_]/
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
const SYSTEM =
  'You identify translated song-title variants in an existing English translation of a Japanese idol blog post. ' +
  'You are given the full English translation and Japanese source snippets for song titles, each with its canonical ' +
  'romanized wiki title. For EVERY listed canonical title, return the exact English phrase the existing translation ' +
  'used for that song. If the translation already uses the canonical title, or does not mention that song, return an ' +
  'empty phrase. Copy the phrase exactly as it appears in the translation (do not clean it up). Return only the JSON object.'

export function replacementRegex(phrase) {
  /* exact-case replacement preserves ordinary lowercase words elsewhere */
  return new RegExp(String(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
}

/** Replace every bounded occurrence of the old phrase with the canonical title. */
export function replaceVariantPhrase(en, phrase, canonical) {
  const src = String(en ?? '')
  const p = String(phrase ?? '').trim()
  if (!p || p.length < 2 || p === canonical) return { text: src, n: 0 }
  const re = replacementRegex(p)
  let n = 0
  const text = src.replace(re, (m, off, str) => {
    if (WORD_RE.test(m[0]) && off > 0 && WORD_RE.test(str[off - 1])) return m
    const end = off + m.length
    if (WORD_RE.test(m[m.length - 1]) && end < str.length && WORD_RE.test(str[end])) return m
    n++
    return canonical
  })
  return { text, n }
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    input: '',
    output: '',
    endpoint: env.TRANSLATE_URL || 'http://127.0.0.1:8099/v1/chat/completions',
    concurrency: 4,
    limit: 0,
    retries: 2,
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
    else if (a === '--endpoint') opts.endpoint = next()
    else if (a === '--concurrency') opts.concurrency = Math.max(1, Number(next()) || 4)
    else if (a === '--limit') opts.limit = Math.max(0, Number(next()) || 0)
    else if (a === '--retries') opts.retries = Math.max(1, Number(next()) || 2)
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else if (!opts.input) opts.input = a
    else if (!opts.output) opts.output = a
    else throw new Error(`unexpected argument: ${a}`)
  }
  return opts
}

export function buildVariantPrompt(refs) {
  const lines = refs.map((r) => `- Japanese ${r.alias} -> canonical title "${r.title}"\n  context: ${r.ctx}`).join('\n')
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `Song references:\n${lines}` },
  ]
}

export async function repairRow(row, { endpoint, retries = 2, call = chatCompletion } = {}) {
  let lastErr = null
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const base = buildVariantPrompt(row.refs || [])
      const messages = [
        base[0],
        { role: 'user', content: `English translation:\n${row.en}\n\n${base[1].content}` },
      ]
      const raw = await call(endpoint, messages, { maxTokens: 300, timeoutMs: 600000, schema: VARIANTS_SCHEMA })
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error('invalid JSON response')
      }
      const byTitle = new Map((parsed.variants || []).map((v) => [String(v.title || ''), String(v.phrase || '').trim()]))
      let out = String(row.en ?? '')
      for (const ref of row.refs || []) {
        let phrase = (byTitle.get(ref.title) ?? '').trim().replace(/^["'“”](.*)["'“”]$/s, '$1').trim()
        if (!phrase) {
          if (!out.includes(ref.title)) throw new Error(`empty phrase for ${ref.title}`)
          continue
        }
        if (phrase === ref.title) {
          if (!out.includes(ref.title)) throw new Error(`same phrase but canonical absent for ${ref.title}`)
          continue
        }
        const { text, n } = replaceVariantPhrase(out, phrase, ref.title)
        if (!n) throw new Error(`phrase not found for ${ref.title}: ${phrase}`)
        out = text
        if (!out.includes(ref.title)) throw new Error(`canonical still absent for ${ref.title}`)
      }
      return { k: row.k, en: out, src: row.src || 'gemma4', kind: row.kind || 'post' }
    } catch (e) {
      lastErr = e
      if (attempt < retries - 1) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
    }
  }
  throw lastErr ?? new Error('repair failed')
}

export async function runCli(argv, { log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {}) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (e) {
    error(`repair-song-variants: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(
      'Usage: node scripts/repair-song-variants.mjs <input.jsonl> <output.jsonl> [--endpoint url] [--concurrency n] [--limit n] [--retries n]',
    )
    return 0
  }
  if (!opts.input || !opts.output) {
    error('repair-song-variants: input and output JSONL paths required')
    return 2
  }
  if (!fs.existsSync(opts.input)) {
    error(`repair-song-variants: input not found: ${opts.input}`)
    return 2
  }
  const rows = fs
    .readFileSync(opts.input, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
  const done = new Set()
  if (fs.existsSync(opts.output)) {
    for (const l of fs.readFileSync(opts.output, 'utf8').split('\n')) {
      if (!l.trim()) continue
      try {
        done.add(JSON.parse(l).k)
      } catch {
        /* torn final line */
      }
    }
  }
  const work = rows
    .filter((r) => Array.isArray(r.refs) && r.refs.length && ('en' in r))
    .filter((r) => !done.has(r.k))
    .slice(0, opts.limit > 0 ? opts.limit : undefined)
  log(`repair-song-variants: ${rows.length} row(s), ${done.size} done, ${work.length} to process`)
  if (!work.length) return 0
  fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true })
  const failStream = fs.createWriteStream(opts.output + '.fail.jsonl', { flags: 'a' })
  let ok = 0
  let failed = 0
  let doneN = 0
  let next = 0
  const t0 = Date.now()
  async function worker() {
    for (;;) {
      const i = next++
      if (i >= work.length) return
      const row = work[i]
      try {
        const out = await repairRow(row, { endpoint: opts.endpoint, retries: opts.retries })
        fs.appendFileSync(opts.output, `${JSON.stringify(out)}\n`)
        ok++
      } catch (e) {
        failed++
        failStream.write(`${JSON.stringify({ k: row.k, error: String(e.message ?? e).slice(0, 240) })}\n`)
      }
      doneN++
      if (doneN % 10 === 0 || doneN === work.length) {
        const chars = work.slice(0, doneN).reduce((n, r) => n + String(r.en ?? '').length, 0)
        const cps = chars / Math.max(1, (Date.now() - t0) / 1000)
        log(`${doneN}/${work.length} ok=${ok} fail=${failed} ${cps.toFixed(0)} en chars/s`)
      }
    }
  }
  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()))
  failStream.end()
  log(`repair-song-variants: done (${ok} written, ${failed} failed) — ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  return failed ? 1 : 0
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
