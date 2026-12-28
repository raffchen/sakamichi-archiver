/* Member digest view-model helpers (GET /api/digests/member/<key>).

   The API payload is defensive-input territory: the panel is a quiet
   enhancement, so malformed/partial payloads collapse to an empty model
   rather than throwing at the screen, and a 401/503/404 hides the panel
   instead of surfacing an error. The href helpers build the real hash-router
   addresses for the timeline chips and post citations (the same anchors
   pattern every other blog link uses). */
import { blogHash, type BlogUrlState } from './blog-hash'
import { translationSourceLabel } from './translationSource'
import { fmtMonthKey } from './format'
import type {
  CardItem,
  CardSectionKey,
  DigestMonth,
  FactSingle,
  MemberCardStats,
  MemberDigestCard,
  MemberDigests,
  MemberFacts,
} from './types'

export function normalizeDigestMonth(month: string | null | undefined): string | null {
  const m = /^(\d{4})[/-](\d{2})$/.exec(String(month ?? '').trim())
  if (!m) return null
  const mm = Number(m[2])
  if (mm < 1 || mm > 12) return null
  return `${m[1]}-${m[2]}`
}

export function digestModelLabel(src: string | null | undefined): string {
  return translationSourceLabel(src) ?? String(src ?? '').trim()
}

/** "Machine generated from 5 posts · Gemma 4 E4B" (the panel's provenance line) */
export function digestMetaLabel(d: Pick<DigestMonth, 'post_count' | 'src'>): string {
  const n = Math.max(0, Number(d.post_count) || 0)
  const model = digestModelLabel(d.src)
  return `Machine generated from ${n} ${n === 1 ? 'post' : 'posts'}${model ? ` · ${model}` : ''}`
}

/** Title-case md-v3 domain kinds (release/live/roster/solo/milestone) and
 *  legacy md-v1 kinds (announcement/promo/other) gracefully. */
export function digestKindLabel(kind: string): string {
  const s = String(kind ?? '').trim()
  if (!s) return 'Update'
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function findDigestForMonth(
  months: DigestMonth[],
  uiMonth: string | null | undefined,
): DigestMonth | null {
  const want = normalizeDigestMonth(uiMonth)
  if (!want) return null
  return months.find((m) => normalizeDigestMonth(m.month) === want) ?? null
}

/** URL for a timeline chip: select that month in the member list (page 1). */
export function digestMonthHref(s: BlogUrlState, month: string): string {
  const m = normalizeDigestMonth(month) ?? month
  return blogHash({ ...s, blogPost: null, blogMonth: m, blogPage: 1 })
}

/** URL for a citation: open that post in the current listing context. */
export function digestCitationHref(s: BlogUrlState, postId: string | number): string {
  return blogHash({ ...s, blogPost: Number(postId), blogPostFrom: null })
}

const idList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((v) => String(v)).filter((v) => /^\d+$/.test(v)))]
}

/** Coerce an untrusted API payload into the typed, render-safe model. */
export function sanitizeMemberDigests(data: unknown): MemberDigests {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
  const months: DigestMonth[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(obj.months) ? obj.months : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const r = raw as Record<string, unknown>
    const month = normalizeDigestMonth(typeof r.month === 'string' ? r.month : null)
    if (!month || seen.has(month)) continue
    const bullets = (Array.isArray(r.bullets) ? r.bullets : [])
      .filter(
        (b): b is Record<string, unknown> =>
          !!b && typeof b === 'object' && typeof (b as Record<string, unknown>).text === 'string',
      )
      .map((b) => ({
        text: String(b.text),
        post_ids: idList(b.post_ids),
      }))
      .filter((b) => b.text.trim().length > 0)
    const notable = (Array.isArray(r.notable) ? r.notable : [])
      .filter(
        (n): n is Record<string, unknown> =>
          !!n &&
          typeof n === 'object' &&
          typeof (n as Record<string, unknown>).kind === 'string' &&
          typeof (n as Record<string, unknown>).blurb === 'string',
      )
      .map((n) => ({
        post_id: idList([n.post_id])[0] ?? '',
        kind: String(n.kind),
        blurb: String(n.blurb),
      }))
      .filter((n) => n.post_id && n.blurb.trim().length > 0)
    seen.add(month)
    months.push({
      month,
      post_count: Math.max(0, Number(r.post_count) || 0),
      title: typeof r.title === 'string' ? r.title : '',
      summary: typeof r.summary === 'string' ? r.summary : '',
      bullets,
      notable,
      src: typeof r.src === 'string' ? r.src : '',
      prompt: typeof r.prompt === 'string' ? r.prompt : '',
      generated_at: typeof r.generated_at === 'string' ? r.generated_at : '',
    })
  }
  months.sort((a, b) => b.month.localeCompare(a.month))
  const card = sanitizeCard(obj.card)
  const facts = sanitizeFacts(obj.facts)
  const stamps = [...months.map((m) => m.generated_at), card?.generated_at].filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  )
  return {
    card,
    facts,
    months,
    generated: {
      count: months.length,
      newest_month: months[0]?.month ?? null,
      oldest_month: months[months.length - 1]?.month ?? null,
      latest_at: stamps.length ? stamps.reduce((a, b) => (a > b ? a : b)) : null,
    },
  }
}

