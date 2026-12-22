/* Global notable-feed view model (/api/digests/notable).

   Sanitizes the weekly payload for the page, builds readable week ranges,
   filters by site, and produces post links that carry from=notable so the
   post's back chevron returns to this page. */
import { blogHash, type BlogUrlState } from './blog-hash'
import type { NotableEntry, NotablePayload, NotableWeek } from './types'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const parseDay = (s: string | null | undefined): { y: number; m: number; d: number } | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''))
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return { y, m: mo, d }
}

/** Canonical site-scoped Digest route: `#/digest/<site>`. */
export function notableHash(site: string): string {
  return `#/digest/${encodeURIComponent(site)}`
}

export type NotableRoute = { site: string | null; stale: boolean }

/** Parse `#/digest/<site>` (bare `#/digest` adopts the current site and is
 *  rewritten; the legacy `#/notable` prefix is accepted and canonically
 *  rewritten to `#/digest`, as are extra path/query tails). */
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
  return { site, stale: parts.length > 2 || qi >= 0 || section !== 'digest' }
}

export function normalizeWeekKey(week: string | null | undefined): string | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(String(week ?? '').trim())
  if (!m) return null
  const w = Number(m[2])
  return w >= 1 && w <= 53 ? `${m[1]}-W${m[2]}` : null
}

/** "Nov 30 – Dec 6, 2026" / "Dec 29, 2025 – Jan 4, 2026" */
export function notableWeekLabel(week: Pick<NotableWeek, 'start' | 'end'>): string {
  const a = parseDay(week.start)
  const b = parseDay(week.end)
  if (!a || !b) return ''
  const left = `${MONTHS[a.m - 1]} ${a.d}`
  if (a.y === b.y) return `${left} – ${MONTHS[b.m - 1]} ${b.d}, ${b.y}`
  return `${left}, ${a.y} – ${MONTHS[b.m - 1]} ${b.d}, ${b.y}`
}

export function notableKindLabel(kind: string): string {
  const s = String(kind ?? '').trim()
  if (!s) return 'Update'
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** One entry's post address; from=notable makes the post's back target this page. */
export function notableEntryHref(state: BlogUrlState, entry: Pick<NotableEntry, 'member_key' | 'post_id' | 'site'>): string {
  return blogHash({
    ...state,
    site: entry.site || state.site,
    blogMember: entry.member_key,
    blogPost: Number(entry.post_id),
    blogPostFrom: 'notable',
    blogMonth: null,
  })
}

const cleanEntry = (raw: unknown): NotableEntry | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const e = raw as Record<string, unknown>
  const postId = typeof e.post_id === 'string' || typeof e.post_id === 'number' ? String(e.post_id) : ''
  if (!/^\d+$/.test(postId) || typeof e.member_key !== 'string' || !e.member_key.trim()) return null
  if (typeof e.kind !== 'string' || !e.kind.trim() || typeof e.blurb !== 'string' || !e.blurb.trim()) return null
  const grp = e.group && typeof e.group === 'object' && !Array.isArray(e.group) ? (e.group as Record<string, unknown>) : null
  const group =
    grp && typeof grp.key === 'string' && grp.key && typeof grp.label === 'string' && grp.label
      ? {
          key: grp.key,
          label: grp.label,
          count: Math.max(1, Number(grp.count) || 1),
          ...(typeof grp.summary === 'string' && grp.summary.trim() ? { summary: grp.summary.trim() } : {}),
        }
      : undefined
  return {
    member_key: e.member_key,
    member_name: typeof e.member_name === 'string' && e.member_name.trim() ? e.member_name : e.member_key.replace(/_/g, ' '),
    site: typeof e.site === 'string' && e.site.trim() ? e.site : null,
    post_id: postId,
    at: typeof e.at === 'string' ? e.at : '',
    title: typeof e.title === 'string' ? e.title : null,
    kind: e.kind,
    blurb: e.blurb,
    ...(typeof e.from_month === 'string' && e.from_month ? { from_month: e.from_month } : {}),
    ...(group ? { group } : {}),
  }
}

/** Defensive coercion of the API payload into the typed feed model. */
export function sanitizeNotablePayload(data: unknown): NotablePayload {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
  const weeks: NotableWeek[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(obj.weeks) ? obj.weeks : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const w = raw as Record<string, unknown>
    const week = normalizeWeekKey(typeof w.week === 'string' ? w.week : null)
    const start = parseDay(typeof w.start === 'string' ? w.start : null)
    const end = parseDay(typeof w.end === 'string' ? w.end : null)
    if (!week || !start || !end || seen.has(week)) continue
    const entries = (Array.isArray(w.entries) ? w.entries : [])
      .map(cleanEntry)
      .filter((e): e is NotableEntry => e !== null)
    if (!entries.length) continue
    seen.add(week)
    weeks.push({
      week,
      start: w.start as string,
      end: w.end as string,
      entries,
      ...(typeof w.generated_at === 'string' && w.generated_at ? { generated_at: w.generated_at } : {}),
    })
  }
  weeks.sort((a, b) => (a.week < b.week ? 1 : a.week > b.week ? -1 : 0))
  const stamps = weeks.map((w) => w.generated_at).filter((s): s is string => typeof s === 'string' && !!s)
  return {
    weeks,
    generated: {
      weeks: weeks.length,
      entries: weeks.reduce((n, w) => n + w.entries.length, 0),
      latest_at: stamps.length ? stamps.reduce((a, b) => (a > b ? a : b)) : null,
    },
  }
}

/** Filter week groups to one site (or all when site is null) and drop empty groups. */
export function filterNotableWeeks(weeks: NotableWeek[], site: string | null): NotableWeek[] {
  if (!site) return weeks
  return weeks
    .map((w) => ({ ...w, entries: w.entries.filter((e) => e.site === site) }))
    .filter((w) => w.entries.length > 0)
}

/** Collapse consecutive server-grouped entries into one display card group;
   ungrouped or non-consecutive entries stay standalone. */
export function groupNotableEntries(entries: NotableEntry[]): {
  key: string
  label: string
  summary: string
  entries: NotableEntry[]
}[] {
  const out: { key: string; label: string; summary: string; entries: NotableEntry[] }[] = []
  for (const e of entries) {
    const last = out[out.length - 1]
    if (e.group && last && last.key === e.group.key && last.label === e.group.label) {
      last.entries.push(e)
      if (!last.summary && e.group.summary) last.summary = e.group.summary
    } else if (e.group) {
      out.push({
        key: e.group.key,
        label: e.group.label,
        summary: e.group.summary ?? '',
        entries: [e],
      })
    } else {
      out.push({ key: `${e.member_key}/${e.post_id}`, label: '', summary: '', entries: [e] })
    }
  }
  return out
}

export async function loadNotableFeed(fetchImpl: typeof fetch = fetch): Promise<NotablePayload> {
  const r = await fetchImpl('/api/digests/notable')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return sanitizeNotablePayload(await r.json())
}
