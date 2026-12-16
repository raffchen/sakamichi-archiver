import { describe, expect, it } from 'vitest'

import { blogHash, parseBlogHash, type BlogUrlState } from './blog-hash'

/* parseBlogHash + blogHash: the blog tab's URL contract. Query-param routes
   (#/blog/<site>?sort=&p=) round-trip; every retired path form parses as the
   bare screen it names, flagged for the hash effect's replaceState redirect. */

const base: BlogUrlState = {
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
}

describe('parseBlogHash — directory', () => {
  it('bare site = defaults', () => {
    expect(parseBlogHash('#/blog/nogizaka46')).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
      legacy: false,
    })
  })

  it('reads ?sort= and ?p=', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=oldest&p=2')).toMatchObject({
      kind: 'directory',
      sort: 'oldest',
      page: 2,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/nogizaka46?sort=name-desc')).toMatchObject({
      sort: 'name-desc',
      page: 1,
    })
    expect(parseBlogHash('#/blog/nogizaka46?p=3')).toMatchObject({
      sort: 'gen-asc',
      page: 3,
    })
  })

  it('junk params fall back to the defaults', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=junk&p=abc')).toMatchObject({
      sort: 'gen-asc',
      page: 1,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/nogizaka46?p=0')).toMatchObject({ page: 1 })
  })

  it('retired directory path forms are member routes now (structurally)', () => {
    /* #/blog/<site>/<sort> and #/blog/<site>/<key> are the same shape, and
       the parser carries no archive knowledge to tell them apart: the third
       segment is always the member key. App's member lookup turns these into
       dead addresses (home) instead of directory links; a lingering tail is
       still flagged for the in-place rewrite. */
    const cases: [string, string, boolean][] = [
      ['#/blog/nogizaka46/oldest/p/2', 'oldest', true],
      ['#/blog/nogizaka46/p/2', 'p', true],
      ['#/blog/nogizaka46/latest', 'latest', false],
      ['#/blog/nogizaka46/gen-desc', 'gen-desc', false],
      ['#/blog/nogizaka46/junk', 'junk', false],
    ]
    for (const [h, member, legacy] of cases) {
      expect(parseBlogHash(h)).toEqual({
        kind: 'member',
        site: 'nogizaka46',
        member,
        sort: 'latest',
        page: 1,
        legacy,
      })
    }
    /* the query form carries the state itself — no redirect */
    expect(parseBlogHash('#/blog/nogizaka46?sort=oldest&p=2')).toMatchObject({
      sort: 'oldest',
      page: 2,
      legacy: false,
    })
  })
})

