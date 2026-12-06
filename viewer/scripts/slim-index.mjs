/* The slim /api/index payload (stage 4). Message texts survive only for the
   newest SLIM_TEXT_KEEP per member: talk-list previews need the last one and
   deep history comes from /api/member/<slug>. The disk index stays full (it
   is that endpoint's source).

   Lives here rather than inline in server.mjs so the truncation rules, the
   anonymous variant and the no-mutation guarantee are unit-tested — the
   inline version once read a stat variable that no longer existed, so every
   anonymous /api/index request threw (500) and the SPA could not boot. */

/* how many recent messages keep their text (talk-list previews) */
export const SLIM_TEXT_KEEP = 5

/**
 * Build the served bodies from the parsed index.
 *
 *   full — authenticated: texts beyond the keep window nulled, with
 *          per-member and top-level textsTruncated flags.
 *   anon — the login-gate variant: message arrays emptied entirely (they are
 *          talk data — previews, media URLs, counts); names, sites and the
 *          blog directory stay public.
 *
 * Neither output mutates the input (structuredClone): the shared index cache
 * keeps the full data for /api/member and search's display lookups.
 *
 * @param {any} parsed parsed index.json
 * @param {number} [keep] newest messages per member that keep their text
 * @returns {{ full: string, anon: string }}
 */
export function slimIndex(parsed, keep = SLIM_TEXT_KEEP) {
  const idx = structuredClone(parsed)
  let truncated = false
  for (const m of idx.members ?? []) {
    const msgs = m.messages ?? []
    if (msgs.length > keep) {
      for (let i = 0; i < msgs.length - keep; i++) msgs[i].text = null
      m.textsTruncated = true
      truncated = true
    }
  }
  if (truncated) idx.textsTruncated = true
  const full = JSON.stringify(idx)
  const anon = JSON.parse(full)
  for (const m of anon.members ?? []) m.messages = []
  delete anon.textsTruncated
  return { full, anon: JSON.stringify(anon) }
}
