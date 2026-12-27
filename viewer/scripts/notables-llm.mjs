/* Group Digest "happening" Editor Pass contract and validation.

   The global Digest page (`#/digest/<site>`) groups monthly member-digest
   candidate notables into month-anchored storylines with five domain kinds
   (release/live/roster/solo/milestone). This module owns the frozen prompt
   id, taxonomy/rubric, JSON schema, prompt instruction, stable storyline-ID
   rule and deterministic validation. Generator orchestration / sidecar calls
   live in the generation CLI (Phase 2) and the read model in notables.mjs
   (Phase 3). */

import { createHash } from 'node:crypto'
import { DigestValidationError, extractJsonObject, normalizePostId } from './digest-llm.mjs'
import { checkDigestNames } from './digests.mjs'
import { canonicalSongsInText, canonicalizeSongStrings, songTitlesHint } from './songs.mjs'

export const NOTABLE_PROMPT_ID = 'notable-pass-v1'

/* The group-level Digest feed taxonomy. Order is also the display/rank order
   inside a month (release, live, roster, solo, milestone). */
export const NOTABLE_KINDS = ['release', 'live', 'roster', 'solo', 'milestone']
export const NOTABLE_KIND_RANK = Object.fromEntries(NOTABLE_KINDS.map((k, i) => [k, i]))

export const NOTABLE_KIND_DEFS = {
  release:
    'single/album/song/music-video announcements and releases; Senbatsu, formation, center and track/video reveals',
  live:
    'concert/tour announcements, kickoffs and finales, festivals, Kohaku appearances, stage/arena events',
  roster:
    'graduations, graduation ceremonies, captain/role appointments, hiatuses and returns, new accounts/generations',
  solo:
    'photobooks, new acting/MC/regular media/ambassador roles, magazine covers and career debuts (exclude routine guest episodes and non-cover plugs)',
  milestone:
    'group/generation anniversaries, birthdays, career firsts, and numerical records (charts, views, blog-post counts)',
}

export const NOTABLE_INCLUSION_RULES =
  'Only include group-level happenings that clear this bar: new announcements, events, releases, roles, ' +
  'milestones and notable achievements. Exclude routine diary chatter, greetings, countdown hype, ' +
  'ticket/meet-and-greet application rounds, merchandise/cafe plugs and non-cover magazine mentions. ' +
  'If a month has no qualifying happenings, return empty storylines (and only attachments that belong ' +
  'to an open storyline).'

/* Frozen prompt text: changing it is a deliberate prompt-id bump so stored
   rows regenerate instead of silently mixing rubric versions. */
export const NOTABLE_INSTR =
  'You curate the monthly Digest feed for one idol group from its members\' blog summaries. ' +
  'You receive a site/month header, candidate posts from that calendar month, and any still-open ' +
  'storylines from earlier months that late posts may be attached to. ' +
  'Each candidate begins with a header line "### post_id=<post_id> | <date> | <member_name> | <member_key>" ' +
  'followed by its summary blurb. Each open storyline begins with "### storyline_id=<id> | <kind> | <anchor_date> | <title>" ' +
  'followed by its summary and member post ids. ' +
  'Allowed domain kinds: release = ' + NOTABLE_KIND_DEFS.release + '; ' +
  'live = ' + NOTABLE_KIND_DEFS.live + '; ' +
  'roster = ' + NOTABLE_KIND_DEFS.roster + '; ' +
  'solo = ' + NOTABLE_KIND_DEFS.solo + '; ' +
  'milestone = ' + NOTABLE_KIND_DEFS.milestone + '. ' +
  NOTABLE_INCLUSION_RULES + ' ' +
  'Group posts about the same event beat into one storyline, including reactions and reflections, ' +
  'regardless of how differently members phrased them. Keep distinct beats of a release or tour separate ' +
  '(for example formation announcement vs music-video release vs release day). Never create vague ' +
  'generic headings such as "will appear on TBS" or "Senbatsu member"; name the specific event, release, ' +
  'role or milestone. For same-event posts, choose 1-3 key posts with a short member angle or role and ' +
  'put every other related post in post_ids. When a post from this month is a late reflection on an ' +
  'earlier open storyline, put it in attachments instead of creating a duplicate storyline. ' +
  'Every storyline needs a short significance phrase explaining why it was chosen. ' +
  'Output one compact JSON object with exactly these keys: ' +
  '"storylines" (array of {"kind": one of release|live|roster|solo|milestone, ' +
  '"title": short English headline at most 12 words, "summary": 1-2 English sentences describing the ' +
  'happening as a whole, "significance": short English phrase stating why it was chosen, ' +
  '"anchor_post_id": string, "post_ids": [string, ...], ' +
  '"key_posts": [{"post_id": string, "member_name": string, "angle": short role or angle}, ...]}) and ' +
  '"attachments" (array of {"storyline_id": string, "post_id": string, "member_key": string, "angle": short role or angle}). ' +
  'Every claim must come from the provided candidate summaries and open storylines; never invent facts, ' +
  'dates, people, events, post_id values or storyline_id values. Cite the bare post_id value only ' +
  '(for example "40319"), never a prefixed form like "POST 40319". Use the exact romanized member names ' +
  'supplied in the input and do not output Japanese characters. Anchor each new storyline on one candidate ' +
  'post from this month via anchor_post_id and include that id in post_ids; attach only to storyline_id ' +
  'values listed in the open storylines. Return empty arrays when nothing qualifies. Output ONLY the JSON ' +
  'object, no markdown fences and no commentary.'

