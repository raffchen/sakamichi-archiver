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
  blogGradHiddenSites: [],
  blogHiddenGens: [],
}

describe('parseBlogHash — directory', () => {
  it('bare site = defaults', () => {
    expect(parseBlogHash('#/blog/nogizaka46', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      gradHidden: false,
      hiddenGens: [],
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
      gradHidden: false,
      hiddenGens: [],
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

describe('parseBlogHash — ⚙ filter params (directory only)', () => {
  it('reads one gen=<n> per hidden generation and grad=hidden', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=oldest&gen=4&gen=5&grad=hidden&p=2', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'oldest',
      page: 2,
      gradHidden: true,
      hiddenGens: [4, 5],
      legacy: false,
    })
  })

  it('gen=other maps to the gen-less section (null)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?gen=other', isSite)).toMatchObject({
      gradHidden: false,
      hiddenGens: [null],
    })
    expect(parseBlogHash('#/blog/nogizaka46?gen=1&gen=other', isSite)).toMatchObject({
      hiddenGens: [1, null],
    })
  })

  it('junk gen values and non-hidden grad values are ignored', () => {
    expect(parseBlogHash('#/blog/nogizaka46?gen=junk&gen=3&grad=shown', isSite)).toMatchObject({
      gradHidden: false,
      hiddenGens: [3],
    })
  })

  it('duplicate gen params collapse', () => {
    expect(parseBlogHash('#/blog/nogizaka46?gen=3&gen=3', isSite)).toMatchObject({
      hiddenGens: [3],
    })
  })

  it('filter params on the member/post routes are not a thing', () => {
    /* gen/grad only ride the directory — the member list has no ⚙ menu */
    expect(parseBlogHash('#/blog/m1?gen=4&grad=hidden', isSite)).toEqual({
      kind: 'member',
      member: 'm1',
      sort: 'latest',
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

  it('emits the ⚙ filters after the sort, before the page', () => {
    expect(
      blogHash({
        ...base,
        blogSort: 'oldest',
        blogFeedPage: 2,
        blogGradHiddenSites: ['nogizaka46'],
        blogHiddenGens: ['nogizaka46:4'],
      }),
    ).toBe('#/blog/nogizaka46?sort=oldest&gen=4&grad=hidden&p=2')
    expect(
      blogHash({ ...base, blogGradHiddenSites: ['nogizaka46'], blogHiddenGens: ['nogizaka46:other'] }),
    ).toBe('#/blog/nogizaka46?gen=other&grad=hidden')
  })

  it('emits only the current site\'s filters', () => {
    expect(
      blogHash({
        ...base,
        site: 'sakurazaka46',
        blogGradHiddenSites: ['nogizaka46', 'sakurazaka46'],
        blogHiddenGens: ['nogizaka46:2', 'sakurazaka46:3'],
      }),
    ).toBe('#/blog/sakurazaka46?gen=3&grad=hidden')
  })

  it('canonical gen order: numeric ascending, その他 last, deduped', () => {
    expect(
      blogHash({
        ...base,
        blogHiddenGens: ['nogizaka46:other', 'nogizaka46:5', 'nogizaka46:1', 'nogizaka46:5'],
      }),
    ).toBe('#/blog/nogizaka46?gen=1&gen=5&gen=other')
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
          gradHidden: s.blogGradHiddenSites.includes(s.site),
          hiddenGens: s.blogHiddenGens
            .map((k) => (k.endsWith(':other') ? null : Number(k.split(':')[1])))
            .filter((g) => !Number.isNaN(g)),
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

  it('feed (directory) states round-trip too, filters included', () => {
    const states: BlogUrlState[] = [
      base,
      { ...base, blogSort: 'oldest', blogFeedPage: 5 },
      {
        ...base,
        blogSort: 'latest',
        blogGradHiddenSites: ['nogizaka46'],
        blogHiddenGens: ['nogizaka46:4', 'nogizaka46:other'],
      },
    ]
    for (const s of states) {
      expect(parseBlogHash(blogHash(s), isSite)).toEqual({
        kind: 'directory',
        site: s.site,
        sort: s.blogSort,
        page: s.blogFeedPage,
        gradHidden: s.blogGradHiddenSites.includes(s.site),
        hiddenGens: s.blogHiddenGens.map((k) =>
          k.endsWith(':other') ? null : Number(k.split(':')[1]),
        ),
        legacy: false,
      })
    }
  })
})
