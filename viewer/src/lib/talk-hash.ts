/* Talk tab URL forms — the inverse of blog-hash.ts for the talk side:
     site directory   #/talk/<site>
     thread           #/talk/<site>/<member>            (+ ?msg=<id>)
     gallery          #/talk/<site>/<member>/gallery
     lightbox         #/media/<site>/<member>?msg=<id>  (the message viewer)
   The site is the second segment on every route — the URL is the theme source,
   so a deep link doesn't need the member lookup to know which group it is.
   Here the member segment follows it; App still resolves the member against
   archive.members (a slug only means something in the archive) and corrects a
   disagreeing address in place: the member's site wins.

   The message id is a QUERY param (matching blog-hash's ?post=): path names the
   screen, query names the item in it. That removes the old numeric-tail
   heuristic — no route ends in a silently-consumed id — and lets the thread's
   one-shot scroll target be stripped after Thread consumes it.

   Retired shapes (#/thread/<slug>, #/gallery/<slug>, #/media/<slug>/<id>,
   #/talk/<member> without a site) don't parse: App treats them as dead
   addresses and replaces them with the canonical home one. */

export type TalkRoute =
  | { kind: 'home'; site: string | null; stale: boolean }
  | {
      kind: 'thread'
      site: string | null
      member: string | null
      focus: number | null
      stale: boolean
    }
  | { kind: 'gallery'; site: string | null; member: string | null; stale: boolean }
  | {
      kind: 'media'
      site: string | null
      member: string | null
      focus: number | null
      stale: boolean
    }

/* "5" → 5; absent, 0, negatives and junk → null (no scroll target) */
function posMsg(v: string | null): number | null {
  if (v == null || !/^\d+$/.test(v)) return null
  const n = Number(v)
  return n >= 1 ? n : null
}

/* parse a talk-side hash. Returns null for a section this module doesn't own
   (blog/search), so App keeps its own dispatchers. `stale` means the address
   has leftovers this grammar doesn't use (a trailing slash, a junk segment, or
   a retired path tail): the route is usable, but App should rewrite the
   address in place rather than push a second entry for the same screen. */
export function parseTalkHash(hash: string): TalkRoute | null {
  const qi = hash.indexOf('?')
  const parts = (qi >= 0 ? hash.slice(0, qi) : hash).replace(/^#\/?/, '').split('/')
  const qs = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '')
  const section = parts[0] || 'talk'
  if (section !== 'talk' && section !== 'media') return null
  const site = parts[1] ? decodeURIComponent(parts[1]) : null
  const member = parts[2] ? decodeURIComponent(parts[2]) : null
  const focus = posMsg(qs.get('msg'))

  if (section === 'media') {
    /* the overlay owns the address while it is up; focus is its item id */
    return { kind: 'media', site, member, focus, stale: parts.length > 3 }
  }
  if (!member) {
    /* #/talk or #/talk/<site>; a stray tail (trailing slash) is stale */
    return { kind: 'home', site, stale: parts.length > 2 }
  }
  if (parts[3] === 'gallery') {
    return { kind: 'gallery', site, member, stale: parts.length > 4 }
  }
  /* #/talk/<site>/<member> with any other 4th segment: keep the thread and
     let App rewrite the tail away */
  return { kind: 'thread', site, member, focus, stale: parts.length > 3 }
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
   hits link to. Focus is truthy-tested: no id, no param. */
export function threadHash(site: string, slug: string, focus: number | null = null): string {
  return `#/talk/${encodeURIComponent(site)}/${encodeURIComponent(slug)}${focus ? `?msg=${focus}` : ''}`
}

/* serialize the talk side of the current state. The inverse of
   parseTalkHash for every state the app produces; a memberless thread/gallery
   state (transient, the app never settles on one) serializes as the site
   directory it is indistinguishable from. The media overlay only takes the
   address when it knows its opener member — otherwise the screen behind it is
   the honest address. */
export function talkHash(s: TalkUrlState): string {
  const site = encodeURIComponent(s.site)
  if (s.media?.slug) return `#/media/${site}/${encodeURIComponent(s.media.slug)}?msg=${s.media.id}`
  if (s.view === 'home' || !s.slug) return `#/talk/${site}`
  if (s.view === 'gallery') return `#/talk/${site}/${encodeURIComponent(s.slug)}/gallery`
  return s.focus
    ? `#/talk/${site}/${encodeURIComponent(s.slug)}?msg=${s.focus}`
    : `#/talk/${site}/${encodeURIComponent(s.slug)}`
}