export const NOTABLE_SCHEMA = {
  type: 'object',
  properties: {
    storylines: {
      type: 'array',
      maxItems: 20,
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: NOTABLE_KINDS },
          title: { type: 'string' },
          summary: { type: 'string' },
          significance: { type: 'string' },
          anchor_post_id: { type: 'string' },
          post_ids: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'string' } },
          key_posts: {
            type: 'array',
            minItems: 1,
            maxItems: 3,
            items: {
              type: 'object',
              properties: {
                post_id: { type: 'string' },
                member_name: { type: 'string' },
                angle: { type: 'string' },
              },
              required: ['post_id', 'member_name', 'angle'],
              additionalProperties: false,
            },
          },
        },
        required: ['kind', 'title', 'summary', 'significance', 'anchor_post_id', 'post_ids', 'key_posts'],
        additionalProperties: false,
      },
    },
    attachments: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        properties: {
          storyline_id: { type: 'string' },
          post_id: { type: 'string' },
          member_key: { type: 'string' },
          angle: { type: 'string' },
        },
        required: ['storyline_id', 'post_id', 'member_key', 'angle'],
        additionalProperties: false,
      },
    },
  },
  required: ['storylines', 'attachments'],
  additionalProperties: false,
}

/** Stable storyline id anchored on (site, lead post): survives regeneration
 *  as long as the same lead post stays the anchor, so later months can attach
 *  late reflections to it. */
export function notableStorylineId(site, anchorPostId) {
  const s = String(site ?? '').trim().toLowerCase()
  const id = String(anchorPostId ?? '').trim()
  if (!s || !id) throw new Error('notableStorylineId: site and anchorPostId required')
  return `${s}:${id}`
}

const normSpace = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const monthKey = (m) => String(m ?? '').trim().replace('-', '/')

/** Render the Editor Pass prompt for one (site, month) job. */
export function notablePassMessages({ site = '', month = '', candidates = [], openStorylines = [], songs = [] } = {}) {
  const openBlock = [...(openStorylines ?? [])]
    .map((s) => {
      const lines = [
        `### storyline_id=${s.id} | ${s.kind ?? ''} | ${s.anchor_date ?? ''} | ${s.title ?? ''}`,
        String(s.summary ?? '').trim(),
      ]
      if (s.post_ids?.length) lines.push(`posts=${s.post_ids.map(String).join(', ')}`)
      return lines.filter(Boolean).join('\n')
    })
    .join('\n\n')
  const body = [...(candidates ?? [])]
    .map(
      (c) =>
        `### post_id=${c.post_id} | ${c.at ?? ''} | ${c.member_name ?? ''} | ${c.member_key ?? ''}\n` +
        String(c.blurb ?? '').trim(),
    )
    .join('\n\n')
  const head = [
    `Site: ${site}`,
    `Month: ${monthKey(month)}`,
    `Candidates: ${(candidates ?? []).length}`,
    `Open storylines: ${(openStorylines ?? []).length}`,
  ].join('\n')
  const user = [
    head,
    `## Open storylines\n\n${openBlock || '(none)'}`,
    `## Candidate posts\n\n${body || '(none)'}`,
  ].join('\n\n')
  const hint = songTitlesHint(canonicalSongsInText(`${body}\n${openBlock}`, songs ?? []))
  return [
    { role: 'system', content: hint ? `${NOTABLE_INSTR} ${hint}` : NOTABLE_INSTR },
    { role: 'user', content: user },
  ]
}

