/* Client-side aggregation for the blog Info panel. Most numbers fall out of
   the directory's per-member rows (BlogMemberInfo); the index's blogs.stats
   carries what needs post dates or a media walk (year histogram, busiest day,
   image totals) and the trailing day/window maps behind the 1M/6M/1Y
   timescale views (see build-index.mjs). */
import type { Archive, BlogMemberInfo, BlogRecent, BlogStats } from './types'

/* Blog `at` stamps are site-local JST strings ("YYYY/MM/DD HH:mm:ss") —
   fixed-width, so lexicographic order is chronological and slicing is safe.
   They are NOT UTC like message timestamps: the UI displays them verbatim
   (Japan time), so comparisons against generated_at (a real ISO instant)
   must first pin the +09:00 offset. */
const jstMs = (s: string): number | null => {
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s)
  if (!m) return null
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`)
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/* calendar-day math on the site-local day labels ('YYYY/MM/DD'): UTC keeps
   the arithmetic free of localtime/DST shifts, the digits stay as published */
const DAY_MS = 86_400_000
const dayMs = (s: string): number | null => {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(s)
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null
}
const utcDay = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`
}
const dayLabel = (ms: number, withYear = false): string => {
  const d = new Date(ms)
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ''}`
}
const periodLabel = (startMs: number, endMs: number): string => {
  const sameYear = new Date(startMs).getUTCFullYear() === new Date(endMs).getUTCFullYear()
  return `${dayLabel(startMs, !sameYear)} – ${dayLabel(endMs, true)}`
}

/** "Aug 2016" — a site-local stamp's month, digits taken as-is (Japan time). */
export function blogMonth(s: string | null): string | null {
  const m = /^(\d{4})\/(\d{2})/.exec(s ?? '')
  return m ? `${MON[+m[2] - 1]} ${m[1]}` : null
}

export interface BlogSiteRow {
  site: string
  label: string // group display name from archive.sites, falling back to the key
  members: number // directory cards for this site (greyed ones included)
  graduated: number
  posts: number
  first: string | null // site-local raw stamps (display via blogMonth/blogStamp)
  last: string | null
  years: [string, number][] // this site's posts-per-year, sorted oldest → newest
}

export interface BlogPanel {
  posts: number
  members: number
  graduated: number
  graduatedPosts: number // kept from erased upstream blogs
  first: string | null
  last: string | null
  top: BlogMemberInfo | null // most prolific
  active30: number // members whose newest post is within 30 days of generated_at
  rows: BlogSiteRow[]
  years: [string, number][] // sorted oldest → newest
  busiestDay: { date: string; count: number } | null
  images: { files: number; bytes: number } | null
}

export function blogPanel(archive: Archive): BlogPanel | null {
  const all = archive.blogs?.members ?? []
  if (!all.length) return null
  const stats: BlogStats | undefined = archive.blogs?.stats

  const bySite = new Map<string, BlogMemberInfo[]>()
  for (const b of all) {
    const arr = bySite.get(b.site ?? '') ?? []
    arr.push(b)
    bySite.set(b.site ?? '', arr)
  }

  let posts = 0
  let graduated = 0
  let graduatedPosts = 0
  let first: string | null = null
  let last: string | null = null
  let top: BlogMemberInfo | null = null
  const siteYears = (site: string): [string, number][] =>
    Object.entries(stats?.siteYears?.[site] ?? {}).sort((a, b) => (a[0] < b[0] ? -1 : 1))
  const rows: BlogSiteRow[] = []
  for (const site of Object.keys(archive.sites)) {
    const list = bySite.get(site) ?? []
    if (!list.length) continue
    let sitePosts = 0
    let siteFirst: string | null = null
    let siteLast: string | null = null
    for (const b of list) {
      posts += b.count
      sitePosts += b.count
      if (b.graduated) graduatedPosts += b.count
      if (b.count > 0) {
        if (!siteFirst || (b.first && b.first < siteFirst)) siteFirst = b.first
        if (!siteLast || (b.last && b.last > siteLast)) siteLast = b.last
        if (!top || b.count > top.count) top = b
      }
    }
    if (siteFirst && (!first || siteFirst < first)) first = siteFirst
    if (siteLast && (!last || siteLast > last)) last = siteLast
    const g = list.filter((b) => b.graduated).length
    graduated += g
    rows.push({
      site,
      label: archive.sites[site]?.name ?? site,
      members: list.length,
      graduated: g,
      posts: sitePosts,
      first: siteFirst,
      last: siteLast,
      years: siteYears(site),
    })
  }

  const nowMs = Date.parse(archive.generated_at) || Date.now()
  const active30 = all.filter((b) => {
    const ms = b.last ? jstMs(b.last) : null
    return ms != null && nowMs - ms < 30 * 86_400_000
  }).length

  const years: [string, number][] = Object.entries(stats?.years ?? {}).sort(
    (a, b) => (a[0] < b[0] ? -1 : 1),
  )

  return {
    posts,
    members: all.length,
    graduated,
    graduatedPosts,
    first,
    last,
    top,
    active30,
    rows,
    years,
    busiestDay: stats?.busiestDay ?? null,
    images: stats?.images ?? null,
  }
}

/* All-time pulse stats scoped to one site — the Info panel swaps these in
   when a site's table row filters the chart: its busiest day, its most
   prolific member, its newest post and how many of its members posted within
   30 days. build-index.mjs keeps the per-site day maxima; the rest falls out
   of the directory rows (same rules as blogPanel's global values). */
export function sitePulse(
  archive: Archive,
  site: string,
): {
  busiestDay: { date: string; count: number } | null
  top: BlogMemberInfo | null
  last: string | null
  active30: number
} {
  const nowMs = Date.parse(archive.generated_at) || Date.now()
  let top: BlogMemberInfo | null = null
  let last: string | null = null
  let active30 = 0
  for (const b of archive.blogs?.members ?? []) {
    if (b.site !== site) continue
    if (b.last && (!last || b.last > last)) last = b.last
    if (b.count > 0 && (!top || b.count > top.count)) top = b
    const ms = b.last ? jstMs(b.last) : null
    if (ms != null && nowMs - ms < 30 * 86_400_000) active30++
  }
  return { busiestDay: archive.blogs?.stats?.siteBusiestDay?.[site] ?? null, top, last, active30 }
}

export interface ChartSeg {
  site: string
  n: number
}
export interface ChartBucket {
  key: string // stable list key
  label: string // x-axis label (the panel renders every labelEvery-th one)
  title: string // full period, for the tooltip + text alternative
  total: number
  segs: ChartSeg[] // stacked bottom-up in table-row order; a site with no posts
  // in the bucket contributes no segment
}

/* One bar per year: all-sites mode stacks the rows' per-site histograms into
   segments; selected-site mode is that site alone (the Info panel colors the
   segments with each site's fixed accent). Years missing from every site's
   histogram don't appear — same as before stacking. */
export function stackedChart(rows: BlogSiteRow[], site: string | null): ChartBucket[] {
  const bucket = (key: string, segs: ChartSeg[]): ChartBucket => ({
    key,
    label: key,
    title: key,
    total: segs.reduce((a, s) => a + s.n, 0),
    segs,
  })
  if (site) {
    const row = rows.find((r) => r.site === site)
    return (row?.years ?? []).map(([year, n]) => bucket(year, [{ site, n }]))
  }
  const byYear = new Map<string, ChartSeg[]>()
  for (const r of rows)
    for (const [year, n] of r.years) {
      if (n <= 0) continue // histograms only carry years with posts, but be safe
      const segs = byYear.get(year) ?? []
      segs.push({ site: r.site, n })
      byYear.set(year, segs)
    }
  return [...byYear.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([year, segs]) => bucket(year, segs))
}

export type BlogRange = '1m' | '6m' | '1y' | 'all'
type RecentRange = Exclude<BlogRange, 'all'>

/* window lengths in days, inclusive of the anchor day — mirror of
   RECENT_WINDOWS in build-index.mjs (the index's window keys are m1/m6/y1) */
export const RANGE_DAYS: Record<RecentRange, number> = { '1m': 30, '6m': 182, '1y': 365 }
const RANGE_WINDOW: Record<RecentRange, 'm1' | 'm6' | 'y1'> = { '1m': 'm1', '6m': 'm6', '1y': 'y1' }

export interface BlogRangeMeta {
  id: BlogRange
  label: string // the selector button
  title: string // the selector button's hover tooltip
  unit: 'year' | 'month' | 'week' | 'day' // the chart's bar unit
  labelEvery: number // thin dense x-axis labels: render every Nth
}

export const BLOG_RANGES: BlogRangeMeta[] = [
  { id: '1m', label: '1M', title: 'last 30 days', unit: 'day', labelEvery: 7 },
  { id: '6m', label: '6M', title: 'last 6 months', unit: 'week', labelEvery: 4 },
  { id: '1y', label: '1Y', title: 'last 12 months', unit: 'month', labelEvery: 1 },
  { id: 'all', label: 'All', title: 'all time', unit: 'year', labelEvery: 1 },
]

interface BucketSpec {
  key: string
  label: string
  title: string
  start: number // first day (ms) the bucket covers, inclusive
  end: number
}

/* bucket edges for a range: 1M = one bar per day, 6M = one per week (182 days
   is exactly 26 weeks), 1Y = one per calendar month (the first/last month
   buckets cover only the days inside the 365-day window). */
function bucketSpecs(range: RecentRange, endDay: string): BucketSpec[] {
  const endMs = dayMs(endDay)
  if (endMs == null) return []
  if (range === '1m') {
    const n = RANGE_DAYS['1m']
    const start = endMs - (n - 1) * DAY_MS
    return Array.from({ length: n }, (_, i) => {
      const ms = start + i * DAY_MS
      return { key: utcDay(ms), label: dayLabel(ms), title: dayLabel(ms, true), start: ms, end: ms }
    })
  }
  if (range === '6m') {
    const n = RANGE_DAYS['6m']
    const start = endMs - (n - 1) * DAY_MS
    return Array.from({ length: n / 7 }, (_, i) => {
      const s = start + i * 7 * DAY_MS
      const e = s + 6 * DAY_MS
      return { key: utcDay(s), label: dayLabel(s), title: `${dayLabel(s)} – ${dayLabel(e, true)}`, start: s, end: e }
    })
  }
  const start = endMs - (RANGE_DAYS['1y'] - 1) * DAY_MS
  const end = new Date(endMs)
  const out: BucketSpec[] = []
  let y = new Date(start).getUTCFullYear()
  let mo = new Date(start).getUTCMonth()
  while (y < end.getUTCFullYear() || (y === end.getUTCFullYear() && mo <= end.getUTCMonth())) {
    const monthStart = Date.UTC(y, mo, 1)
    const monthEnd = Date.UTC(y, mo + 1, 0)
    const s = Math.max(monthStart, start)
    const e = Math.min(monthEnd, endMs)
    const full = s === monthStart && e === monthEnd
    out.push({
      key: `${y}-${String(mo + 1).padStart(2, '0')}`,
      label: MON[mo],
      title: full ? `${MON[mo]} ${y}` : `${dayLabel(s)} – ${dayLabel(e, true)}`,
      start: s,
      end: e,
    })
    mo++
    if (mo > 11) {
      mo = 0
      y++
    }
  }
  return out
}

const bucketIndex = (specs: BucketSpec[], ms: number): number => {
  let lo = 0
  let hi = specs.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const b = specs[mid]
    if (ms < b.start) hi = mid - 1
    else if (ms > b.end) lo = mid + 1
    else return mid
  }
  return -1
}

/* Posts per bucket inside a range, stacked the same way as the yearly chart:
   all-sites mode uses the table-row order, a selected site is that site alone.
   Buckets outside the window are still emitted (zero bars) so the timeline
   reads continuously. */
export function rangeChart(
  recent: BlogRecent | undefined,
  rows: BlogSiteRow[],
  site: string | null,
  range: BlogRange,
): ChartBucket[] {
  if (!recent || range === 'all') return []
  const specs = bucketSpecs(range, recent.end)
  if (!specs.length) return []
  const sites = site ? [site] : rows.map((r) => r.site)
  const acc = specs.map(() => new Map<string, number>())
  for (const s of sites)
    for (const [day, n] of recent.siteDays[s] ?? []) {
      if (n <= 0) continue
      const ms = dayMs(day)
      if (ms == null) continue
      const i = bucketIndex(specs, ms)
      if (i < 0) continue
      const m = acc[i]
      m.set(s, (m.get(s) ?? 0) + n)
    }
  return specs.map((spec, i) => {
    const segs: ChartSeg[] = []
    for (const s of sites) {
      const n = acc[i].get(s)
      if (n) segs.push({ site: s, n })
    }
    return {
      key: spec.key,
      label: spec.label,
      title: spec.title,
      total: segs.reduce((a, seg) => a + seg.n, 0),
      segs,
    }
  })
}

export interface BlogRangeView {
  range: RecentRange
  posts: number
  members: number // members who posted inside the window
  graduated: number // ... of which graduated
  graduatedPosts: number
  first: string | null // day labels ('YYYY/MM/DD'), display via blogMonth
  last: string | null
  /* newest full stamp inside the window, scoped to the selected site (null
     when that site has no posts there); the window always ends at the
     archive's newest post, so "newest" is the site's overall newest */
  newest: string | null
  /* members who posted in the window, site-scoped when the site row filters
     the panel — the header's `members` stays archive-wide */
  pulseMembers: number
  images: { files: number; bytes: number } | null
  rows: BlogSiteRow[] // members/posts/span scoped to the window; years unused
  busiestDay: { date: string; count: number } | null
  top: { name: string; count: number; graduated: boolean } | null
  chart: ChartBucket[]
  period: string // '6 Nov – 5 Dec 2026'
  title: string // 'last 30 days' / 'last 6 months' / 'last 12 months'
  unit: BlogRangeMeta['unit']
  labelEvery: number
}

/* The 1M/6M/1Y views: every panel stat re-scoped to the trailing window that
   ends at the newest post (not the build time — a dormant archive keeps its
   numbers). All-time values stay in blogPanel; both are aggregated from the
   same dated entries in the build, so their totals agree at each window edge. */
export function blogRecent(
  archive: Archive,
  range: BlogRange,
  site: string | null,
): BlogRangeView | null {
  const recent = archive.blogs?.stats?.recent
  if (!recent || range === 'all') return null
  const endMs = dayMs(recent.end)
  if (endMs == null) return null
  const days = RANGE_DAYS[range]
  const window = RANGE_WINDOW[range]
  const startDay = utcDay(endMs - (days - 1) * DAY_MS)
  const meta = BLOG_RANGES.find((r) => r.id === range)!
  const inWindow = (day: string) => day >= startDay && day <= recent.end

  const memberInfo = new Map<string, BlogMemberInfo>()
  for (const m of archive.blogs?.members ?? []) memberInfo.set(`${m.site ?? ''}/${m.uuid}`, m)

  let members = 0
  let graduated = 0
  let graduatedPosts = 0
  let top: BlogRangeView['top'] = null
  const activeSites = new Map<string, { members: number; graduated: number }>()
  for (const [key, totals] of Object.entries(recent.members)) {
    const n = totals[window] ?? 0
    if (n <= 0) continue
    members++
    const cut = key.lastIndexOf('/')
    const siteKey = cut < 0 ? '' : key.slice(0, cut)
    const info = memberInfo.get(key)
    const active = activeSites.get(siteKey) ?? { members: 0, graduated: 0 }
    active.members++
    if (info?.graduated) {
      graduated++
      graduatedPosts += n
      active.graduated++
    }
    activeSites.set(siteKey, active)
    /* the "most active" pulse follows the chart's site filter */
    if ((!site || siteKey === site) && (!top || n > top.count))
      top = { name: info?.name ?? key, count: n, graduated: !!info?.graduated }
  }

  let posts = 0
  let first: string | null = null
  let last: string | null = null
  const byDay = new Map<string, number>()
  for (const list of Object.values(recent.siteDays))
    for (const [day, n] of list) {
      if (!inWindow(day)) continue
      posts += n
      if (!first || day < first) first = day
      if (!last || day > last) last = day
    }
  /* busiest day is scoped to the selected site, like the chart */
  for (const list of site ? [recent.siteDays[site] ?? []] : Object.values(recent.siteDays))
    for (const [day, n] of list) if (inWindow(day)) byDay.set(day, (byDay.get(day) ?? 0) + n)
  let busiestDay: BlogRangeView['busiestDay'] = null
  for (const [day, n] of byDay)
    if (!busiestDay || n > busiestDay.count) busiestDay = { date: day, count: n }

  const rows: BlogSiteRow[] = []
  for (const siteKey of Object.keys(archive.sites)) {
    const active = activeSites.get(siteKey)
    let sitePosts = 0
    let siteFirst: string | null = null
    let siteLast: string | null = null
    for (const [day, n] of recent.siteDays[siteKey] ?? []) {
      if (!inWindow(day)) continue
      sitePosts += n
      if (!siteFirst || day < siteFirst) siteFirst = day
      if (!siteLast || day > siteLast) siteLast = day
    }
    if (!sitePosts && !active) continue // nothing to say about this site
    rows.push({
      site: siteKey,
      label: archive.sites[siteKey]?.name ?? siteKey,
      members: active?.members ?? 0,
      graduated: active?.graduated ?? 0,
      posts: sitePosts,
      first: siteFirst,
      last: siteLast,
      years: [],
    })
  }

  /* the pulse's newest-post line: the window ends at the archive's newest
     post, so the scoped site's newest stamp is inside it whenever the site
     posted at all — otherwise the site gets no newest line */
  const scoped = site ? rows.find((r) => r.site === site) ?? null : null
  let newest: string | null = null
  for (const m of archive.blogs?.members ?? []) {
    if (site && m.site !== site) continue
    if (m.last && (!newest || m.last > newest)) newest = m.last
  }
  if (!(site ? (scoped?.posts ?? 0) : posts)) newest = null
  const pulseMembers = site ? (scoped?.members ?? 0) : members

  return {
    range,
    posts,
    members,
    graduated,
    graduatedPosts,
    first,
    last,
    newest,
    pulseMembers,
    images: recent.images[window] ?? null,
    rows,
    busiestDay,
    top,
    chart: rangeChart(recent, rows, site, range),
    /* a window that crosses a year boundary names both years */
    period: periodLabel(dayMs(startDay)!, endMs),
    title: meta.title,
    unit: meta.unit,
    labelEvery: meta.labelEvery,
  }
}
