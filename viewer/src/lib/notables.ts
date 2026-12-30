/* Global group Digest view model (/api/digests/notable).

   Sanitizes the month/storyline payload for the page, builds readable month
   and date-span labels, trims/falls back blank titles, filters by site, and
   produces post links that carry from=notable so the post's back chevron
   returns to this page. */
import { blogHash, type BlogUrlState } from './blog-hash'
import {
  normalizeMonthKey,
  parseKindQuery,
  parseMonthQuery,
  serializeKindParam,
  sortNotableKinds,
} from './notable-params'
import type {
  NotableKeyPost,
  NotableMonth,
  NotablePayload,
  NotablePost,
  NotableStoryline,
} from './types'

export { normalizeMonthKey } from './notable-params'

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const parseDateParts = (s: string | null | undefined): { y: number; m: number; d: number } | null => {
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2})/.exec(String(s ?? '').trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return { y, m: mo, d }
}

const isoDay = (p: { y: number; m: number; d: number }) =>
  `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`

/** Canonical site-scoped Digest route: `#/digest/<site>` plus the optional
 *  shareable view state: `?kind=<visible kinds>&month=YYYY-MM`. `kind` is
 *  omitted when every kind is visible and `month` is omitted by callers when
 *  the newest visible month is active (6.5). */
export type NotableUrlState = {
  visibleKinds?: string[] | null
  month?: string | null
}

export function notableHash(site: string, state: NotableUrlState = {}): string {
  const base = `#/digest/${encodeURIComponent(site)}`
  const ps: string[] = []
  if (state.visibleKinds != null) {
    const kind = serializeKindParam(sortNotableKinds(state.visibleKinds))
    if (kind !== null) ps.push(`kind=${kind}`)
  }
  const month = normalizeMonthKey(state.month)
  if (month) ps.push(`month=${month}`)
  return ps.length ? `${base}?${ps.join('&')}` : base
}

export type NotableRoute = {
  site: string | null
  /* null = all kinds visible; [] = ?kind=none; array = visible subset */
  visibleKinds: string[] | null
  month: string | null
  stale: boolean
}

/** Parse `#/digest/<site>` plus `?kind=` / `?month=` (and the search
 *  palette's q/scope params). Bare `#/digest` adopts the current site and is
 *  rewritten; the legacy `#/notable` prefix is accepted and canonically
 *  rewritten to `#/digest`. Unknown query keys, duplicate or invalid values
 *  and non-canonical spellings mark `stale` so App rewrites the address in
 *  place without leaving a history entry. */
export function parseNotableHash(hash: string): NotableRoute | null {
  const qi = hash.indexOf('?')
  const parts = (qi >= 0 ? hash.slice(0, qi) : hash).replace(/^#\/?/, '').split('/')
  const section = parts[0]
  if (section !== 'digest' && section !== 'notable') return null
  let site = null
  if (parts[1]) {
    try {
      site = decodeURIComponent(parts[1])
    } catch {
      site = null
    }
  }
  const qs = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '')
  const allowed = new Set(['q', 'scope', 'kind', 'month'])
  let stale = parts.length > 2 || section !== 'digest'
  for (const key of qs.keys()) if (!allowed.has(key)) stale = true

  let visibleKinds: string[] | null = null
  if (qs.has('kind')) {
    if (qs.getAll('kind').length > 1) stale = true
    const parsed = parseKindQuery(qs.get('kind'))
    visibleKinds = parsed.visibleKinds
    if (!parsed.valid || !parsed.canonical) stale = true
  }
  let month: string | null = null
  if (qs.has('month')) {
    if (qs.getAll('month').length > 1) stale = true
    const parsed = parseMonthQuery(qs.get('month'))
    month = parsed.month
    if (!parsed.valid || !parsed.canonical) stale = true
  }
  return { site, visibleKinds, month, stale }
}

function monthBounds(month: string): { start: string; end: string } {
  const m = normalizeMonthKey(month)!
  const [y, mo] = m.split('-').map(Number)
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return { start: `${m}-01`, end: `${m}-${String(last).padStart(2, '0')}` }
}

