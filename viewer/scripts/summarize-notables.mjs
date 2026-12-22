#!/usr/bin/env node
/* Generate concise LLM topic summaries for already-grouped notable entries
   in notable_weeks.payload (docs/digests.md Phase 4 follow-up).

   Grouping itself is deterministic (notables.mjs). This offline pass adds a
   `group.summary` for each related-post cluster from its member blurbs, using
   the same sidecar/OpenAI-compatible endpoint as digests; summaries are
   preserved on later rebuilds only while the group's member/blurb signature
   is unchanged (notableGroupSignature). Idempotent: existing summaries are
   skipped unless --force. Newest weeks and largest groups are processed first
   so the visible recent cards fill early.

   Usage: node scripts/summarize-notables.mjs [options]
     --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
     --url <endpoint>   chat-completions URL (default: $TRANSLATE_URL)
     --concurrency <n>  in-flight requests (default: $TRANSLATE_CONCURRENCY or 4)
     --timeout-ms <n>   per-request timeout (default: $TRANSLATE_TIMEOUT_MS or 240000)
     --max-tokens <n>   completion cap (default: 160)
     --week <YYYY-Www>  only one week
     --limit <n>        cap groups this run
     --force            rewrite existing summaries
     --dry-run          list missing groups without calling the model
     -h, --help         print this message */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDigestStore } from './db.mjs'
import { chatCompletion, looksJapanese, looksLikeThinking } from './digest-llm.mjs'
import { notableGroupSignature, notableWeekInputHash } from './notables.mjs'
import { mapPool } from './pool.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VIEWER = path.resolve(HERE, '..')

export const USAGE = `Usage: node scripts/summarize-notables.mjs [options]
  --db <path>        search DB (default: $DB_PATH, else viewer/public/index.sqlite)
  --url <endpoint>   chat-completions URL (default: $TRANSLATE_URL)
  --concurrency <n>  in-flight requests (default: $TRANSLATE_CONCURRENCY or 4)
  --timeout-ms <n>   per-request timeout (default: $TRANSLATE_TIMEOUT_MS or 240000)
  --max-tokens <n>   completion cap (default: 160)
  --week <YYYY-Www>  only one week
  --limit <n>        cap groups this run
  --force            rewrite existing summaries
  --dry-run          list missing groups without calling the model
  -h, --help         print this message`

export const SUMMARY_SYSTEM =
  'You write one concise topic summary for a group of related notable blog posts in an idol blog archive. ' +
  'Use ONLY the facts, exact romanized member names and exact canonical song titles in the supplied post summaries; never invent names, dates, events, or details. ' +
  'Never output Japanese characters or translate member names into Japanese; use the canonical romanized names supplied in the prompt. ' +
  'Combine what the posts collectively say about the shared topic into one or two natural sentences of at most 55 words. ' +
  'Do not use markdown, bullets, labels, or quotation marks. Output only the summary.'

const normMember = (s) =>
  String(s ?? '')
    .replace(/[\s_\u3000]+/g, '')
    .replace(/﨑/g, '崎')
    .replace(/髙/g, '高')
    .toLowerCase()

/** Canonical romanized member-name map from config + blog generations. */
export function loadMemberNameMap({
  configFile = process.env.ARCHIVE_CONFIG || path.join(VIEWER, 'archive.config.json'),
  generationsFile = path.join(VIEWER, 'public', 'blog-generations.json'),
} = {}) {
  const romans = new Map()
  const jpForms = new Map()
  const add = (jp, roman) => {
    const j = String(jp ?? '').trim()
    const r = String(roman ?? '').trim()
    if (!j || !r) return
    const key = normMember(j)
    if (key && !romans.has(key)) romans.set(key, r)
    const forms = [j, j.replace(/[\s_\u3000]+/g, ' '), j.replace(/[\s_\u3000]+/g, '')]
    /* wiki generation names are often unspaced (`鶴崎仁香`) while posts use
       spaced display names (`鶴崎 仁香`): add Japanese split forms too */
    const tight = j.replace(/[\s_\u3000_]+/g, '')
    if (tight.length >= 2 && tight.length <= 8) {
      for (let i = 1; i < tight.length; i++) forms.push(`${tight.slice(0, i)} ${tight.slice(i)}`)
    }
    for (const f of forms) if (f && !jpForms.has(f)) jpForms.set(f, r)
  }
  try {
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    for (const [slug, m] of Object.entries(config?.members ?? {})) add(slug, m?.roman)
  } catch {
    /* optional */
  }
  try {
    const gens = JSON.parse(fs.readFileSync(generationsFile, 'utf8'))
    for (const [site, map] of Object.entries(gens ?? {})) {
      if (String(site).startsWith('_') || !map || typeof map !== 'object') continue
      for (const g of Object.values(map)) {
        if (!g || typeof g !== 'object') continue
        add(g.name, g.roman)
      }
    }
  } catch {
    /* optional */
  }
  return { romans, jpForms }
}

