/* Member digest view-model helpers (GET /api/digests/member/<key>).

   The API payload is defensive-input territory: the panel is a quiet
   enhancement, so malformed/partial payloads collapse to an empty model
   rather than throwing at the screen, and a 401/503/404 hides the panel
   instead of surfacing an error. The href helpers build the real hash-router
   addresses for the timeline chips and post citations (the same anchors
   pattern every other blog link uses). */
import { blogHash, type BlogUrlState } from './blog-hash'
import { translationSourceLabel } from './translationSource'
import type { DigestMonth, MemberDigestCard, MemberDigests } from './types'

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
  const card =
    obj.card && typeof obj.card === 'object' && !Array.isArray(obj.card)
      ? (obj.card as MemberDigestCard)
      : null
  const stamps = [...months.map((m) => m.generated_at), card?.generated_at].filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  )
  return {
    card,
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