describe('parseBlogHash — filter params (directory only)', () => {
  it('reads hide=<gens> (comma list)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?sort=oldest&hide=4,5&p=2')).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'oldest',
      page: 2,
      hiddenGens: [4, 5],
      hiddenMembers: [],
      filtersNamed: true,
      legacy: false,
    })
  })

  it('hide=other maps to the gen-less section (null)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=other')).toMatchObject({
      hiddenGens: [null],
    })
    expect(parseBlogHash('#/blog/nogizaka46?hide=1,other')).toMatchObject({
      hiddenGens: [1, null],
    })
  })

  it('the retired gen=/relay=/grad= params are just junk (the filter state writes hide=/hide_m=)', () => {
    const cases: [string, (number | null)[], boolean][] = [
      ['?gen=4&gen=other', [], false],
      ['?hide=2&gen=4', [2], true],
      ['?relay=hidden', [], false],
    ]
    for (const [q, hiddenGens, filtersNamed] of cases)
      expect(parseBlogHash('#/blog/nogizaka46' + q)).toMatchObject({
        kind: 'directory',
        hiddenGens,
        filtersNamed,
        legacy: false,
      })
    expect(
      parseBlogHash('#/blog/nogizaka46/m1?sort=latest&grad=hidden&relay=hidden&post=9&from=feed'),
    ).toMatchObject({ kind: 'post', filtersNamed: false })
  })

  it('reads hide_m=<keys> for individually hidden members (per-key percent-encoded)', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide_m=%E5%B1%B1%E5%B7%9D_%E5%AE%87%E8%A1%A3,m2')).toEqual({
      kind: 'directory',
      site: 'nogizaka46',
      sort: 'gen-asc',
      page: 1,
      hiddenGens: [],
      hiddenMembers: ['山川_宇衣', 'm2'],
      filtersNamed: true,
      legacy: false,
  })
    /* it rides the feed-context post URL too */
    expect(
      parseBlogHash('#/blog/nogizaka46/m1?sort=latest&hide_m=m2&post=9&from=feed'),
    ).toMatchObject({ kind: 'post', hiddenMembers: ['m2'], filtersNamed: true })
  })

  it('duplicate hide_m values collapse; an empty list hides nobody', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide_m=m1,m1')).toMatchObject({
      hiddenMembers: ['m1'],
    })
    expect(parseBlogHash('#/blog/nogizaka46?hide_m=')).toMatchObject({
      hiddenMembers: [],
      filtersNamed: true,
    })
  })

  it('hide_m entries carrying a colon are junk (state-form keys) — dropped', () => {
    /* the URL carries BARE keys (the serializer strips "<site>:" before
       emitting); a pasted state-form entry would double-prefix in
       reconcileFilters and silently stop matching anything */
    expect(
      parseBlogHash('#/blog/nogizaka46?hide_m=m1,nogizaka46:m2'),
    ).toMatchObject({ hiddenMembers: ['m1'] })
  })

  it('junk hide values are ignored', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=junk,3')).toMatchObject({
      hiddenGens: [3],
    })
  })

  it('duplicate hide values collapse; an empty list hides nothing', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=3,3')).toMatchObject({
      hiddenGens: [3],
    })
    expect(parseBlogHash('#/blog/nogizaka46?hide=')).toMatchObject({
      hiddenGens: [],
    })
  })

  it('filter params on the member route are not a thing', () => {
    /* filters only ride the directory and the feed-context post URL —
       the member list has no filter sheet */
    expect(parseBlogHash('#/blog/nogizaka46/m1?hide=4&grad=hidden&relay=hidden')).toEqual({
      kind: 'member',
      site: 'nogizaka46',
      member: 'm1',
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })
})

/* the rule App.svelte's seed/reconcile switch is built on: a route that
   NAMES its filters is the whole truth (reconcile as-is); one that says
   nothing inherits the user's saved default for that site. So the EMPTY
   list has two spellings and they mean opposite things. */
describe('parseBlogHash — filtersNamed (saved defaults vs an explicit URL)', () => {
  it('a directory route with no filter params names nothing — even with sort/page', () => {
    for (const h of [
      '#/blog/nogizaka46',
      '#/blog/nogizaka46?sort=oldest&p=3',
      '#/blog/nogizaka46?gen=4',
    ])
      expect(parseBlogHash(h)).toMatchObject({ kind: 'directory', filtersNamed: false })
  })

  it('an empty hide= IS named — "nothing hidden" stated on purpose, not inherited', () => {
    expect(parseBlogHash('#/blog/nogizaka46?hide=')).toMatchObject({
      hiddenGens: [],
      filtersNamed: true,
    })
    for (const h of ['?hide=3', '?hide_m=m1'])
      expect(parseBlogHash('#/blog/nogizaka46' + h)).toMatchObject({ filtersNamed: true })
  })

  it('feed-context posts carry the flag with the filters; member-form ones never do', () => {
    expect(
      parseBlogHash('#/blog/nogizaka46/m1?sort=latest&post=9&from=feed'),
    ).toMatchObject({ kind: 'post', from: 'feed', filtersNamed: false })
    expect(
      parseBlogHash('#/blog/nogizaka46/m1?sort=latest&hide=3&post=9&from=feed'),
    ).toMatchObject({ kind: 'post', from: 'feed', filtersNamed: true })
    expect(parseBlogHash('#/blog/nogizaka46/m1?sort=oldest&p=2&post=9')).toMatchObject({
      kind: 'post',
      filtersNamed: false,
    })
  })

  it('the member-list route stays silent about filters whatever the query says', () => {
    /* no field to carry it: #/blog/<key> has no filter sheet, so its ?hide= is
       junk rather than a filter statement (App never reconciles here) */
    expect(parseBlogHash('#/blog/nogizaka46/m1?hide=4&grad=hidden')).not.toHaveProperty('filtersNamed')
  })
})