export function canonicalMemberName(entry, map) {
  const candidates = [entry?.member_key, entry?.member_name]
  for (const c of candidates) {
    const key = normMember(c)
    if (key && map?.romans?.has(key)) return map.romans.get(key)
    // relay keys like 4期生リレー -> strip suffix and look up 4期生
    const stripped = String(c ?? '').replace(/_?リレー$/, '')
    const skey = normMember(stripped)
    if (skey && map?.romans?.has(skey)) return map.romans.get(skey)
  }
  const fallback = String(entry?.member_name || entry?.member_key || '').replace(/_/g, ' ').trim()
  return fallback || 'member'
}

/** Replace any Japanese roster member names in an English summary with their
 *  canonical romanization (longest form first). */
export function replaceMemberNames(text, map) {
  let out = String(text ?? '')
  if (!map?.jpForms?.size) return out
  const forms = [...map.jpForms.entries()].sort((a, b) => b[0].length - a[0].length)
  for (const [jp, roman] of forms) {
    if (out.includes(jp)) out = out.split(jp).join(roman)
  }
  return out
}

export function cleanGroupSummary(raw) {
  let s = String(raw ?? '').trim()
  if (!s) return ''
  const fence = s.match(/^```(?:text|markdown)?\s*([\s\S]*?)```\s*$/i)
  if (fence) s = fence[1].trim()
  s = s
    .replace(/^summary\s*:\s*/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s || s.length < 8 || s.length > 460) return ''
  return s
}

export function buildGroupSummaryMessages(group, memberMap = null) {
  const names = []
  const posts = (group.entries ?? [])
    .map((e) => {
      const name = memberMap ? canonicalMemberName(e, memberMap) : e.member_name || e.member_key.replace(/_/g, ' ')
      if (name && !names.includes(name)) names.push(name)
      return `- ${name}: ${e.blurb}`
    })
    .join('\n')
  const nameHint = names.length
    ? `Member names in these posts — if naming any of them, use exactly these romanized names: ${names.join(', ')}.\n`
    : ''
  return [
    { role: 'system', content: SUMMARY_SYSTEM },
    { role: 'user', content: `Topic: ${group.label}\n${nameHint}Related post summaries:\n${posts}` },
  ]
}

const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}
const WEEK_RE = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/

