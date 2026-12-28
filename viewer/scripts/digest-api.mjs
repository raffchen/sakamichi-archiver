/* Read-side API for the shared digest tables (schema v15): one member's
   monthly digests + card for GET /api/digests/member/<key>.

   Kept out of server.mjs so the response shape and the per-member cache are
   unit-tested against a real temp SQLite DB (scripts/digest-api.test.mjs).
   The server passes its lazy read-only DB getter; an absent DB returns null
   (the route serves an empty payload) so the UI degrades quietly before the
   first build lands. */

import { canonicalizeShowStrings, canonicalizeShowTitles } from './shows.mjs'

export function emptyDigestPayload() {
  return {
    card: null,
    facts: null,
    months: [],
    generated: { count: 0, newest_month: null, oldest_month: null, latest_at: null },
  }
}

/** `/api/digests/member/<key>` -> decoded directory key, else null. Rejects
 *  malformed percent-encoding, slashes and dot segments (the same shape as
 *  server.mjs's safeSegment, kept here so the route's parsing is testable). */
export function memberKeyFromDigestPath(pathname) {
  const prefix = '/api/digests/member/'
  if (typeof pathname !== 'string' || !pathname.startsWith(prefix)) return null
  let raw = pathname.slice(prefix.length)
  if (raw.endsWith('/')) raw = raw.slice(0, -1)
  if (!raw) return null
  try {
    const key = decodeURIComponent(raw)
    if (!key || key === '.' || key === '..' || /[/\\]/.test(key)) return null
    return key
  } catch {
    return null
  }
}

const parseArray = (value) => {
  try {
    const v = JSON.parse(value)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

const parseObject = (value) => {
  try {
    const v = JSON.parse(value)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

/* 'YYYY/MM' (DB month) -> 'YYYY-MM' (the client/URL month form; matches
   fmtMonthKey and /api/blog?month=). Anything else is dropped. */
const toClientMonth = (month) => {
  const m = /^(\d{4})[/-](\d{2})$/.exec(String(month ?? '').trim())
  if (!m || +m[2] < 1 || +m[2] > 12) return null
  return `${m[1]}-${m[2]}`
}

const cleanBullets = (value) =>
  parseArray(value)
    .filter((b) => b && typeof b.text === 'string' && Array.isArray(b.post_ids))
    .map((b) => ({
      text: canonicalizeShowTitles(b.text),
      post_ids: b.post_ids.map((id) => String(id)).filter(Boolean),
    }))

const cleanNotable = (value) =>
  parseArray(value)
    .filter(
      (n) =>
        n &&
        n.post_id != null &&
        typeof n.kind === 'string' &&
        typeof n.blurb === 'string',
    )
    .map((n) => ({ post_id: String(n.post_id), kind: n.kind, blurb: canonicalizeShowTitles(n.blurb) }))

/**
 * @param {{ getDb: () => import('node:sqlite').DatabaseSync | null, maxEntries?: number }} o
 */
export function createDigestApi({ getDb, maxEntries = 200 } = {}) {
  if (typeof getDb !== 'function') throw new Error('createDigestApi: getDb function required')
  const cap = Math.max(1, Math.floor(Number(maxEntries) || 200))
  const cache = new Map() // member_key -> { stamp, payload }

  function revision(db, key) {
    const rows = db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(generated_at) AS g, MAX(input_hash) AS h
           FROM member_digests WHERE member_key = ?`,
      )
      .get(key)
    const card = db
      .prepare('SELECT generated_at AS g, input_hash AS h FROM member_cards WHERE member_key = ?')
      .get(key)
    const facts = db
      .prepare('SELECT input_hash AS h, fetched_at AS f FROM member_facts WHERE member_key = ?')
      .get(key)
    return `${rows?.n ?? 0}:${rows?.g ?? ''}:${rows?.h ?? ''}:${card?.g ?? ''}:${card?.h ?? ''}:${facts?.h ?? ''}:${facts?.f ?? ''}`
  }

  return {
    /** One member's payload, or null when the search DB is not built yet.
     *  A cached payload is reused while the member's table revision is
     *  unchanged; generated/updated rows win on the very next request. */
    getMemberDigest(key) {
      if (!key) return null
      const db = getDb()
      if (!db) return null
      const stamp = revision(db, key)
      const hit = cache.get(key)
      if (hit && hit.stamp === stamp) return hit.payload

      const rows = db
        .prepare(
          `SELECT month, post_count, title, summary, bullets, notable, src, prompt, input_hash, generated_at
             FROM member_digests WHERE member_key = ? ORDER BY month DESC`,
        )
        .all(key)
      const months = []
      for (const r of rows) {
        const month = toClientMonth(r.month)
        if (!month) continue
        months.push({
          month,
          post_count: Number(r.post_count ?? 0),
          title: canonicalizeShowTitles(r.title),
          summary: canonicalizeShowTitles(r.summary),
          bullets: cleanBullets(r.bullets),
          notable: cleanNotable(r.notable),
          src: String(r.src ?? ''),
          prompt: String(r.prompt ?? ''),
          generated_at: String(r.generated_at ?? ''),
        })
      }
      months.sort((a, b) => b.month.localeCompare(a.month))

      const cardRow = db
        .prepare('SELECT card, src, prompt, generated_at FROM member_cards WHERE member_key = ?')
        .get(key)
      let card = null
      if (cardRow) {
        const parsed = parseObject(cardRow.card)
        if (parsed)
          card = {
            ...canonicalizeShowStrings(parsed),
            src: cardRow.src ?? null,
            prompt: cardRow.prompt ?? null,
            generated_at: cardRow.generated_at ?? null,
          }
      }

      const factsRow = db
        .prepare('SELECT facts, source, source_rev, fetched_at, input_hash FROM member_facts WHERE member_key = ?')
        .get(key)
      let facts = null
      if (factsRow) {
        const parsed = parseObject(factsRow.facts)
        if (parsed)
          facts = {
            ...parsed,
            source: factsRow.source ?? null,
            source_rev: factsRow.source_rev ?? null,
            fetched_at: factsRow.fetched_at ?? null,
          }
      }

      const stamps = [...months.map((m) => m.generated_at), card?.generated_at].filter(
        (s) => typeof s === 'string' && s,
      )
      const latest_at = stamps.length ? stamps.reduce((a, b) => (a > b ? a : b)) : null
      const payload = {
        card,
        facts,
        months,
        generated: {
          count: months.length,
          newest_month: months[0]?.month ?? null,
          oldest_month: months[months.length - 1]?.month ?? null,
          latest_at,
        },
      }
      cache.delete(key)
      cache.set(key, { stamp, payload })
      while (cache.size > cap) cache.delete(cache.keys().next().value)
      return payload
    },
    clearCache() {
      cache.clear()
    },
  }
}
