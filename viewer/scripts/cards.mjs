/* Member profile card synthesis (Phase 3): stats + dated month digests +
   fan-wiki facts -> recency-weighted card, plus deterministic post-processing
   (first/last seen, timeless/current class, stale-current dropping).
   Selection mirrors the digest tier/hash rules; CLI/build hooks call this
   alongside the digest generator. */
import {
  CARD_PROMPT_ID,
  CARD_SCHEMA,
  CARD_SECTIONS,
  cardMessages,
  chatCompletion,
  looksLikeThinking,
  validateCard,
} from './digest-llm.mjs'
import { cardInputHash } from './db.mjs'
import { checkDigestNames, digestSrcRank } from './digests.mjs'
import { computeMemberStats, normalizeMonth, shiftMonth } from './member-stats.mjs'
import { canonicalizeSongStrings } from './songs.mjs'
import { canonicalizeShowStrings } from './shows.mjs'
import { yearOrdinalError } from './anniversaries.mjs'

export class CardGenerationError extends Error {}

const sectionText = (sections) =>
  Object.values(sections ?? {})
    .flat()
    .map((it) => String(it?.text ?? ''))
    .join('\n')

function digestText(d) {
  return [
    d.title ?? '',
    d.summary ?? '',
    ...(d.bullets ?? []).map((b) => b.text),
    ...(d.notable ?? []).map((n) => n.blurb),
  ].join('\n')
}

/**
 * Pure card preparation for one member. Returns the computed stats, input
 * hash, the dated/condensed digest payload for the prompt, the allowed
 * citation ids (+ evidence months) and the text used by the name guard.
 */
export function prepareCardData({ member, digests = [], facts = null, posts = [], roster = [], asOf = null, recentMonths = 12 } = {}) {
  const memberKey = String(member?.member_key ?? '')
  const memberName = String(member?.member_name ?? memberKey.replace(/_/g, ' '))
  const site = member?.site ?? null
  const stats = computeMemberStats({
    posts,
    memberName,
    memberKey,
    site,
    roster,
    asOf,
    recentMonths,
  })
  const end = normalizeMonth(asOf) ?? stats.as_of
  const normDigests = (digests ?? [])
    .map((d) => ({ ...d, month: normalizeMonth(d.month) }))
    .filter((d) => d.month)
    .sort((a, b) => b.month.localeCompare(a.month))
  const anchor = normDigests[0]?.month ?? end
  const recentStart = anchor ? shiftMonth(anchor, -Math.max(1, recentMonths) + 1) : null
  const promptDigests = normDigests.map((d) => {
    const recent = recentStart ? d.month >= recentStart : true
    if (recent) {
      return {
        month: d.month,
        title: d.title ?? '',
        summary: d.summary ?? '',
        bullets: d.bullets ?? [],
        notable: d.notable ?? [],
        condensed: false,
      }
    }
    /* older history: headline + notable entries only (still citable for
       timeless milestones, but too compact to drown the recent window) */
    return {
      month: d.month,
      title: d.title ?? '',
      summary: '',
      bullets: [],
      notable: d.notable ?? [],
      condensed: true,
    }
  })
  const allowedIds = new Set()
  const evidenceMonths = new Map()
  const addEvidence = (id, month) => {
    const key = String(id ?? '')
    if (!/^\d+$/.test(key)) return
    allowedIds.add(key)
    const set = evidenceMonths.get(key) ?? new Set()
    set.add(month)
    evidenceMonths.set(key, set)
  }
  for (const d of promptDigests) {
    for (const b of d.bullets) for (const id of b.post_ids ?? []) addEvidence(id, d.month)
    for (const n of d.notable) addEvidence(n.post_id, d.month)
  }
  const factsPayload = facts?.facts && typeof facts.facts === 'object' ? facts.facts : null
  const sourceText = [
    ...promptDigests.map(digestText),
    factsPayload ? JSON.stringify(factsPayload) : '',
  ].join('\n')
  const inputHash = cardInputHash({
    digests: normDigests.map((d) => ({ month: d.month, input_hash: d.input_hash })),
    stats,
    factsHash: facts?.input_hash ?? '',
    asOf: end ?? '',
  })
  return {
    member: { member_key: memberKey, member_name: memberName, site },
    stats,
    asOf: end ?? '',
    inputHash,
    recentStart,
    promptDigests,
    allowedIds,
    evidenceMonths,
    sourceText,
    factsPayload,
  }
}

/** Enrich validated card sections with evidence metadata and drop stale
 *  current facts (current items whose last evidence predates recentStart). */
export function enrichCardSections(validated, { evidenceMonths, recentStart }) {
  const sections = {}
  let dropped = 0
  for (const key of CARD_SECTIONS) {
    const list = validated?.[key]
    if (!Array.isArray(list)) continue
    const cls = key === 'milestones' ? 'timeless' : 'current'
    const items = []
    for (const it of list) {
      const months = []
      for (const id of it.evidence ?? []) {
        for (const m of evidenceMonths?.get(String(id)) ?? []) months.push(m)
      }
      if (!months.length) continue
      months.sort()
      const first_seen = months[0]
      const last_seen = months[months.length - 1]
      if (cls === 'current' && recentStart && last_seen < recentStart) {
        dropped++
        continue
      }
      items.push({ text: it.text, evidence: it.evidence, class: cls, first_seen, last_seen })
    }
    if (items.length) sections[key] = items
  }
  return { sections, dropped }
}

/** Tier/prompt/hash check for a member card row. */
export function isCardPending(existing, inputHash, { src, prompt = CARD_PROMPT_ID }) {
  if (!existing) return true
  if (existing.prompt !== prompt) return true
  if (existing.input_hash !== inputHash) return true
  return digestSrcRank(src) > digestSrcRank(existing.src)
}