export function parseArgs(argv, env = process.env) {
  const opts = {
    db: env.DB_PATH || path.join(VIEWER, 'public', 'index.sqlite'),
    url: env.TRANSLATE_URL || '',
    concurrency: positiveInt(env.TRANSLATE_CONCURRENCY ?? env.TRANSLATE_SLOTS ?? 4, 'TRANSLATE_CONCURRENCY'),
    timeoutMs: positiveInt(env.TRANSLATE_TIMEOUT_MS ?? 240000, 'TRANSLATE_TIMEOUT_MS'),
    maxTokens: 160,
    week: null,
    limit: 0,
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
    else if (a === '--url') opts.url = next()
    else if (a === '--concurrency') opts.concurrency = positiveInt(next(), '--concurrency')
    else if (a === '--timeout-ms') opts.timeoutMs = positiveInt(next(), '--timeout-ms')
    else if (a === '--max-tokens') opts.maxTokens = positiveInt(next(), '--max-tokens')
    else if (a === '--week') {
      const v = next()
      if (!WEEK_RE.test(v)) throw new Error('--week needs YYYY-Www')
      opts.week = v
    } else if (a === '--limit') opts.limit = positiveInt(next(), '--limit')
    else if (a === '--force') opts.force = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  return opts
}

function weekGroupJobs(row, week) {
  const entries = Array.isArray(row.payload?.entries) ? row.payload.entries : []
  const groups = new Map()
  for (const e of entries) {
    const g = e?.group
    if (!g || typeof g.key !== 'string' || typeof g.label !== 'string') continue
    const k = `${e.site ?? ''}\u0000${g.key}`
    let rec = groups.get(k)
    if (!rec) {
      rec = { site: e.site ?? '', key: g.key, label: g.label, summary: typeof g.summary === 'string' ? g.summary : '', entries: [] }
      groups.set(k, rec)
    }
    rec.entries.push(e)
  }
  return [...groups.values()]
    .filter((g) => g.entries.length > 1)
    .map((g) => ({
      week,
      ...g,
      signature: notableGroupSignature(week, g.key, g.entries),
    }))
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a), call = chatCompletion, now = () => new Date().toISOString() } = {},
) {
  let opts
  try {
    opts = parseArgs(argv, env)
  } catch (e) {
    error(`summarize-notables: ${e.message}`)
    return 2
  }
  if (opts.help) {
    log(USAGE)
    return 0
  }
  if (!opts.dryRun && !opts.url) {
    error('summarize-notables: no model URL (set TRANSLATE_URL or pass --url)')
    return 2
  }
  if (!fs.existsSync(opts.db)) {
    error(`summarize-notables: search DB not found: ${opts.db}`)
    return 2
  }
  const store = openDigestStore(opts.db, (m) => error(m))
  if (!store) {
    error('summarize-notables: could not open the search DB')
    return 1
  }
  try {
    const memberMap = loadMemberNameMap()
    const rows = new Map(store.notableRows().map((r) => [r.week, r]))
    const jobs = []
    const weekOrder = [...rows.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    for (const week of weekOrder) {
      if (opts.week && week !== opts.week) continue
      const row = rows.get(week)
      for (const job of weekGroupJobs(row, week)) {
        if (!opts.force && job.summary && job.summary.trim()) continue
        jobs.push(job)
      }
    }
    jobs.sort(
      (a, b) =>
        (a.week < b.week ? 1 : a.week > b.week ? -1 : 0) ||
        b.entries.length - a.entries.length ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    )
    const work = opts.limit > 0 ? jobs.slice(0, opts.limit) : jobs
    if (opts.dryRun) {
      log(`summarize-notables: ${work.length} group(s) missing summaries`)
      for (const j of work) log(`  ${j.week} ${j.site ?? ''} — ${j.label} (${j.entries.length} posts)`)
      return 0
    }
    if (!work.length) {
      log('summarize-notables: nothing to do')
      return 0
    }
    log(`summarize-notables: ${work.length} group(s) to summarize`)
    let ok = 0
    let failed = 0
    let done = 0
    const applySummary = (job, summary) => {
      const row = rows.get(job.week)
      for (const e of row.payload?.entries ?? []) {
        if (e?.group && e.group.key === job.key && (e.site ?? '') === (job.site ?? '')) {
          e.group.summary = summary
          if (typeof e.group.count !== 'number') e.group.count = job.entries.length
        }
      }
      const entries = row.payload.entries
      const inputHash = notableWeekInputHash(job.week, entries)
      row.payload = { ...row.payload, entries }
      row.input_hash = inputHash
      row.generated_at = now()
      store.upsertNotableWeek({
        week: job.week,
        payload: row.payload,
        input_hash: inputHash,
        src: row.src ?? null,
        prompt: row.prompt ?? null,
        generated_at: row.generated_at,
      })
    }
    for await (const { item: job, res: result, error: err } of mapPool(work, opts.concurrency, async (job) => {
      const messages = buildGroupSummaryMessages(job, memberMap)
      let lastErr = null
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const raw = await call(opts.url, messages, { maxTokens: opts.maxTokens, timeoutMs: opts.timeoutMs })
          if (!raw) throw new Error('empty completion')
          if (looksLikeThinking(raw)) throw new Error('completion looks like a thinking trace')
          if (looksJapanese(raw)) throw new Error('completion looks Japanese')
          const summary = replaceMemberNames(cleanGroupSummary(raw), memberMap)
          if (!summary) throw new Error('invalid summary length/shape')
          if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(summary))
            throw new Error('summary contains Japanese characters')
          return { summary }
        } catch (e) {
          lastErr = e
          // sidecar slots can return 503 / drop connections while translation
          // filler or another job is using them; retry with a short backoff.
          if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
        }
      }
      throw lastErr ?? new Error('summary failed')
    })) {
      done++
      if (err) {
        failed++
        error(`! group ${job.week} ${job.label}: ${err.message}`)
      } else {
        try {
          applySummary(job, result.summary)
          ok++
          log(`summary: ${job.week} ${job.label} (${job.entries.length} posts) — "${result.summary}" (${done}/${work.length})`)
        } catch (e) {
          failed++
          error(`! save ${job.week} ${job.label}: ${e.message}`)
        }
      }
    }
    log(`summarize-notables: ${ok} written, ${failed} failed`)
    return failed ? 1 : 0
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
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((e) => {
      console.error(`summarize-notables: ${e.message}`)
      process.exitCode = 1
    })
}
