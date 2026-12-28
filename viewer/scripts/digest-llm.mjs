/* Digest generator prompts, parsing and validation (docs/digests.md).

   Three shared summary surfaces consume these contracts:
   - monthly member digest  (schema/prompt id `md-v5`)
   - member profile card    (schema/prompt id `card-v2`)
   - notable entries are collected inside the monthly digest (`notable`); the
     group Digest Editor Pass turns them into month-grouped storylines.

   The model receives English post translations (`post_trans.body_en`) where
   present; the archived Japanese source is the fallback. Outputs are strict
   JSON validated here: every citation must name a post id from the input, and
   member names / career facts are guarded like the translation filler. All
   prompts are pinned by digest-llm.test.mjs so they cannot drift silently. */

import { NOTABLE_KINDS, NOTABLE_KIND_DEFS } from './notable-kinds.mjs'
import { canonicalSongsInText, songTitlesHint } from './songs.mjs'
import { canonicalShowsInText, showTitlesHint } from './shows.mjs'

export const DIGEST_PROMPT_ID = 'md-v5'
export const CARD_PROMPT_ID = 'card-v2'

/* Same five domain kinds as the group Digest Editor Pass (shared via
   notable-kinds.mjs) so member digests and the group feed use one rubric. */
export const DIGEST_KINDS = NOTABLE_KINDS
const MD_NOTABLE_RUBRIC =
  'Classify each notable by domain kind: release = ' + NOTABLE_KIND_DEFS.release + '; ' +
  'live = ' + NOTABLE_KIND_DEFS.live + '; ' +
  'roster = ' + NOTABLE_KIND_DEFS.roster + '; ' +
  'solo = ' + NOTABLE_KIND_DEFS.solo + '; ' +
  'milestone = ' + NOTABLE_KIND_DEFS.milestone + '. ' +
  'Only include group-level happenings that clear this bar: new announcements, events, releases, ' +
  'roles, milestones and notable achievements. Exclude routine diary chatter, greetings, countdown ' +
  'hype, ticket/meet-and-greet application rounds, merchandise/cafe plugs and non-cover magazine ' +
  'mentions. If a month has no qualifying happenings, return an empty "notable" array; never force ' +
  'filler entries. Preserve exact release/content format and qualifiers: say dance practice video, ' +
  'teaser, live clip, lyric video, behind-the-scenes or music video only as the post states; never ' +
  'upgrade a dance practice, teaser or other clip to a music video or drop format qualifiers. Preserve ' +
  'exact show/program titles: use canonical romanizations verbatim, never translate, omit or shorten ' +
  'them, and attribute MC/host roles to the show rather than its network or channel. Distinguish ' +
  '"Nth year" (N年目, currently in that year) from an Nth anniversary / N completed years: describe it ' +
  'as being in the Nth year and never turn it into an Nth anniversary or "N years as a member" unless ' +
  'the post explicitly says anniversary/周年 or N full years.'
export const CARD_SECTIONS = [
  'themes',
  'people',
  'places',
  'shows',
  'pets',
  'foods',
  'catchphrases',
  'milestones',
]

/* One request chunk stays under the sidecar's per-slot context (8k tokens on
   the 4-slot 32k server config): 16k English chars is ~4k tokens, leaving
   room for the instructions and ~600 output tokens. Measured bucket sizes
   (server 2026-12): p50 7.4k, p90 24k, max 297k chars — ~20 % of buckets
   exceed the threshold and run the notes map + reduce path. */
export const DIGEST_CHUNK_CHARS = 16000

/* JSON schemas for llama.cpp's grammar-constrained decoding
   (response_format: {type: 'json_schema'}). Measured on the server's
   llama.cpp b13119: supported and it removes the malformed-JSON failure mode
   (unconstrained E4B output failed JSON.parse on 1 of 6 map calls in the
   Phase 0 prototype). */