/** Canonical input hash for one (site, month) Editor Pass job: candidate
 *  summaries plus prior-month open-storyline references. Order-independent. */
export function notableMonthInputHash(site, month, candidates = [], openStorylines = []) {
  const cs = [...(candidates ?? [])]
    .map((c) => ({
      member_key: String(c.member_key ?? ''),
      post_id: String(c.post_id ?? ''),
      at: String(c.at ?? ''),
      title: normSpace(c.title),
      member_name: normSpace(c.member_name),
      kind: String(c.kind ?? ''),
      blurb: normSpace(c.blurb),
    }))
    .sort((a, b) => {
      for (const k of ['at', 'post_id', 'member_key']) {
        if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1
      }
      return 0
    })
  const os = [...(openStorylines ?? [])]
    .map((s) => ({
      id: String(s.id ?? ''),
      month: monthKey(s.month),
      kind: String(s.kind ?? ''),
      anchor_date: String(s.anchor_date ?? ''),
      title: normSpace(s.title),
      summary: normSpace(s.summary),
      post_ids: [...(s.post_ids ?? [])].map(String),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return createHash('sha256')
    .update(JSON.stringify({ v: 1, site: String(site ?? ''), month: monthKey(month), candidates: cs, open_storylines: os }))
    .digest('hex')
}

export class NotableValidationError extends DigestValidationError {}

const trimStr = (v) => (typeof v === 'string' ? v.trim() : '')

/** Deterministic post-validation guards: canonical song titles and the
 *  member-name roster/source guard (shared with the monthly digest
 *  generator). Throws NotableValidationError so the generator can feed the
 *  rejection back for one corrective retry. */
export function guardNotablePass(result, { sourceText = '', members = [], site = null, songs = [] } = {}) {
  let out = result
  if (songs?.length) out = canonicalizeSongStrings(out, songs)
  if (sourceText != null && members?.length) {
    const bad = checkDigestNames(notablePassOutputText(out), { sourceText, members, site })
    if (bad.length) throw new NotableValidationError(bad.map((b) => b.message).join('; '))
  }
  return out
}

/** Prose/output text used by the generator's member-name guard. */
export const notablePassOutputText = (result) =>
  [
    ...(result?.storylines ?? []).flatMap((s) => [
      s.title,
      s.summary,
      s.significance,
      ...(s.key_posts ?? []).map((k) => `${k.member_name ?? ''} ${k.angle ?? ''}`),
    ]),
    ...(result?.attachments ?? []).map((a) => a.angle ?? ''),
  ].join('\n')

/**
 * Validate + normalize one Editor Pass completion.
 *
 * @param {string | object} raw JSON completion text or parsed object.
 * @param {{
 *   allowedPostIds: Set<string> | string[],
 *   openStorylineIds?: Set<string> | string[],
 *   maxStorylines?: number,
 *   maxAttachments?: number,
 * }} opts
 * @returns {{ storylines: Array<object>, attachments: Array<object> }}
 */
export function validateNotablePass(
  raw,
  { allowedPostIds, openStorylineIds = [], maxStorylines = 20, maxAttachments = 40 } = {},
) {
  let obj = raw
  if (typeof obj === 'string') {
    try {
      obj = extractJsonObject(obj)
    } catch (e) {
      throw new NotableValidationError(e.message)
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new NotableValidationError('notable pass must be an object')
  const allowed = allowedPostIds instanceof Set ? allowedPostIds : new Set((allowedPostIds ?? []).map(String))
  const openIds = openStorylineIds instanceof Set ? openStorylineIds : new Set((openStorylineIds ?? []).map(String))
  if (!Array.isArray(obj.storylines)) throw new NotableValidationError('notable pass: storylines must be an array')

  const storylines = []
  const usedPosts = new Set()
  const usedAnchors = new Set()
  const maxS = Math.max(0, Math.floor(Number(maxStorylines) || 20))
  for (const [i, s] of obj.storylines.entries()) {
    if (storylines.length >= maxS) break
    const where = `notable.storylines[${i}]`
    if (!s || typeof s !== 'object') throw new NotableValidationError(`${where}: not an object`)
    const kind = String(s.kind ?? '').trim()
    if (!NOTABLE_KINDS.includes(kind)) throw new NotableValidationError(`${where}: bad kind "${kind}"`)
    const title = trimStr(s.title)
    const summary = trimStr(s.summary)
    const significance = trimStr(s.significance)
    if (!title) throw new NotableValidationError(`${where}: missing title`)
    if (!summary) throw new NotableValidationError(`${where}: missing summary`)
    if (!significance) throw new NotableValidationError(`${where}: missing significance`)
    const anchor = normalizePostId(s.anchor_post_id)
    if (!anchor) throw new NotableValidationError(`${where}: missing anchor_post_id`)
    if (!allowed.has(anchor)) throw new NotableValidationError(`${where}: unknown anchor_post_id "${anchor}"`)
    if (usedAnchors.has(anchor)) continue // duplicate happening anchored on the same post
    if (!Array.isArray(s.post_ids) || !s.post_ids.length)
      throw new NotableValidationError(`${where}: post_ids must be a non-empty array`)
    const rawIds = []
    for (const id of s.post_ids) {
      const pid = normalizePostId(id)
      if (!pid) continue
      if (!allowed.has(pid)) throw new NotableValidationError(`${where}: unknown post_id "${pid}"`)
      if (!rawIds.includes(pid)) rawIds.push(pid)
    }
    /* a post belongs to one storyline at most; keep first claim */
    const postIds = rawIds.filter((id) => !usedPosts.has(id))
    if (!postIds.includes(anchor)) postIds.unshift(anchor)
    if (!postIds.length) continue
    if (!Array.isArray(s.key_posts)) throw new NotableValidationError(`${where}: key_posts must be an array`)
    const keyPosts = []
    const seenKey = new Set()
    for (const [j, kp] of s.key_posts.slice(0, 3).entries()) {
      if (!kp || typeof kp !== 'object') throw new NotableValidationError(`${where}.key_posts[${j}]: not an object`)
      const pid = normalizePostId(kp.post_id)
      if (!pid) throw new NotableValidationError(`${where}.key_posts[${j}]: missing post_id`)
      if (!allowed.has(pid)) throw new NotableValidationError(`${where}.key_posts[${j}]: unknown post_id "${pid}"`)
      if (!postIds.includes(pid))
        throw new NotableValidationError(`${where}.key_posts[${j}]: post_id "${pid}" is not in this storyline's post_ids`)
      if (seenKey.has(pid)) continue
      const memberName = trimStr(kp.member_name)
      if (!memberName) throw new NotableValidationError(`${where}.key_posts[${j}]: missing member_name`)
      seenKey.add(pid)
      keyPosts.push({ post_id: pid, member_name: memberName, angle: trimStr(kp.angle) })
    }
    if (!keyPosts.length) throw new NotableValidationError(`${where}: at least one key_post required`)
    usedAnchors.add(anchor)
    for (const id of postIds) usedPosts.add(id)
    storylines.push({ kind, title, summary, significance, anchor_post_id: anchor, post_ids: postIds, key_posts: keyPosts })
  }

  const rawAttachments = obj.attachments ?? []
  if (!Array.isArray(rawAttachments)) throw new NotableValidationError('notable pass: attachments must be an array')
  const attachments = []
  const maxA = Math.max(0, Math.floor(Number(maxAttachments) || 40))
  for (const [i, a] of rawAttachments.entries()) {
    if (attachments.length >= maxA) break
    const where = `notable.attachments[${i}]`
    if (!a || typeof a !== 'object') throw new NotableValidationError(`${where}: not an object`)
    const storylineId = trimStr(a.storyline_id)
    if (!storylineId) throw new NotableValidationError(`${where}: missing storyline_id`)
    if (!openIds.has(storylineId))
      throw new NotableValidationError(`${where}: unknown storyline_id "${storylineId}"`)
    const pid = normalizePostId(a.post_id)
    if (!pid) throw new NotableValidationError(`${where}: missing post_id`)
    if (!allowed.has(pid)) throw new NotableValidationError(`${where}: unknown post_id "${pid}"`)
    if (usedPosts.has(pid)) continue // already claimed by a storyline/earlier attachment
    const memberKey = trimStr(a.member_key)
    if (!memberKey) throw new NotableValidationError(`${where}: missing member_key`)
    usedPosts.add(pid)
    attachments.push({
      storyline_id: storylineId,
      post_id: pid,
      member_key: memberKey,
      angle: trimStr(a.angle),
    })
  }

  return { storylines, attachments }
}
