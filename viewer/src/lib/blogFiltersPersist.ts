/* The ⚙ blog filters' SAVED DEFAULTS — one key, best-effort.

   The filters stay URL content state first: the directory's address (and a
   feed-context post's) carries `hide=<gens>` + `grad=hidden`, and a URL that
   names them wins over anything stored (see lib/blog-hash.ts). What lives
   here is only the per-site DEFAULT a fresh session starts from: opening a
   bare #/blog/<site> seeds from this, and App's hash effect immediately
   bakes the seeded params back into the address (replaceState), so the URL
   on screen is still the whole truth — shareable, reloadable, Back-safe.
   Storage decides what the BARE form means; it never silently filters a
   URL that named its own filters.

   Written on USER INTENT only — the ⚙ toggles and Reset in store.svelte.ts
   (via applyBlogFiltersFor). parseHash/reconcileFilters never write here:
   opening someone else's ?hide=3 link must not quietly rewrite your saved
   defaults for that site.

   The shape mirrors the store's own arrays, which are already keyed per site
   ("<site>" for the graduated and relay toggles, "<site>:<gen>" for
   generations), so saving one site's defaults never disturbs another's. */

const KEY = 'sakamichi-viewer:blog-filters'

export type BlogFilterPrefs = { grad: string[]; gens: string[]; relay: string[]; members: string[] }

/* junk from a different build/version is dropped; duplicates collapse. Only
   the SHAPE is checked here — blog-hash.ts's genOfKey decides which entries
   belong to which site. */
function strList(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))] : []
}

export function loadFilterPrefs(): BlogFilterPrefs {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return {
      grad: strList(j.grad),
      gens: strList(j.gens),
      relay: strList(j.relay),
      members: strList(j.members),
    }
  } catch {
    return { grad: [], gens: [], relay: [], members: [] } // nothing stored, or private mode — every site unfiltered
  }
}

/* the caller passes the store's whole arrays (already per-site), so a write
   for one site carries the others' defaults along untouched. Empty everything
   = drop the key: that's the "no saved defaults" state load() reports. */
export function saveFilterPrefs(grad: string[], gens: string[], relay: string[], members: string[]) {
  try {
    if (!grad.length && !gens.length && !relay.length && !members.length)
      localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify({ grad, gens, relay, members }))
  } catch {
    /* private mode / quota — the defaults just won't survive reloads */
  }
}
