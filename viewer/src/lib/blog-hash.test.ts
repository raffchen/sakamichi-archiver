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
  blogHiddenRelaySites: [],
  blogHiddenGens: [],
  blogHiddenMembers: [],
  blogPostFrom: null,
}

describe('parseBlogHash — directory', () => {
  it('bare site = defaults', () => {
    expect(parseBlogHash('#/blog/nogizaka46', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      gradHidden: false,
      relayHidden: false,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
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
      relayHidden: false,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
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
  it('reads hide=<gens> (comma list) and grad=hidden; the legacy gen= params still parse', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=oldest&hide=4,5&grad=hidden&p=2', isSite)).toEqual({
      /* legacy per-param form, shared links before the rename */
      ...(parseBlogHash('#/blog/nogizaka46?sort=oldest&gen=4&gen=5&grad=hidden&p=2', isSite) as object),
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'oldest',
      page: 2,
      gradHidden: true,
      hiddenGens: [4, 5],
      legacy: false,
    })
  })

  it('hide=other maps to the gen-less section (null)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=other', isSite)).toMatchObject({
      gradHidden: false,
      hiddenGens: [null],
    })
    expect(parseBlogHash('#/blog/nogizaka46?hide=1,other', isSite)).toMatchObject({
      hiddenGens: [1, null],
    })
  })

  it('reads relay=hidden for the relay-blog (期生リレー) toggle', () => {
    expect(parseBlogHash('#/blog/nogizaka46?relay=hidden', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      gradHidden: false,
      relayHidden: true,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: true,
      legacy: false,
    })
    /* non-`hidden` values are junk today (only the one value exists), but the
       param was named — the route still speaks for itself */
    expect(parseBlogHash('#/blog/nogizaka46?relay=shown', isSite)).toMatchObject({
      relayHidden: false,
      filtersNamed: true,
    })
    /* it rides the feed-context post URL too */
    expect(
      parseBlogHash('#/blog/m1?sort=latest&relay=hidden&post=9&from=feed', isSite),
    ).toMatchObject({ kind: 'post', relayHidden: true, filtersNamed: true })
  })

  it('reads hide_m=<keys> for individually hidden members (per-key percent-encoded)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide_m=%E5%B1%B1%E5%B7%9D_%E5%AE%87%E8%A1%A3,m2', isSite)).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      gradHidden: false,
      relayHidden: false,
      hiddenGens: [],
      hiddenMembers: ['山川_宇衣', 'm2'],
      filtersNamed: true,
      legacy: false,
  })
    /* it rides the feed-context post URL too */
    expect(
      parseBlogHash('#/blog/m1?sort=latest&hide_m=m2&post=9&from=feed', isSite),
    ).toMatchObject({ kind: 'post', hiddenMembers: ['m2'], filtersNamed: true })
  })

  it('duplicate hide_m values collapse; an empty list hides nobody', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide_m=m1,m1', isSite)).toMatchObject({
      hiddenMembers: ['m1'],
    })
    expect(parseBlogHash('#/blog/nogizaka46?hide_m=', isSite)).toMatchObject({
      hiddenMembers: [],
      filtersNamed: true,
    })
  })

  it('junk hide values and non-hidden grad values are ignored', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=junk,3&grad=shown', isSite)).toMatchObject({
      gradHidden: false,
      hiddenGens: [3],
    })
  })

  it('duplicate hide values collapse; an empty list hides nothing', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=3,3', isSite)).toMatchObject({
      hiddenGens: [3],
    })
    expect(parseBlogHash('#/blog/nogizaka46?hide=', isSite)).toMatchObject({
      hiddenGens: [],
    })
  })

  it('the legacy one-param-per-gen form still parses (pre-rename shared links)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?gen=4&gen=other&grad=hidden', isSite)).toMatchObject({
      gradHidden: true,
      hiddenGens: [4, null],
    })
    /* hide= wins when both forms ride along */
    expect(parseBlogHash('#/blog/nogizaka46?hide=2&gen=4', isSite)).toMatchObject({
      hiddenGens: [2],
    })
  })

  it('filter params on the member route are not a thing', () => {
    /* gen/grad only ride the directory and the feed-context post URL —
       the member list has no ⚙ menu */
    expect(parseBlogHash('#/blog/m1?hide=4&grad=hidden&relay=hidden', isSite)).toEqual({
      kind: 'member',
      member: 'm1',
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })
})

