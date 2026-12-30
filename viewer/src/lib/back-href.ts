/* Back/up targets as hrefs — the <a> twin of store.svelte.ts's back() and
   SearchScreen's goBack(). The screens' chevrons are real <a href> anchors so
   middle-/ctrl-click and the context menu's open-in-new-tab work natively; a
   plain click lets the hash router land exactly the state the old onclick set
   by hand (no preventDefault, no second state write).

   Every helper must serialize EXACTLY the address parseHash maps back to that
   state. App's hash effect compares location.hash with the state's own URL
   and pushes when they differ, so a helper that disagrees with the router
   still works — it just leaves a duplicate history entry for the same screen.
   back-href.test.ts pins each one against its parser. */

import { blogHash, type BlogUrlState } from './blog-hash'
import { notableHash } from './notables'
import { searchHash, type SearchScope } from './search-hash'
import { talkHash, threadHash } from './talk-hash'

/* the store slice these helpers read: the blog URL state plus the two fields
   that name a talk/search screen */
export type BackNavState = BlogUrlState & {
  slug: string | null
  searchScope: SearchScope
}

/* the talk directory — the thread's back chevron */
export const talkHomeHref = (s: { site: string }) =>
  talkHash({ site: s.site, view: 'home', slug: null, focus: null, media: null })

/* a member's thread — the gallery's back chevron and its "open thread" icon */
export const threadHref = (s: { site: string }, slug: string) => threadHash(s.site, slug)

/* one site's talk directory — the site pills. The site is part of every route
   here, so switching group is navigation, not a scope toggle */
export const siteDirectoryHref = (site: string) => talkHomeHref({ site })

/* a member's media gallery — the thread header's images button */
export const galleryHref = (s: { site: string }, slug: string) =>
  talkHash({ site: s.site, view: 'gallery', slug, focus: null, media: null })

/* one media item's own address: the lightbox route a gallery tile opens */
export const mediaHref = (s: { site: string }, slug: string, id: number) =>
  talkHash({ site: s.site, view: 'gallery', slug, focus: null, media: { slug, id } })

/* one member's message search — the thread header's magnifier */
export const memberMessageSearchHref = (s: { site: string }, slug: string) =>
  searchHash({ site: s.site, scope: 'message-member', slug, blogMember: null })

/* the blog directory — the member list's back chevron, and the login gate's
   way out to the public tab. Drops the member/post segments; the directory's
   own sort/filter/page state rides along (back() keeps it too). */
export const blogDirectoryHref = (s: BlogUrlState) =>
  blogHash({ ...s, blogMember: null, blogPost: null })

/* one site's blog directory — the site pills: the sort and the TARGET site's
   filters ride along (blogHash resolves both from state, whose filter keys
   are per site), the feed page resets, and the member/post segments drop. */
export const blogSiteHref = (s: BlogUrlState, site: string) =>
  blogHash({ ...s, site, blogMember: null, blogPost: null, blogFeedPage: 1 })

/* the Blog tab's home: the current site's directory at the default sort and
   feed page 1 — re-entering the tab starts fresh, as the Talk tab's does.
   Content state (the filters) stays, like every other directory address. */
export const blogTabHref = (s: BlogUrlState) =>
  blogSiteHref({ ...s, blogSort: 'gen-asc' }, s.site)

/* a member's post list, dropped back to the list's own address — the
   blog-member search screen's back chevron */
export const memberListHref = (s: BlogUrlState & { blogMember: string | null }) =>
  blogHash({ ...s, blogPost: null })

/* a post's back chevron: mirrors back()'s post branch, which derives the
   return screen from the address's own from= (the listing context the post
   URL embeds) — feed → the site's feed, the search routes → the search that
   surfaced the post, absent → the member's list. */
export function postBackHref(s: BlogUrlState): string {
  if (s.blogPostFrom === 'feed') return blogHash({ ...s, blogPost: null, blogMember: null })
  if (s.blogPostFrom === 'blog-search')
    return searchHash({ site: s.site, scope: 'blog', slug: null, blogMember: null })
  if (s.blogPostFrom === 'blog-member-search')
    return searchHash({
      site: s.site,
      scope: 'blog-member',
      slug: null,
      blogMember: s.blogMember,
    })
  if (s.blogPostFrom === 'notable')
    return notableHash(s.site, {
      visibleKinds: s.blogNotableKinds ?? null,
      month: s.blogNotableMonth ?? null,
    })
  return memberListHref(s)
}

/* the search screen's back chevron: mirrors goBack() — the member's thread,
   the member's post list, the blog directory (or the talk directory when the
   search wasn't a blog one). */
export function searchBackHref(s: BackNavState): string {
  if (s.searchScope === 'message-member' && s.slug) return threadHash(s.site, s.slug)
  if (s.searchScope === 'blog-member') return memberListHref(s)
  if (s.searchScope === 'blog') return blogDirectoryHref(s)
  return talkHomeHref(s)
}
