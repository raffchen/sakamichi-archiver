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
import { NOTABLE_KINDS, NOTABLE_KIND_RANK, notableStorylineId } from './notable-kinds.mjs'
import {
  NOTABLE_INCLUSION_RULES,
  NOTABLE_KIND_DEFS,
} from './notable-kinds.mjs'
import { canonicalSongsInText, canonicalizeSongStrings, songTitlesHint } from './songs.mjs'
import { buildAliasMap, replaceMemberAliases } from './member-aliases.mjs'
import { yearOrdinalError } from './anniversaries.mjs'
import {
  canonicalShowsInText,
  canonicalizeShowStrings,
  canonicalizeShowTitles,
  misattributesShowRoleToChannel,
  showTitlesHint,
} from './shows.mjs'

export {
  NOTABLE_INCLUSION_RULES,
  NOTABLE_KINDS,
  NOTABLE_KIND_DEFS,
  NOTABLE_KIND_RANK,
  notableStorylineId,
}

export const NOTABLE_PROMPT_ID = 'notable-pass-v6'

/* The group-level Digest feed taxonomy. Order is also the display/rank order
   inside a month (release, live, roster, solo, milestone). */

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
  'role or milestone. Keep each song\'s qualifiers and roles exact: an Under song, a Senbatsu selection and a ' +
  'title-track role are distinct; never move a center, W-center or formation from one song to another (for example, ' +
  'an Under song W-center must stay attributed to that Under song, not the title single). State the specific song ' +
  'title when known, and keep formation/role announcements and music-video/release beats separate when they belong ' +
  'to different songs. Preserve the exact content/release format and qualifiers from the candidate summaries: ' +
  'a dance practice, practice video, teaser, live clip, lyric video, promo or behind-the-scenes clip is not a ' +
  'music video. Only call a release a "music video" when a candidate summary explicitly says a music video/MV ' +
  'was released; never upgrade "video" or "dance practice" to "music video", never infer a video format from ' +
  'mentions of MV choreography or scenes, and name the exact format (for example "dance practice video") in the ' +
  'title and summary. Use exact show/program titles from the candidate summaries (for example ' +
  '"Nogizaka Otameshichuu"), never translate, omit or shorten them, and attribute MC/host/regular roles to the ' +
  'specific show rather than its network/channel: never write "<channel> MC" when the source says the member is ' +
  'MC of a show on that channel; name the show and role in the title and summary. ' +
  'Distinguish "Nth year" / N年目 from an Nth anniversary: if a candidate says someone is in her or his ' +
  'fifth year (Nth year since joining), say "in her fifth year" or "enters her fifth year", never ' +
  '"celebrates 5th anniversary" or "five years as a member"; use anniversary/N full years only when the ' +
  'source explicitly says anniversary/周年 or N completed years. ' +
  'For same-event posts, choose 1-3 key posts with a short member angle or role and ' +
  'put every other related post in post_ids. For every post in post_ids that is not a key_post, ' +
  'add a short non-empty angle to the post_angles object keyed by its bare post_id string ' +
  '(for example {"40319": "Reflected on the ceremony"}, at most 160 characters); ' +
  'never leave a related post without an angle. When a post from this month is a late reflection on an ' +
  'earlier open storyline, put it in attachments instead of creating a duplicate storyline. ' +
  'Every storyline needs a short significance phrase explaining why it was chosen. ' +
  'Output one compact JSON object with exactly these keys: ' +
  '"storylines" (array of {"kind": one of release|live|roster|solo|milestone, ' +
  '"title": short English headline at most 12 words, "summary": 1-2 English sentences describing the ' +
  'happening as a whole, "significance": short English phrase stating why it was chosen, ' +
  '"anchor_post_id": string, "post_ids": [string, ...], ' +
  '"post_angles": {post_id: short angle, ...}, ' +
  '"key_posts": [{"post_id": string, "member_name": string, "angle": short role or angle}, ...]}) and ' +
  '"attachments" (array of {"storyline_id": string, "post_id": string, "member_key": string, "angle": short role or angle}). ' +
  'Every claim must come from the provided candidate summaries and open storylines; never invent facts, ' +
  'dates, people, events, post_id values or storyline_id values. Cite the bare post_id value only ' +
  '(for example "40319"), never a prefixed form like "POST 40319". Use only the canonical romanized member names ' +
  'supplied in the input; never use nicknames, shortened names or informal romanizations from the blurbs ' +
  '(replace a nickname with the canonical romanized member name), and do not output Japanese characters. Anchor each new storyline on one candidate ' +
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
          post_angles: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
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
        required: ['kind', 'title', 'summary', 'significance', 'anchor_post_id', 'post_ids', 'post_angles', 'key_posts'],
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
  const hint = [
    songTitlesHint(canonicalSongsInText(`${body}\n${openBlock}`, songs ?? [])),
    showTitlesHint(canonicalShowsInText(`${body}\n${openBlock}`)),
  ]
    .filter(Boolean)
    .join(' ')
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
const ANGLE_MAX_CHARS = 160

