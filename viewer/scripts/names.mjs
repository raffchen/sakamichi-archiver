/* Kanji → canonical romaji substitution for the FuguMT filler
   (docs/search-db.md §7.1).

   FuguMT is a 61M Marian model with no instruction channel: it cannot be told
   "these are member names, romanize them like this". The 2026-12 review showed
   it not only invents spellings (谷口 愛季 → "taniguchi aki") but mistranslates
   the given name as a common word (愛季 → "season"). Swapping the kanji for the
   canonical romaji *before* the model sees the text sidesteps both — Latin names
   pass through — at the cost of occasionally rougher sentence structure around a
   name (the next Gemma pass repairs that).

   Deliberately the same conservative rules as tools/gemma-translate.py:
   - every member's full name (all spacing variants) is substituted;
   - only the *author's* surname/given are substituted, and only when they are
     >= 2 code points (a 1-char given name like 桜 is also "cherry blossom").
   Members without a `roman` simply get no rules. */

const codePoints = (s) => [...s].length

/**
 * Build a per-author substitution-rule factory from the viewer's member list
 * (`{slug: "谷口_愛季", roman: "Airi Taniguchi"}` entries).
 * @param {Array<{slug: string, roman: string | null}>} members
 * @returns {(slug: string) => Array<[string, string]>} longest-first rules
 */
export function buildNameForms(members) {
  const per = new Map()
  const allFull = new Map()
  for (const m of members ?? []) {
    const roman = String(m?.roman ?? '').trim()
    const slug = String(m?.slug ?? '')
    const i = slug.indexOf('_')
    if (!roman || i <= 0) continue // need a romanization and a surname_given slug
    const surname = slug.slice(0, i)
    const given = slug.slice(i + 1)
    /* canonical western order: surname is the last word; multi-word given
       names (e.g. "Ayano Christie Yoshida") keep all preceding words */
    const words = roman.split(/\s+/)
    const givenRo = words.length > 1 ? words.slice(0, -1).join(' ') : words[0]
    const surnameRo = words.length > 1 ? words.at(-1) : roman
    if (given) {
      for (const sep of ['', ' ', '\u3000']) allFull.set(`${surname}${sep}${given}`, roman)
    }
    per.set(slug, { surname, given, surnameRo, givenRo })
  }
  const longestFirst = (forms) =>
    [...forms].sort((a, b) => codePoints(b[0]) - codePoints(a[0]))
  return (slug) => {
    const forms = new Map(allFull)
    const author = per.get(slug)
    if (author) {
      if (codePoints(author.surname) >= 2) forms.set(author.surname, author.surnameRo)
      if (codePoints(author.given) >= 2) forms.set(author.given, author.givenRo)
    }
    return longestFirst(forms)
  }
}

/** Replace every rule's kanji with its romaji; longest forms first (via the
 *  order `buildNameForms` returns). `split/join` keeps `$` literal. */
export function romanizeNames(text, forms) {
  let out = String(text ?? '')
  for (const [kanji, roman] of forms) out = out.split(kanji).join(roman)
  return out
}

const normSlug = (s) => String(s ?? '').trim().replace(/[\s\u3000]+/g, '_')

/**
 * Merge the viewer's three member sources into one translation roster:
 * `config.members` (message accounts), the archived message `members`, and
 * the archived blog `blogMembers` (which carry the directory key as slug and
 * the wiki-sourced romanization). Blog-only members are absent from
 * archive.config.json/message members; without them the translator has no
 * glossary or name guard and invents readings (2026-12: 佐藤_愛桜 → "Aio",
 * 下田_衣珠季 → "Kizuki"/"Koda").
 * @param {{config?: object|null, members?: Array, blogMembers?: Array}} [sources]
 * @returns {Array<{slug: string, roman: string, site: string | null}>}
 */
export function buildTranslationRoster({ config = null, members = [], blogMembers = [] } = {}) {
  const out = []
  const seen = new Set()
  const byKey = new Map()
  const add = (slug, roman, site, relay = false, priority = 0) => {
    if (relay) return
    const s = normSlug(slug)
    const r = String(roman ?? '').trim()
    if (!s || !r) return
    const key = `${site ?? ''}\u0000${s}`
    const prev = byKey.get(key)
    if (prev) {
      /* wiki/blog-generation names are canonical (priority 3) over the
         hand-maintained config/message list */
      if (priority > prev.priority) {
        prev.roman = r
        prev.priority = priority
      }
      return
    }
    const rec = { slug: s, roman: r, site: site ?? null, priority }
    byKey.set(key, rec)
    out.push(rec)
  }
  for (const [slug, m] of Object.entries(config?.members ?? {})) add(slug, m?.roman, m?.site, false, 1)
  for (const m of members ?? []) add(m?.slug, m?.roman, m?.site, false, 2)
  for (const b of blogMembers ?? []) add(b?.key, b?.roman, b?.site, b?.relay, 3)
  for (const r of out) delete r.priority
  return out
}

/** Names present in the source whose canonical romanization the translation is
 *  missing — the signal for the pre-romanization retry (both clients).
 *  Case-insensitive: Gemma writes "Teresa" but also "teresa" in lowercase
 *  fragments. */
export function missingNames(src, en, forms) {
  const low = String(en ?? '').toLowerCase()
  return (forms ?? []).filter(
    ([kanji, roman]) => String(src ?? '').includes(kanji) && !low.includes(String(roman).toLowerCase()),
  )
}
