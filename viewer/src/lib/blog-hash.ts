import { BLOG_SORT_IDS, type BlogPostFrom, type BlogSort, type MemberSort } from './store.svelte'

/* Blog tab URL forms — hash query params (docs/blog-feed-navigation.md §2):
     directory + cross-member feed:  #/blog/<site>?sort=<id>&hide=<gens>&hide_m=<keys>&p=<n>
     member post list:               #/blog/<key>?sort=<id>&p=<n>
     post detail:                    #/blog/<key>?…listing params…&post=<id>&from=<route>
   Bare = defaults: the directory's gen-asc, the member list's latest, page 1,
   every generation and graduated member shown — a param is in the URL only
   when it isn't the default, so params compose instead of multiplying route
   shapes. The ⚙ filters are content state wherever the feed context rides:
   one hide=<gens> comma list (a hidden generation per value; 'other' = the
   gen-less section) and one hide_m=<keys> comma list for individually
   hidden members (each key percent-encoded — they are directory names),
   scoped to the site the URL names (directly, for the directory; via the
   post's member, for feed posts). The ⚙ sheet's "Hide graduated members" /
   "Hide relay blogs" buttons have no params of their own — they bulk-write
   hide_m keys (an old build's grad=/relay= params just parse as junk).
   A post URL embeds the listing it was opened FROM, so prev/next and the
   back target derive from the address alone:
     member list → ?sort=&p=&post=<id>          (the list's sort and page)
     feed        → ?sort=&hide=&hide_m=&p=&post=<id>&from=feed
                                                 (the feed's sort is ALWAYS
                                                 explicit — a bare #/blog/<site>
                                                 parses as the gen-asc grid)
     search      → ?post=<id>&from=blog-search|blog-member-search
                                                 (the search screens' route hashes
                                                 are addressable; only the query isn't)
   The ⚙ params carry a distinction the parser has to keep apart: a route that
   NAMES them (#/blog/<site>?hide=3&hide_m=x) vs one that says NOTHING
   (#/blog/<site>) — see `filtersNamed` below. App.svelte uses it as the
   switch: a route that names filters is the whole truth and is reconciled
   into the store as-is; a route that doesn't is seeded from the user's SAVED
   DEFAULT for that site (lib/blogFiltersPersist.ts), and the hash effect
   rewrites the address in place to carry the seeded params — so a bare URL
   only stays bare when there's nothing to hide. Bare thus means "my
   defaults", not "nothing hidden"; an unfiltered view of a site you filter
   by default comes from the ⚙ menu's Reset, which clears the default as well.
   The directory's retired path forms (#/blog/<site>/<sort>, /p/<n>) are no
   longer interpreted: a leftover path segment parses as the BARE directory
   with legacy: true, and App's hash effect rewrites that stale address to the
   query form with replaceState — a redirect, not a push, because a push would
   leave the old link in history and Back would bounce off it forever. An old
   directory link thus loses its sort/page but lands on the right screen.
   Member/post path forms (#/blog/<key>/<sort>/<post>) still parse: those are
   POST permalinks, where a stale link losing the post would be real content
   loss rather than a lost sort/page. */

export type BlogRoute =
  | {
      kind: 'directory'
      site: string
      sort: BlogSort
      page: number
      hiddenGens: (number | null)[] // null = the gen-less その他 section
      hiddenMembers: string[] // individually hidden member keys
      /* the URL spelled its filters out (hide=/hide_m=/legacy gen= present) —
         as opposed to saying nothing at all, which is the user's saved
         default rather than a statement that nothing is hidden */
      filtersNamed: boolean
      legacy: boolean
    }
  | { kind: 'member'; member: string | null; sort: MemberSort; page: number; legacy: boolean }
  | {
      kind: 'post'
      member: string | null
      post: number
      sort: MemberSort
      page: number // the embedded listing page (the feed's when from=feed)
      from: BlogPostFrom | null // absent = the member's list
      hiddenGens: (number | null)[]
      hiddenMembers: string[]
      filtersNamed: boolean
      legacy: boolean
    }

/* the fields of ui that name the blog tab's screen — blogHash(ui) serializes
   them, parseBlogHash produces them back. blogPostFrom is the URL's from=
   value mirrored by parseHash; it decides a post URL's form (the origin
   the address itself names). store.svelte.ts owns the type. */
export type BlogUrlState = {
  site: string
  blogMember: string | null
  blogPost: number | null
  blogSort: BlogSort
  blogFeedPage: number
  blogMemberSort: MemberSort
  blogPage: number
  blogHiddenGens: string[] // genSettingKey entries: "<site>:<gen>", gen null → "other"
  blogHiddenMembers: string[] // memberSettingKey entries: "<site>:<key>"
  blogPostFrom: BlogPostFrom | null
}

