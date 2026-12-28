/* Canonical Sakamichi TV/radio show titles and deterministic normalization.

   The wiki uses specific romanizations for program names (for example
   乃木坂お試し中 = Nogizaka Otameshichuu). Machine translation tends to guess
   phonetic English ("Nogizaka Oshimeshi-chu") or shorten a show title to its
   channel; this module provides one canonical map for translation/digest
   prompts, output guards and the read model. */

export const SHOW_TITLES = [
  {
    title: 'Nogizaka Otameshichuu',
    jp: ['乃木坂お試し中'],
    variants: [
      'Nogizaka Oshimeshi-chu',
      'Nogizaka Oshimeshi-chuu',
      'Nogizaka Oshimeshi chu',
      'Nogizaka Otameshi-chu',
      'Nogizaka Otameshi-chuu',
      'Nogizaka Otameshichu',
      'Oshimeshi-chu',
      'Oshimeshi-chuu',
      'Oshimeshi chu',
      'Otameshi-chu',
      'Otameshi-chuu',
      'Otameshichu',
      'Otameshichuu',
    ],
    sites: ['nogizaka46'],
    channel: 'TBS Channel 1',
  },
]

const escapeRegex = (s) => String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Strip no-op duplicates and return a clean show roster. */
export function normalizeShowRoster(raw = SHOW_TITLES) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  for (const item of list) {
    const title = String(item?.title ?? '').trim()
    if (!title) continue
    const jp = [...new Set((item?.jp ?? []).map((s) => String(s).trim()).filter(Boolean))]
    const variants = [
      ...new Set((item?.variants ?? []).map((s) => String(s).trim()).filter(Boolean)),
    ].filter((v) => v.toLowerCase() !== title.toLowerCase())
    const sites = (item?.sites ?? []).map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    out.push({ title, jp, variants, sites, channel: String(item?.channel ?? '').trim() })
  }
  return out
}

/** Japanese show-title occurrences with spans for source pre-substitution. */
export function findShowSpans(text, shows = SHOW_TITLES) {
  const src = String(text ?? '')
  const roster = normalizeShowRoster(shows)
  if (!src || !roster.length) return []
  const spans = []
  for (const show of roster) {
    for (const alias of show.jp) {
      let from = 0
      for (;;) {
        const start = src.indexOf(alias, from)
        if (start < 0) break
        spans.push({ show, alias, start, end: start + alias.length })
        from = start + Math.max(1, alias.length)
      }
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start))
  const out = []
  let lastEnd = -1
  for (const sp of spans) {
    if (sp.start < lastEnd) continue
    out.push(sp)
    lastEnd = sp.end
  }
  return out
}

/** Unique show titles detected in Japanese source text. */
export function findShowsInJapanese(text, shows = SHOW_TITLES) {
  const out = []
  const seen = new Set()
  for (const sp of findShowSpans(text, shows)) {
    if (seen.has(sp.show.title)) continue
    seen.add(sp.show.title)
    out.push(sp.show)
  }
  return out
}

/** Prompt glossary line for show titles detected in Japanese source text. */
export function showGlossary(hits = []) {
  const pairs = []
  const seen = new Set()
  for (const hit of hits ?? []) {
    const show = hit?.show ?? hit
    const title = String(show?.title ?? '').trim()
    const alias = String(hit?.alias ?? show?.jp?.[0] ?? '').trim()
    if (!title || !alias) continue
    const key = `${alias}\u0000${title}`
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push(`${alias} = ${title}`)
  }
  if (!pairs.length) return ''
  return (
    'Show titles — when these Japanese titles appear, use exactly these canonical ' +
    'romanizations verbatim (never translate, abbreviate or rephrase them): ' +
    pairs.join('; ') +
    '.'
  )
}

/** Shows detected in Japanese source whose canonical title is absent from the
 *  English output. */
export function missingShowTitles(src, en, shows = SHOW_TITLES) {
  const out = []
  const seen = new Set()
  const hay = String(en ?? '')
  for (const hit of findShowSpans(src, shows)) {
    const title = hit.show.title
    if (seen.has(title)) continue
    seen.add(title)
    if (hay.includes(title)) continue
    out.push({ title, alias: hit.alias, message: `show title "${hit.alias}" should be rendered as ${title}` })
  }
  return out
}

/** Deterministic pre-substitution of Japanese show titles in source text. */
export function romanizeDetectedShows(text, shows = SHOW_TITLES) {
  const src = String(text ?? '')
  let out = src
  const spans = findShowSpans(src, shows)
  for (let i = spans.length - 1; i >= 0; i--) {
    const sp = spans[i]
    out = out.slice(0, sp.start) + sp.show.title + out.slice(sp.end)
  }
  return out
}

/** Replace known Latin/Japanese variants with the canonical show title. */
export function canonicalizeShowTitles(text, shows = SHOW_TITLES) {
  let out = String(text ?? '')
  const roster = normalizeShowRoster(shows)
  if (!out || !roster.length) return out
  for (const show of roster) {
    const forms = [...new Set([show.title, ...show.variants, ...show.jp])]
    forms.sort((a, b) => b.length - a.length)
    const alts = forms.map((form) => {
      const esc = escapeRegex(form)
      return /^[\x00-\x7F]+$/.test(form)
        ? `(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`
        : esc
    })
    out = out.replace(new RegExp(alts.join('|'), 'gi'), () => show.title)
  }
  return out
}

/** Recursively canonicalize show-title variants in string values. */
export function canonicalizeShowStrings(value, shows = SHOW_TITLES) {
  if (typeof value === 'string') return canonicalizeShowTitles(value, shows)
  if (Array.isArray(value)) return value.map((v) => canonicalizeShowStrings(v, shows))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = canonicalizeShowStrings(v, shows)
    return out
  }
  return value
}

/** Canonical show entries appearing in English/source text (title, variant or
 *  Japanese alias), in first-appearance order. */
export function canonicalShowsInText(text, shows = SHOW_TITLES) {
  const norm = canonicalizeShowTitles(text, shows)
  const roster = normalizeShowRoster(shows)
  const found = []
  for (const show of roster) {
    if (norm.includes(show.title)) found.push(show)
  }
  return found
}

/** Prompt hint for digest/Editor Pass models: keep canonical show titles and
 *  attribute roles to the show rather than its channel. */
export function showTitlesHint(showsOrTitles = []) {
  const titles = []
  for (const item of showsOrTitles ?? []) {
    const t = typeof item === 'string' ? item : item?.title
    if (t && !titles.includes(t)) titles.push(t)
  }
  if (!titles.length) return ''
  return (
    'Show titles — keep these canonical show romanizations exactly as written in ' +
    'the input; never translate, shorten, omit or rephrase them, and attribute MC/host ' +
    'roles to the show rather than to its channel: ' +
    titles.join('; ') +
    '.'
  )
}

/** Detect "MC of <channel>" wording that omits the actual show title. */
export function misattributesShowRoleToChannel(text, shows = SHOW_TITLES) {
  const norm = canonicalizeShowTitles(text, shows)
  for (const show of normalizeShowRoster(shows)) {
    if (!show.channel) continue
    const role = '(?:MC|host|anchor|presenter|regular)'
    const re = new RegExp(`\\b${escapeRegex(show.channel)}\\s*(?:'s)?\\s+${role}\\b`, 'i')
    if (re.test(norm) && !norm.includes(show.title)) return show
  }
  return null
}