/** "2026-11" -> "November 2026" */
export function notableMonthLabel(month: string | null | undefined): string {
  const m = normalizeMonthKey(month)
  if (!m) return ''
  const [y, mo] = m.split('-')
  return `${MONTHS_LONG[Number(mo) - 1]} ${y}`
}

const KIND_LABELS: Record<string, string> = {
  release: 'Release',
  live: 'Live',
  roster: 'Roster',
  solo: 'Solo',
  milestone: 'Milestone',
}

export function notableKindLabel(kind: string): string {
  const s = String(kind ?? '').trim().toLowerCase()
  if (!s) return 'Update'
  return KIND_LABELS[s] ?? s.charAt(0).toUpperCase() + s.slice(1)
}

/** Trim blank/full-width whitespace from a post title and fall back to
 *  (Untitled) for display. */
export function notableTitleText(title: string | null | undefined): string {
  const s = String(title ?? '').trim()
  return s || '(Untitled)'
}

/** "2026/11/13 10:00:00" or "2026-11-13" -> "Nov 13" */
export function notableDateLabel(at: string | null | undefined): string {
  const p = parseDateParts(at)
  return p ? `${MONTHS_SHORT[p.m - 1]} ${p.d}` : ''
}

/** "Nov 13" or "Nov 13 – Dec 3" (cross-year includes years). */
export function notableDateSpanLabel(
  firstAt: string | null | undefined,
  lastAt: string | null | undefined,
): string {
  const a = parseDateParts(firstAt) ?? parseDateParts(lastAt)
  const b = parseDateParts(lastAt) ?? a
  if (!a || !b) return ''
  const left = `${MONTHS_SHORT[a.m - 1]} ${a.d}`
  if (a.y === b.y && a.m === b.m && a.d === b.d) return left
  const right = `${MONTHS_SHORT[b.m - 1]} ${b.d}`
  if (a.y === b.y) return `${left} – ${right}`
  return `${left}, ${a.y} – ${right}, ${b.y}`
}

/** One post's address; from=notable makes the post's back target this page
 *  and carries the Digest view state (kind/month) so the post's back chevron
 *  returns to the same filtered Digest address even from a new tab/reload. */
export function notableEntryHref(
  state: BlogUrlState,
  entry: Pick<NotablePost | NotableKeyPost, 'member_key' | 'post_id' | 'site'>,
  digestState: NotableUrlState = {},
): string {
  return blogHash({
    ...state,
    site: entry.site || state.site,
    blogMember: entry.member_key,
    blogPost: Number(entry.post_id),
    blogPostFrom: 'notable',
    blogMonth: null,
    blogNotableKinds: digestState.visibleKinds ?? null,
    blogNotableMonth: normalizeMonthKey(digestState.month),
  })
}

const trimStr = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

const cleanNullableTitle = (v: unknown): string | null => {
  const s = trimStr(v)
  return s || null
}

const cleanPostId = (v: unknown): string => {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''
  return /^\d+$/.test(s) ? s : ''
}

const cleanPost = (raw: unknown): NotablePost | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  const postId = cleanPostId(p.post_id)
  const memberKey = trimStr(p.member_key)
  if (!postId || !memberKey) return null
  const site = trimStr(p.site) || null
  const memberName = trimStr(p.member_name) || memberKey.replace(/_/g, ' ')
  return {
    post_id: postId,
    member_key: memberKey,
    member_name: memberName,
    site,
    at: typeof p.at === 'string' ? p.at : '',
    title: cleanNullableTitle(p.title),
    angle: trimStr(p.angle),
    attached: Boolean(p.attached),
  }
}

const cleanKeyPost = (raw: unknown): NotableKeyPost | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const k = raw as Record<string, unknown>
  const postId = cleanPostId(k.post_id)
  const memberKey = trimStr(k.member_key)
  if (!postId || !memberKey) return null
  const site = trimStr(k.site) || null
  const memberName = trimStr(k.member_name) || memberKey.replace(/_/g, ' ')
  return {
    post_id: postId,
    member_key: memberKey,
    member_name: memberName,
    angle: trimStr(k.angle),
    site,
    at: typeof k.at === 'string' ? k.at : '',
    title: cleanNullableTitle(k.title),
  }
}