/* the rule App.svelte's seed/reconcile switch is built on: a route that
   NAMES its ⚙ filters is the whole truth (reconcile as-is); one that says
   nothing inherits the user's saved default for that site. So the EMPTY
   list has two spellings and they mean opposite things. */
describe('parseBlogHash — filtersNamed (saved defaults vs an explicit URL)', () => {
  it('a directory route with no ⚙ params names nothing — even with sort/page', () => {
    for (const h of ['#/blog/nogizaka46', '#/blog/nogizaka46?sort=oldest&p=3', '#/blog/nogizaka46/oldest/p/2'])
      expect(parseBlogHash(h, isSite)).toMatchObject({ kind: 'directory', filtersNamed: false })
  })

  it('an empty hide= IS named — "nothing hidden" stated on purpose, not inherited', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=', isSite)).toMatchObject({
      gradHidden: false,
      hiddenGens: [],
      filtersNamed: true,
    })
    /* grad=shown is junk today (only `hidden` is a value), but the param was
       named, so the route still speaks for itself */
    expect(parseBlogHash('#/blog/nogizaka46?grad=shown', isSite)).toMatchObject({
      gradHidden: false,
      filtersNamed: true,
    })
    for (const h of ['?hide=3', '?grad=hidden', '?relay=hidden', '?gen=4' /* legacy form */])
      expect(parseBlogHash('#/blog/nogizaka46' + h, isSite)).toMatchObject({ filtersNamed: true })
  })

  it('feed-context posts carry the flag with the filters; member-form ones never do', () => {
    expect(
      parseBlogHash('#/blog/m1?sort=latest&post=9&from=feed', isSite),
    ).toMatchObject({ kind: 'post', from: 'feed', filtersNamed: false })
    expect(
      parseBlogHash('#/blog/m1?sort=latest&hide=3&post=9&from=feed', isSite),
    ).toMatchObject({ kind: 'post', from: 'feed', filtersNamed: true })
    expect(parseBlogHash('#/blog/m1?sort=oldest&p=2&post=9', isSite)).toMatchObject({
      kind: 'post',
      filtersNamed: false,
    })
  })

  it('the member-list route stays silent about filters whatever the query says', () => {
    /* no field to carry it: #/blog/<key> has no ⚙ menu, so its ?hide=/grad=
       are junk rather than a filter statement (App never reconciles here) */
    expect(parseBlogHash('#/blog/m1?hide=4&grad=hidden', isSite)).not.toHaveProperty('filtersNamed')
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

  it('post URLs are query-form (?post=) with their listing context', () => {
    /* member form: the list's sort and page, defaults omitted */
    expect(parseBlogHash('#/blog/m1?post=123', isSite)).toEqual({
      kind: 'post',
      member: 'm1',
      post: 123,
      sort: 'latest',
      page: 1,
      from: null,
      gradHidden: false,
      relayHidden: false,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/m1?sort=oldest&p=3&post=123', isSite)).toMatchObject({
      kind: 'post',
      sort: 'oldest',
      page: 3,
      from: null,
    })
    /* feed form: the feed's sort, ⚙ filters and page, plus from=feed */
    expect(
      parseBlogHash('#/blog/m1?sort=oldest&hide=4,other&grad=hidden&p=2&post=123&from=feed', isSite),
    ).toEqual({
      kind: 'post',
      member: 'm1',
      post: 123,
      sort: 'oldest',
      page: 2,
      from: 'feed',
      gradHidden: true,
      relayHidden: false,
      hiddenGens: [4, null],
      hiddenMembers: [],
      filtersNamed: true,
      legacy: false,
    })
    /* search form: search state isn't addressable — nothing but from= */
    expect(parseBlogHash('#/blog/m1?post=123&from=blog-search', isSite)).toMatchObject({
      kind: 'post',
      sort: 'latest',
      page: 1,
      from: 'blog-search',
      gradHidden: false,
      hiddenGens: [],
    })
  })

  it('junk from= is ignored; junk post= falls back to the member list', () => {
    expect(parseBlogHash('#/blog/m1?post=123&from=junk', isSite)).toMatchObject({ from: null })
    expect(parseBlogHash('#/blog/m1?post=123&from=search', isSite)).toMatchObject({ from: null }) // legacy value, no route
    expect(parseBlogHash('#/blog/m1?post=abc', isSite)).toEqual({
      kind: 'member',
      member: 'm1',
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })

  it('legacy path-form posts parse with legacy: true (redirect to the query form)', () => {
    expect(parseBlogHash('#/blog/m1/oldest/123', isSite)).toEqual({
      kind: 'post',
      member: 'm1',
      post: 123,
      sort: 'oldest',
      page: 1,
      from: null,
      gradHidden: false,
      relayHidden: false,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
      legacy: true,
    })
    expect(parseBlogHash('#/blog/m1/123', isSite)).toMatchObject({
      kind: 'post',
      sort: 'latest',
      legacy: true,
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
        blogHiddenRelaySites: ['nogizaka46'],
        blogHiddenGens: ['nogizaka46:4'],
      }),
    ).toBe('#/blog/nogizaka46?sort=oldest&hide=4&grad=hidden&relay=hidden&p=2')
    expect(
      blogHash({ ...base, blogGradHiddenSites: ['nogizaka46'], blogHiddenGens: ['nogizaka46:other'] }),
    ).toBe('#/blog/nogizaka46?hide=other&grad=hidden')
    expect(blogHash({ ...base, blogHiddenRelaySites: ['nogizaka46'] })).toBe(
      '#/blog/nogizaka46?relay=hidden',
    )
  })

  it('emits only the current site\'s filters', () => {
    expect(
      blogHash({
        ...base,
        site: 'sakurazaka46',
        blogGradHiddenSites: ['nogizaka46', 'sakurazaka46'],
        blogHiddenGens: ['nogizaka46:2', 'sakurazaka46:3'],
      }),
    ).toBe('#/blog/sakurazaka46?hide=3&grad=hidden')
  })

  it('canonical gen order: numeric ascending, その他 last, deduped', () => {
    expect(
      blogHash({
        ...base,
        blogHiddenGens: ['nogizaka46:other', 'nogizaka46:5', 'nogizaka46:1', 'nogizaka46:5'],
      }),
    ).toBe('#/blog/nogizaka46?hide=1,5,other')
  })

  it('emits hide_m after the gens, each key percent-encoded, sorted + deduped', () => {
    expect(
      blogHash({ ...base, blogHiddenMembers: ['nogizaka46:m2', 'nogizaka46:山川_宇衣', 'nogizaka46:m2'] }),
    ).toBe('#/blog/nogizaka46?hide_m=m2,' + encodeURIComponent('山川_宇衣'))
    /* another site's keys never leak onto this URL */
    expect(
      blogHash({ ...base, site: 'sakurazaka46', blogHiddenMembers: ['nogizaka46:m2', 'sakurazaka46:m1'] }),
    ).toBe('#/blog/sakurazaka46?hide_m=m1')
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

  it('post URLs embed their listing context', () => {
    /* member form (and unknown origin): the list's sort/page, defaults omitted */
    expect(blogHash({ ...base, blogMember: 'm1', blogPost: 123 })).toBe('#/blog/m1?post=123')
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogMemberSort: 'oldest',
        blogPage: 2,
        blogPostFrom: null,
      }),
    ).toBe('#/blog/m1?sort=oldest&p=2&post=123')
    /* search form: just from=search */
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogPostFrom: 'blog-search',
      }),
    ).toBe('#/blog/m1?post=123&from=blog-search')
    /* feed form: the feed's sort is ALWAYS explicit, with its ⚙ filters and page */
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogSort: 'oldest',
        blogFeedPage: 2,
        blogGradHiddenSites: ['nogizaka46'],
        blogHiddenGens: ['nogizaka46:4'],
        blogPostFrom: 'feed',
      }),
    ).toBe('#/blog/m1?sort=oldest&hide=4&grad=hidden&p=2&post=123&from=feed')
    /* the relay toggle rides the same context */
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogHiddenRelaySites: ['nogizaka46'],
        blogPostFrom: 'feed',
      }),
    ).toBe('#/blog/m1?sort=gen-asc&relay=hidden&post=123&from=feed')
  })
})