/** Fetch one member's digests; auth gate / missing DB / network errors all
 *  mean "nothing to show" (null), never an error state on the member page. */
export async function loadMemberDigests(
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MemberDigests | null> {
  if (!key) return null
  try {
    const r = await fetchImpl(`/api/digests/member/${encodeURIComponent(key)}`)
    if (!r.ok) return null
    return sanitizeMemberDigests(await r.json())
  } catch {
    return null
  }
}

export const CARD_SECTION_KEYS: readonly CardSectionKey[] = [
  'themes',
  'people',
  'places',
  'shows',
  'pets',
  'foods',
  'catchphrases',
  'milestones',
]

export const CARD_SECTION_LABELS: Record<CardSectionKey, string> = {
  themes: 'Themes',
  people: 'People',
  places: 'Places',
  shows: 'Shows & media',
  pets: 'Pets',
  foods: 'Foods',
  catchphrases: 'Catchphrases',
  milestones: 'Milestones',
}

const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : []

function sanitizeFacts(raw: unknown): MemberFacts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const out: MemberFacts = {}
  const strFields = [
    'birthdate',
    'birthplace',
    'hometown',
    'blood_type',
    'generation',
    'joined',
    'graduated',
    'agency',
    'source',
  ] as const
  for (const key of strFields) if (typeof r[key] === 'string' && (r[key] as string).trim()) out[key] = r[key] as string
  if (typeof r.height_cm === 'number' && Number.isFinite(r.height_cm)) out.height_cm = r.height_cm
  if (typeof r.source_rev === 'number' && Number.isFinite(r.source_rev)) out.source_rev = r.source_rev
  if (typeof r.fetched_at === 'string' && r.fetched_at) out.fetched_at = r.fetched_at
  if (r.active_years && typeof r.active_years === 'object' && !Array.isArray(r.active_years)) {
    const a = r.active_years as Record<string, unknown>
    const start = typeof a.start === 'number' ? a.start : null
    const end = typeof a.end === 'number' ? a.end : null
    if (start != null || end != null) out.active_years = { start, end }
  }
  for (const key of ['teams', 'groups', 'nicknames'] as const) {
    const list = strArr(r[key])
    if (list.length) out[key] = list
  }
  if (Array.isArray(r.singles_a_sides)) {
    const singles: FactSingle[] = []
    for (const x of r.singles_a_sides) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) continue
      const sx = x as Record<string, unknown>
      if (typeof sx.title !== 'string' || !sx.title.trim()) continue
      singles.push({ title: sx.title, role: typeof sx.role === 'string' && sx.role.trim() ? sx.role : null })
    }
    if (singles.length) out.singles_a_sides = singles
  }
  return Object.keys(out).length ? out : null
}

function sanitizeCard(raw: unknown): MemberDigestCard | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const card: MemberDigestCard = {}
  if (typeof r.as_of === 'string' && r.as_of.trim()) card.as_of = r.as_of
  if (r.stats && typeof r.stats === 'object' && !Array.isArray(r.stats)) card.stats = r.stats as MemberCardStats
  if (r.sections && typeof r.sections === 'object' && !Array.isArray(r.sections)) {
    const sections: Partial<Record<CardSectionKey, CardItem[]>> = {}
    const rawSections = r.sections as Record<string, unknown>
    for (const key of CARD_SECTION_KEYS) {
      const list = rawSections[key]
      if (!Array.isArray(list)) continue
      const items: CardItem[] = []
      for (const x of list) {
        if (!x || typeof x !== 'object' || Array.isArray(x)) continue
        const it = x as Record<string, unknown>
        if (typeof it.text !== 'string' || !it.text.trim()) continue
        const evidence = idList(it.evidence)
        if (!evidence.length) continue
        const cls = it.class === 'timeless' || it.class === 'current'
          ? it.class
          : key === 'milestones'
            ? 'timeless'
            : 'current'
        items.push({
          text: it.text,
          evidence,
          class: cls,
          ...(typeof it.first_seen === 'string' && it.first_seen ? { first_seen: it.first_seen } : {}),
          ...(typeof it.last_seen === 'string' && it.last_seen ? { last_seen: it.last_seen } : {}),
        })
      }
      if (items.length) sections[key] = items
    }
    if (Object.keys(sections).length) card.sections = sections
  }
  if (typeof r.src === 'string') card.src = r.src
  if (typeof r.prompt === 'string') card.prompt = r.prompt
  if (typeof r.generated_at === 'string') card.generated_at = r.generated_at
  if (!card.as_of && !card.sections && !card.stats) return null
  return card
}