/** Pending card jobs from a digest store (CLI + build hook). Only members
 *  with at least one monthly digest are eligible. */
export function pendingCardsFromStore({
  store,
  roster = [],
  asOf = null,
  src = 'e4b',
  prompt = CARD_PROMPT_ID,
  member = null,
  site = null,
  from = null,
  to = null,
  limit = 0,
  force = false,
} = {}) {
  if (!store || !asOf) return []
  const membersFilter = member == null ? null : new Set((Array.isArray(member) ? member : [member]).map(String))
  const fromM = normalizeMonth(from)
  const toM = normalizeMonth(to)
  const digestMeta = new Map()
  for (const r of store.digestRows()) {
    const arr = digestMeta.get(r.member_key) ?? []
    arr.push(r)
    digestMeta.set(r.member_key, arr)
  }
  const factsByMember = new Map(store.factsRows().map((f) => [f.member_key, f]))
  const cardsByMember = new Map(store.cardsRows().map((c) => [c.member_key, c]))
  const out = []
  for (const key of [...digestMeta.keys()].sort()) {
    if (membersFilter && !membersFilter.has(key)) continue
    const info = store.memberInfo(key)
    if (!info) continue
    if (site && info.site !== site) continue
    const months = digestMeta.get(key).map((d) => normalizeMonth(d.month)).filter(Boolean)
    if (fromM || toM) {
      const overlaps = months.some((m) => (!fromM || m >= fromM) && (!toM || m <= toM))
      if (!overlaps) continue
    }
    const facts = factsByMember.get(key) ?? null
    const posts = store.memberPosts(key)
    const digests = store.listDigests({ memberKey: key })
    const prep = prepareCardData({ member: info, digests, facts, posts, roster, asOf })
    const existing = cardsByMember.get(key) ?? null
    if (!force && !isCardPending(existing, prep.inputHash, { src, prompt })) continue
    const latest = [...months].sort().at(-1) ?? ''
    out.push({ member: info, digests, facts, posts, asOf, inputHash: prep.inputHash, latest })
  }
  out.sort((a, b) =>
    a.latest !== b.latest
      ? a.latest > b.latest
        ? -1
        : 1
      : a.member.member_key < b.member.member_key
        ? -1
        : a.member.member_key > b.member.member_key
          ? 1
          : 0,
  )
  return limit > 0 ? out.slice(0, limit) : out
}

export function createCardGenerator({
  endpoint,
  src = 'e4b',
  roster = [],
  songs = [],
  timeoutMs = 900000,
  maxTokens = 2400,
  maxAttempts = 2,
  log = () => {},
  now = () => new Date().toISOString(),
  call = chatCompletion,
} = {}) {
  if (!endpoint) throw new Error('createCardGenerator: endpoint required')

  async function cardForMember(job) {
    const prep = prepareCardData({ ...job, roster })
    const tag = `${job.member.member_key} card`
    let lastErr = null
    let raw = null
    let sections = null
    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const base = cardMessages({
        member_name: prep.member.member_name,
        site: prep.member.site ?? '',
        facts: prep.factsPayload,
        stats: prep.stats,
        digests: prep.promptDigests,
        asOf: prep.asOf,
        songs,
      })
      const messages =
        attempt === 0
          ? base
          : [
              ...base,
              ...(raw ? [{ role: 'assistant', content: raw }] : []),
              {
                role: 'user',
                content:
                  `Your previous output was rejected (${String(lastErr?.message ?? lastErr ?? 'failed').slice(0, 180)}). ` +
                  'Fix that and return ONLY the corrected JSON object. Cite only post_id ' +
                  'values from the digests and mention only member names that appear in them.',
              },
            ]
      try {
        raw = await call(endpoint, messages, { maxTokens, timeoutMs, schema: CARD_SCHEMA })
        if (!raw) throw new Error('empty completion')
        if (looksLikeThinking(raw)) throw new Error('completion looks like a thinking trace')
        let validated = validateCard(raw, { allowedIds: prep.allowedIds })
        if (songs?.length) validated = canonicalizeSongStrings(validated, songs)
        validated = canonicalizeShowStrings(validated)
        if (roster?.length) {
          const bad = checkDigestNames(sectionText(validated), {
            sourceText: prep.sourceText,
            members: roster,
            site: prep.member.site,
          })
          if (bad.length) throw new Error(bad.map((b) => b.message).join('; '))
        }
        const yearErr = yearOrdinalError(sectionText(validated), prep.sourceText)
        if (yearErr) throw new Error(yearErr)
        sections = validated
        break
      } catch (e) {
        lastErr = e
        if (attempt < maxAttempts - 1) log(`  ~ ${tag}: ${String(e.message).slice(0, 120)} — retrying once`)
      }
    }
    if (!sections) throw new CardGenerationError(`${tag}: ${String(lastErr?.message ?? 'failed')}`)
    const { sections: enriched, dropped } = enrichCardSections(sections, {
      evidenceMonths: prep.evidenceMonths,
      recentStart: prep.recentStart,
    })
    if (dropped) log(`  ${tag}: dropped ${dropped} stale current item(s)`)
    return {
      member_key: prep.member.member_key,
      card: { as_of: prep.asOf, stats: prep.stats, sections: enriched },
      src,
      prompt: CARD_PROMPT_ID,
      input_hash: prep.inputHash,
      generated_at: now(),
    }
  }

  return { src, prompt: CARD_PROMPT_ID, cardForMember }
}
