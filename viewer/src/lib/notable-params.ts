/* Digest URL parameter grammar (6.5): shared by the Digest route parser/
   serializer (notables.ts), the post-URL return context (blog-hash.ts) and
   the shared Digest state store (notableView.svelte.ts). Keeping the token
   ordering and normalization here avoids a cycle between notables.ts and
   blog-hash.ts (notables.ts imports blogHash to build citation links).

   ?kind= lists the VISIBLE kinds in canonical order (known domain kinds in
   NOTABLE_KIND_ORDER first, then extras alphabetically); absent = all kinds
   visible, `kind=none` = none visible. ?month= is YYYY-MM. */

export const NOTABLE_KIND_ORDER = [
  'release',
  'live',
  'roster',
  'solo',
  'milestone',
] as const

const KIND_TOKEN = /^[a-z0-9][a-z0-9_-]*$/
const MONTH_TOKEN = /^(\d{4})[/-](\d{2})$/

/** Accepts YYYY-MM or YYYY/MM; returns YYYY-MM or null. */
export function normalizeMonthKey(value: string | null | undefined): string | null {
  const m = MONTH_TOKEN.exec(String(value ?? '').trim())
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null
  return `${m[1]}-${m[2]}`
}

/** Canonical order for visible kind lists: known kinds first in fixed order,
 *  then any extra payload kinds alphabetically; trimmed/lowercased + deduped. */
export function sortNotableKinds(kinds: Iterable<string>): string[] {
  const set = new Set<string>()
  for (const raw of kinds) {
    const k = String(raw ?? '').trim().toLowerCase()
    if (k) set.add(k)
  }
  const known = NOTABLE_KIND_ORDER.filter((k) => set.has(k))
  const extras = [...set].filter((k) => !(NOTABLE_KIND_ORDER as readonly string[]).includes(k)).sort()
  return [...known, ...extras]
}

export type ParsedKindQuery = {
  visibleKinds: string[] | null
  valid: boolean
  canonical: boolean
}

/** Parse a raw ?kind= value. `null` (param absent) = all kinds visible;
 *  `none` = [] (none visible); otherwise a canonical visible subset.
 *  `canonical` is false when the raw spelling needs a rewrite (order,
 *  duplicates, case, whitespace, junk tokens, or `kind=none` not exact). */
export function parseKindQuery(raw: string | null): ParsedKindQuery {
  if (raw === null) return { visibleKinds: null, valid: true, canonical: true }
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === 'none') {
    return { visibleKinds: [], valid: true, canonical: raw === 'none' }
  }
  const tokens = raw.split(',').map((s) => s.trim().toLowerCase())
  const nonEmpty = tokens.filter(Boolean)
  const validTokens = nonEmpty.filter((t) => KIND_TOKEN.test(t))
  const kinds = sortNotableKinds(validTokens)
  const valid = nonEmpty.length > 0 && validTokens.length === tokens.length
  const visibleKinds = kinds.length ? kinds : null
  const canonical = valid && raw === (visibleKinds ? visibleKinds.join(',') : '')
  return { visibleKinds, valid, canonical }
}

/** Serialize the visible-kind subset to the ?kind= value (null = omit). */
export function serializeKindParam(visibleKinds: string[] | null): string | null {
  if (visibleKinds === null) return null
  if (visibleKinds.length === 0) return 'none'
  const kinds = sortNotableKinds(visibleKinds)
  return kinds.length ? kinds.join(',') : 'none'
}

export type ParsedMonthQuery = {
  month: string | null
  valid: boolean
  canonical: boolean
}

/** Parse a raw ?month= value (YYYY-MM or YYYY/MM; slashes canonicalize). */
export function parseMonthQuery(raw: string | null): ParsedMonthQuery {
  if (raw === null) return { month: null, valid: true, canonical: true }
  const normalized = normalizeMonthKey(raw)
  if (!normalized) return { month: null, valid: false, canonical: false }
  return { month: normalized, valid: true, canonical: raw === normalized }
}