const idList = { type: 'array', minItems: 1, items: { type: 'string' } }
const notableItem = {
  type: 'object',
  properties: {
    post_id: { type: 'string' },
    kind: { type: 'string', enum: DIGEST_KINDS },
    blurb: { type: 'string' },
  },
  required: ['post_id', 'kind', 'blurb'],
  additionalProperties: false,
}
export const DIGEST_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    summary: { type: 'string' },
    bullets: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, post_ids: idList },
        required: ['text', 'post_ids'],
        additionalProperties: false,
      },
    },
    notable: { type: 'array', maxItems: 4, items: notableItem },
  },
  required: ['title', 'summary', 'bullets', 'notable'],
  additionalProperties: false,
}
export const NOTES_SCHEMA = {
  type: 'object',
  properties: {
    points: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, post_ids: idList },
        required: ['text', 'post_ids'],
        additionalProperties: false,
      },
    },
    notable: { type: 'array', maxItems: 4, items: notableItem },
  },
  required: ['points', 'notable'],
  additionalProperties: false,
}
const cardItem = {
  type: 'array',
  maxItems: 6,
  items: {
    type: 'object',
    properties: { text: { type: 'string' }, evidence: idList },
    required: ['text', 'evidence'],
    additionalProperties: false,
  },
}
export const CARD_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(CARD_SECTIONS.map((k) => [k, cardItem])),
  additionalProperties: false,
}

export const INSTR_DIGEST =
  'You write a monthly summary of one idol blog archive month for a reader ' +
  'catching up. You receive every post from one calendar month, in ' +
  'chronological order, in English translation. Each post begins with a ' +
  'header line "### post_id=<post_id> | <date>"; the text after it is the ' +
  'post. ' +
  'Output one compact JSON object with exactly these keys: ' +
  '"title" (a short headline, at most 8 words, naming the month\'s dominant ' +
  'theme or event), "summary" (1–2 sentences describing the month as a ' +
  'whole), "bullets" (2–4 short factual bullet points, or 1 for a ' +
  'single-post month; each is {"text": string, "post_ids": [post_id, ...]} ' +
  'grounded in the posts), and "notable" (0–3 genuinely newsworthy posts; ' +
  'each is {"post_id": string, "kind": one of release|live|roster|solo|' +
  'milestone, "blurb": one sentence explaining why it stands out}). ' +
  MD_NOTABLE_RUBRIC + ' ' +
  'Every claim ' +
  'must come from the provided posts; never invent facts, dates, people or ' +
  'events. Cite the bare post_id value only (for example "40319"), never a ' +
  'prefixed form like "POST 40319" or the header text; every bullet needs at ' +
  'least one valid post_id and every notable entry uses one post_id. Use ' +
  'member names as romanized in the text; never add a name that does not ' +
  'appear there. For collective relay accounts with several writers, name ' +
  'each writer as they appear in that post. Keep the tone neutral and ' +
  'concise; ignore emoji styling. Output ONLY the JSON object, no markdown ' +
  'fences and no commentary.'

export const INSTR_NOTES =
  'You index one part of an idol blog archive month to prepare a monthly ' +
  'summary. Each post begins with a header line "### post_id=<post_id> | ' +
  '<date>"; the text after it is the post. Output one compact JSON object ' +
  'with ' +
  'exactly these keys: "points" (up to 8 short factual notes covering what ' +
  'happened in this part; each is {"text": string, "post_ids": [post_id, ' +
  '...]} grounded in the posts) and "notable" (up to 4 genuinely newsworthy ' +
  'posts; each is {"post_id": string, "kind": one of release|live|roster|' +
  'solo|milestone, "blurb": one sentence explaining why it stands out}). ' +
  MD_NOTABLE_RUBRIC + ' ' +
  'Every claim must come ' +
  'from the provided posts; never invent facts, dates, people or events. Cite ' +
  'the bare post_id value only (for example "40319"), never a prefixed form ' +
  'like "POST 40319" or the header text; every point needs at least one valid ' +
  'post_id and every notable entry uses one post_id. Use member names as ' +
  'romanized in the text; never add a name that does not appear there. ' +
  'Output ONLY the JSON object, no markdown fences and no commentary.'