/* "3" → 3; junk, 0 and negatives → null (absent = default) */
function posPage(v: string | null): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null
}

/* the ⚙ filter params: hide=<gens> — one comma list, a hidden generation
   per value ('other' = the gen-less section), hide_m=<keys> for individually
   hidden members. Absent = shown; junk values are ignored, duplicates
   collapse. The old one-param-per-gen gen=<n> form still PARSES (links
   shared before the rename) but is never emitted. Shared by the directory
   route and the feed-context post URL. */
function qGens(qs: URLSearchParams): (number | null)[] {
  const parse = (v: string) => (v === 'other' ? null : /^\d+$/.test(v) ? Number(v) : undefined)
  const raw = qs.has('hide') ? (qs.get('hide') ?? '').split(',') : qs.getAll('gen')
  return [...new Set(raw.map(parse).filter((g): g is number | null => g !== undefined))]
}

/* hide_m=<keys>: one comma list of individually hidden directory keys —
   BARE keys (site implied; the serializer strips the "<site>:" prefix it
   stores internally before emitting). URLSearchParams decodes the whole
   value, so entries come back plain; the serializer percent-encodes each
   key individually (they carry spaces and kanji), which is why a comma can
   never appear inside one (the syncer's directory keys are file-safe names
   — no commas, no %, no colons). Entries that still carry a colon are
   junk (someone pasted the state form): dropped, or reconcileFilters
   would double-prefix them and the filters would silently stop matching. */
function qMembers(qs: URLSearchParams): string[] {
  return [...new Set((qs.get('hide_m') ?? '').split(',').filter((k) => k && !k.includes(':')))]
}

/* did this URL name its ⚙ filters at all? hide=/hide_m= (or the pre-rename
   gen= form) count; sort/p/post/from/member params don't — and the
   member-list route is never a filter context, so it carries none. */
function filtersNamed(qs: URLSearchParams): boolean {
  return qs.has('hide') || qs.has('hide_m') || qs.has('gen')
}

/* parse a #/blog hash into its route. isSite says whether a slug names a
   site directory (archive knowledge — member keys are 日本語, site keys are
   ASCII, so they can't collide). */
export function parseBlogHash(hash: string, isSite: (key: string) => boolean): BlogRoute {
  const qi = hash.indexOf('?')
  const parts = (qi >= 0 ? hash.slice(0, qi) : hash).replace(/^#\/?/, '').split('/')
  const qs = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '')
  const slug = parts[1] ? decodeURIComponent(parts[1]) : null
  const segs = parts.slice(2)

  /* directory: #/blog/<site>?sort=&p= — the only forms. Any leftover path
     segment is from the retired #/blog/<site>/<sort> and /p/<n> forms: the
     screen is the bare directory, and legacy: true gets the hash effect to
     replace the stale address in place instead of pushing a second entry for
     the same screen */
  if (slug && isSite(slug)) {
    const qSort = (BLOG_SORT_IDS as readonly string[]).includes(qs.get('sort') ?? '')
      ? (qs.get('sort') as BlogSort)
      : null
    const qPage = posPage(qs.get('p'))
    return {
      kind: 'directory',
      site: slug,
      sort: qSort ?? 'gen-asc',
      page: qPage ?? 1,
      hiddenGens: qGens(qs),
      hiddenMembers: qMembers(qs),
      filtersNamed: filtersNamed(qs),
      legacy: segs.length > 0,
    }
  }

  /* member list / post: #/blog/<key>?sort=&p= (list) or
     #/blog/<key>?…&post=<id> (detail). An unrecognized leading segment is
     legacy junk: today's behavior (NaN post → failed fetch note) is
     preserved for old path-form links; junk ?post= values simply fall back
     to the member list — that form never existed to be shared. */
  const legacySort = segs[0] === 'oldest' || segs[0] === 'latest' ? (segs[0] as MemberSort) : null
  const rest = legacySort ? segs.slice(1) : segs
  const qSortRaw = qs.get('sort')
  const qSort = qSortRaw === 'oldest' || qSortRaw === 'latest' ? qSortRaw : null
  const sort = qSort ?? legacySort ?? 'latest'
  if (rest[0] && rest[0] !== 'p')
    /* legacy path-form post (#/blog/<key>[/<sort>]/<id>) — still parsed, but
       flagged: the hash effect rewrites it to the query form in place */
    return {
      kind: 'post',
      member: slug,
      post: Number(rest[0]),
      sort,
      page: 1,
      from: null,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: filtersNamed(qs),
      legacy: true,
    }
  const qPost = qs.get('post')
  if (qPost && /^\d+$/.test(qPost)) {
    const f = qs.get('from')
    return {
      kind: 'post',
      member: slug,
      post: Number(qPost),
      sort,
      page: posPage(qs.get('p')) ?? 1,
      from: f === 'feed' || f === 'blog-search' || f === 'blog-member-search' ? f : null,
      hiddenGens: qGens(qs),
      hiddenMembers: qMembers(qs),
      filtersNamed: filtersNamed(qs),
      legacy: legacySort != null,
    }
  }
  return {
    kind: 'member',
    member: slug,
    sort,
    page: posPage(qs.get('p')) ?? posPage(rest[1]) ?? 1,
    legacy: legacySort != null || rest[0] === 'p',
  }
}