const cleanStoryline = (raw: unknown, month: string): NotableStoryline | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const s = raw as Record<string, unknown>
  const id = trimStr(s.id)
  const kind = trimStr(s.kind).toLowerCase()
  const title = cleanNullableTitle(s.title)
  if (!id || !kind || !title) return null

  const posts: NotablePost[] = []
  const seenPosts = new Set<string>()
  for (const rawPost of Array.isArray(s.posts) ? s.posts : []) {
    const p = cleanPost(rawPost)
    if (!p || seenPosts.has(p.post_id)) continue
    seenPosts.add(p.post_id)
    posts.push(p)
  }

  const key_posts: NotableKeyPost[] = []
  const seenKey = new Set<string>()
  for (const rawKey of Array.isArray(s.key_posts) ? s.key_posts : []) {
    const k = cleanKeyPost(rawKey)
    if (!k || seenKey.has(k.post_id)) continue
    seenKey.add(k.post_id)
    key_posts.push(k)
  }
  if (!key_posts.length && posts.length) {
    for (const p of posts.slice(0, 3)) {
      key_posts.push({
        post_id: p.post_id,
        member_key: p.member_key,
        member_name: p.member_name,
        angle: p.angle,
        site: p.site,
        at: p.at,
        title: p.title,
      })
    }
  }

  const postAts = posts.map((p) => p.at).filter(Boolean).sort()
  const anchor_at = trimStr(s.anchor_at)
  const first_at = trimStr(s.first_at) || postAts[0] || anchor_at
  const last_at = trimStr(s.last_at) || postAts[postAts.length - 1] || first_at
  const rawRange =
    s.date_range && typeof s.date_range === 'object' && !Array.isArray(s.date_range)
      ? (s.date_range as Record<string, unknown>)
      : null
  const date_range = {
    start: trimStr(rawRange?.start) || first_at,
    end: trimStr(rawRange?.end) || last_at,
  }
  const rawPostIds = Array.isArray(s.post_ids)
    ? [...new Set((s.post_ids as unknown[]).map((x) => String(x)).filter(Boolean))]
    : []
  const post_ids = rawPostIds.length ? rawPostIds : posts.map((p) => p.post_id)
  const declaredCount = Number(s.post_count)
  const post_count = posts.length || (Number.isFinite(declaredCount) && declaredCount > 0 ? declaredCount : 0)

  return {
    id,
    site: trimStr(s.site) || null,
    month: normalizeMonthKey(trimStr(s.month)) ?? month,
    kind,
    title,
    summary: trimStr(s.summary),
    significance: trimStr(s.significance),
    anchor_post_id: String(s.anchor_post_id ?? ''),
    anchor_at,
    first_at,
    last_at,
    date_range,
    post_count,
    post_ids,
    key_posts,
    posts,
  }
}

/** Defensive coercion of the API payload into the typed feed model. */
export function sanitizeNotablePayload(data: unknown): NotablePayload {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
  const months: NotableMonth[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(obj.months) ? obj.months : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const m = raw as Record<string, unknown>
    const month = normalizeMonthKey(typeof m.month === 'string' ? m.month : null)
    if (!month || seen.has(month)) continue
    const bounds = monthBounds(month)
    const startParts = parseDateParts(typeof m.start === 'string' ? m.start : null)
    const endParts = parseDateParts(typeof m.end === 'string' ? m.end : null)
    const start = startParts ? isoDay(startParts) : bounds.start
    const end = endParts ? isoDay(endParts) : bounds.end
    const storylines = (Array.isArray(m.storylines) ? m.storylines : [])
      .map((rawStory) => cleanStoryline(rawStory, month))
      .filter((s): s is NotableStoryline => s !== null)
    if (!storylines.length) continue
    seen.add(month)
    months.push({
      month,
      start,
      end,
      storylines,
      ...(typeof m.generated_at === 'string' && m.generated_at ? { generated_at: m.generated_at } : {}),
    })
  }
  months.sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))
  const totalStorylines = months.reduce((n, m) => n + m.storylines.length, 0)
  const totalEntries = months.reduce(
    (n, m) => n + m.storylines.reduce((k, s) => k + s.post_count, 0),
    0,
  )
  const stamps = months.map((m) => m.generated_at).filter((s): s is string => typeof s === 'string' && !!s)
  return {
    months,
    generated: {
      months: months.length,
      storylines: totalStorylines,
      entries: totalEntries,
      latest_at: stamps.length ? stamps.reduce((a, b) => (a > b ? a : b)) : null,
    },
  }
}