export const INSTR_REDUCE =
  'You combine partial notes into a monthly summary of one idol blog archive ' +
  'month for a reader catching up. The notes below cover the whole month in ' +
  'chronological order; each note carries the post_id(s) that support it and ' +
  'notable entries carry their post_id. Output one compact JSON object with ' +
  'exactly these keys: "title" (a short headline, at most 8 words, naming the ' +
  'month\'s dominant theme or event), "summary" (1–2 sentences describing the ' +
  'month as a whole), "bullets" (2–5 short factual bullet points; each is ' +
  '{"text": string, "post_ids": [post_id, ...]}), and "notable" (0–4 ' +
  'genuinely newsworthy posts; each is {"post_id": string, "kind": one of ' +
  'release|live|roster|solo|milestone, "blurb": one sentence explaining why ' +
  'it stands out}). ' +
  MD_NOTABLE_RUBRIC + ' ' +
  'Every claim must be supported by the provided notes; never invent facts, ' +
  'dates, people or events. Every bullet needs at least one valid post_id ' +
  'that appears in the notes; every notable entry uses a post_id that ' +
  'appears in the notes. Use member names as romanized in the text; never ' +
  'add a name that does not appear there. Cite the bare post_id value only ' +
  '(for example "40319"), never a prefixed form like "POST 40319" or the ' +
  'header text. Keep the tone neutral and concise. Output ONLY the JSON ' +
  'object, no markdown fences and no commentary.'

export const INSTR_CARD =
  'You maintain a current member profile card for an idol blog archive. You ' +
  'receive: (1) authoritative fan-wiki career facts — never contradict, ' +
  'invent or alter them; (2) deterministic archive stats; (3) dated monthly ' +
  'digests for this member, newest first, each starting with [YYYY-MM]. ' +
  'Older months may be condensed to their headline/title and notable ' +
  'entries; use those only for timeless history, never as evidence of a ' +
  'current fact unless it also appears in the recent window. ' +
  'Output one compact JSON object whose section keys are each an array of ' +
  '{"text": string, "evidence": [post_id, ...]} items: themes, people, ' +
  'places, shows, pets, foods, catchphrases, milestones. Each "text" is a ' +
  'short phrase in English. Recency rules: weight recent months much more ' +
  'heavily than older ones and describe who the member is NOW; when newer ' +
  'digests contradict or replace older information (favorites, projects, ' +
  'pets, people, co-stars), keep the newer fact and omit the outdated one; ' +
  'drop current facts (topics, favorites, catchphrases, people/places/shows) ' +
  'that do not appear in the recent window (roughly the last 12 months of ' +
  'activity); timeless career milestones and durable traits may come from ' +
  'any month and must stay consistent with the wiki facts. Only include ' +
  'facts grounded in the provided digests; every item must cite at least one ' +
  'evidence post_id appearing in the digest bullets or notable entries. ' +
  'Never invent post_ids, events, people or dates. Keep 0–6 items per ' +
  'section and omit empty sections. Output ONLY the JSON object, no markdown ' +
  'fences and no commentary.'

/* --------------------------------------------------------------------------
   Input rendering
   -------------------------------------------------------------------------- */

const postHeader = (post) => {
  const id = String(post.id ?? post.post_id ?? '')
  return `### post_id=${id} | ${String(post.at ?? '')}`
}

const promptSongHint = (text, songs) => songTitlesHint(canonicalSongsInText(text, songs ?? []))
const promptShowHint = (text) => showTitlesHint(canonicalShowsInText(text))
const promptHints = (text, songs) => [promptSongHint(text, songs), promptShowHint(text)].filter(Boolean).join(' ')

/** Render one digest prompt from a bucket's posts (chronological). */
export function digestMessages({ member_name: memberName = '', site = '', month = '', posts = [], songs = [] }) {
  const body = posts
    .map((p) => `${postHeader(p)}\n${String(p.en ?? p.body ?? '').trim()}`)
    .join('\n\n')
  const who = memberName ? `${memberName}${memberName === '' ? '' : ''}` : 'member'
  const head = `Member: ${who}${site ? ` (${site})` : ''}\nMonth: ${month}\nPosts: ${posts.length}`
  const hint = promptHints(body, songs)
  return [
    { role: 'system', content: hint ? `${INSTR_DIGEST} ${hint}` : INSTR_DIGEST },
    { role: 'user', content: `${head}\n\n${body}` },
  ]
}

