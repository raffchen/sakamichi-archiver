/* Talk tab URL forms — the inverse of blog-hash.ts for the talk side:
     site directory   #/talk/<site>
     thread           #/thread/<slug>[/<msg-id>]
     gallery          #/gallery/<slug>
     lightbox         #/media/<slug>/<msg-id>   (the message viewer's overlay)
   The search routes (#/search, #/member-search/<slug>, …) are addressable but
   not parsed here — App.svelte dispatches those, and the blog side owns
   lib/blog-hash.ts.

   The site is deliberately absent from the member routes: a site key and a
   member slug never collide (site keys are ASCII, slugs are 日本語), and the
   deep-link site is adopted from the archive lookup in App.parseHash. A site
   segment on these routes is a separate, later change (§3 of
   docs/site-url-standardization.md) — when it lands, this module's builder
   and parser change together and the round-trip tests below pin the contract.

   Keeping the shapes here (not inline in App.svelte) is what makes them
   unit-testable: blog-hash.ts already has this treatment, and the talk router
   is the half with no tests. */

export type TalkRoute =
  | { kind: 'home'; site: string | null }
  | { kind: 'thread'; slug: string | null; focus: number | null }
  | { kind: 'gallery'; slug: string | null }
  | { kind: 'media'; slug: string | null; focus: number | null }

/* the sections this module owns — anything else returns null so App can fall
   through to its blog/search dispatchers */
const SECTIONS = new Set(['talk', 'thread', 'gallery', 'media'])

/* parse a talk-side hash. Returns null for a section this module doesn't own
   (blog/search/unknown), so the caller keeps its own routing chain. Archive
   knowledge stays OUT of here: App resolves the slug against
   archive.members and validates the site key against archive.sites. */
export function parseTalkHash(hash: string): TalkRoute | null {
  const parts = hash.replace(/^#\/?/, '').split('/')
  /* a bare #/ or # reads as the talk directory (the pre-URL-state default) */
  const section = parts[0] || 'talk'
  if (!SECTIONS.has(section)) return null
  const slug = parts[1] ? decodeURIComponent(parts[1]) : null
  /* in-place-scroll / lightbox item: the id lives in the path for now. Junk
     becomes NaN rather than failing the parse — App's lookup degrades it to
     "no lightbox, plain thread", preserving the pre-extraction behavior. */
  const focus = parts[2] ? Number(parts[2]) : null
  if (section === 'talk') return { kind: 'home', site: slug }
  if (section === 'thread') return { kind: 'thread', slug, focus }
  if (section === 'gallery') return { kind: 'gallery', slug }
  return { kind: 'media', slug, focus }
}

/* the state talkHash serializes — the talk-side subset of ui plus the open
   message lightbox, which owns the address while it is up */
export type TalkUrlState = {
  site: string
  view: 'home' | 'thread' | 'gallery'
  slug: string | null
  focus: number | null
  /* the topmost screen is the lightbox when a message viewer is open */
  media?: { slug: string | null; id: number } | null
}

/* one message's deep link — the form Message.svelte copies and the search
   hits link to. Focus is truthy-tested on purpose: the pre-extraction
   template emitted the segment only for a real id (NaN, junk, is falsy). */
export function threadHash(slug: string, focus: number | null = null): string {
  return `#/thread/${encodeURIComponent(slug)}${focus ? '/' + focus : ''}`
}

/* serialize the talk side of the current state. The inverse of
   parseTalkHash for every state the app actually produces (slug-less thread
   states exist only transiently — the branch mirrors the old template). */
export function talkHash(s: TalkUrlState): string {
  if (s.media) return `#/media/${encodeURIComponent(s.media.slug ?? '')}/${s.media.id}`
  if (s.view === 'home') return `#/talk/${encodeURIComponent(s.site)}`
  if (s.view === 'gallery')
    return `#/gallery${s.slug ? '/' + encodeURIComponent(s.slug) : ''}`
  return s.slug ? threadHash(s.slug, s.focus) : `#/thread${s.focus ? '/' + s.focus : ''}`
}
