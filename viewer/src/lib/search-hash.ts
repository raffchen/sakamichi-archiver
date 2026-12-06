/* Search screens' URL forms — every route names the site it searches:
     message search      #/search/<site>
     one member's        #/member-search/<site>/<slug>
     blog search         #/blog-search/<site>
     one member's posts  #/blog-member-search/<site>/<key>
   Second segment = site, third = the member slug / blog directory key
   (percent-encoded Japanese). The site comes from the address, so a deep link
   themes correctly without the member lookup App used to need — and the API
   request can carry the same site (?site=, schema v10).

   Archive knowledge stays OUT of here: App validates the site against
   archive.sites and resolves the member against the index. Site-less shapes
   (#/search, #/member-search/<slug>) are retired — an address that names no
   site is not a route, and App's fallback rewrites it to the canonical home
   address in place. */

export type SearchScope = 'message' | 'message-member' | 'blog' | 'blog-member'

export type SearchRoute =
  | { kind: 'message'; site: string | null }
  | { kind: 'message-member'; site: string | null; member: string | null }
  | { kind: 'blog'; site: string | null }
  | { kind: 'blog-member'; site: string | null; member: string | null }

/* section name → scope. A lookup, not a switch, so a section this module
   doesn't own (talk/thread/gallery/media/blog) returns null and App keeps its
   own dispatchers. */
const SECTIONS: Record<string, SearchScope> = {
  search: 'message',
  'member-search': 'message-member',
  'blog-search': 'blog',
  'blog-member-search': 'blog-member',
}

export function parseSearchHash(hash: string): SearchRoute | null {
  const parts = hash.replace(/^#\/?/, '').split('/')
  const kind = SECTIONS[parts[0] ?? '']
  if (!kind) return null
  const site = parts[1] ? decodeURIComponent(parts[1]) : null
  const member = parts[2] ? decodeURIComponent(parts[2]) : null
  return kind === 'message-member' || kind === 'blog-member'
    ? { kind, site, member }
    : { kind, site }
}

/* the fields of ui that name a search screen — searchHash(ui) serializes them,
   parseSearchHash produces them back */
export type SearchUrlState = {
  site: string
  scope: SearchScope
  slug: string | null // message-member: the member slug
  blogMember: string | null // blog-member: the directory key
}

/* A member scope with no member is just the unscoped screen: emit the
   canonical route for what will actually be searched rather than a dangling
   `#/member-search/<site>/`. */
export function searchHash(s: SearchUrlState): string {
  const site = encodeURIComponent(s.site)
  if (s.scope === 'message-member' && s.slug)
    return `#/member-search/${site}/${encodeURIComponent(s.slug)}`
  if (s.scope === 'blog-member' && s.blogMember)
    return `#/blog-member-search/${site}/${encodeURIComponent(s.blogMember)}`
  if (s.scope === 'blog' || s.scope === 'blog-member') return `#/blog-search/${site}`
  return `#/search/${site}`
}
