import { BLOG_SORT_IDS, type BlogSort, type MemberSort } from './store.svelte'

/* Blog tab URL forms — hash query params (docs/blog-feed-navigation.md §2):
     directory + cross-member feed:  #/blog/<site>?sort=<id>&p=<n>
     member post list:               #/blog/<key>?sort=<id>&p=<n>
     post detail (still path-form):  #/blog/<key>[/<sort>]/<post>
   Bare = defaults: the directory's gen-asc, the member list's latest, page 1
   — a sort or page is in the URL only when it isn't the default, so params
   compose instead of multiplying route shapes. Legacy path forms
   (#/blog/<site>/<sort>/p/<n>, #/blog/<key>/p/<n>, …) parse to the same
   state with legacy: true; App's hash effect then rewrites them to the query
   form with replaceState, so an old shared link resolves without leaving a
   redirect entry in history. Post URLs keep their path sort segment (the
   detail route gains full query context in a later commit). */

export type BlogRoute =
  | { kind: 'directory'; site: string; sort: BlogSort; page: number; legacy: boolean }
  | { kind: 'member'; member: string | null; sort: MemberSort; page: number; legacy: boolean }
  | { kind: 'post'; member: string | null; post: number; sort: MemberSort }

/* the fields of ui that name the blog tab's screen — blogHash(ui) serializes
   them, parseBlogHash produces them back */
export type BlogUrlState = {
  site: string
  blogMember: string | null
  blogPost: number | null
  blogSort: BlogSort
  blogFeedPage: number
  blogMemberSort: MemberSort
  blogPage: number
}

/* "3" → 3; junk, 0 and negatives → null (absent = default) */
function posPage(v: string | null): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null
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

  /* directory: #/blog/<site>?sort=&p= — legacy path forms carried the sort
     as a segment (/oldest) and the page as /p/<n>, position depending on
     whether the sort segment is present */
  if (slug && isSite(slug)) {
    const legacySort = (BLOG_SORT_IDS as readonly string[]).includes(segs[0])
      ? (segs[0] as BlogSort)
      : null
    const pi = segs[0] === 'p' ? 0 : segs[1] === 'p' ? 1 : -1
    const legacyPage = pi >= 0 ? posPage(segs[pi + 1]) : null
    const qSort = (BLOG_SORT_IDS as readonly string[]).includes(qs.get('sort') ?? '')
      ? (qs.get('sort') as BlogSort)
      : null
    const qPage = posPage(qs.get('p'))
    return {
      kind: 'directory',
      site: slug,
      sort: qSort ?? legacySort ?? 'gen-asc',
      page: qPage ?? legacyPage ?? 1,
      legacy: legacySort != null || pi >= 0,
    }
  }

  /* member list / post: #/blog/<key>?sort=&p= (list) or
     #/blog/<key>[/<sort>]/<post> (detail — sort still a path segment).
     An unrecognized leading segment is a post id or legacy junk: today's
     behavior (NaN post → failed fetch note) is preserved. */
  const legacySort = segs[0] === 'oldest' || segs[0] === 'latest' ? (segs[0] as MemberSort) : null
  const rest = legacySort ? segs.slice(1) : segs
  const qSortRaw = qs.get('sort')
  const qSort = qSortRaw === 'oldest' || qSortRaw === 'latest' ? qSortRaw : null
  const sort = qSort ?? legacySort ?? 'latest'
  if (rest[0] && rest[0] !== 'p')
    return { kind: 'post', member: slug, post: Number(rest[0]), sort }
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

/* serialize the blog tab's screen — the exact inverse of parseBlogHash
   (post URLs excepted: they carry no page, and their sort is path-form
   until the feed-context commit moves them into the query too) */
export function blogHash(s: BlogUrlState): string {
  if (!s.blogMember)
    return `#/blog/${encodeURIComponent(s.site)}${listQuery(s.blogSort, 'gen-asc', s.blogFeedPage)}`
  const m = encodeURIComponent(s.blogMember)
  if (s.blogPost != null)
    return `#/blog/${m}${s.blogMemberSort === 'oldest' ? '/oldest' : ''}/${s.blogPost}`
  return `#/blog/${m}${listQuery(s.blogMemberSort, 'latest', s.blogPage)}`
}
