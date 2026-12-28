/* Canonical member-name alias replacement for digest prose.

   Source translations/blurbs occasionally carry a member nickname or an
   informal romanization (e.g. "Riryan" for Riria Ito) instead of the roster's
   canonical romanized name. The member_facts table already carries wiki
   nicknames; expand them into common romanization variants and rewrite those
   tokens to the canonical full roman name before prompts/outputs/store. */

export const normAliasKey = (s) =>
  String(s ?? '')
    .replace(/[\s_\u3000]+/g, '')
    .replace(/﨑/g, '崎')
    .replace(/髙/g, '高')
    .toLowerCase()

/** Common romanization variants for Japanese nicknames (e.g. Ririan/Riryan). */
export function nicknameVariants(nickname) {
  const raw = String(nickname ?? '').trim()
  if (!raw) return []
  const forms = new Set([raw])
  const add = (v) => {
    if (v) forms.add(v)
  }
  add(raw.replace(/iy/gi, 'y'))
  add(raw.replace(/ia/gi, 'ya'))
  add(raw.replace(/ian/gi, 'yan'))
  add(raw.replace(/ya/gi, 'ia'))
  add(raw.replace(/y/gi, 'i'))
  add(raw.replace(/(.)\1+/gi, '$1'))
  return [...forms]
}

/**
 * Build lowercase-alias -> canonical full roman name map.
 * Accepts either `members` ({slug, roman}) or `memberNames` (Map of
 * normalized name -> roman, as built by notables.mjs), plus `facts` rows
 * ({member_key, facts:{nicknames}}).
 */
export function buildAliasMap({ members = [], memberNames = null, facts = [] } = {}) {
  const canonical = new Map()
  if (memberNames instanceof Map) {
    for (const [k, v] of memberNames.entries()) {
      if (v) canonical.set(normAliasKey(k), String(v))
    }
  } else if (memberNames && typeof memberNames === 'object') {
    for (const [k, v] of Object.entries(memberNames)) {
      if (v) canonical.set(normAliasKey(k), String(v))
    }
  }
  for (const m of members ?? []) {
    const roman = String(m?.roman ?? '').trim()
    const slug = String(m?.slug ?? '').trim()
    if (!roman || !slug) continue
    if (!canonical.has(normAliasKey(slug))) canonical.set(normAliasKey(slug), roman)
    if (!canonical.has(normAliasKey(roman))) canonical.set(normAliasKey(roman), roman)
  }
  const aliases = new Map()
  for (const row of facts ?? []) {
    if (!row) continue
    const memberKey = String(row.member_key ?? row.memberKey ?? '').trim()
    const factsObj = row.facts && typeof row.facts === 'object' ? row.facts : row
    const nicknames = Array.isArray(factsObj?.nicknames) ? factsObj.nicknames : []
    const target =
      canonical.get(normAliasKey(memberKey)) ??
      canonical.get(normAliasKey(row.member_name ?? ''))
    if (!target) continue
    const targetWords = target.toLowerCase().split(/\s+/).filter(Boolean)
    for (const nick of nicknames) {
      for (const variant of nicknameVariants(nick)) {
        const key = variant.toLowerCase()
        /* skip short/common nicknames that collide with ordinary words or a
           canonical name word itself (e.g. Nagi, Yuna) */
        if (key.length < 5 || targetWords.includes(key)) continue
        if (!aliases.has(key)) aliases.set(key, target)
      }
    }
  }
  return aliases
}

/** Word-boundary, case-insensitive alias replacement. */
export function replaceMemberAliases(text, aliases) {
  let out = String(text ?? '')
  if (!aliases || !aliases.size) return out
  const entries = [...aliases.entries()].sort((a, b) => b[0].length - a[0].length)
  for (const [alias, canonical] of entries) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, 'gi'), canonical)
  }
  return out
}
