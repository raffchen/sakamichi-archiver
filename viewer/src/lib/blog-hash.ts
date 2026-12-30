import { BLOG_SORT_IDS, type BlogPostFrom, type BlogSort, type MemberSort } from './store.svelte'
import { normalizeMonthKey, parseKindQuery, parseMonthQuery, serializeKindParam } from './notable-params'

/* Blog tab URL forms — hash query params (docs/blog-feed-navigation.md §2).
   Every route names its site (step 5 of docs/site-url-standardization.md):
     directory + cross-member feed:  #/blog/<site>?sort=<id>&hide=<gens>&hide_m=<keys>&p=<n>
     member post list:               #/blog/<site>/<key>?sort=<id>&p=<n>
     post detail:                    #/blog/<site>/<key>?…listing params…&post=<id>&from=<route>
   The parser is purely structural — site is the second segment, member the
   third — so it carries no archive knowledge (no isSite callback). App
   validates the site against archive.sites, resolves the member key against
   archive.blogs.members, and adopts the member's site when the URL disagrees
   (the member wins). A site-less #/blog (or #/blog/<key> in the retired
   member form) is therefore not a member route: #/blog parses as a directory
   with site: null (App adopts its current site and rewrites), while a single
   segment after #/blog parses as a site name and fails App's validation.
   Bare = defaults: the directory's gen-asc, the member list's latest, page 1,
   every generation and graduated member shown — a param is in the URL only
   when it isn't the default, so params compose instead of multiplying route
   shapes. The filters are content state wherever the feed context rides:
   one hide=<gens> comma list (a hidden generation per value; 'other' = the
   gen-less section) and one hide_m=<keys> comma list for individually
   hidden members (each key percent-encoded — they are directory names),
   scoped to the site the URL names (directly, for the directory; via the
   post's member, for feed posts). The filter sheet's "Hide graduated members" /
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
   The filter params carry a distinction the parser has to keep apart: a route that
   NAMES them (#/blog/<site>?hide=3&hide_m=x) vs one that says NOTHING
   (#/blog/<site>) — see `filtersNamed` below. App.svelte uses it as the
   switch: a route that names filters is the whole truth and is reconciled
   into the store as-is; a route that doesn't is seeded from the user's SAVED
   DEFAULT for that site (lib/blogFiltersPersist.ts), and the hash effect
   rewrites the address in place to carry the seeded params — so a bare URL
   only stays bare when there's nothing to hide. Bare thus means "my
   defaults", not "nothing hidden"; an unfiltered view of a site you filter
   by default comes from the filter sheet's Reset, which clears the default as well.
   Retired path forms (#/blog/<site>/<sort>, /p/<n>,
   #/blog/<key>/<sort>/<post>): a leftover segment beyond the current grammar
   is not interpreted — the URL parses as the nearest screen with legacy: true
   and App's hash effect rewrites the stale address in place (replaceState; a
   push would leave the old link in history and Back would bounce off it
   forever). Post ids live only in ?post= now. Note that a retired *directory*
   path form is structurally a member route (#/blog/<site>/<sort>), so it
   lands on a member list whose key doesn't resolve — App's member lookup then
   makes it a dead address (home). */

export type BlogRoute =
  | {
      kind: 'directory'
      site: string | null
      sort: BlogSort
      page: number
      hiddenGens: (number | null)[] // null = the gen-less その他 section
      hiddenMembers: string[] // individually hidden member keys
      /* the URL spelled its filters out (hide=/hide_m= present) —
         as opposed to saying nothing at all, which is the user's saved
         default rather than a statement that nothing is hidden */
      filtersNamed: boolean
      legacy: boolean
    }
  | {
      kind: 'member'
      site: string | null
      member: string
      sort: MemberSort
      page: number
      month?: string // YYYY-MM member-list month filter (absent = all months)
      legacy: boolean
    }
  | {
      kind: 'post'
      site: string | null
      member: string
      post: number
      sort: MemberSort
      page: number // the embedded listing page (the feed's when from=feed)
      month?: string // member-list month context (member-form post URLs)
      from: BlogPostFrom | null // absent = the member's list
      /* from=notable only: the Digest view to return to (also carried on
         the post URL itself so a new tab / reload keeps the filtered view) */
      notableKinds?: string[] | null
      notableMonth?: string | null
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
  blogMonth?: string | null
  blogHiddenGens: string[] // genSettingKey entries: "<site>:<gen>", gen null → "other"
  blogHiddenMembers: string[] // memberSettingKey entries: "<site>:<key>"
  blogPostFrom: BlogPostFrom | null
  /* from=notable post URLs embed the Digest kind/month query — the back
     chevron reconstructs the filtered Digest address from these */
  blogNotableKinds?: string[] | null
  blogNotableMonth?: string | null
}

/* "3" → 3; junk, 0 and negatives → null (absent = default) */
function posPage(v: string | null): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null
}

/* "2026-12" → "2026-12"; anything else → null */
function posMonth(v: string | null): string | null {
  return v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null
}

/* the filter params: hide=<gens> — one comma list, a hidden generation
   per value ('other' = the gen-less section), hide_m=<keys> for individually
   hidden members. Absent = shown; junk values and unknown params are
   ignored, duplicates collapse. Shared by the directory route and the
   feed-context post URL. */
