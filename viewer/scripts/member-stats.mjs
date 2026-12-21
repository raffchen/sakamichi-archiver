/* Deterministic member stats for the profile card (Phase 3). Pure functions
   over the member's posts + roster: post count, active span, all-time and
   recent-window cadence, and recent co-mentioners from a roster-name scan.
   No model involved — the card generator passes this object to the prompt
   and stores it verbatim in the card payload. */

export function normalizeMonth(value) {
  const m = /^(\d{4})[/-](\d{2})$/.exec(String(value ?? '').trim())
  if (!m) return null
  const mm = Number(m[2])
  return mm >= 1 && mm <= 12 ? `${m[1]}-${m[2]}` : null
}

export function monthOf(at) {
  const m = /^(\d{4})\/(\d{2})/.exec(String(at ?? ''))
  if (!m) return null
  const mm = Number(m[2])
  return mm >= 1 && mm <= 12 ? `${m[1]}-${m[2]}` : null
}

/** Shift a YYYY-MM month by delta months. */
export function shiftMonth(ym, delta) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym ?? ''))
  if (!m) return null
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + Number(delta || 0)
  const y = Math.floor(total / 12)
  const mo = total - y * 12 + 1
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}`
}

const normName = (s) =>
  String(s ?? '')
    .replace(/_/g, ' ')
    .replace(/﨑/g, '崎')
    .replace(/\s+/g, '')
    .toLowerCase()

const normText = (s) =>
  String(s ?? '')
    .replace(/﨑/g, '崎')
    .replace(/\s+/g, '')
    .toLowerCase()

const round1 = (n) => Math.round(n * 10) / 10

/**
 * @param {object} o
 * @param {Array<{at:string,title?:string,body?:string}>} o.posts
 * @param {string} [o.memberName]
 * @param {string} [o.memberKey]
 * @param {string|null} [o.site]
 * @param {Array<{slug:string,song?:string,roman?:string|null,site?:string|null}>} [o.roster]
 * @param {string|null} [o.asOf] newer corpus month (YYYY-MM or YYYY/MM)
 * @param {number} [o.recentMonths]
 */
export function computeMemberStats({
  posts = [],
  memberName = '',
  memberKey = '',
  site = null,
  roster = [],
  asOf = null,
  recentMonths = 12,
} = {}) {
  const allMonths = posts
    .map((p) => monthOf(p.at))
    .filter(Boolean)
    .sort()
  const firstMonth = allMonths[0] ?? null
  const lastMonth = allMonths[allMonths.length - 1] ?? null
  const end = normalizeMonth(asOf) ?? lastMonth
  const windowStart = end ? shiftMonth(end, -(Math.max(1, recentMonths) - 1)) : null
  const activeAll = new Set(allMonths)
  const inWindow = (p) => {
    const m = monthOf(p.at)
    return Boolean(m && windowStart && m >= windowStart && m <= end)
  }
  const recentPosts = posts.filter(inWindow)
  const recentActive = new Set(recentPosts.map((p) => monthOf(p.at)).filter(Boolean)).size
  const total = posts.length

  const self = new Set([normName(memberName), normName(memberKey)])
  const forms = []
  const seen = new Set()
  for (const m of roster ?? []) {
    const key = normName(m?.slug ?? m?.name ?? '')
    if (!key || key.length < 2 || self.has(key) || seen.has(key)) continue
    if (site && m?.site && m.site !== site) continue
    seen.add(key)
    forms.push({ key, name: String(m?.slug ?? m?.name ?? '').replace(/_/g, ' '), roman: m?.roman ?? null })
  }
  const coCounts = new Map()
  if (forms.length) {
    for (const p of recentPosts) {
      const hay = normText(`${p.title ?? ''}${p.body ?? ''}`)
      if (!hay) continue
      for (const f of forms) {
        if (hay.includes(f.key)) {
          const cur = coCounts.get(f.key) ?? { name: f.name, roman: f.roman, posts: 0 }
          cur.posts++
          coCounts.set(f.key, cur)
        }
      }
    }
  }
  const topCoMentioners = [...coCounts.values()]
    .sort((a, b) => b.posts - a.posts || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, 5)

  return {
    total_posts: total,
    active_months: activeAll.size,
    first_month: firstMonth,
    last_month: lastMonth,
    posts_per_active_month_all_time: activeAll.size ? round1(total / activeAll.size) : 0,
    as_of: end,
    recent_window: { months: Math.max(1, recentMonths), start: windowStart, end },
    recent_posts: recentPosts.length,
    recent_active_months: recentActive,
    posts_per_active_month_recent: recentActive ? round1(recentPosts.length / recentActive) : 0,
    top_co_mentioners: topCoMentioners,
  }
}
