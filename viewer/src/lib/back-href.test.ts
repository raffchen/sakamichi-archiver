import { describe, expect, it } from 'vitest'

import {
  blogDirectoryHref,
  galleryHref,
  mediaHref,
  memberListHref,
  memberMessageSearchHref,
  postBackHref,
  searchBackHref,
  talkHomeHref,
  threadHref,
  type BackNavState,
} from './back-href'
import { parseBlogHash, type BlogUrlState } from './blog-hash'
import { parseSearchHash } from './search-hash'
import { parseTalkHash } from './talk-hash'

/* The back/route href helpers must produce addresses the parsers map back to
   the screen the old onclick produced — App's hash effect compares
   location.hash with the state's own URL, so a helper that disagrees with the
   router leaves a duplicate history entry for the same screen. */

const base = (over: Partial<BackNavState> = {}): BackNavState => ({
  site: 'nogizaka46',
  blogMember: null,
  blogPost: null,
  blogSort: 'gen-asc',
  blogFeedPage: 1,
  blogMemberSort: 'latest',
  blogPage: 1,
  blogHiddenGens: [],
  blogHiddenMembers: [],
  blogPostFrom: null,
  slug: null,
  searchScope: 'message',
  ...over,
})

describe('talk-side hrefs', () => {
  it('talkHomeHref is the site directory', () => {
    const h = talkHomeHref({ site: 'hinatazaka46' })
    expect(h).toBe('#/talk/hinatazaka46')
    expect(parseTalkHash(h)).toMatchObject({ kind: 'home', site: 'hinatazaka46' })
  })

  it('threadHref is the member thread, and encodes the slug', () => {
    const h = threadHref({ site: 'sakurazaka46' }, 'a b/c')
    expect(parseTalkHash(h)).toMatchObject({
      kind: 'thread',
      site: 'sakurazaka46',
      member: 'a b/c',
      focus: null,
    })
  })

  it('galleryHref is the nested gallery route', () => {
    const h = galleryHref({ site: 'nogizaka46' }, 'teresa-ikeda')
    expect(parseTalkHash(h)).toMatchObject({
      kind: 'gallery',
      site: 'nogizaka46',
      member: 'teresa-ikeda',
    })
  })

  it('mediaHref is the lightbox route for that one item', () => {
    const h = mediaHref({ site: 'nogizaka46' }, 'teresa-ikeda', 42)
    expect(parseTalkHash(h)).toMatchObject({
      kind: 'media',
      site: 'nogizaka46',
      member: 'teresa-ikeda',
      focus: 42,
    })
  })

  it('memberMessageSearchHref scopes the search to the member', () => {
    const h = memberMessageSearchHref({ site: 'nogizaka46' }, 'teresa-ikeda')
    expect(parseSearchHash(h)).toMatchObject({
      kind: 'message-member',
      site: 'nogizaka46',
      member: 'teresa-ikeda',
    })
  })
})

describe('blog hrefs', () => {
  const filtered = (over: Partial<BlogUrlState> = {}) =>
    base({
      blogSort: 'latest',
      blogFeedPage: 3,
      blogHiddenGens: ['nogizaka46:3', 'nogizaka46:other'],
      blogHiddenMembers: ['nogizaka46:some key'],
      ...over,
    })

  it('blogDirectoryHref drops the member and post segments', () => {
    const h = blogDirectoryHref(filtered({ blogMember: 'some-key', blogPost: 12 }))
    expect(parseBlogHash(h)).toMatchObject({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'latest',
      page: 3,
      hiddenGens: [3, null],
      hiddenMembers: ['some key'],
      filtersNamed: true,
    })
  })

  it('memberListHref keeps the member, its sort and its page', () => {
    const h = memberListHref(
      base({ blogMember: 'some-key', blogPost: 12, blogMemberSort: 'oldest', blogPage: 4 }),
    )
    expect(parseBlogHash(h)).toMatchObject({
      kind: 'member',
      site: 'nogizaka46',
      member: 'some-key',
      sort: 'oldest',
      page: 4,
    })
  })

  it('postBackHref returns to the member list when from= is absent', () => {
    const h = postBackHref(
      base({ blogMember: 'some-key', blogPost: 12, blogMemberSort: 'oldest', blogPage: 2 }),
    )
    expect(parseBlogHash(h)).toMatchObject({
      kind: 'member',
      member: 'some-key',
      sort: 'oldest',
      page: 2,
    })
  })

  it('postBackHref returns to the feed with its sort, filters and page', () => {
    const h = postBackHref(
      filtered({
        blogMember: 'some-key',
        blogPost: 12,
        blogPostFrom: 'feed',
      }),
    )
    expect(parseBlogHash(h)).toMatchObject({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'latest',
      page: 3,
      hiddenGens: [3, null],
      hiddenMembers: ['some key'],
      filtersNamed: true,
    })
    expect(h).not.toContain('post=')
  })

  it('postBackHref returns to the search routes that surfaced the post', () => {
    const site = parseSearchHash(postBackHref(base({ blogPostFrom: 'blog-search' })))
    expect(site).toMatchObject({ kind: 'blog', site: 'nogizaka46' })

    const member = parseSearchHash(
      postBackHref(base({ blogMember: 'some-key', blogPostFrom: 'blog-member-search' })),
    )
    expect(member).toMatchObject({ kind: 'blog-member', site: 'nogizaka46', member: 'some-key' })
  })
})

describe('searchBackHref', () => {
  it('mirrors goBack() branch for branch', () => {
    expect(
      parseTalkHash(searchBackHref(base({ searchScope: 'message-member', slug: 'teresa-ikeda' }))),
    ).toMatchObject({ kind: 'thread', site: 'nogizaka46', member: 'teresa-ikeda' })

    expect(
      parseBlogHash(searchBackHref(base({ searchScope: 'blog-member', blogMember: 'some-key' }))),
    ).toMatchObject({ kind: 'member', member: 'some-key' })

    expect(parseBlogHash(searchBackHref(base({ searchScope: 'blog' })))).toMatchObject({
      kind: 'directory',
      site: 'nogizaka46',
    })

    expect(parseTalkHash(searchBackHref(base({ searchScope: 'message' })))).toMatchObject({
      kind: 'home',
      site: 'nogizaka46',
    })
  })

  it('a member scope with no member falls back to the unscoped screens', () => {
    expect(parseTalkHash(searchBackHref(base({ searchScope: 'message-member' })))).toMatchObject({
      kind: 'home',
    })
    expect(parseBlogHash(searchBackHref(base({ searchScope: 'blog-member' })))).toMatchObject({
      kind: 'directory',
    })
  })
})
