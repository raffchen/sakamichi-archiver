/* Monthly digest generator orchestration (docs/digests.md Phase 1).

   Sits on top of digest-llm.mjs (prompts/schemas/validation) and db.mjs
   (digest store + input hashes). Responsibilities:
   - pending-work selection: missing rows, prompt/id-hash drift, or a stronger
     src tier (the same tier rule as the translation filler);
   - the direct / map-reduce call plan through the sidecar with schema-
     constrained decoding;
   - one retry with corrective feedback on citation / name-guard failures;
   - the member-name guard (reuses the roster romaji: no wrong-site names,
     no roster names that do not appear in the source text);
   - global request concurrency across buckets/chunks (the sidecar has a
     fixed slot count; oversubscribing just queues inside llama.cpp).

   Cards and notable weeks are later phases; this module only writes monthly
   digests. */

import {
  DIGEST_CHUNK_CHARS,
  DIGEST_PROMPT_ID,
  DIGEST_SCHEMA,
  NOTES_SCHEMA,
  chatCompletion,
  chunkDigestPosts,
  digestMessages,
  looksLikeThinking,
  notesMessages,
  reduceMessages,
  validateDigest,
  validateNotes,
} from './digest-llm.mjs'
import { digestInputHash } from './db.mjs'
import { canonicalizeSongStrings } from './songs.mjs'
import { canonicalizeShowStrings } from './shows.mjs'
import { yearOrdinalError } from './anniversaries.mjs'

/* Matches the translation filler's tier ladder (search-db.md §7.1): a
   stronger label may replace a weaker one; a weaker generator never
   downgrades a stronger row. `gemma4` is the file/off-box tier; the server
   sidecar writes TRANSLATE_SRC (e2b/e4b). `glm-5.3-flash` is the hosted-API
   fallback used for buckets the 26B off-box model cannot validate; it ranks
   above gemma4 so a later gemma4 pass does not re-pick and overwrite it. */
export const DIGEST_SRC_RANK = { fugumt: 1, e2b: 2, e4b: 3, gemma4: 4, 'glm-5.3-flash': 5 }
export const digestSrcRank = (src) => DIGEST_SRC_RANK[String(src ?? '').trim()] ?? 0

export class DigestGenerationError extends Error {}

const normMonth = (m) => (m == null ? null : String(m).trim().replace('-', '/'))

/** Does a stored row still satisfy (hash + prompt + tier) for this src? */
export function isDigestPending(existing, bucketHash, { src, prompt = DIGEST_PROMPT_ID }) {
  if (!existing) return true
  if (existing.prompt !== prompt) return true
  if (existing.input_hash !== bucketHash) return true
  return digestSrcRank(src) > digestSrcRank(existing.src)
}

/**
 * Pick pending buckets with optional filters and deterministic priority.
 * `buckets` are db.digestBuckets() rows; `existing` are db.digestRows().
 * Priority: the archive's open month first, then newest closed months
 * descending (recent history is what the UI shows first); ties by member.
 * `force` ignores the existing row (prompt/model experiments).
 */
export function selectPendingDigests({
  buckets = [],
  existing = [],
  src = 'e4b',
  prompt = DIGEST_PROMPT_ID,
  member = null,
  site = null,
  from = null,
  to = null,
  limit = 0,
  force = false,
}) {
  const byKey = new Map((existing ?? []).map((r) => [`${r.member_key}\u0000${r.month}`, r]))
  const members = member == null ? null : new Set((Array.isArray(member) ? member : [member]).map(String))
  const fromM = normMonth(from)
  const toM = normMonth(to)
  let latest = ''
  for (const b of buckets) if (b.month > latest) latest = b.month
  const out = []
  for (const b of buckets) {
    if (members && !members.has(String(b.member_key))) continue
    if (site && b.site !== site) continue
    if (fromM && b.month < fromM) continue
    if (toM && b.month > toM) continue
    const hash = digestInputHash(b.posts)
    const ex = byKey.get(`${b.member_key}\u0000${b.month}`) ?? null
    if (!force && !isDigestPending(ex, hash, { src, prompt })) continue
    out.push({ bucket: b, hash, existing: ex })
  }
  out.sort((a, b) => {
    const ao = a.bucket.month === latest ? 0 : 1
    const bo = b.bucket.month === latest ? 0 : 1
    if (ao !== bo) return ao - bo
    if (a.bucket.month !== b.bucket.month) return a.bucket.month > b.bucket.month ? -1 : 1
    return a.bucket.member_key < b.bucket.member_key
      ? -1
      : a.bucket.member_key > b.bucket.member_key
        ? 1
        : 0
  })
  return limit > 0 ? out.slice(0, limit) : out
}