describe('parseBlogHash — member list and post', () => {
  it('bare key = latest, page 1', () => {
    expect(parseBlogHash('#/blog/nogizaka46/煤_藤原_42')).toEqual({
      kind: 'member',
      site: 'nogizaka46',
      member: '煤_藤原_42',
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })

  it('reads ?sort= and ?p=', () => {
    expect(parseBlogHash('#/blog/nogizaka46/煤_藤原_42?sort=oldest&p=3')).toEqual({
      kind: 'member',
      site: 'nogizaka46',
      member: '煤_藤原_42',
      sort: 'oldest',
      page: 3,
      legacy: false,
    })
  })

  it('retired path forms parse as the bare member list (redirected in place)', () => {
    /* /<sort>, /p/<n> and the old /<sort>/<id> post paths are no longer
       interpreted: the member's list is the screen, and legacy: true has the
       hash effect replace the stale address instead of pushing */
    for (const h of [
      '#/blog/nogizaka46/煤_藤原_42/oldest/p/2',
      '#/blog/nogizaka46/煤_藤原_42/p/2',
      '#/blog/nogizaka46/煤_藤原_42/oldest',
      '#/blog/nogizaka46/煤_藤原_42/oldest/123',
      '#/blog/nogizaka46/煤_藤原_42/123',
    ]) {
      expect(parseBlogHash(h)).toEqual({
        kind: 'member',
        site: 'nogizaka46',
        member: '煤_藤原_42',
        sort: 'latest',
        page: 1,
        legacy: true,
      })
    }
  })

  it('post URLs are query-form (?post=) with their listing context', () => {
    /* member form: the list's sort and page, defaults omitted */
    expect(parseBlogHash('#/blog/nogizaka46/m1?post=123')).toEqual({
      kind: 'post',
      site: 'nogizaka46',
      member: 'm1',
      post: 123,
      sort: 'latest',
      page: 1,
      from: null,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/nogizaka46/m1?sort=oldest&p=3&post=123')).toMatchObject({
      kind: 'post',
      sort: 'oldest',
      page: 3,
      from: null,
    })
    /* feed form: the feed's sort, filters and page, plus from=feed */
    expect(
      parseBlogHash('#/blog/nogizaka46/m1?sort=oldest&hide=4,other&p=2&post=123&from=feed'),
    ).toEqual({
      kind: 'post',
      site: 'nogizaka46',
      member: 'm1',
      post: 123,
      sort: 'oldest',
      page: 2,
      from: 'feed',
      hiddenGens: [4, null],
      hiddenMembers: [],
      filtersNamed: true,
      legacy: false,
    })
    /* search form: search state isn't addressable — nothing but from= */
    expect(parseBlogHash('#/blog/nogizaka46/m1?post=123&from=blog-search')).toMatchObject({
      kind: 'post',
      sort: 'latest',
      page: 1,
      from: 'blog-search',
      hiddenGens: [],
    })
  })

  it('reads a valid ?month=YYYY-MM on the member list and member-form post; junk is ignored', () => {
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026-12')).toMatchObject({
      kind: 'member',
      month: '2026-12',
    })
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026-12&sort=oldest&p=3')).toMatchObject({
      kind: 'member',
      month: '2026-12',
      sort: 'oldest',
      page: 3,
    })
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026-12&p=2&post=5')).toMatchObject({
      kind: 'post',
      month: '2026-12',
      page: 2,
      post: 5,
    })
    /* month is a member-list filter only: feed/search URLs drop it, junk is ignored */
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026-12&post=5&from=feed')).not.toHaveProperty('month')
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026-12&post=5&from=blog-search')).not.toHaveProperty('month')
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026-13')).not.toHaveProperty('month')
    expect(parseBlogHash('#/blog/nogizaka46/m1?month=2026/12')).not.toHaveProperty('month')
  })

  it('junk from= is ignored; junk post= falls back to the member list', () => {
    expect(parseBlogHash('#/blog/nogizaka46/m1?post=123&from=junk')).toMatchObject({ from: null })
    expect(parseBlogHash('#/blog/nogizaka46/m1?post=abc')).toEqual({
      kind: 'member',
      site: 'nogizaka46',
      member: 'm1',
      sort: 'latest',
      page: 1,
      legacy: false,
    })
  })

  it('post URLs are query-form only — the retired /<id> path falls back to the list', () => {
    expect(parseBlogHash('#/blog/nogizaka46/m1?post=123')).toMatchObject({
      kind: 'post',
      post: 123,
      legacy: false,
    })
    expect(parseBlogHash('#/blog/nogizaka46/m1/123')).toMatchObject({
      kind: 'member',
      site: 'nogizaka46',
      member: 'm1',
      sort: 'latest',
      page: 1,
      legacy: true,
    })
  })

  it('bare #/blog is a site-less directory (App adopts its current site)', () => {
    expect(parseBlogHash('#/blog')).toEqual({
      kind: 'directory',
      site: null,
      sort: 'gen-asc',
      page: 1,
      hiddenGens: [],
      hiddenMembers: [],
      filtersNamed: false,
      legacy: false,
    })
  })
})