/* would this state's serialization carry ⚙ params? That's exactly what
   filtersNamed comes back true for — the pair pins the absent-vs-empty rule
   App.svelte's seed/reconcile switch rests on. */
const named = (s: BlogUrlState) =>
  s.blogGradHiddenSites.includes(s.site) ||
  s.blogHiddenRelaySites.includes(s.site) ||
  s.blogHiddenGens.some((k) => k.startsWith(s.site + ':')) ||
  s.blogHiddenMembers.some((k) => k.startsWith(s.site + ':'))

describe('round-trips', () => {
  const states: BlogUrlState[] = [
    base,
    { ...base, blogSort: 'latest', blogFeedPage: 1 },
    { ...base, blogSort: 'oldest', blogFeedPage: 7 },
    { ...base, blogSort: 'name-desc', blogFeedPage: 2 },
    { ...base, blogMember: '煤_藤原_42' },
    { ...base, blogMember: '煤_藤原_42', blogMemberSort: 'oldest', blogPage: 3 },
    { ...base, blogMember: 'm1', blogPost: 42, blogMemberSort: 'oldest', blogPostFrom: null },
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
          relayHidden: s.blogHiddenRelaySites.includes(s.site),
          hiddenGens: s.blogHiddenGens
            .map((k) => (k.endsWith(':other') ? null : Number(k.split(':')[1])))
            .filter((g) => !Number.isNaN(g)),
          hiddenMembers: s.blogHiddenMembers
            .filter((k) => k.startsWith(s.site + ':'))
            .map((k) => k.slice(s.site.length + 1)),
          filtersNamed: named(s),
          legacy: false,
        })
      } else if (s.blogPost != null) {
        expect(r).toEqual({
          kind: 'post',
          member: s.blogMember,
          post: s.blogPost,
          sort: s.blogMemberSort,
          page: 1,
          from: null,
          gradHidden: false,
          relayHidden: false,
          hiddenGens: [],
          hiddenMembers: [],
          filtersNamed: false, // the member-list form never carries filters
          legacy: false,
        })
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
        blogHiddenRelaySites: ['nogizaka46'],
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
        relayHidden: s.blogHiddenRelaySites.includes(s.site),
        hiddenGens: s.blogHiddenGens.map((k) =>
          k.endsWith(':other') ? null : Number(k.split(':')[1]),
        ),
        hiddenMembers: s.blogHiddenMembers
          .filter((k) => k.startsWith(s.site + ':'))
          .map((k) => k.slice(s.site.length + 1)),
        filtersNamed: named(s),
        legacy: false,
      })
    }
  })

  it('post URLs round-trip all three context forms', () => {
    const cases: [BlogUrlState, string][] = [
      [
        { ...base, blogMember: 'm1', blogPost: 5, blogPostFrom: null },
        '#/blog/m1?post=5',
      ],
      [
        {
          ...base,
          blogMember: 'm1',
          blogPost: 5,
          blogMemberSort: 'oldest',
          blogPage: 3,
          blogPostFrom: null,
        },
        '#/blog/m1?sort=oldest&p=3&post=5',
      ],
      [
        {
          ...base,
          blogMember: 'm1',
          blogPost: 5,
          blogPostFrom: 'blog-search',
        },
        '#/blog/m1?post=5&from=blog-search',
      ],
      [
        {
          ...base,
          blogMember: 'm1',
          blogPost: 5,
          blogSort: 'oldest',
          blogFeedPage: 2,
          blogGradHiddenSites: ['nogizaka46'],
          blogHiddenRelaySites: ['nogizaka46'],
          blogHiddenGens: ['nogizaka46:4', 'nogizaka46:other'],
          blogPostFrom: 'feed',
        },
        '#/blog/m1?sort=oldest&hide=4,other&grad=hidden&relay=hidden&p=2&post=5&from=feed',
      ],
    ]
    for (const [s, hash] of cases) {
      expect(blogHash(s)).toBe(hash)
      /* the hash the app would hold after the click parses back to the
         exact same address — no history churn in the hash effect */
      expect(blogHash(s)).toBe(hash)
      const r = parseBlogHash(hash, isSite)
      const from = s.blogPostFrom! // all three cases carry one
      expect(r).toMatchObject({
        kind: 'post',
        member: 'm1',
        post: 5,
        sort: from === 'feed' ? s.blogSort : s.blogMemberSort,
        page: from === 'feed' ? s.blogFeedPage : s.blogPage,
        from,
        gradHidden: s.blogGradHiddenSites.includes(s.site),
        relayHidden: s.blogHiddenRelaySites.includes(s.site),
        legacy: false,
      })
      expect(blogHash({ ...s, blogPost: (r as { post: number }).post })).toBe(hash)
    }
  })
})