/** Provenance line for a card: as_of + generated label + model. */
export function cardMetaLabel(card: MemberDigestCard | null | undefined, digestCount = 0): string {
  if (!card) return ''
  const parts = ['Machine generated']
  if (card.as_of) parts.push(`as of ${fmtMonthKey(card.as_of)}`)
  if (digestCount > 0) parts.push(`from ${digestCount} monthly ${digestCount === 1 ? 'digest' : 'digests'}`)
  const model = digestModelLabel(card.src)
  if (model) parts.push(model)
  return parts.join(' · ')
}

/** Compact one-line stats summary for the card header. */
export function cardStatsLine(stats: MemberCardStats | null | undefined): string {
  if (!stats || typeof stats !== 'object') return ''
  const total = Number(stats.total_posts) || 0
  if (!total) return ''
  const parts = [`${total} posts`]
  if (stats.first_month) parts.push(`${fmtMonthKey(stats.first_month)}–${fmtMonthKey(stats.last_month ?? stats.first_month)}`)
  const cadence = Number(stats.posts_per_active_month_all_time)
  if (Number.isFinite(cadence) && cadence > 0) parts.push(`${cadence}/active month`)
  return parts.join(' · ')
}

/** Sections visible on the card, with stale current items hidden relative to
 *  the member's newest monthly digest (the same window the generator uses). */
export function visibleCardSections(
  card: MemberDigestCard | null | undefined,
  months: DigestMonth[] = [],
): { key: CardSectionKey; label: string; items: CardItem[] }[] {
  if (!card?.sections) return []
  const anchor = [...months]
    .map((m) => normalizeDigestMonth(m.month))
    .filter((m): m is string => !!m)
    .sort()
    .at(-1)
  let recentStart: string | null = null
  if (anchor) {
    const [y, mo] = anchor.split('-').map(Number)
    const total = y * 12 + (mo - 1) - 11
    const ry = Math.floor(total / 12)
    const rm = total - ry * 12 + 1
    recentStart = `${String(ry).padStart(4, '0')}-${String(rm).padStart(2, '0')}`
  }
  const out: { key: CardSectionKey; label: string; items: CardItem[] }[] = []
  for (const key of CARD_SECTION_KEYS) {
    const items = (card.sections[key] ?? []).filter((it) => {
      const cls = it.class ?? (key === 'milestones' ? 'timeless' : 'current')
      if (cls !== 'current') return true
      if (!recentStart) return true
      const last = normalizeDigestMonth(it.last_seen ?? null)
      return !last || last >= recentStart
    })
    if (items.length) out.push({ key, label: CARD_SECTION_LABELS[key], items })
  }
  return out
}

/** Key/value rows for the verbatim fan-wiki facts block. */
export function factRows(facts: MemberFacts | null | undefined): { label: string; value: string }[] {
  if (!facts) return []
  const rows: { label: string; value: string }[] = []
  const add = (label: string, value: unknown) => {
    const v = typeof value === 'string' ? value.trim() : value
    if (v != null && v !== '') rows.push({ label, value: String(v) })
  }
  add('Birthday', facts.birthdate)
  add('Birthplace', facts.birthplace)
  add('Hometown', facts.hometown)
  add('Blood type', facts.blood_type)
  if (facts.height_cm != null) add('Height', `${facts.height_cm} cm`)
  add('Generation', facts.generation)
  add('Joined', facts.joined)
  add('Graduated', facts.graduated)
  if (facts.active_years) {
    const { start, end } = facts.active_years
    if (start != null || end != null) {
      const span = end != null ? `${start ?? '?'}–${end}` : `${start ?? '?'}–present`
      add('Active', span)
    }
  }
  if (facts.groups?.length) add('Groups', facts.groups.join(', '))
  if (facts.teams?.length) add('Teams', facts.teams.join(', '))
  add('Agency', facts.agency)
  if (facts.nicknames?.length) add('Nicknames', facts.nicknames.join(', '))
  if (facts.singles_a_sides?.length) {
    add('Singles', `${facts.singles_a_sides.length} A-sides`)
    const centers = facts.singles_a_sides
      .filter((s) => /center/i.test(String(s.role ?? '')))
      .map((s) => s.title)
    if (centers.length) add('Centers', centers.join(', '))
  }
  return rows
}
