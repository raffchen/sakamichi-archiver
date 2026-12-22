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
const NOTABLE_FEED_VERSION = 'notable-feed-v2'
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

/* ---- similar-entry grouping -------------------------------------------------
   Weekly feeds can contain several posts about one event (e.g. 5–6 members
   posting about the same BACKS LIVE / single announcement). Group entries
   deterministically from shared content phrases without another model call:
   - tokenize each blurb into lower-cased words, dropping grammar/verb filler;
   - collect contiguous phrases (2..6 words) that contain at least one
     non-generic, non-numeric topic word (generic nouns like single/live/music
     video alone never bridge unrelated entries);
   - greedily take the phrase with the widest coverage (then longest/most
     specific phrase) within the same site, remove those entries, repeat.
   Groups are flattened contiguously in rank order; every grouped entry carries
   `group: { key, label, count }`. */
const GROUP_STOP = new Set(
  (
    'a an the and or but nor so yet for of in on at to from by with without as than then that this these those ' +
    'it its is are was were be been being am has have had do does did not no yes into over under after before during ' +
    'until since while when where who whom whose which what how why about against between among through across per ' +
    'via also more most very just only even still too such some any many much few other another own same each every ' +
    'both either neither all up out off again once here there now then ' +
    'set sets held hold holds take takes took taking make makes made performed perform performs participated participate ' +
    'celebrated celebrate announced announce shared share featured feature features promoted promote released release ' +
    'revealed reveal attended attend appear appeared appearing appears discussed discuss reflect reflected reflects ' +
    'expressed express thanked thank thanks began begin begins starting start starts includes include including featuring ' +
    'following followed according based launched launch posted post posts written write wrote served serve serves ' +
    'appointed appoint named name names named marks mark marking celebrates celebrating continues continue continues ' +
    'joined join joins joining announced announcing announces'
  ).split(/\s+/).filter(Boolean),
)
const GROUP_DOMAIN = new Set(
  (
    'single singles album albums song songs music video videos mv live lives concert concerts tour tours event events ' +
    'performance performances stage shows show radio tv television magazine magazines issue issues photo photos photobook ' +
    'photobooks blog blogs birthday birthdays anniversary member members group groups unit units release releases ' +
    'appearance appearances collaboration collaborations official special new upcoming first last day days week weeks ' +
    'month months year years season episode episodes volume vol meet greet meeting handshake online real part parts ' +
    'setlist regular personality guest center center role title titles track tracks coupling lead solo duo trio ' +
    'generation generations live_stream livestream broadcast broadcasts program programme campaign feature features ' +
    'january february march april may june july august september october november december ' +
    'nogizaka46 sakurazaka46 hinatazaka46 keyakizaka46 sakurazaka nogizaka hinatazaka sakamichi hiragana keyaki ' +
    'buddies ohisama'
  ).split(/\s+/).filter(Boolean),
)

const topicTokens = (text) => {
  const out = []
  for (const m of String(text ?? '').normalize('NFKC').matchAll(/[\p{L}\p{N}]+/gu)) {
    const norm = m[0].toLowerCase()
    if ((norm.length < 2 && !/^\d+$/.test(norm)) || GROUP_STOP.has(norm)) continue
    out.push({ norm, start: m.index, end: m.index + m[0].length })
  }
  return out
}

