/* Client-side aggregation for the Talk-tab Info panel. Member-level fields
   (message_count, counts, first/last, missing) carry most of it; the pulse
   stats (busiest day, last-7-days, listen/watch time) need per-message rows,
   which the logged-in index has in full — the Talk side is login-gated, so
   the anonymized variant (emptied message arrays) never reaches this panel.
   Message timestamps are real UTC instants and display browser-local, unlike
   the blog stamps (Japan time verbatim). */
import type { Archive, Member, MessageType } from './types'
import { dayKey } from './format'

const TYPES: MessageType[] = ['text', 'picture', 'video', 'voice']
export const TYPE_EMOJI: Record<MessageType, string> = {
  text: '💬',
  picture: '📷',
  video: '🎬',
  voice: '🔊',
}

export interface TalkPanel {
  msgs: number
  members: number
  sites: number
  first: string | null // UTC instants (ISO)
  last: string | null
  mediaFiles: number
  disk: { files: number; bytes: number } | null // build-time walk (totals.disk)
  types: { type: MessageType; n: number }[] // fixed order, zeroes included
  busiestDay: { day: string; count: number } | null // local day key 'YYYY-MM-DD'
  last7: number | null // messages within 7 days of generated_at
  listen: number | null // seconds of voice + video
  missing: number
  topRate: { member: Member; perDay: number; msgs: number; days: number } | null
  perMessage: boolean // false when the index served emptied message arrays
}

/* days of subscription age (first message → reference instant), min 1 —
   shared by the panel's top-talker ranking and the per-chip pulse */
export function subscriptionDays(first: string, toMs: number): number {
  return Math.max(1, Math.ceil((toMs - Date.parse(first)) / 86_400_000))
}

export interface MemberPulse {
  days: number | null // subscription age in days (needs m.first)
  perDay: number | null // messages per subscription day
  busiestDay: { day: string; count: number } | null // local day key 'YYYY-MM-DD'
  last7: number | null // messages within 7 days of generated_at
  listen: number | null // seconds of voice + video
}

/* per-chip stats for the Info panel's expanded member box. The rate uses the
   same fair subscription-age metric as the panel's top talker; the pulse
   rows (busiest day, last 7 days, listen/watch time) need per-message rows —
   the rate survives emptied message arrays, the pulse doesn't (all nulls). */
export function memberPulse(member: Member, generatedAt: string): MemberPulse {
  const refMs = Date.parse(generatedAt) || Date.now()
  const days = member.first ? subscriptionDays(member.first, refMs) : null
  const perDay = days != null ? member.message_count / days : null
  if (!member.messages.some((msg) => msg.at))
    return { days, perDay, busiestDay: null, last7: null, listen: null }
  const byDay = new Map<string, number>()
  const cutoff = refMs - 7 * 86_400_000
  let last7 = 0
  let listen = 0
  for (const msg of member.messages) {
    if (!msg.at) continue
    const k = dayKey(msg.at)
    byDay.set(k, (byDay.get(k) ?? 0) + 1)
    if (Date.parse(msg.at) >= cutoff) last7++
    if ((msg.type === 'voice' || msg.type === 'video') && msg.dur) listen += msg.dur
  }
  let busiestDay: MemberPulse['busiestDay'] = null
  for (const [day, count] of byDay)
    if (!busiestDay || count > busiestDay.count) busiestDay = { day, count }
  return { days, perDay, busiestDay, last7, listen }
}

export function talkPanel(archive: Archive): TalkPanel | null {
  const members = archive.members.filter((m) => m.message_count > 0)
  if (!members.length) return null

  let msgs = 0
  let mediaFiles = 0
  let missing = 0
  let first: string | null = null
  let last: string | null = null
  const typeTotals = new Map<MessageType, number>(TYPES.map((t) => [t, 0]))
  let top: { member: Member; perDay: number; msgs: number; days: number } | null = null
  for (const m of members) {
    msgs += m.message_count
    mediaFiles += m.media_count
    missing += m.missing
    for (const t of TYPES) typeTotals.set(t, typeTotals.get(t)! + (m.counts[t] ?? 0))
    if (m.first && (!first || m.first < first)) first = m.first
    if (m.last && (!last || m.last > last)) last = m.last
  }

  /* fair top talker: messages per day of subscription age (first message →
     archive's newest), not raw counts — the longest-subscribed member would
     otherwise win by seniority alone */
  const lastMs = last ? Date.parse(last) : 0
  for (const m of members) {
    if (!m.first) continue
    const days = subscriptionDays(m.first, lastMs)
    const perDay = m.message_count / days
    if (!top || perDay > top.perDay) top = { member: m, perDay, msgs: m.message_count, days }
  }

  /* per-message pulse: busiest local day, last-7-days volume, listen/watch
     time. Unavailable when the index served emptied message arrays. */
  const perMessage = members.some((m) => m.messages.length > 0)
  let busiestDay: TalkPanel['busiestDay'] = null
  let last7: number | null = null
  let listen: number | null = null
  if (perMessage) {
    const byDay = new Map<string, number>()
    listen = 0
    const cutoff = (Date.parse(archive.generated_at) || Date.now()) - 7 * 86_400_000
    last7 = 0
    for (const m of members)
      for (const msg of m.messages) {
        if (!msg.at) continue
        const k = dayKey(msg.at)
        byDay.set(k, (byDay.get(k) ?? 0) + 1)
        if (Date.parse(msg.at) >= cutoff) last7!++
        if ((msg.type === 'voice' || msg.type === 'video') && msg.dur) listen! += msg.dur
      }
    for (const [day, count] of byDay)
      if (!busiestDay || count > busiestDay.count) busiestDay = { day, count }
  }

  return {
    msgs,
    members: members.length,
    sites: new Set(members.map((m) => m.site)).size,
    first,
    last,
    mediaFiles,
    disk: archive.totals.disk ?? null,
    types: TYPES.map((t) => ({ type: t, n: typeTotals.get(t)! })),
    busiestDay,
    last7,
    listen,
    missing,
    topRate: top,
    perMessage,
  }
}

export interface RosterGroup {
  key: string // site id ('nogizaka46'…), '' for members without a site
  name: string // site display name (乃木坂46…), fallback to the key itself
  members: Member[] // counts desc
}

/* the Info-panel member roster: chips grouped by site — sites in archive
   order (nogi → saku → hinata), counts desc within each group. Members with
   no site trail in a final unnamed group; labels come from the site table. */
export function rosterGroups(members: Member[], sites: Archive['sites']): RosterGroup[] {
  const pos = new Map(Object.keys(sites).map((k, i) => [k, i]))
  const bySite = new Map<string, Member[]>()
  for (const m of [...members].sort((a, b) => b.message_count - a.message_count)) {
    const k = m.site ?? ''
    const g = bySite.get(k)
    if (g) g.push(m)
    else bySite.set(k, [m])
  }
  const n = Object.keys(sites).length
  return [...bySite]
    .sort((a, b) => (pos.get(a[0]) ?? n) - (pos.get(b[0]) ?? n))
    .map(([key, ms]) => ({ key, name: sites[key]?.name ?? key, members: ms }))
}