/** Deterministic post-validation guards: canonical song titles and the
 *  member-name roster/source guard (shared with the monthly digest
 *  generator). Throws NotableValidationError so the generator can feed the
 *  rejection back for one corrective retry. */
const DANCE_PRACTICE_RE = /\bdance[\s-]*practice\b|\bpractice video\b/i
const MV_CLAIM_RE = /\bmusic video\b|\bMV\b/i
const SOURCE_MV_RELEASE_RE =
  /\b(?:music video|MV)\b[^.\n]{0,120}\b(?:released|premiered|available|out|uploaded)\b|\b(?:released|premiered|available|out|uploaded)\b[^.\n]{0,120}\b(?:music video|MV)\b/i
const VIDEO_WORD_RE = /\b(?:video|clip|released)\b/i
const NON_MV_FORMATS = [
  { name: 'dance practice', sourceRe: DANCE_PRACTICE_RE, labelRe: DANCE_PRACTICE_RE },
  { name: 'teaser', sourceRe: /\bteaser\b/i, labelRe: /\bteaser\b/i },
  { name: 'lyric video', sourceRe: /\blyric video\b/i, labelRe: /\blyric video\b/i },
  {
    name: 'live/performance clip',
    sourceRe: /\b(?:live|performance) (?:video|clip)\b/i,
    labelRe: /\b(?:live|performance) (?:video|clip)\b/i,
  },
]

const storyOutputText = (s) =>
  [
    s.title,
    s.summary,
    s.significance,
    ...Object.values(s.post_angles ?? {}),
    ...(s.key_posts ?? []).map((k) => k.angle ?? ''),
  ].join(' ')

/** Reject upgrading a non-MV source clip (for example a dance practice
 *  video) to a "music video" claim. Candidate blurbs are the source of truth
 *  for each storyline; the guard only fires when a cited candidate clearly
 *  names a different video format. */
function checkVideoFormatFidelity(result, candidates = []) {
  const blurbs = new Map((candidates ?? []).map((c) => [String(c?.post_id ?? ''), String(c?.blurb ?? '')]))
  if (!blurbs.size) return
  for (const s of result?.storylines ?? []) {
    const source = (s.post_ids ?? [])
      .map((id) => blurbs.get(String(id)) ?? '')
      .filter(Boolean)
      .join(' ')
    if (!source) continue
    const out = storyOutputText(s)
    const sourceHasMvRelease = SOURCE_MV_RELEASE_RE.test(source)
    for (const fmt of NON_MV_FORMATS) {
      if (!fmt.sourceRe.test(source) || sourceHasMvRelease) continue
      const mentionsFormat = fmt.labelRe.test(out)
      if (MV_CLAIM_RE.test(out) && !mentionsFormat) {
        throw new NotableValidationError(
          `storyline "${s.title}" claims a music video but its source describes a ${fmt.name}`,
        )
      }
      if (fmt.name === 'dance practice' && !mentionsFormat && VIDEO_WORD_RE.test(out)) {
        throw new NotableValidationError(
          `storyline "${s.title}" drops the dance practice format from its source; name it as a dance practice video`,
        )
      }
    }
  }
  for (const a of result?.attachments ?? []) {
    const source = blurbs.get(String(a?.post_id ?? '')) ?? ''
    if (!source) continue
    const out = String(a?.angle ?? '')
    if (SOURCE_MV_RELEASE_RE.test(source)) continue
    for (const fmt of NON_MV_FORMATS) {
      if (!fmt.sourceRe.test(source)) continue
      const mentionsFormat = fmt.labelRe.test(out)
      if (MV_CLAIM_RE.test(out) && !mentionsFormat) {
        throw new NotableValidationError(
          `attachment ${a.post_id} claims a music video but its source describes a ${fmt.name}`,
        )
      }
    }
  }
}

function checkAnniversaryFidelity(result, candidates = []) {
  const blurbs = new Map((candidates ?? []).map((c) => [String(c?.post_id ?? ''), String(c?.blurb ?? '')]))
  if (!blurbs.size) return
  for (const s of result?.storylines ?? []) {
    const source = (s.post_ids ?? [])
      .map((id) => blurbs.get(String(id)) ?? '')
      .filter(Boolean)
      .join(' ')
    if (!source) continue
    const err = yearOrdinalError(storyOutputText(s), source)
    if (err) throw new NotableValidationError(`storyline "${s.title}": ${err}`)
  }
}

