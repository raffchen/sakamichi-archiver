import { describe, expect, it } from 'vitest'

import { blogHash, parseBlogHash, type BlogUrlState } from './blog-hash'

/* parseBlogHash + blogHash: the blog tab's URL contract. Query-param routes
   (#/blog/<site>?sort=&p=) round-trip; legacy path forms (#/blog/<site>/oldest/p/2,
   #/blog/<key>/p/<n>) parse to the same state and flag themselves for the
   hash effect's replaceState redirect. */

const isSite = (k: string) => ['nogizaka46', 'sakurazaka46', 'hinatazaka46'].includes(k)

const base: BlogUrlState = {
  site: 'nogizaka46',
  blogMember: null,
  blogPost: null,
  blogSort: 'gen-asc',
  blogFeedPage: 1,
  blogMemberSort: 'latest',
  blogPage: 1,
}

describe('parseBlogHash — directory', () => {
  it('bare site = defaults', () => {
    expect(parseBlogHash('#/blog/nogizaka46', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      legacy: false,
    })
  })

  it('reads ?sort= and ?p=', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=oldest&p=2', isSite)).toMatchObject({
      kind: 'directory',
      sort: 'oldest',
      page: 2,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/nogizaka46?sort=name-desc', isSite)).toMatchObject({
      sort: 'name-desc',
      page: 1,
    })
    expect(parseBlogHash('#/blog/nogizaka46?p=3', isSite)).toMatchObject({
      sort: 'gen-asc',
      page: 3,
    })
  })

  it('junk params fall back to the defaults', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=junk&p=abc', isSite)).toMatchObject({
      sort: 'gen-asc',
      page: 1,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/nogizaka46?p=0', isSite)).toMatchObject({ page: 1 })
  })

  it('legacy path forms parse with legacy: true', () => {
    expect(parseBlogHash('#/blog/nogizaka46/oldest/p/2', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'oldest',
      page: 2,
      legacy: true,
    })
    expect(parseBlogHash('#/blog/nogizaka46/p/2', isSite)).toMatchObject({
      sort: 'gen-asc',
      page: 2,
      legacy: true,
    })
    expect(parseBlogHash('#/blog/nogizaka46/latest', isSite)).toMatchObject({
      sort: 'latest',
      page: 1,
      legacy: true,
    })
    /* junk segments land on the defaults without a redirect (as before) */
    expect(parseBlogHash('#/blog/nogizaka46/junk', isSite)).toMatchObject({
      sort: 'gen-asc',
      page: 1,
      legacy: false,
    })
  })
})

describe('parseBlogHash — member list and post', () => {
  it('bare key = latest, page 1', () => {
    expect(parseBlogHash('#/blog/煤_藤原_42', isSite)).toEqual({
      kind: 'member',
      member: '煤_藤原_42',
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })

  it('reads ?sort= and ?p=', () => {
    expect(parseBlogHash('#/blog/煤_藤原_42?sort=oldest&p=3', isSite)).toEqual({
      kind: 'member',
      member: '煤_藤原_42',
      sort: 'oldest',
      page: 3,
      legacy: false,
    })
  })

  it('legacy path forms parse with legacy: true', () => {
    expect(parseBlogHash('#/blog/煤_藤原_42/oldest/p/2', isSite)).toEqual({
      kind: 'member',
      member: '煤_藤原_42',
      sort: 'oldest',
      page: 2,
      legacy: true,
    })
    expect(parseBlogHash('#/blog/煤_藤原_42/p/2', isSite)).toMatchObject({
      sort: 'latest',
      page: 2,
      legacy: true,
    })
    expect(parseBlogHash('#/blog/煤_藤原_42/oldest', isSite)).toMatchObject({
      sort: 'oldest',
      page: 1,
      legacy: true,
    })
  })

  it('post ids stay path-form (until the feed-context commit)', () => {
    expect(parseBlogHash('#/blog/煤_藤原_42/123', isSite)).toEqual({
      kind: 'post',
      member: '煤_藤原_42',
      post: 123,
      sort: 'latest',
    })
    expect(parseBlogHash('#/blog/煤_藤原_42/oldest/123', isSite)).toEqual({
      kind: 'post',
      member: '煤_藤原_42',
      post: 123,
      sort: 'oldest',
    })
  })

  it('bare #/blog falls back to the member-null route (current site)', () => {
    expect(parseBlogHash('#/blog', isSite)).toEqual({
      kind: 'member',
      member: null,
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })
})

describe('blogHash — serialization', () => {
  it('omits defaults (bare = default)', () => {
    expect(blogHash(base)).toBe('#/blog/nogizaka46')
    expect(blogHash({ ...base, blogMember: 'm1' })).toBe('#/blog/m1')
  })

  it('emits ?sort= and ?p= only when non-default', () => {
    expect(blogHash({ ...base, blogSort: 'oldest', blogFeedPage: 2 })).toBe(
      '#/blog/nogizaka46?sort=oldest&p=2',
    )
    expect(blogHash({ ...base, blogSort: 'oldest' })).toBe('#/blog/nogizaka46?sort=oldest')
    expect(blogHash({ ...base, blogFeedPage: 4 })).toBe('#/blog/nogizaka46?p=4')
    expect(blogHash({ ...base, blogMember: 'm1', blogMemberSort: 'oldest', blogPage: 2 })).toBe(
      '#/blog/m1?sort=oldest&p=2',
    )
  })

  it('post URLs keep the path sort segment', () => {
    expect(blogHash({ ...base, blogMember: 'm1', blogPost: 123 })).toBe('#/blog/m1/123')
    expect(blogHash({ ...base, blogMember: 'm1', blogPost: 123, blogMemberSort: 'oldest' })).toBe(
      '#/blog/m1/oldest/123',
    )
  })
})

describe('round-trips', () => {
  const states: BlogUrlState[] = [
    base,
    { ...base, blogSort: 'latest', blogFeedPage: 1 },
    { ...base, blogSort: 'oldest', blogFeedPage: 7 },
    { ...base, blogSort: 'name-desc', blogFeedPage: 2 },
    { ...base, blogMember: '煤_藤原_42' },
    { ...base, blogMember: '煤_藤原_42', blogMemberSort: 'oldest', blogPage: 3 },
    { ...base, blogMember: 'm1', blogPost: 42, blogMemberSort: 'oldest' },
  ]

  for (const s of states) {
    it(`parses back to the state it serializes: ${blogHash(s)}`, () => {
      const r = parseBlogHash(blogHash(s), isSite)
      if (!s.blogMember) {
        /* a null-member state serializes as the CURRENT SITE's directory —
           the member-null fallback only arises from a literally bare #/blog */
        expect(r).toEqual({
          kind: 'directory',
          site: s.site,
          sort: s.blogSort,
          page: s.blogFeedPage,
          legacy: false,
        })
      } else if (s.blogPost != null) {
        expect(r).toEqual({ kind: 'post', member: s.blogMember, post: s.blogPost, sort: s.blogMemberSort })
      } else {
        expect(r).toEqual({
          kind: 'member',
          member: s.blogMember,
          sort: s.blogMemberSort,
          page: s.blogPage,
          legacy: false,
        })
      }
    })
  }

  it('feed (directory) states round-trip too', () => {
    for (const s of [base, { ...base, blogSort: 'oldest' as const, blogFeedPage: 5 }]) {
      expect(parseBlogHash(blogHash(s), isSite)).toEqual({
        kind: 'directory',
        site: s.site,
        sort: s.blogSort,
        page: s.blogFeedPage,
        legacy: false,
      })
    }
  })
})