describe('blogHash — serialization', () => {
  it('omits defaults (bare = default)', () => {
    expect(blogHash(base)).toBe('#/blog/nogizaka46')
    expect(blogHash({ ...base, blogMember: 'm1' })).toBe('#/blog/nogizaka46/m1')
  })

  it('emits the filters after the sort, before the page', () => {
    expect(
      blogHash({
        ...base,
        blogSort: 'oldest',
        blogFeedPage: 2,
        blogHiddenGens: ['nogizaka46:4'],
        blogHiddenMembers: ['nogizaka46:山川_宇衣'],
      }),
    ).toBe('#/blog/nogizaka46?sort=oldest&hide=4&hide_m=%E5%B1%B1%E5%B7%9D_%E5%AE%87%E8%A1%A3&p=2')
    expect(
      blogHash({ ...base, blogHiddenGens: ['nogizaka46:other'] }),
    ).toBe('#/blog/nogizaka46?hide=other')
  })

  it('emits only the current site\'s filters', () => {
    expect(
      blogHash({
        ...base,
        site: 'sakurazaka46',
        blogHiddenGens: ['nogizaka46:2', 'sakurazaka46:3'],
      }),
    ).toBe('#/blog/sakurazaka46?hide=3')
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

  it('emits ?month= before sort/page on member list and member-form post URLs', () => {
    expect(blogHash({ ...base, blogMember: 'm1', blogMonth: '2026-12' })).toBe(
      '#/blog/nogizaka46/m1?month=2026-12',
    )
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogMonth: '2026-12',
        blogMemberSort: 'oldest',
        blogPage: 2,
      }),
    ).toBe('#/blog/nogizaka46/m1?month=2026-12&sort=oldest&p=2')
    expect(
      blogHash({ ...base, blogMember: 'm1', blogMonth: '2026-12', blogPost: 5 }),
    ).toBe('#/blog/nogizaka46/m1?month=2026-12&post=5')
  })

  it('emits ?sort= and ?p= only when non-default', () => {
    expect(blogHash({ ...base, blogSort: 'oldest', blogFeedPage: 2 })).toBe(
      '#/blog/nogizaka46?sort=oldest&p=2',
    )
    expect(blogHash({ ...base, blogSort: 'oldest' })).toBe('#/blog/nogizaka46?sort=oldest')
    expect(blogHash({ ...base, blogFeedPage: 4 })).toBe('#/blog/nogizaka46?p=4')
    expect(blogHash({ ...base, blogMember: 'm1', blogMemberSort: 'oldest', blogPage: 2 })).toBe(
      '#/blog/nogizaka46/m1?sort=oldest&p=2',
    )
  })

  it('post URLs embed their listing context', () => {
    /* member form (and unknown origin): the list's sort/page, defaults omitted */
    expect(blogHash({ ...base, blogMember: 'm1', blogPost: 123 })).toBe('#/blog/nogizaka46/m1?post=123')
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogMemberSort: 'oldest',
        blogPage: 2,
        blogPostFrom: null,
      }),
    ).toBe('#/blog/nogizaka46/m1?sort=oldest&p=2&post=123')
    /* search form: just the post id + the route it came from */
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogPostFrom: 'blog-search',
      }),
    ).toBe('#/blog/nogizaka46/m1?post=123&from=blog-search')
    /* feed form: the feed's sort is ALWAYS explicit, with its filters and page */
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogSort: 'oldest',
        blogFeedPage: 2,
        blogHiddenGens: ['nogizaka46:4'],
        blogPostFrom: 'feed',
      }),
    ).toBe('#/blog/nogizaka46/m1?sort=oldest&hide=4&p=2&post=123&from=feed')
    /* the member hides ride the same context */
    expect(
      blogHash({
        ...base,
        blogMember: 'm1',
        blogPost: 123,
        blogHiddenMembers: ['nogizaka46:m2'],
        blogPostFrom: 'feed',
      }),
    ).toBe('#/blog/nogizaka46/m1?sort=gen-asc&hide_m=m2&post=123&from=feed')
  })
})

