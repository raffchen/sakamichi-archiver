import { describe, expect, it } from 'vitest'

import { parseSearchHash, searchHash, type SearchUrlState } from './search-hash'

/* parseSearchHash + searchHash: the search screens' URL contract. Every route
   names its site (step 3 of docs/site-url-standardization.md); the round-trip
   tests are the safety net for the builder/parser pair. */

const base: SearchUrlState = {
  site: 'nogizaka46',
  scope: 'message',
  slug: null,
  blogMember: null,
}

describe('parseSearchHash', () => {
  it('reads the four site-scoped sections', () => {
    expect(parseSearchHash('#/search/nogizaka46')).toEqual({
      kind: 'message',
      site: 'nogizaka46',
    })
    expect(parseSearchHash('#/blog-search/sakurazaka46')).toEqual({
      kind: 'blog',
      site: 'sakurazaka46',
    })
    expect(parseSearchHash('#/member-search/nogizaka46/%E9%95%B7%E5%B6%8B_%E5%87%9B%E6%A1%9C')).toEqual({
      kind: 'message-member',
      site: 'nogizaka46',
      member: '長嶋_凛桜',
    })
    expect(parseSearchHash('#/blog-member-search/hinatazaka46/%E4%BA%94%E7%99%BE%E5%9F%8E_%E8%8C%89%E5%A4%AE')).toEqual({
      kind: 'blog-member',
      site: 'hinatazaka46',
      member: '五百城_茉央',
    })
  })

  it('a missing site/member parses as null — App decides it is unrecognizable', () => {
    expect(parseSearchHash('#/search')).toEqual({ kind: 'message', site: null })
    expect(parseSearchHash('#/search/')).toEqual({ kind: 'message', site: null })
    expect(parseSearchHash('#/member-search')).toEqual({
      kind: 'message-member',
      site: null,
      member: null,
    })
    expect(parseSearchHash('#/member-search/nogizaka46')).toEqual({
      kind: 'message-member',
      site: 'nogizaka46',
      member: null,
    })
  })

  it('returns null for sections it does not own', () => {
    for (const h of [
      '',
      '#/',
      '#/talk/nogizaka46',
      '#/thread/m1',
      '#/gallery/m1',
      '#/media/m1/7',
      '#/blog/nogizaka46',
      '#/blog/nogizaka46/m1',
      '#/misplaced',
    ])
      expect(parseSearchHash(h)).toBeNull()
  })
})

describe('searchHash', () => {
  it('serializes each scope with the site, member path-encoded', () => {
    expect(searchHash(base)).toBe('#/search/nogizaka46')
    expect(searchHash({ ...base, site: 'sakurazaka46', scope: 'blog' })).toBe(
      '#/blog-search/sakurazaka46',
    )
    expect(searchHash({ ...base, scope: 'message-member', slug: '長嶋_凛桜' })).toBe(
      `#/member-search/nogizaka46/${encodeURIComponent('長嶋_凛桜')}`,
    )
    expect(
      searchHash({ ...base, site: 'hinatazaka46', scope: 'blog-member', blogMember: '五百城_茉央' }),
    ).toBe(`#/blog-member-search/hinatazaka46/${encodeURIComponent('五百城_茉央')}`)
  })

  it('a member scope without its member falls back to the unscoped screen', () => {
    expect(searchHash({ ...base, scope: 'message-member', slug: null })).toBe('#/search/nogizaka46')
    expect(searchHash({ ...base, scope: 'blog-member', blogMember: null })).toBe(
      '#/blog-search/nogizaka46',
    )
  })

  it('round-trips every state the app produces', () => {
    const states: SearchUrlState[] = [
      base,
      { ...base, site: 'sakurazaka46', scope: 'blog' },
      { ...base, scope: 'message-member', slug: '長嶋_凛桜' },
      { ...base, site: 'hinatazaka46', scope: 'blog-member', blogMember: '五百城_茉央' },
    ]
    for (const s of states) {
      const r = parseSearchHash(searchHash(s))
      if (s.scope === 'message') expect(r).toEqual({ kind: 'message', site: s.site })
      else if (s.scope === 'blog') expect(r).toEqual({ kind: 'blog', site: s.site })
      else if (s.scope === 'message-member')
        expect(r).toEqual({ kind: 'message-member', site: s.site, member: s.slug })
      else expect(r).toEqual({ kind: 'blog-member', site: s.site, member: s.blogMember })
    }
  })
})