function qGens(qs: URLSearchParams): (number | null)[] {
  const parse = (v: string) => (v === 'other' ? null : /^\d+$/.test(v) ? Number(v) : undefined)
  const raw = (qs.get('hide') ?? '').split(',')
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

/* did this URL name its filters at all? hide=/hide_m= count; sort/p/post/
   from/member and retired params don't — and the member-list route is never a
   filter context, so it carries none. */
function filtersNamed(qs: URLSearchParams): boolean {
  return qs.has('hide') || qs.has('hide_m')
}

/* parse a #/blog hash into its route — structure only, no archive knowledge.
   #/blog/<site> is the directory, #/blog/<site>/<key> the member list, and
   ?post= makes it a post. App validates the site and resolves the key. */
export function parseBlogHash(hash: string): BlogRoute {
  const qi = hash.indexOf('?')
  const parts = (qi >= 0 ? hash.slice(0, qi) : hash).replace(/^#\/?/, '').split('/')
  const qs = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '')
  const site = parts[1] ? decodeURIComponent(parts[1]) : null
  const member = parts[2] ? decodeURIComponent(parts[2]) : null

  /* directory: #/blog/<site>?sort=&p=&hide=&hide_m=. A bare #/blog has no
     site (App adopts its current one and rewrites); a segment beyond the site
     is a retired path form — legacy: true so the effect replaces the address
     in place rather than pushing a second entry for the same screen */
  if (!member) {
    const qSort = (BLOG_SORT_IDS as readonly string[]).includes(qs.get('sort') ?? '')
      ? (qs.get('sort') as BlogSort)
      : null
    const qPage = posPage(qs.get('p'))
    return {
      kind: 'directory',
      site,
      sort: qSort ?? 'gen-asc',
      page: qPage ?? 1,
      hiddenGens: qGens(qs),
      hiddenMembers: qMembers(qs),
      filtersNamed: filtersNamed(qs),
      legacy: parts.length > 2,
    }
  }

  /* member list / post: #/blog/<site>/<key>?sort=&p= (list) or
     #/blog/<site>/<key>?…&post=<id> (detail). A tail after the key is stale
     (a retired /<sort>/<id> form) and is rewritten in place; junk ?post=
     values fall back to the member list — that form never existed to be
     shared. */
  const qSortRaw = qs.get('sort')
  const qSort = qSortRaw === 'oldest' || qSortRaw === 'latest' ? qSortRaw : null
  const sort = qSort ?? 'latest'
  const qPost = qs.get('post')
  const month = posMonth(qs.get('month'))
  if (qPost && /^\d+$/.test(qPost)) {
    const f = qs.get('from')
    const from =
      f === 'feed' || f === 'blog-search' || f === 'blog-member-search' || f === 'notable' ? f : null
    return {
      kind: 'post',
      site,
      member,
      post: Number(qPost),
      sort,
      page: posPage(qs.get('p')) ?? 1,
      /* month only belongs to the member-list context, not feed/search chains */
      ...(month && !from ? { month } : {}),
      from,
      ...(from === 'notable'
        ? {
            notableKinds: parseKindQuery(qs.get('kind')).visibleKinds,
            notableMonth: parseMonthQuery(qs.get('month')).month,
          }
        : {}),
      hiddenGens: qGens(qs),
      hiddenMembers: qMembers(qs),
      filtersNamed: filtersNamed(qs),
      legacy: parts.length > 3,
    }
  }
  return {
    kind: 'member',
    site,
    member,
    sort,
    page: posPage(qs.get('p')) ?? 1,
    ...(month ? { month } : {}),
    legacy: parts.length > 3,
  }
}

/* '?month=<YYYY-MM>&sort=<id>&p=<n>' with the defaults omitted — the
   bare-is-default rule */
function listQuery(sort: string, bare: string, page: number, month?: string | null): string {
  const ps: string[] = []
  if (month) ps.push(`month=${encodeURIComponent(month)}`)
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

/* the filter params for a site (hide=<gens> comma list, then hide_m=<keys>)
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

/* the member list's path — one source for the hand-built <a href>s (directory
   cards, list/post headers) and for blogHash's member forms */
export function memberHash(site: string, key: string): string {
  return `#/blog/${encodeURIComponent(site)}/${encodeURIComponent(key)}`
}

/* serialize the blog tab's screen — the exact inverse of parseBlogHash.
   Omitting the filter params when nothing is hidden is what keeps the bare form,
   and a bare form is read back as this user's saved defaults — which App
   immediately serializes back into the address (replaceState), so the URL
   never lags the screen.
   A post's form comes from blogPostFrom, the origin the URL itself named:
   feed → the directory's sort (ALWAYS explicit — a bare #/blog/<site> parses
   as the gen-asc grid, not the feed), its filters and page; the search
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
  const m = memberHash(s.site, s.blogMember)
  if (s.blogPost != null) {
    if (s.blogPostFrom === 'feed') {
      const ps = [`sort=${encodeURIComponent(s.blogSort)}`, ...filterParams(s)]
      if (s.blogFeedPage > 1) ps.push(`p=${s.blogFeedPage}`)
      ps.push(`post=${s.blogPost}`, 'from=feed')
      return `${m}?${ps.join('&')}`
    }
    if (s.blogPostFrom === 'notable') {
      const ps = [`post=${s.blogPost}`, 'from=notable']
      const kind = serializeKindParam(s.blogNotableKinds ?? null)
      if (kind !== null) ps.push(`kind=${kind}`)
      const notableM = normalizeMonthKey(s.blogNotableMonth)
      if (notableM) ps.push(`month=${notableM}`)
      return `${m}?${ps.join('&')}`
    }
    if (s.blogPostFrom) return `${m}?post=${s.blogPost}&from=${s.blogPostFrom}`
    const q = listQuery(s.blogMemberSort, 'latest', s.blogPage, s.blogMonth)
    return `${m}${q ? q + '&' : '?'}post=${s.blogPost}`
  }
  return `${m}${listQuery(s.blogMemberSort, 'latest', s.blogPage, s.blogMonth)}`
}
