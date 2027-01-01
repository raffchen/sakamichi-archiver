/* Group Digest Editor Pass orchestration (Phase 2).

   Turns monthly member-digest `notable` entries into month-anchored happening
   storylines via one strict-JSON sidecar call per (site, month), passing the
   previous two months' stored storylines as attachment targets for late
   member posts. Pure preparation helpers are shared by the CLI, the off-box
   export/generate/import trio, and unit tests. */

import { chatCompletion, looksLikeThinking } from './digest-llm.mjs'
import { digestSrcRank } from './digests.mjs'
import { normalizeMonth, shiftMonth } from './member-stats.mjs'
import { buildAliasMap, replaceMemberAliases } from './member-aliases.mjs'
import { canonicalizeShowTitles } from './shows.mjs'
import {
  NOTABLE_PROMPT_ID,
  NOTABLE_SCHEMA,
  notableMonthInputHash,
  notablePassMessages,
  notablePassOutputText,
  notableStorylineId,
  validateNotablePass,
  guardNotablePass,
} from './notables-llm.mjs'

export class NotableGenerationError extends Error {}

const normMonthSlash = (value) => {
  const m = /^(\d{4})[/-](\d{2})$/.exec(String(value ?? '').trim())
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return ''
  return `${m[1]}/${m[2]}`
}

const normName = (value) =>
  String(value ?? '')
    .replace(/[\s_\u3000]+/g, '')
    .replace(/﨑/g, '崎')
    .replace(/髙/g, '高')
    .toLowerCase()

const isRelay = (memberKey) => /リレー$/.test(String(memberKey ?? ''))
const RELAY_LABELS = {
  '3期生': '3rd Generation',
  '4期生': '4th Generation',
  '新4期生': 'New 4th Generation',
  '5期生': '5th Generation',
  '6期生': '6th Generation',
}

function buildRomanMap(roster = []) {
  const map = new Map()
  for (const m of roster ?? []) {
    const roman = String(m?.roman ?? '').trim()
    if (!roman) continue
    for (const key of [m?.slug, roman]) {
      const n = normName(key)
      if (n && !map.has(n)) map.set(n, roman)
    }
  }
  return map
}

function resolveMemberName({ memberKey, postMemberName, romanMap }) {
  const lookup = (v) => {
    const n = normName(v)
    if (!n) return null
    if (romanMap.has(n)) return romanMap.get(n)
    const stripped = String(v ?? '').replace(/_?リレー$/, '')
    const sn = normName(stripped)
    if (sn && romanMap.has(sn)) return romanMap.get(sn)
    return null
  }
  return (
    lookup(memberKey) ??
    lookup(postMemberName) ??
    RELAY_LABELS[String(postMemberName ?? '').trim()] ??
    RELAY_LABELS[String(memberKey ?? '').replace(/_?リレー$/, '').trim()] ??
    String(postMemberName || memberKey || '').replace(/_/g, ' ').trim()
  )
}

/** Build the compact candidate list for one (site, month): non-`other`
 *  member-digest notables joined with post metadata, chronological, unique by
 *  post_id (prefer the individual member over a relay duplicate). */
export function collectNotableCandidates({ notables = [], posts = [], roster = [], facts = [] } = {}) {
  const romanMap = buildRomanMap(roster)
  const aliasMap = buildAliasMap({ members: roster, facts })
  const postMap = new Map(posts.map((p) => [`${p.member_key}\u0000${p.post_id}`, p]))
  const byPostId = new Map()
  for (const row of notables ?? []) {
    if (!row?.member_key) continue
    const items = Array.isArray(row.notable) ? row.notable : []
    for (const item of items) {
      if (!item || item.post_id == null || item.kind === 'other') continue
      const rawBlurb = String(item.blurb ?? '').trim()
      if (!rawBlurb) continue
      const blurb = canonicalizeShowTitles(replaceMemberAliases(rawBlurb, aliasMap))
      const postId = String(item.post_id)
      const post = postMap.get(`${row.member_key}\u0000${postId}`)
      if (!post) continue
      const cand = {
        post_id: postId,
        at: post.at ?? '',
        title: post.title ?? '',
        member_key: row.member_key,
        member_name: resolveMemberName({
          memberKey: row.member_key,
          postMemberName: post.member_name,
          romanMap,
        }),
        kind: String(item.kind ?? ''),
        blurb,
      }
      const prev = byPostId.get(postId)
      if (!prev || (isRelay(prev.member_key) && !isRelay(cand.member_key))) byPostId.set(postId, cand)
    }
  }
  return normalizeCandidates([...byPostId.values()])
}

