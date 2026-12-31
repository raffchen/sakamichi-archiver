/* Translation `src` tiers (docs/search-db.md §7.1).

   Server-side fillers run the build's incremental translation pass and may be
   upgraded by a stronger filler (e2b → e4b, or to a hosted model later).
   Everything else is a file-tier source: rows written through
   translations/en.jsonl or messages.jsonl (the Gemma 4 26B backfill, the
   hosted-model client, future off-box models). File-tier rows are never picked
   up by the server filler as stale filler work and never downgraded by it. */

export const TRANSLATION_FILLER_RANK = { fugumt: 1, e2b: 2, e4b: 3 }

export const TRANSLATION_FILLER_SRCS = Object.keys(TRANSLATION_FILLER_RANK)

export function isTranslationFillerSrc(src) {
  return Object.hasOwn(TRANSLATION_FILLER_RANK, String(src ?? '').trim())
}

export function isTranslationFileTierSrc(src) {
  const s = String(src ?? '').trim()
  return Boolean(s) && !isTranslationFillerSrc(s)
}