const topicPhrases = (text) => {
  const raw = String(text ?? '')
  const toks = topicTokens(raw)
  const out = new Map()
  for (let i = 0; i < toks.length; i++) {
    for (let n = 2; n <= 6 && i + n <= toks.length; n++) {
      const slice = toks.slice(i, i + n)
      const words = slice.map((t) => t.norm)
      const distinctive = words.filter((w) => !/^\d/.test(w) && !GROUP_DOMAIN.has(w))
      /* no non-numeric topic word = generic filler (single / live / music video) */
      if (!distinctive.length) continue
      const key = words.join(' ')
      if (out.has(key)) continue
      const end = slice[n - 1].end
      const tail = raw.slice(end).match(/^[!?！？'"”’)+)）\]]+/)?.[0] ?? ''
      const label = `${raw.slice(toks[i].start, end)}${tail}`
        .replace(/["'“”‘’]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      out.set(key, { key, words, distinctive: distinctive.length, label })
    }
  }
  return out
}

/** Stable signature of one grouped topic cluster; used to preserve LLM
 *  summaries across rebuilds only while every member post/blurb is unchanged. */
export function notableGroupSignature(week, groupKey, entries = []) {
  const rows = [...entries]
    .map((e) => ({
      member_key: String(e?.member_key ?? ''),
      post_id: String(e?.post_id ?? ''),
      site: e?.site ?? null,
      title: e?.title ?? null,
      blurb: String(e?.blurb ?? ''),
    }))
    .sort((a, b) =>
      a.member_key !== b.member_key
        ? a.member_key < b.member_key
          ? -1
          : 1
        : a.post_id !== b.post_id
          ? a.post_id < b.post_id
            ? -1
            : 1
          : a.blurb < b.blurb
            ? -1
            : a.blurb > b.blurb
              ? 1
              : 0,
    )
  return createHash('sha256')
    .update(JSON.stringify({ week: String(week ?? ''), group: String(groupKey ?? ''), rows }))
    .digest('hex')
}

/** Deterministically group similar entries (same week input, sorted first).
 *  `summaries` maps notableGroupSignature() -> already-generated topic summary. */
export function groupSimilarEntries(entries = [], { week = '', summaries = null } = {}) {
  if (!Array.isArray(entries) || entries.length < 2) return [...(entries ?? [])]
  const candidates = entries.map((e) => topicPhrases(e?.blurb ?? ''))
  const remaining = new Set(entries.map((_, i) => i))
  const clusters = []
  while (remaining.size >= 2) {
    const byPhrase = new Map()
    for (const i of remaining) {
      const site = String(entries[i]?.site ?? '')
      for (const [key, cand] of candidates[i]) {
        const pk = `${site}\u0000${key}`
        let rec = byPhrase.get(pk)
        if (!rec) {
          rec = { site, key, words: cand.words, distinctive: cand.distinctive, indices: [] }
          byPhrase.set(pk, rec)
        }
        rec.indices.push(i)
      }
    }
    let best = null
    let bestScore = 0
    for (const rec of byPhrase.values()) {
      if (rec.indices.length < 2) continue
      /* coverage first, then longer/more distinctive phrase for a specific label */
      const score = rec.indices.length * 1000 + rec.words.length * 10 + rec.distinctive * 20
      if (
        score > bestScore ||
        (score === bestScore && best && (rec.words.length > best.words.length || (rec.words.length === best.words.length && rec.key < best.key)))
      ) {
        best = rec
        bestScore = score
      }
    }
    if (!best) break
    const indices = [...new Set(best.indices)].sort((a, b) => a - b)
    if (indices.length < 2) break
    const firstCand = candidates[indices[0]].get(best.key)
    const groupEntries = indices.map((i) => entries[i])
    const sig = notableGroupSignature(week, best.key, groupEntries)
    const summary = typeof summaries?.[sig] === 'string' ? summaries[sig].trim() : ''
    const group = {
      key: best.key,
      label: firstCand?.label || best.words.join(' '),
      count: indices.length,
      ...(summary ? { summary } : {}),
    }
    clusters.push({ min: indices[0], indices, group })
    for (const i of indices) remaining.delete(i)
  }
  for (const i of remaining) clusters.push({ min: i, indices: [i], group: null })
  clusters.sort((a, b) => a.min - b.min)
  const out = []
  for (const c of clusters) {
    for (const i of c.indices) {
      const e = entries[i]
      out.push(c.group ? { ...e, group: { ...c.group } } : e)
    }
  }
  return out
}


/** Canonical input hash of one week payload (entries + group metadata). */
export function notableWeekInputHash(week, entries = []) {
  const canonical = entries.map((e) => ({
    member_key: e.member_key,
    post_id: e.post_id,
    at: e.at,
    title: e.title,
    kind: e.kind,
    blurb: e.blurb,
    ...(e.group ? { group: e.group } : {}),
  }))
  return createHash('sha256')
    .update(JSON.stringify({ v: NOTABLE_FEED_VERSION, week, entries: canonical }))
    .digest('hex')
}

/** Build deterministic weekly payloads from digest notables + post metadata. */
export function buildNotableWeeks({ digests = [], posts = [], groupSummaries = null } = {}) {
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
      const grouped = groupSimilarEntries(entries, { week, summaries: groupSummaries })
      const input_hash = notableWeekInputHash(week, grouped)
      const b = weekBounds(week)
      return {
        week,
        start: b?.start ?? null,
        end: b?.end ?? null,
        entries: grouped,
        input_hash,
        payload: { entries: grouped },
      }
    })
    .sort((a, b) => (a.week < b.week ? 1 : a.week > b.week ? -1 : 0))
  return { weeks, entries: weeks.reduce((n, w) => n + w.entries.length, 0) }
}

/** Rebuild/refresh notable_weeks from the store's current digests + posts. */
export function rebuildNotableWeeks(store, { now = () => new Date().toISOString() } = {}) {
  const existing = new Map(store.notableRows().map((r) => [r.week, r]))
  /* keep already-generated group summaries only while the ranked members/
     blurbs (the summary signature) are unchanged */
  const groupSummaries = {}
  for (const row of existing.values()) {
    const byGroup = new Map()
    for (const e of row.payload?.entries ?? []) {
      const g = e?.group
      if (!g || typeof g.key !== 'string' || typeof g.summary !== 'string' || !g.summary.trim()) continue
      const k = `${e.site ?? ''}\u0000${g.key}`
      const arr = byGroup.get(k) ?? { key: g.key, summary: g.summary.trim(), entries: [] }
      arr.entries.push(e)
      byGroup.set(k, arr)
    }
    for (const g of byGroup.values()) {
      groupSummaries[notableGroupSignature(row.week, g.key, g.entries)] = g.summary
    }
  }
  const built = buildNotableWeeks({
    digests: store.digestNotables(),
    posts: store.postMetaRows(),
    groupSummaries,
  })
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
      ...(e.group && typeof e.group === 'object' && typeof e.group.key === 'string' && typeof e.group.label === 'string'
        ? {
            group: {
              key: e.group.key,
              label: e.group.label,
              count: Number(e.group.count ?? 0) || 0,
              ...(typeof e.group.summary === 'string' && e.group.summary.trim()
                ? { summary: e.group.summary.trim() }
                : {}),
            },
          }
        : {}),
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
