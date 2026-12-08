/* Preferred-name queries for message search.

   Message text (and therefore messages_fts) stores the app's `%%%` / `％％％`
   placeholder, not any reader's preferred name. Rewrite occurrences of the
   signed-in reader's name inside the query to that placeholder, leaving the
   surrounding query text — including its whitespace — exactly as typed. So
   `raffおつかれさま` becomes `%%%おつかれさま` and uses the existing trigram
   index; `raff おつかれさま` keeps its space and therefore keeps today's
   literal-whitespace behavior.

   Blog-only search is untouched. A Latin name embedded in a Latin word is not
   rewritten (`raff` inside `traffic`), while Japanese adjacency is fine
   (`raffさん` -> `%%%さん`). No reindex or per-user index is involved. */

export const PLACEHOLDER_QUERY = '%%%'

const LATIN_WORD = /[A-Za-z0-9]/
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** replace preferred-name occurrences with `%%%`, preserving the rest verbatim */
export function readerNameQuery(raw, readerName, scope = null) {
  if (scope === 'blog') return raw
  const text = String(raw ?? '')
  const name = String(readerName ?? '').trim()
  if (!text.trim() || !name) return raw

  const out = text.replace(new RegExp(escapeRe(name), 'gi'), (match, offset, whole) => {
    const before = offset > 0 ? whole[offset - 1] : ''
    const after = whole[offset + match.length] ?? ''
    /* don't rewrite inside a Latin word: traffic ≠ t%%%ic, Raffy ≠ %%%y */
    if (LATIN_WORD.test(name[0]) && LATIN_WORD.test(before)) return match
    if (LATIN_WORD.test(name[name.length - 1]) && LATIN_WORD.test(after)) return match
    return PLACEHOLDER_QUERY
  })
  return out
}