/** Render one map-stage notes prompt for a slice of a bucket. */
export function notesMessages({ member_name: memberName = '', site = '', month = '', chunk = 0, chunks = 1, posts = [], songs = [] }) {
  const body = posts
    .map((p) => `${postHeader(p)}\n${String(p.en ?? p.body ?? '').trim()}`)
    .join('\n\n')
  const head = `Member: ${memberName || 'member'}${site ? ` (${site})` : ''}\nMonth: ${month}\nPart: ${chunk + 1}/${chunks}\nPosts: ${posts.length}`
  const hint = promptHints(body, songs)
  return [
    { role: 'system', content: hint ? `${INSTR_NOTES} ${hint}` : INSTR_NOTES },
    { role: 'user', content: `${head}\n\n${body}` },
  ]
}

/** Render the reduce prompt from map-stage notes. */
export function reduceMessages({ member_name: memberName = '', site = '', month = '', notes = [], songs = [] }) {
  const block = notes
    .map((n, i) => {
      const pts = (n.points || [])
        .map((p) => `- ${p.text} [${(p.post_ids || []).join(', ')}]`)
        .join('\n')
      const notables = (n.notable || [])
        .map((x) => `- NOTABLE ${x.kind}: ${x.blurb} [${x.post_id}]`)
        .join('\n')
      return `## Part ${i + 1}\n${pts}${notables ? `\n${notables}` : ''}`
    })
    .join('\n\n')
  const head = `Member: ${memberName || 'member'}${site ? ` (${site})` : ''}\nMonth: ${month}`
  const hint = promptHints(block, songs)
  return [
    { role: 'system', content: hint ? `${INSTR_REDUCE} ${hint}` : INSTR_REDUCE },
    { role: 'user', content: `${head}\n\n${block}` },
  ]
}

/** Render the member-card prompt. `digests` newest first. */
export function cardMessages({ member_name: memberName = '', site = '', facts = null, stats = {}, digests = [], asOf = '', songs = [] }) {
  const factsStr = facts ? JSON.stringify(facts) : '(no wiki facts available)'
  const statsStr = JSON.stringify(stats ?? {})
  const digestBlock = [...digests]
    .sort((a, b) => String(b.month ?? '').localeCompare(String(a.month ?? '')))
    .map((d) => {
      const bullets = (d.bullets || []).map((b) => `  - ${b.text} [${(b.post_ids || []).join(', ')}]`).join('\n')
      const notable = (d.notable || [])
        .map((x) => `  * ${x.kind}: ${x.blurb} [${x.post_id}]`)
        .join('\n')
      return `[${d.month}] ${d.title || ''}\n  ${d.summary || ''}${bullets ? `\n${bullets}` : ''}${notable ? `\n${notable}` : ''}`
    })
    .join('\n\n')
  const user = [
    `Member: ${memberName || 'member'}${site ? ` (${site})` : ''}`,
    `As of: ${asOf}`,
    `Wiki facts: ${factsStr}`,
    `Stats: ${statsStr}`,
    '',
    'Monthly digests (newest first):',
    digestBlock || '(none)',
  ].join('\n')
  const hint = promptHints(`${factsStr}\n${digestBlock}`, songs)
  return [
    { role: 'system', content: hint ? `${INSTR_CARD} ${hint}` : INSTR_CARD },
    { role: 'user', content: user },
  ]
}

/* --------------------------------------------------------------------------
   Chunking for map-reduce
   -------------------------------------------------------------------------- */

/** Split a bucket's posts into chunks each <= maxChars (a post longer than
 *  maxChars is split into labelled segments that keep the same post id). */
export function chunkDigestPosts(posts, maxChars = DIGEST_CHUNK_CHARS) {
  const chunks = []
  let cur = []
  let curLen = 0
  const push = () => {
    if (cur.length) {
      chunks.push(cur)
      cur = []
      curLen = 0
    }
  }
  for (const p of posts) {
    const text = String(p.en ?? p.body ?? '').trim()
    const pieces = []
    if (text.length <= maxChars) pieces.push(text)
    else {
      const size = Math.max(500, maxChars - 200)
      for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size))
    }
    for (const piece of pieces) {
      // header + newline overhead
      const cost = piece.length + 60
      if (cur.length && curLen + cost > maxChars) push()
      cur.push({ ...p, en: piece })
      curLen += cost
    }
  }
  push()
  return chunks
}