const normText = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Member-name guard for outputs derived from English post text. Roster
 * member names are the canonical romanizations; an output must not introduce
 * a roster name that is absent from the source text it was shown. A member
 * from another site is allowed only when the source text itself names them
 * (e.g. a blog post mentioning a Sakurazaka46 member); otherwise that is a
 * wrong-site drift and is rejected.
 * @returns {Array<{name: string, message: string}>}
 */
/**
 * Build the roster used by the name guard from the two sources the viewer
 * has: `archive.config.json` members (a small hand-maintained list) and
 * `public/blog-generations.json` (the wiki-sourced roster for every blog
 * member, graduated included — the same map the member directory uses).
 */
export function buildRoster({ config = null, generations = null } = {}) {
  const out = []
  const seen = new Set()
  const add = (slug, roman, site) => {
    const r = String(roman ?? '').trim()
    if (!r) return
    const key = `${site ?? ''}\u0000${r.toLowerCase().replace(/\s+/g, ' ')}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ slug: String(slug ?? ''), roman: r, site: site ?? null })
  }
  for (const [slug, m] of Object.entries(config?.members ?? {})) add(slug, m?.roman, m?.site)
  for (const [site, map] of Object.entries(generations ?? {})) {
    if (!map || typeof map !== 'object') continue
    for (const [uuid, g] of Object.entries(map)) {
      /* relay accounts (3期生="3rd Generation", 新4期生=…) are collective
         labels, not individual member names: matching "3rd Generation" in a
         digest about another site's 3rd-gen member is a false positive. */
      if (g?.relay) continue
      add(g?.name ?? uuid, g?.roman, site)
    }
  }
  return out
}

export function checkDigestNames(text, { sourceText = '', members = [], site = null }) {
  const out = []
  const hay = normText(text)
  if (!hay) return out
  const src = normText(sourceText)
  const seen = new Set()
  for (const m of members ?? []) {
    const roman = String(m?.roman ?? '').trim()
    if (!roman) continue
    const key = normText(roman)
    if (!key || !hay.includes(key)) continue
    const mSite = m?.site ? String(m.site) : null
    const inSource = src.includes(key)
    if (!inSource && site && mSite && mSite !== site) {
      if (seen.has(`site:${key}`)) continue
      seen.add(`site:${key}`)
      out.push({ name: roman, message: `mentioned ${roman} from another site (${mSite})` })
    } else if (!inSource) {
      if (seen.has(`src:${key}`)) continue
      seen.add(`src:${key}`)
      out.push({ name: roman, message: `mentioned ${roman}, which does not appear in the posts` })
    }
  }
  return out
}

const digestOutputText = (d) =>
  [d.title, d.summary, ...(d.bullets ?? []).map((b) => b.text), ...(d.notable ?? []).map((n) => n.blurb)].join('\n')

const notesOutputText = (n) =>
  [...(n.points ?? []).map((p) => p.text), ...(n.notable ?? []).map((z) => z.blurb)].join('\n')

const postsSourceText = (posts) => posts.map((p) => String(p.en ?? p.body ?? p.title ?? '')).join('\n')

const notesSourceText = (notes) =>
  notes
    .map((n) =>
      [
        ...(n.points ?? []).map((p) => p.text),
        ...(n.notable ?? []).map((z) => z.blurb),
      ].join('\n'),
    )
    .join('\n')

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

/**
 * Build a generator bound to one sidecar endpoint + src label.
 * `call` is injectable for tests; it defaults to chatCompletion.
 */
export function createDigestGenerator({
  endpoint,
  src = 'e4b',
  members = [],
  songs = [],
  timeoutMs = 900000,
  chunkChars = DIGEST_CHUNK_CHARS,
  concurrency = 4,
  digestMaxTokens = 1800,
  notesMaxTokens = 1400,
  maxAttempts = 2,
  log = () => {},
  now = () => new Date().toISOString(),
  call = chatCompletion,
} = {}) {
  if (!endpoint) throw new Error('createDigestGenerator: endpoint required')
  const limit = createLimiter(concurrency)

  async function requestOnce(messages, schema, maxTokens) {
    return limit(() => call(endpoint, messages, { maxTokens, timeoutMs, schema }))
  }

  /**
   * One model call with strict validation + one corrective retry. `validate`
   * receives the raw completion string; `getText` extracts the prose for the
   * name guard; `sourceText` is what the model was shown.
   */
  async function callValidated({
    tag,
    site = null,
    buildMessages,
    schema,
    maxTokens,
    validate,
    getText,
    sourceText = null,
  }) {
    let lastErr = null
    let raw = null
    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const base = buildMessages()
      const messages =
        attempt === 0
          ? base
          : [
              ...base,
              ...(raw ? [{ role: 'assistant', content: raw }] : []),
              {
                role: 'user',
                content:
                  `Your previous output was rejected (${errText(lastErr)}). ` +
                  'Fix that and return ONLY the corrected JSON object. Cite only post_id ' +
                  'values from the posts and mention only member names that appear in the posts.',
              },
            ]
      try {
        raw = await requestOnce(messages, schema, maxTokens)
        if (!raw) throw new Error('empty completion')
        if (looksLikeThinking(raw)) throw new Error('completion looks like a thinking trace')
        let out = validate(raw)
        if (songs?.length) out = canonicalizeSongStrings(out, songs)
        out = canonicalizeShowStrings(out)
        if (sourceText != null && members?.length) {
          const bad = checkDigestNames(getText(out), { sourceText, members, site })
          if (bad.length) throw new Error(bad.map((b) => b.message).join('; '))
        }
        if (sourceText != null) {
          const yearErr = yearOrdinalError(getText(out), sourceText)
          if (yearErr) throw new Error(yearErr)
        }
        return out
      } catch (e) {
        lastErr = e
        if (attempt < maxAttempts - 1) log(`  ~ ${tag}: ${errText(e)} — retrying once`)
      }
    }
    throw new DigestGenerationError(`${tag}: ${errText(lastErr)}`)
  }

  /**
   * Generate one monthly digest for a bucket with full post texts.
   * `bucket`: { member_key, month, site, member_name, posts: [{ post_id, at,
   *   title, body_md5, en }] }. Returns the row fields db.upsertDigest takes.
   */
  async function digestBucket(bucket) {
    const posts = bucket?.posts ?? []
    if (!posts.length) throw new DigestGenerationError(`${bucket?.member_key}/${bucket?.month}: no posts`)
    const meta = { member_name: bucket.member_name ?? '', site: bucket.site ?? '', month: bucket.month }
    const allowedAll = new Set(posts.map((p) => String(p.post_id)))
    const chunks = chunkDigestPosts(posts, chunkChars)
    let digest
    if (chunks.length <= 1) {
      digest = await callValidated({
        tag: `${bucket.member_key}/${bucket.month} digest`,
        site: bucket.site,
        buildMessages: () => digestMessages({ ...meta, posts, songs }),
        schema: DIGEST_SCHEMA,
        maxTokens: digestMaxTokens,
        validate: (raw) => validateDigest(raw, { allowedIds: allowedAll }),
        getText: digestOutputText,
        sourceText: postsSourceText(posts),
      })
    } else {
      log(`  ${bucket.member_key}/${bucket.month}: ${posts.length} posts → ${chunks.length} chunks (map-reduce)`)
      const notes = await Promise.all(
        chunks.map((chunk, i) => {
          const ids = new Set(chunk.map((p) => String(p.post_id)))
          return callValidated({
            tag: `${bucket.member_key}/${bucket.month} notes#${i}`,
            site: bucket.site,
            buildMessages: () =>
              notesMessages({ ...meta, chunk: i, chunks: chunks.length, posts: chunk, songs }),
            schema: NOTES_SCHEMA,
            maxTokens: notesMaxTokens,
            validate: (raw) => validateNotes(raw, { allowedIds: ids }),
            getText: notesOutputText,
            sourceText: postsSourceText(chunk),
          })
        }),
      )
      const noteIds = new Set()
      for (const n of notes) {
        for (const p of n.points) for (const id of p.post_ids) noteIds.add(id)
        for (const z of n.notable) noteIds.add(z.post_id)
      }
      digest = await callValidated({
        tag: `${bucket.member_key}/${bucket.month} reduce`,
        site: bucket.site,
        buildMessages: () => reduceMessages({ ...meta, notes, songs }),
        schema: DIGEST_SCHEMA,
        maxTokens: digestMaxTokens,
        validate: (raw) => validateDigest(raw, { allowedIds: noteIds }),
        getText: digestOutputText,
        sourceText: notesSourceText(notes),
      })
    }
    return {
      member_key: bucket.member_key,
      month: bucket.month,
      post_count: posts.length,
      title: digest.title,
      summary: digest.summary,
      bullets: digest.bullets,
      notable: digest.notable,
      src,
      prompt: DIGEST_PROMPT_ID,
      input_hash: digestInputHash(posts),
      generated_at: now(),
    }
  }

  return { src, prompt: DIGEST_PROMPT_ID, digestBucket }
}
