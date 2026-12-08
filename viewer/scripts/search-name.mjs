/* Exact preferred-name queries for message search.

   Message text (and therefore messages_fts) stores the app's `%%%` / `％％％`
   placeholder, not any reader's preferred name. When a signed-in reader
   searches their own name exactly, rewrite that query to the placeholder so
   the existing trigram index finds the messages that address them — no
   reindex, no per-user corpus, and the client expands the returned `%%%`
   snippets with the current name.

   Blog-only search is untouched. Mixed queries (a name plus other terms) are
   deliberately not rewritten: replacing just one token would need a different
   tokenization strategy. */

export const PLACEHOLDER_QUERY = '%%%'

/** exact (trimmed, case-insensitive) preferred-name query → `%%%` */
export function readerNameQuery(raw, readerName, scope = null) {
  if (scope === 'blog') return raw
  const query = String(raw ?? '').trim()
  const name = String(readerName ?? '').trim()
  if (!query || !name) return raw
  return query.toLocaleLowerCase() === name.toLocaleLowerCase() ? PLACEHOLDER_QUERY : raw
}
