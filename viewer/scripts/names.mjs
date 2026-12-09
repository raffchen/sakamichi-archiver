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
    const words = roman.split(/\s+/)
    const givenRo = words[0]
    const surnameRo = words.slice(1).join(' ') || roman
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
