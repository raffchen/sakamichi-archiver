/* Lightweight group Digest taxonomy constants shared by the Editor Pass
   contract (notables-llm.mjs) and the read model (notables.mjs). Kept free
   of db/embed imports so server.mjs can load the read path cheaply. */

export const NOTABLE_KINDS = ['release', 'live', 'roster', 'solo', 'milestone']
export const NOTABLE_KIND_RANK = Object.fromEntries(NOTABLE_KINDS.map((k, i) => [k, i]))

/** Stable storyline id anchored on (site, lead post). */
export function notableStorylineId(site, anchorPostId) {
  const s = String(site ?? '').trim().toLowerCase()
  const id = String(anchorPostId ?? '').trim()
  if (!s || !id) throw new Error('notableStorylineId: site and anchorPostId required')
  return `${s}:${id}`
}
