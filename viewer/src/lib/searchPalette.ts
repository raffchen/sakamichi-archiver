/* Search palette URL + scope contract (3.2).
   The palette is an overlay on the current route, so its shareable state rides
   the current hash as two query params:
     ?q=<query>&scope=messages|blogs|member
   The path/screen stays the underlying page (Talk home, blog member, thread,
   …), so reloading a shared link reopens the palette over the same screen.
   `scope=member` means the current member's blog posts on a blog member/post
   screen, or their messages on a thread/gallery screen — the suffix in the
   pill label makes that unambiguous. Legacy #/search/… routes stay addressable
   for old links and the full-screen SearchScreen fallback; the palette writer
   only applies to overlay-capable routes. */

export type PaletteScope = 'messages' | 'blogs' | 'member'

export type PaletteScreenState = {
  view: string
  blogMember: string | null
  slug: string | null
}

export type PaletteUrlParams = {
  open: boolean
  query: string
  scope: PaletteScope | null
}

export type PaletteMemberContext = {
  member: string
  kind: 'posts' | 'messages'
  label: string
}

function isPaletteScope(v: string | null): v is PaletteScope {
  return v === 'messages' || v === 'blogs' || v === 'member'
}

/** The member a `member` scope would search within, plus the pill suffix. */
export function paletteMemberContext(s: PaletteScreenState): PaletteMemberContext | null {
  if (s.view === 'blog' && s.blogMember) {
    return { member: s.blogMember, kind: 'posts', label: 'Current Member · Posts' }
  }
  if ((s.view === 'thread' || s.view === 'gallery') && s.slug) {
    return { member: s.slug, kind: 'messages', label: 'Current Member · Messages' }
  }
  return null
}

/** The third pill's label — always suffixed with the corpus, even when
 *  disabled on a screen with no current member. */
export function paletteMemberLabel(s: PaletteScreenState): string {
  const ctx = paletteMemberContext(s)
  if (ctx) return ctx.label
  return s.view === 'blog' || s.view === 'notable'
    ? 'Current Member · Posts'
    : 'Current Member · Messages'
}

/** The scope a freshly opened palette starts on for the current screen. */
export function defaultPaletteScope(s: PaletteScreenState): PaletteScope {
  if (s.view === 'blog') return s.blogMember ? 'member' : 'blogs'
  if (s.view === 'notable') return 'blogs'
  if ((s.view === 'thread' || s.view === 'gallery') && s.slug) return 'member'
  return 'messages'
}

/** Coerce a URL/default scope to one the current screen can actually search. */
export function resolvePaletteScope(scope: PaletteScope | null, s: PaletteScreenState): PaletteScope {
  if (scope === 'messages' || scope === 'blogs') return scope
  if (scope === 'member') return paletteMemberContext(s) ? 'member' : defaultPaletteScope(s)
  return defaultPaletteScope(s)
}

function splitHash(hash: string): [string, URLSearchParams] {
  const qi = hash.indexOf('?')
  const path = qi >= 0 ? hash.slice(0, qi) : hash
  const params = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '')
  return [path, params]
}

/** Read the palette's two query params out of a route hash. Presence of either
 *  opens the palette (an empty `q=` is an open, empty search). */
export function readPaletteParams(hash: string): PaletteUrlParams {
  const qi = hash.indexOf('?')
  if (qi < 0) return { open: false, query: '', scope: null }
  const params = new URLSearchParams(hash.slice(qi + 1))
  const rawScope = params.get('scope')
  const scope = isPaletteScope(rawScope) ? rawScope : null
  if (!params.has('q') && !params.has('scope')) return { open: false, query: '', scope: null }
  return { open: true, query: params.get('q') ?? '', scope }
}

/** Remove the palette params (used for "did only the palette change?" checks). */
export function stripPaletteParams(hash: string): string {
  const [path, params] = splitHash(hash)
  params.delete('q')
  params.delete('scope')
  const q = params.toString()
  return q ? `${path}?${q}` : path
}

/** Add/update/strip the palette params while preserving every route param
 *  (sort, page, month, hide, post, from, msg, …) and its order. */
export function withPaletteParams(
  hash: string,
  state: { open: boolean; query: string; scope: PaletteScope },
): string {
  const [path, params] = splitHash(hash)
  params.delete('q')
  params.delete('scope')
  if (state.open) {
    params.set('q', state.query)
    params.set('scope', state.scope)
  }
  const q = params.toString()
  return q ? `${path}?${q}` : path
}