/* '?sort=<id>&p=<n>' with the defaults omitted — the bare-is-default rule */
function listQuery(sort: string, bare: string, page: number): string {
  const ps: string[] = []
  if (sort !== bare) ps.push(`sort=${encodeURIComponent(sort)}`)
  if (page > 1) ps.push(`p=${page}`)
  return ps.length ? `?${ps.join('&')}` : ''
}

/* the gen part of a genSettingKey entry for this site: 4 → 4, 'other' →
   null (the gen-less section), another site's key or junk → undefined
   (not this site's — skip). Mirrors store.svelte.ts's genSettingKey. */
function genOfKey(site: string, key: string): number | null | undefined {
  if (!key.startsWith(site + ':')) return undefined
  const v = key.slice(site.length + 1)
  if (v === 'other') return null
  return /^\d+$/.test(v) ? Number(v) : undefined
}

/* the ⚙ filter params for a site (hide=<gens> comma list, then hide_m=<keys>)
   — shared by the directory URL and the feed-context post URL. Hidden gens
   emit in a canonical order (numeric ascending, その他 last, deduped) and
   hidden members sorted, so a shared URL doesn't depend on toggle order. */
function filterParams(s: BlogUrlState): string[] {
  const vals: string[] = []
  const seen = new Set<string>()
  for (const g of s.blogHiddenGens
    .map((k) => genOfKey(s.site, k))
    .filter((g): g is number | null => g !== undefined)
    .sort((a, b) => (a === null ? 1 : b === null ? -1 : a - b))) {
    const v = g === null ? 'other' : String(g)
    if (!seen.has(v)) {
      seen.add(v)
      vals.push(v)
    }
  }
  /* only THIS site's member keys, deduped + sorted (byte order is fine —
     the exact order just needs to be stable) */
  const mem = [
    ...new Set(
      s.blogHiddenMembers
        .map((k) => (k.startsWith(s.site + ':') ? k.slice(s.site.length + 1) : null))
        .filter((k): k is string => k !== null),
    ),
  ].sort()
  const ps: string[] = []
  if (vals.length) ps.push(`hide=${vals.join(',')}`)
  if (mem.length) ps.push(`hide_m=${mem.map(encodeURIComponent).join(',')}`)
  return ps
}

/* serialize the blog tab's screen — the exact inverse of parseBlogHash.
   Omitting the ⚙ params when nothing is hidden is what keeps the bare form,
   and a bare form is read back as this user's saved defaults — which App
   immediately serializes back into the address (replaceState), so the URL
   never lags the screen.
   A post's form comes from blogPostFrom, the origin the URL itself named:
   feed → the directory's sort (ALWAYS explicit — a bare #/blog/<site> parses
   as the gen-asc grid, not the feed), its ⚙ filters and page; the search
   routes → just post=<id> + from=<route> (search state isn't addressable —
   only its route hash is); member (default, including unknown origin) →
   the member list's sort and page, defaults omitted. */
export function blogHash(s: BlogUrlState): string {
  if (!s.blogMember) {
    /* param order matches the design doc's example: sort, gens, members, p */
    const ps: string[] = []
    if (s.blogSort !== 'gen-asc') ps.push(`sort=${encodeURIComponent(s.blogSort)}`)
    ps.push(...filterParams(s))
    if (s.blogFeedPage > 1) ps.push(`p=${s.blogFeedPage}`)
    return `#/blog/${encodeURIComponent(s.site)}${ps.length ? '?' + ps.join('&') : ''}`
  }
  const m = encodeURIComponent(s.blogMember)
  if (s.blogPost != null) {
    if (s.blogPostFrom === 'feed') {
      const ps = [`sort=${encodeURIComponent(s.blogSort)}`, ...filterParams(s)]
      if (s.blogFeedPage > 1) ps.push(`p=${s.blogFeedPage}`)
      ps.push(`post=${s.blogPost}`, 'from=feed')
      return `#/blog/${m}?${ps.join('&')}`
    }
    if (s.blogPostFrom) return `#/blog/${m}?post=${s.blogPost}&from=${s.blogPostFrom}`
    const q = listQuery(s.blogMemberSort, 'latest', s.blogPage)
    return `#/blog/${m}${q ? q + '&' : '?'}post=${s.blogPost}`
  }
  return `#/blog/${m}${listQuery(s.blogMemberSort, 'latest', s.blogPage)}`
}