/* --------------------------------------------------------------------------
   JSON extraction + strict validation
   -------------------------------------------------------------------------- */

export class DigestValidationError extends Error {}

const trimStr = (v) => (typeof v === 'string' ? v.trim() : '')
/* Accept a bare id; tolerate the prefixes small models add despite the
   prompt ("POST 40319", "post_id=40319", "#40319") — measured on E4B. */
export const normalizePostId = (v) =>
  String(v ?? '')
    .trim()
    .replace(/^(?:post[ _-]*id\s*[=:]?|post\s+|#)\s*/i, '')
    .trim()

const idsOf = (v) => {
  if (!Array.isArray(v)) return []
  return v.map(normalizePostId).filter(Boolean)
}

/** Pull the JSON object out of a completion (tolerates code fences). */
export function extractJsonObject(raw) {
  const s = String(raw ?? '').trim()
  if (!s) throw new DigestValidationError('empty completion')
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fence ? fence[1].trim() : s
  const start = candidate.indexOf('{')
  if (start < 0) throw new DigestValidationError('no JSON object in completion')
  // brace balance for the first object (strings/escapes respected)
  let depth = 0
  let inStr = false
  let esc = false
  let end = -1
  for (let i = start; i < candidate.length; i++) {
    const c = candidate[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  if (end < 0) throw new DigestValidationError('unterminated JSON object')
  try {
    return JSON.parse(candidate.slice(start, end + 1))
  } catch (e) {
    throw new DigestValidationError(`invalid JSON: ${e.message}`)
  }
}

const checkedIds = (ids, allowed, where, requireNonEmpty = true) => {
  const clean = idsOf(ids)
  if (requireNonEmpty && !clean.length) throw new DigestValidationError(`${where}: missing post_ids`)
  for (const id of clean) {
    if (!allowed.has(id)) throw new DigestValidationError(`${where}: unknown post_id "${id}"`)
  }
  return [...new Set(clean)]
}

function normalizeNotable(list, allowed, where, max = 4) {
  if (list == null) return []
  if (!Array.isArray(list)) throw new DigestValidationError(`${where}: notable must be an array`)
  const out = []
  const seen = new Set()
  for (const [i, x] of list.entries()) {
    if (out.length >= max) break
    if (!x || typeof x !== 'object') throw new DigestValidationError(`${where}.notable[${i}]: not an object`)
    const id = normalizePostId(x.post_id)
    if (!allowed.has(id)) throw new DigestValidationError(`${where}.notable[${i}]: unknown post_id "${id}"`)
    const kind = String(x.kind ?? '').trim()
    if (!DIGEST_KINDS.includes(kind)) throw new DigestValidationError(`${where}.notable[${i}]: bad kind "${kind}"`)
    const blurb = trimStr(x.blurb)
    if (!blurb) throw new DigestValidationError(`${where}.notable[${i}]: empty blurb`)
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ post_id: id, kind, blurb })
  }
  return out
}

/** Validate + normalize a monthly digest (`md-v5`). */
export function validateDigest(raw, { allowedIds }) {
  const obj = typeof raw === 'string' ? extractJsonObject(raw) : raw
  const allowed = allowedIds instanceof Set ? allowedIds : new Set((allowedIds ?? []).map(String))
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new DigestValidationError('digest must be an object')
  const title = trimStr(obj.title)
  const summary = trimStr(obj.summary)
  if (!title) throw new DigestValidationError('digest: missing title')
  if (!summary) throw new DigestValidationError('digest: missing summary')
  if (!Array.isArray(obj.bullets) || obj.bullets.length < 1)
    throw new DigestValidationError('digest: bullets must be a non-empty array')
  const bullets = obj.bullets.slice(0, 6).map((b, i) => {
    if (!b || typeof b !== 'object') throw new DigestValidationError(`digest.bullets[${i}]: not an object`)
    const text = trimStr(b.text)
    if (!text) throw new DigestValidationError(`digest.bullets[${i}]: empty text`)
    return { text, post_ids: checkedIds(b.post_ids, allowed, `digest.bullets[${i}]`) }
  })
  const notable = normalizeNotable(obj.notable ?? [], allowed, 'digest', 4)
  return { title, summary, bullets, notable }
}

/** Validate map-stage study notes (partial digest). */
export function validateNotes(raw, { allowedIds }) {
  const obj = typeof raw === 'string' ? extractJsonObject(raw) : raw
  const allowed = allowedIds instanceof Set ? allowedIds : new Set((allowedIds ?? []).map(String))
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new DigestValidationError('notes must be an object')
  if (!Array.isArray(obj.points) || obj.points.length < 1)
    throw new DigestValidationError('notes: points must be a non-empty array')
  /* count overflow is clamped, not fatal: a retry costs minutes on the
     sidecar, and the schema's maxItems is the primary guard */
  const points = obj.points.slice(0, 10).map((p, i) => {
    if (!p || typeof p !== 'object') throw new DigestValidationError(`notes.points[${i}]: not an object`)
    const text = trimStr(p.text)
    if (!text) throw new DigestValidationError(`notes.points[${i}]: empty text`)
    return { text, post_ids: checkedIds(p.post_ids, allowed, `notes.points[${i}]`) }
  })
  const notable = normalizeNotable(obj.notable ?? [], allowed, 'notes', 4)
  return { points, notable }
}

/** Validate + normalize the member card (`card-v1`). */
export function validateCard(raw, { allowedIds }) {
  const obj = typeof raw === 'string' ? extractJsonObject(raw) : raw
  const allowed = allowedIds instanceof Set ? allowedIds : new Set((allowedIds ?? []).map(String))
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new DigestValidationError('card must be an object')
  const sections = {}
  for (const key of CARD_SECTIONS) {
    const list = obj[key]
    if (list == null) continue
    if (!Array.isArray(list)) throw new DigestValidationError(`card.${key}: must be an array`)
    const items = []
    for (const [i, it] of list.slice(0, 6).entries()) {
      if (!it || typeof it !== 'object') throw new DigestValidationError(`card.${key}[${i}]: not an object`)
      const text = trimStr(it.text)
      if (!text) throw new DigestValidationError(`card.${key}[${i}]: empty text`)
      const evidence = checkedIds(it.evidence, allowed, `card.${key}[${i}]`)
      items.push({ text, evidence })
    }
    if (items.length) sections[key] = items
  }
  for (const key of Object.keys(obj)) {
    if (!CARD_SECTIONS.includes(key)) throw new DigestValidationError(`card: unknown section "${key}"`)
  }
  if (!Object.keys(sections).length) throw new DigestValidationError('card: no sections')
  return sections
}

/* --------------------------------------------------------------------------
   Model call + reviving guards
   -------------------------------------------------------------------------- */

/** Single chat completion against a llama.cpp server (OpenAI-compatible). */
export async function chatCompletion(endpoint, messages, { maxTokens = 2000, timeoutMs = 900000, schema = null } = {}) {
  const body = {
    messages,
    temperature: 0,
    top_k: 1,
    max_tokens: maxTokens,
    stream: false,
    chat_template_kwargs: { enable_thinking: false },
  }
  if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'digest', strict: true, schema } }
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`http ${res.status}`)
  const json = await res.json()
  const content = json?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error('no completion')
  return content.trim()
}

const THINKING_RE =
  /(the user wants me to|target translation|drafting the translation|^\s*analysis:|let me (translate|break|summarize|write))/im

/** A completion that is a reasoning trace instead of the requested JSON. */
export function looksLikeThinking(text) {
  return THINKING_RE.test(String(text ?? '').slice(0, 600))
}

/** Reject CJK-dominated output when the source was English (echoed source). */
export function looksJapanese(text) {
  const chars = [...String(text ?? '')].filter((c) => !/\s/.test(c))
  if (!chars.length) return false
  return chars.filter((c) => /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(c)).length / chars.length > 0.35
}

/** Strip markdown fences/surrounding prose before validating a completion. */
export function cleanCompletion(raw) {
  return String(raw ?? '').trim()
}