function checkShowRoleFidelity(result, candidates = []) {
  const blurbs = new Map(
    (candidates ?? []).map((c) => [String(c?.post_id ?? ''), canonicalizeShowTitles(String(c?.blurb ?? ''))]),
  )
  if (!blurbs.size) return
  for (const s of result?.storylines ?? []) {
    const source = (s.post_ids ?? [])
      .map((id) => blurbs.get(String(id)) ?? '')
      .filter(Boolean)
      .join(' ')
    if (!source) continue
    for (const show of canonicalShowsInText(source)) {
      if (!/\b(?:MC|host|anchor|presenter|regular)\b/i.test(source)) continue
      for (const field of ['title', 'summary']) {
        const bad = misattributesShowRoleToChannel(s[field] ?? '')
        if (bad && bad.title === show.title) {
          throw new NotableValidationError(
            `storyline ${field} attributes the role to ${show.channel} instead of the show ${show.title}`,
          )
        }
      }
    }
  }
}

/** Deterministic post-validation guards: canonical song/show titles, video-format
 *  fidelity, show-role attribution and the member-name roster/source guard
 *  (shared with the monthly digest generator). Throws NotableValidationError
 *  so the generator can feed the rejection back for one corrective retry. */
export function guardNotablePass(
  result,
  { sourceText = '', members = [], site = null, songs = [], candidates = [] } = {},
) {
  let out = result
  if (songs?.length) out = canonicalizeSongStrings(out, songs)
  out = canonicalizeShowStrings(out)
  checkVideoFormatFidelity(out, candidates)
  checkAnniversaryFidelity(out, candidates)
  checkShowRoleFidelity(out, candidates)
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
      ...Object.values(s.post_angles ?? {}),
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
      /* drop hallucinated citations instead of failing the whole pass; the
         surviving storyline is still fully grounded in allowed post ids */
      if (!allowed.has(pid)) continue
      if (!rawIds.includes(pid)) rawIds.push(pid)
    }
    /* a post belongs to one storyline at most; keep first claim */
    const postIds = rawIds.filter((id) => !usedPosts.has(id))
    if (!postIds.includes(anchor)) postIds.unshift(anchor)
    if (!postIds.length) continue
    const rawPostAngles = s.post_angles ?? {}
    if (typeof rawPostAngles !== 'object' || Array.isArray(rawPostAngles))
      throw new NotableValidationError(`${where}: post_angles must be an object`)
    const postAngles = {}
    for (const [rawKey, rawValue] of Object.entries(rawPostAngles)) {
      const pid = normalizePostId(rawKey)
      if (!pid || !postIds.includes(pid)) continue
      if (Object.prototype.hasOwnProperty.call(postAngles, pid)) continue
      const angle = trimStr(rawValue)
      if (!angle)
        throw new NotableValidationError(`${where}.post_angles: missing non-empty angle for post_id "${pid}"`)
      if (angle.length > ANGLE_MAX_CHARS)
        throw new NotableValidationError(
          `${where}.post_angles: angle for post_id "${pid}" exceeds ${ANGLE_MAX_CHARS} characters`,
        )
      postAngles[pid] = angle
    }
    if (!Array.isArray(s.key_posts)) throw new NotableValidationError(`${where}: key_posts must be an array`)
    const keyPosts = []
    const seenKey = new Set()
    for (const [j, kp] of s.key_posts.slice(0, 3).entries()) {
      if (!kp || typeof kp !== 'object') throw new NotableValidationError(`${where}.key_posts[${j}]: not an object`)
      const pid = normalizePostId(kp.post_id)
      if (!pid) continue
      if (!allowed.has(pid)) continue
      if (!postIds.includes(pid)) {
        /* a key perspective that is a valid candidate but omitted from post_ids
           is folded back into the storyline instead of failing the whole pass */
        if (usedPosts.has(pid))
          throw new NotableValidationError(
            `${where}.key_posts[${j}]: post_id "${pid}" already belongs to an earlier storyline`,
          )
        postIds.push(pid)
      }
      if (seenKey.has(pid)) continue
      const memberName = trimStr(kp.member_name)
      if (!memberName) throw new NotableValidationError(`${where}.key_posts[${j}]: missing member_name`)
      seenKey.add(pid)
      keyPosts.push({ post_id: pid, member_name: memberName, angle: trimStr(kp.angle) })
    }
    if (!keyPosts.length) throw new NotableValidationError(`${where}: at least one key_post required`)
    const keyIds = new Set(keyPosts.map((k) => k.post_id))
    for (const pid of postIds) {
      if (keyIds.has(pid)) continue
      if (!postAngles[pid])
        throw new NotableValidationError(`${where}.post_angles: missing non-empty angle for related post_id "${pid}"`)
    }
    usedAnchors.add(anchor)
    for (const id of postIds) usedPosts.add(id)
    storylines.push({
      kind,
      title,
      summary,
      significance,
      anchor_post_id: anchor,
      post_ids: postIds,
      post_angles: postAngles,
      key_posts: keyPosts,
    })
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
    const pid = normalizePostId(a.post_id)
    if (!pid) throw new NotableValidationError(`${where}: missing post_id`)
    if (!allowed.has(pid)) continue
    if (!openIds.has(storylineId)) continue // stale/unknown open storyline target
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