/** Filter month groups to one site (or all when site is null) and drop empty
 *  month groups. */
export function filterNotableMonths(months: NotableMonth[], site: string | null): NotableMonth[] {
  if (!site) return months
  return months
    .map((m) => ({ ...m, storylines: m.storylines.filter((s) => s.site === site) }))
    .filter((m) => m.storylines.length > 0)
}

/** Drop storylines whose kind is hidden and any month left with no visible
 *  storylines. Hidden kinds come from the Digest filter controls. */
export function filterNotableMonthsByKinds(
  months: NotableMonth[],
  hiddenKinds: Record<string, boolean | undefined>,
): NotableMonth[] {
  return months
    .map((m) => ({ ...m, storylines: m.storylines.filter((s) => !hiddenKinds[s.kind]) }))
    .filter((m) => m.storylines.length > 0)
}

/** Keep only storylines whose kind is in the visible list. `null` = all kinds
 *  visible; `[]` (URL ?kind=none) hides every kind. */
export function filterNotableMonthsToKinds(
  months: NotableMonth[],
  visibleKinds: string[] | null,
): NotableMonth[] {
  if (visibleKinds === null) return months
  const allowed = new Set(visibleKinds)
  return months
    .map((m) => ({ ...m, storylines: m.storylines.filter((s) => allowed.has(s.kind)) }))
    .filter((m) => m.storylines.length > 0)
}

/** Newest valid generation timestamp among a site's displayed months. */
export function latestNotableGenerated(months: NotableMonth[]): string | null {
  let best: { raw: string; ms: number } | null = null
  for (const m of months) {
    const raw = typeof m.generated_at === 'string' ? m.generated_at.trim() : ''
    if (!raw) continue
    const ms = Date.parse(raw)
    if (Number.isNaN(ms)) continue
    if (!best || ms > best.ms) best = { raw, ms }
  }
  return best?.raw ?? null
}

/** Posts in a storyline that are not among its 1–3 key perspectives. */
export function relatedNotablePosts(storyline: NotableStoryline): NotablePost[] {
  const keyIds = new Set(storyline.key_posts.map((k) => k.post_id))
  return storyline.posts.filter((p) => !keyIds.has(p.post_id))
}

/** URL for the group Digest feed, scoped to one site when given (6.7: the
 *  viewer only downloads the active group's months/posts, not every site). */
export function notableFeedUrl(site: string | null = null): string {
  const s = String(site ?? '').trim().toLowerCase()
  return s ? `/api/digests/notable?site=${encodeURIComponent(s)}` : '/api/digests/notable'
}

/** Per-site cache stamp: the server's newest month generation time for the
 *  returned site payload. */
export function notableFeedStamp(payload: NotablePayload): string | null {
  return payload.generated.latest_at ?? null
}

/* Accepts either the new `(site, fetchImpl)` form or the legacy
   `(fetchImpl)` form used by older unit tests/callers. */
export async function loadNotableFeed(
  siteOrFetch: string | null | typeof fetch = null,
  fetchImpl: typeof fetch = fetch,
): Promise<NotablePayload> {
  const site = typeof siteOrFetch === 'function' ? null : siteOrFetch
  const doFetch = typeof siteOrFetch === 'function' ? siteOrFetch : fetchImpl
  const r = await doFetch(notableFeedUrl(site))
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return sanitizeNotablePayload(await r.json())
}