/* would this state's serialization carry filter params? That's exactly what
   filtersNamed comes back true for — the pair pins the absent-vs-empty rule
   App.svelte's seed/reconcile switch rests on. */
const named = (s: BlogUrlState) =>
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
      const r = parseBlogHash(blogHash(s))
      if (!s.blogMember) {
        /* a null-member state serializes as the CURRENT SITE's directory —
           the member-null fallback only arises from a literally bare #/blog */
        expect(r).toEqual({
          kind: 'directory',
          site: s.site,
          sort: s.blogSort,
          page: s.blogFeedPage,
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
          site: s.site,
          member: s.blogMember,
          post: s.blogPost,
          sort: s.blogMemberSort,
          page: 1,
          from: null,
              hiddenGens: [],
          hiddenMembers: [],
          filtersNamed: false, // the member-list form never carries filters
          legacy: false,
        })
      } else {
        expect(r).toEqual({
          kind: 'member',
          site: s.site,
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
        blogHiddenGens: ['nogizaka46:4', 'nogizaka46:other'],
      },
    ]
    for (const s of states) {
      expect(parseBlogHash(blogHash(s))).toEqual({
        kind: 'directory',
        site: s.site,
        sort: s.blogSort,
        page: s.blogFeedPage,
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
        '#/blog/nogizaka46/m1?post=5',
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
        '#/blog/nogizaka46/m1?sort=oldest&p=3&post=5',
      ],
      [
        {
          ...base,
          blogMember: 'm1',
          blogPost: 5,
          blogPostFrom: 'blog-search',
        },
        '#/blog/nogizaka46/m1?post=5&from=blog-search',
      ],
      [
        {
          ...base,
          blogMember: 'm1',
          blogPost: 5,
          blogSort: 'oldest',
          blogFeedPage: 2,
          blogHiddenGens: ['nogizaka46:4', 'nogizaka46:other'],
          blogHiddenMembers: ['nogizaka46:m2'],
          blogPostFrom: 'feed',
        },
        '#/blog/nogizaka46/m1?sort=oldest&hide=4,other&hide_m=m2&p=2&post=5&from=feed',
      ],
    ]
    for (const [s, hash] of cases) {
      expect(blogHash(s)).toBe(hash)
      /* the hash the app would hold after the click parses back to the
         exact same address — no history churn in the hash effect */
      expect(blogHash(s)).toBe(hash)
      const r = parseBlogHash(hash)
      const from = s.blogPostFrom! // all three cases carry one
      expect(r).toMatchObject({
        kind: 'post',
        member: 'm1',
        post: 5,
        sort: from === 'feed' ? s.blogSort : s.blogMemberSort,
        page: from === 'feed' ? s.blogFeedPage : s.blogPage,
        from,
        legacy: false,
      })
      expect(blogHash({ ...s, blogPost: (r as { post: number }).post })).toBe(hash)
    }
  })
})
