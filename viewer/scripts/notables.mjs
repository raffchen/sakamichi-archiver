/* Notable feed derivation + API (Phase 4).

   Deterministic rollup of monthly digest `notable` entries into ISO weeks:
   filters to the feed kinds (other/daily-life chatter is dropped), resolves
   each post's date/title/site/member from posts, ranks within a week by kind
   then newest post, and stores one payload/hash per week in notable_weeks.
   The API serves the table read-only with a per-query cache keyed by a
   revision of the stored weeks.

   Kinds kept for the global feed: milestone, announcement, promo. `other`
   entries stay in monthly digests but are excluded here (sampled prod output:
   `other` was mostly diary observations/birthdays; see docs/digests.md). */
import { createHash } from 'node:crypto'
import { normalizeMonth } from './member-stats.mjs'

export const NOTABLE_FEED_KINDS = ['milestone', 'announcement', 'promo']
export const NOTABLE_KIND_RANK = { milestone: 0, announcement: 1, promo: 2, other: 3 }
const NOTABLE_FEED_VERSION = 'notable-feed-v1'
const DAY_MS = 86_400_000

const pad2 = (n) => String(n).padStart(2, '0')
const isoDate = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`

/** ISO week key + Monday..Sunday bounds for a post `at` ("YYYY/MM/DD ..."). */
export function isoWeekOf(at) {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(String(at ?? ''))
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const utc = new Date(Date.UTC(y, mo - 1, d))
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== mo - 1 || utc.getUTCDate() !== d) return null
  const dow = utc.getUTCDay() || 7 // Mon=1..Sun=7
  const thursday = new Date(Date.UTC(y, mo - 1, d + (4 - dow)))
  const year = thursday.getUTCFullYear()
  const week = Math.ceil(((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY_MS + 1) / 7)
  const monday = new Date(Date.UTC(y, mo - 1, d - (dow - 1)))
  const sunday = new Date(Date.UTC(y, mo - 1, d + (7 - dow)))
  return {
    week: `${year}-W${pad2(week)}`,
    start: isoDate(monday),
    end: isoDate(sunday),
  }
}

/** Bounds for an ISO week key `YYYY-Www`; null when the week doesn't exist. */
export function weekBounds(week) {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(week ?? ''))
  if (!m) return null
  const y = Number(m[1])
  const w = Number(m[2])
  if (w < 1 || w > 53) return null
  const jan4 = Date.UTC(y, 0, 4)
  const jan4Dow = new Date(jan4).getUTCDay() || 7
  const week1Mon = jan4 - (jan4Dow - 1) * DAY_MS
  const startMs = week1Mon + (w - 1) * 7 * DAY_MS
  const start = new Date(startMs)
  const end = new Date(startMs + 6 * DAY_MS)
  const check = isoWeekOf(`${start.getUTCFullYear()}/${start.getUTCMonth() + 1}/${start.getUTCDate()}`)
  if (!check || check.week !== `${y}-W${pad2(w)}`) return null
  return { week: `${y}-W${pad2(w)}`, start: isoDate(start), end: isoDate(end) }
}

/** Normalize/validate a `?week=` query value, or null when malformed. */
export function normalizeWeekParam(value) {
  const b = weekBounds(String(value ?? '').trim())
  return b ? b.week : null
}

const rankOf = (kind) => NOTABLE_KIND_RANK[kind] ?? 99

/** Build deterministic weekly payloads from digest notables + post metadata. */
export function buildNotableWeeks({ digests = [], posts = [] } = {}) {
  const postMap = new Map(posts.map((p) => [`${p.member_key}\u0000${p.post_id}`, p]))
  const digestsSorted = [...(digests ?? [])].sort((a, b) =>
    a.member_key !== b.member_key
      ? a.member_key < b.member_key
        ? -1
        : 1
      : String(a.month ?? '') < String(b.month ?? '')
        ? -1
        : String(a.month ?? '') > String(b.month ?? '')
          ? 1
          : 0,
  )
  const byWeek = new Map()
  const seen = new Set()
  for (const d of digestsSorted) {
    if (!d?.member_key || !Array.isArray(d.notable)) continue
    const fromMonth = normalizeMonth(d.month)
    for (const item of d.notable) {
      if (!item || item.post_id == null || !NOTABLE_FEED_KINDS.includes(item.kind)) continue
      const postId = String(item.post_id)
      const key = `${d.member_key}\u0000${postId}`
      if (seen.has(key)) continue
      const post = postMap.get(key)
      if (!post) continue
      const bounds = isoWeekOf(post.at)
      if (!bounds) continue
      const blurb = typeof item.blurb === 'string' ? item.blurb.trim() : ''
      if (!blurb) continue
      seen.add(key)
      const entry = {
        member_key: d.member_key,
        member_name: post.member_name || d.member_key.replace(/_/g, ' '),
        site: post.site ?? null,
        post_id: postId,
        at: post.at ?? '',
        title: post.title ?? null,
        kind: item.kind,
        blurb,
        from_month: fromMonth,
      }
      const arr = byWeek.get(bounds.week) ?? []
      arr.push(entry)
      byWeek.set(bounds.week, arr)
    }
  }
  const weeks = [...byWeek.entries()]
    .map(([week, entries]) => {
      entries.sort(
        (a, b) =>
          rankOf(a.kind) - rankOf(b.kind) ||
          (a.at > b.at ? -1 : a.at < b.at ? 1 : 0) ||
          (a.post_id > b.post_id ? -1 : a.post_id < b.post_id ? 1 : 0) ||
          (a.member_key < b.member_key ? -1 : a.member_key > b.member_key ? 1 : 0),
      )
      const canonical = entries.map((e) => ({
        member_key: e.member_key,
        post_id: e.post_id,
        at: e.at,
        title: e.title,
        kind: e.kind,
        blurb: e.blurb,
      }))
      const input_hash = createHash('sha256')
        .update(JSON.stringify({ v: NOTABLE_FEED_VERSION, week, entries: canonical }))
        .digest('hex')
      const b = weekBounds(week)
      return {
        week,
        start: b?.start ?? null,
        end: b?.end ?? null,
        entries,
        input_hash,
        payload: { entries },
      }
    })
    .sort((a, b) => (a.week < b.week ? 1 : a.week > b.week ? -1 : 0))
  return { weeks, entries: weeks.reduce((n, w) => n + w.entries.length, 0) }
}

/** Rebuild/refresh notable_weeks from the store's current digests + posts. */
export function rebuildNotableWeeks(store, { now = () => new Date().toISOString() } = {}) {
  const built = buildNotableWeeks({
    digests: store.digestNotables(),
    posts: store.postMetaRows(),
  })
  const existing = new Map(store.notableRows().map((r) => [r.week, r]))
  const stat = { weeks: built.weeks.length, entries: built.entries, added: 0, updated: 0, unchanged: 0, pruned: 0 }
  const keep = []
  for (const w of built.weeks) {
    keep.push(w.week)
    const prev = existing.get(w.week)
    if (prev && prev.input_hash === w.input_hash) {
      stat.unchanged++
      continue
    }
    const action = store.upsertNotableWeek({
      week: w.week,
      payload: w.payload,
      input_hash: w.input_hash,
      src: null,
      prompt: null,
      generated_at: now(),
    })
    if (action === 'added') stat.added++
    else if (action === 'updated') stat.updated++
    else stat.unchanged++
  }
  stat.pruned = store.pruneNotableWeeks(keep)
  return stat
}

export function emptyNotablePayload() {
  return { weeks: [], generated: { weeks: 0, entries: 0, latest_at: null } }
}

const parsePayloadEntries = (value) => {
  let raw = value
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      raw = null
    }
  }
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.entries) ? raw.entries : []
  return list
    .filter(
      (e) =>
        e &&
        typeof e === 'object' &&
        e.post_id != null &&
        typeof e.member_key === 'string' &&
        typeof e.kind === 'string' &&
        typeof e.blurb === 'string',
    )
    .map((e) => ({
      member_key: e.member_key,
      member_name: typeof e.member_name === 'string' ? e.member_name : e.member_key.replace(/_/g, ' '),
      site: typeof e.site === 'string' ? e.site : null,
      post_id: String(e.post_id),
      at: typeof e.at === 'string' ? e.at : '',
      title: typeof e.title === 'string' ? e.title : null,
      kind: e.kind,
      blurb: e.blurb,
      ...(typeof e.from_month === 'string' ? { from_month: e.from_month } : {}),
    }))
}

/**
 * Read-side API for notable weeks. `getNotable()` returns all week groups;
 * `getNotable(week)` returns one week (empty entries when the week has no
 * stored row); null when the DB is absent.
 */
export function createNotableApi({ getDb, maxEntries = 200 } = {}) {
  if (typeof getDb !== 'function') throw new Error('createNotableApi: getDb function required')
  const cap = Math.max(1, Math.floor(Number(maxEntries) || 200))
  const cache = new Map()
  const cacheKey = (week) => (week ? `w:${week}` : 'all')

  function revision(db) {
    const rows = db
      .prepare('SELECT week, input_hash, generated_at FROM notable_weeks ORDER BY week')
      .all()
    return rows.map((r) => `${r.week}:${r.input_hash}:${r.generated_at}`).join('|')
  }

  function remember(key, stamp, payload) {
    cache.delete(key)
    cache.set(key, { stamp, payload })
    while (cache.size > cap) cache.delete(cache.keys().next().value)
    return payload
  }

  return {
    getNotable(week = null) {
      const db = getDb()
      if (!db) return null
      const stamp = revision(db)
      const key = cacheKey(week)
      const hit = cache.get(key)
      if (hit && hit.stamp === stamp) return hit.payload
      let payload
      if (week == null) {
        const rows = db
          .prepare('SELECT week, payload, generated_at FROM notable_weeks ORDER BY week DESC')
          .all()
        const weeks = []
        let total = 0
        let latest = null
        for (const r of rows) {
          const bounds = weekBounds(r.week)
          if (!bounds) continue
          const entries = parsePayloadEntries(r.payload)
          weeks.push({
            week: r.week,
            start: bounds.start,
            end: bounds.end,
            entries,
            generated_at: r.generated_at ?? null,
          })
          total += entries.length
          if (!latest || (r.generated_at ?? '') > latest) latest = r.generated_at ?? null
        }
        payload = { weeks, generated: { weeks: weeks.length, entries: total, latest_at: latest } }
      } else {
        const bounds = weekBounds(week)
        if (!bounds) return null
        const r = db.prepare('SELECT payload, generated_at FROM notable_weeks WHERE week = ?').get(week)
        payload = {
          week,
          start: bounds.start,
          end: bounds.end,
          entries: r ? parsePayloadEntries(r.payload) : [],
          generated_at: r?.generated_at ?? null,
        }
      }
      return remember(key, stamp, payload)
    },
    clearCache() {
      cache.clear()
    },
  }
}