function normalizeCandidates(candidates = []) {
  const byPostId = new Map()
  for (const c of candidates ?? []) {
    if (!c || c.post_id == null) continue
    const blurb = String(c.blurb ?? '').trim()
    if (!blurb) continue
    const cand = {
      post_id: String(c.post_id),
      at: String(c.at ?? ''),
      title: String(c.title ?? ''),
      member_key: String(c.member_key ?? ''),
      member_name: String(c.member_name ?? '').trim(),
      kind: String(c.kind ?? ''),
      blurb,
    }
    const prev = byPostId.get(cand.post_id)
    if (!prev || (isRelay(prev.member_key) && !isRelay(cand.member_key))) byPostId.set(cand.post_id, cand)
  }
  return [...byPostId.values()].sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? -1 : 1
    if (a.post_id !== b.post_id) return a.post_id < b.post_id ? -1 : 1
    return a.member_key < b.member_key ? -1 : a.member_key > b.member_key ? 1 : 0
  })
}

export function normalizeOpenStorylines(openStorylines = []) {
  return (openStorylines ?? [])
    .map((s) => ({
      id: String(s?.id ?? '').trim(),
      month: normalizeMonth(s?.month) ?? '',
      kind: String(s?.kind ?? '').trim(),
      anchor_date: String(s?.anchor_date ?? '').trim(),
      title: String(s?.title ?? '').trim(),
      summary: String(s?.summary ?? '').trim(),
      post_ids: [...(s?.post_ids ?? [])].map(String),
    }))
    .filter((s) => s.id)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** Previous months' storylines within the lookback window, newest rows
 *  included; only months strictly before `month` are open targets. */
export function canonicalOpenStorylines(rows = [], { site = null, month = null, lookbackMonths = 2 } = {}) {
  const target = normalizeMonth(month)
  const start = target ? shiftMonth(target, -Math.max(0, lookbackMonths)) : null
  const out = []
  for (const row of rows ?? []) {
    if (site && row.site !== site) continue
    const rowMonth = normalizeMonth(row.month)
    if (!rowMonth) continue
    if (target) {
      if (rowMonth >= target) continue
      if (start && rowMonth < start) continue
    }
    for (const s of row.payload?.storylines ?? []) {
      const id = s?.id || (row.site && s?.anchor_post_id ? notableStorylineId(row.site, s.anchor_post_id) : '')
      if (!id) continue
      out.push({
        id: String(id),
        month: rowMonth,
        kind: String(s.kind ?? ''),
        anchor_date: String(s.anchor_at ?? s.anchor_date ?? ''),
        title: String(s.title ?? ''),
        summary: String(s.summary ?? ''),
        post_ids: [...(s.post_ids ?? [])].map(String),
      })
    }
  }
  return normalizeOpenStorylines(out)
}

export function openStorylinesForMonth(store, site, month, { lookbackMonths = 2 } = {}) {
  return canonicalOpenStorylines(store.notableMonthRows({ site }), { site, month, lookbackMonths })
}

export function buildNotableCandidates({ store, site, month, roster = [] }) {
  const notables = store.digestNotables({ site, month })
  const posts = store.postMetaRows({ site, month })
  let facts = []
  try {
    facts = store.factsRows?.() ?? []
  } catch {
    facts = []
  }
  return collectNotableCandidates({ notables, posts, roster, facts })
}

function sourceTextForJob(candidates = [], openStorylines = []) {
  return [
    ...candidates.flatMap((c) => [c.member_name, c.title, c.blurb]),
    ...openStorylines.flatMap((s) => [s.title, s.summary]),
  ].join('\n')
}

/** Pure preparation from an explicit candidate + open-storyline input (shared
 *  with off-box generation). */
export function prepareNotableMonthFromCandidates({
  site,
  month,
  candidates = [],
  openStorylines = [],
  roster = [],
} = {}) {
  const s = String(site ?? '').trim().toLowerCase()
  const m = normMonthSlash(month)
  const cands = normalizeCandidates(candidates)
  const os = normalizeOpenStorylines(openStorylines)
  const inputHash = notableMonthInputHash(s, m, cands, os)
  const sourceText = sourceTextForJob(cands, os)
  return {
    site: s,
    month: m,
    candidates: cands,
    openStorylines: os,
    allowedPostIds: new Set(cands.map((c) => c.post_id)),
    openStorylineIds: new Set(os.map((x) => x.id)),
    sourceText,
    inputHash,
  }
}

/** Prepare one (site, month) job from the live store. */
export function prepareNotableMonth({ store, site, month, roster = [], lookbackMonths = 2 } = {}) {
  const candidates = buildNotableCandidates({ store, site, month, roster })
  const openStorylines = openStorylinesForMonth(store, site, month, { lookbackMonths })
  return prepareNotableMonthFromCandidates({ site, month, candidates, openStorylines, roster })
}

/** Tier/prompt/hash check for a stored notable_months row. */
export function isNotableMonthPending(existing, inputHash, { src, prompt = NOTABLE_PROMPT_ID } = {}) {
  if (!existing) return true
  if (existing.prompt !== prompt) return true
  if (existing.input_hash !== inputHash) return true
  return digestSrcRank(src) > digestSrcRank(existing.src)
}

/** Distinct (site, month) units that have eligible source notables. */
export function sourceNotableMonths(store) {
  const sites = new Map((store.memberSites?.() ?? []).map((r) => [r.member_key, r.site]))
  const months = new Map()
  for (const row of store.digestNotables()) {
    const site = sites.get(row.member_key)
    if (!site) continue
    const month = normMonthSlash(row.month)
    if (!month) continue
    const hasCandidate = (row.notable ?? []).some(
      (n) =>
        n &&
        n.post_id != null &&
        n.kind !== 'other' &&
        typeof n.blurb === 'string' &&
        n.blurb.trim(),
    )
    if (!hasCandidate) continue
    months.set(`${site}\u0000${month}`, { site, month })
  }
  return [...months.values()].sort((a, b) => {
    if (a.month !== b.month) return a.month < b.month ? -1 : 1
    return a.site < b.site ? -1 : a.site > b.site ? 1 : 0
  })
}

/** Pending Editor Pass jobs (CLI dry-run, exporter, tests). */
export function selectPendingNotableMonths({
  store,
  src = 'e4b',
  prompt = NOTABLE_PROMPT_ID,
  site = null,
  month = null,
  from = null,
  to = null,
  limit = 0,
  force = false,
  roster = [],
  lookbackMonths = 2,
} = {}) {
  const siteFilter = site ? String(site) : null
  const monthFilter = month ? normMonthSlash(month) : null
  const fromM = from ? normMonthSlash(from) : null
  const toM = to ? normMonthSlash(to) : null
  const existing = new Map(store.notableMonthRows().map((r) => [`${r.site}\u0000${r.month}`, r]))
  const out = []
  for (const unit of sourceNotableMonths(store)) {
    if (siteFilter && unit.site !== siteFilter) continue
    if (monthFilter && unit.month !== monthFilter) continue
    if (fromM && unit.month < fromM) continue
    if (toM && unit.month > toM) continue
    const job = prepareNotableMonth({ store, site: unit.site, month: unit.month, roster, lookbackMonths })
    if (!job.candidates.length) continue
    const ex = existing.get(`${unit.site}\u0000${unit.month}`) ?? null
    if (!force && !isNotableMonthPending(ex, job.inputHash, { src, prompt })) continue
    out.push({ ...job, existing: ex })
  }
  return limit > 0 ? out.slice(0, limit) : out
}

/** Stamp stable storyline ids/anchor dates and correct attachment member keys
 *  from the candidate list after validation. */
export function enrichNotablePayload(validated, { site, candidates = [] } = {}) {
  const byId = new Map(candidates.map((c) => [String(c.post_id), c]))
  const s = String(site ?? '').trim().toLowerCase()
  return {
    storylines: (validated?.storylines ?? []).map((st) => {
      const anchor = byId.get(String(st.anchor_post_id))
      return {
        id: notableStorylineId(s, st.anchor_post_id),
        ...st,
        anchor_at: anchor?.at ?? '',
      }
    }),
    attachments: (validated?.attachments ?? []).map((a) => {
      const cand = byId.get(String(a.post_id))
      return {
        ...a,
        member_key: cand?.member_key ?? a.member_key,
      }
    }),
  }
}

function createLimiter(limit) {
  const max = Math.max(1, Math.floor(Number(limit) || 1))
  let active = 0
  const waiters = []
  return async (fn) => {
    while (active >= max) await new Promise((resolve) => waiters.push(resolve))
    active++
    try {
      return await fn()
    } finally {
      active--
      const next = waiters.shift()
      if (next) next()
    }
  }
}

const errText = (e) => String(e?.message ?? e ?? 'failed').replace(/\s+/g, ' ').slice(0, 200)
const JAPANESE_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/

/** On retry, only replay the previous completion when it parsed as JSON and
    failed a semantic guard. A truncated/cut-off response, an HTTP 400 (usually
    context overflow on the sidecar), or a reasoning trace must not be echoed
    back into the prompt — that makes the retry longer than the one that just
    failed and can overflow the slot again. */
function retryAssistantContent(raw, error) {
  const s = String(raw ?? '')
  if (!s.trim() || s.length > 12000) return null
  const msg = errText(error)
  if (/^http\s+(400|413|422)\b/i.test(msg)) return null
  if (/unterminated JSON object|invalid JSON|no JSON object|empty completion|no completion|thinking trace/i.test(msg))
    return null
  return s
}

/** Build a generator bound to one sidecar endpoint + src label. */
export function createNotableGenerator({
  endpoint,
  src = 'e4b',
  roster = [],
  songs = [],
  timeoutMs = 900000,
  maxTokens = 4096,
  maxAttempts = 2,
  concurrency = 4,
  log = () => {},
  now = () => new Date().toISOString(),
  call = chatCompletion,
} = {}) {
  if (!endpoint) throw new Error('createNotableGenerator: endpoint required')
  const limit = createLimiter(concurrency)

  async function requestOnce(messages) {
    return limit(() => call(endpoint, messages, { maxTokens, timeoutMs, schema: NOTABLE_SCHEMA }))
  }

  async function notableMonth(job) {
    if (!job || !job.site || !job.month)
      throw new NotableGenerationError('notableMonth: prepared job with site/month required')
    const month = normMonthSlash(job.month)
    const candidates = normalizeCandidates(job.candidates ?? [])
    const openStorylines = normalizeOpenStorylines(job.openStorylines ?? [])
    const allowed =
      job.allowedPostIds instanceof Set
        ? job.allowedPostIds
        : new Set(candidates.map((c) => c.post_id))
    const openIds = new Set(openStorylines.map((s) => s.id))
    const sourceText = job.sourceText ?? sourceTextForJob(candidates, openStorylines)
    const inputHash = job.inputHash ?? notableMonthInputHash(job.site, month, candidates, openStorylines)
    const tag = `${job.site}/${month} notable`
    let lastErr = null
    let retryRaw = null
    let validated = null

    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const base = notablePassMessages({
        site: job.site,
        month,
        candidates,
        openStorylines,
        songs,
      })
      const messages =
        attempt === 0
          ? base
          : [
              ...base,
              ...(retryRaw ? [{ role: 'assistant', content: retryRaw }] : []),
              {
                role: 'user',
                content:
                  `Your previous output was rejected (${errText(lastErr)}). ` +
                  'Fix that and return ONLY the corrected JSON object. Cite only post_id values from the ' +
                  'candidate posts, attach only to storyline_id values listed in the open storylines, and ' +
                  'mention only member names that appear in the input.',
              },
            ]
      let raw = null
      try {
        raw = await requestOnce(messages)
        if (!raw) throw new Error('empty completion')
        if (looksLikeThinking(raw)) throw new Error('completion looks like a thinking trace')
        let out = validateNotablePass(raw, { allowedPostIds: allowed, openStorylineIds: openIds })
        out = guardNotablePass(out, {
          sourceText,
          members: roster,
          site: job.site,
          songs,
          candidates,
        })
        if (JAPANESE_RE.test(notablePassOutputText(out))) throw new Error('output contains Japanese characters')
        validated = out
        break
      } catch (e) {
        lastErr = e
        retryRaw = retryAssistantContent(raw, e)
        if (attempt < maxAttempts - 1) log(`  ~ ${tag}: ${errText(e)} — retrying once`)
      }
    }
    if (!validated) throw new NotableGenerationError(`${tag}: ${errText(lastErr)}`)
    return {
      site: String(job.site).trim().toLowerCase(),
      month,
      payload: enrichNotablePayload(validated, { site: job.site, candidates }),
      src,
      prompt: NOTABLE_PROMPT_ID,
      input_hash: inputHash,
      generated_at: now(),
    }
  }

  return { src, prompt: NOTABLE_PROMPT_ID, notableMonth }
}
