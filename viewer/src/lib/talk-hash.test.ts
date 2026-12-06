import { describe, expect, it } from 'vitest'

import { parseTalkHash, talkHash, threadHash, type TalkUrlState } from './talk-hash'

/* parseTalkHash + talkHash: the talk tab's URL contract after site-first
   (step 4 of docs/site-url-standardization.md). Every route names its site;
   the message id is a ?msg= query param, so no path ends in a numeric tail. */

const base: TalkUrlState = {
  site: 'nogizaka46',
  view: 'home',
  slug: null,
  focus: null,
}

describe('parseTalkHash', () => {
  it('a bare hash reads as the site-less talk directory', () => {
    for (const h of ['', '#/', '#/talk', '#/talk/']) {
      expect(parseTalkHash(h)).toEqual({ kind: 'home', site: null, stale: false })
    }
  })

  it('reads the site directory', () => {
    expect(parseTalkHash('#/talk/nogizaka46')).toEqual({
      kind: 'home',
      site: 'nogizaka46',
      stale: false,
    })
    /* a trailing slash is the same screen, but the address is stale */
    expect(parseTalkHash('#/talk/nogizaka46/')).toMatchObject({
      kind: 'home',
      site: 'nogizaka46',
      stale: true,
    })
  })

  it('reads a thread with the site and the ?msg= scroll target', () => {
    expect(parseTalkHash('#/talk/nogizaka46/%E9%95%B7%E5%B6%8B_%E5%87%9B%E6%A1%9C')).toEqual({
      kind: 'thread',
      site: 'nogizaka46',
      member: '長嶋_凛桜',
      focus: null,
      stale: false,
    })
    expect(parseTalkHash('#/talk/nogizaka46/test-member?msg=42')).toEqual({
      kind: 'thread',
      site: 'nogizaka46',
      member: 'test-member',
      focus: 42,
      stale: false,
    })
  })

  it('junk / zero / negative ?msg= is no scroll target', () => {
    for (const q of ['?msg=abc', '?msg=0', '?msg=-1', '?msg=']) {
      expect(parseTalkHash(`#/talk/nogizaka46/test-member${q}`)).toMatchObject({
        kind: 'thread',
        focus: null,
      })
    }
  })

  it('reads the gallery as a child of the thread route', () => {
    expect(parseTalkHash('#/talk/sakurazaka46/test-member/gallery')).toEqual({
      kind: 'gallery',
      site: 'sakurazaka46',
      member: 'test-member',
      stale: false,
    })
  })

  it('keeps the screen when the tail is stale, flagging it for an in-place rewrite', () => {
    /* an unknown 4th segment belongs to the thread; a tail after `gallery`
       belongs to the gallery */
    expect(parseTalkHash('#/talk/nogizaka46/test-member/junk')).toMatchObject({
      kind: 'thread',
      member: 'test-member',
      stale: true,
    })
    expect(parseTalkHash('#/talk/nogizaka46/test-member/')).toMatchObject({
      kind: 'thread',
      stale: true,
    })
    expect(parseTalkHash('#/talk/nogizaka46/test-member/gallery/')).toMatchObject({
      kind: 'gallery',
      stale: true,
    })
    expect(parseTalkHash('#/talk/nogizaka46/test-member/gallery/x')).toMatchObject({
      kind: 'gallery',
      stale: true,
    })
  })

  it('reads the media overlay, with its item id from ?msg=', () => {
    expect(parseTalkHash('#/media/sakurazaka46/test-member?msg=7')).toEqual({
      kind: 'media',
      site: 'sakurazaka46',
      member: 'test-member',
      focus: 7,
      stale: false,
    })
    expect(parseTalkHash('#/media/sakurazaka46/test-member')).toEqual({
      kind: 'media',
      site: 'sakurazaka46',
      member: 'test-member',
      focus: null,
      stale: false,
    })
    expect(parseTalkHash('#/media/sakurazaka46/test-member/junk')).toMatchObject({
      kind: 'media',
      stale: true,
    })
    /* no member segment: the route is real, App's lookup rejects it */
    expect(parseTalkHash('#/media/sakurazaka46')).toMatchObject({
      kind: 'media',
      site: 'sakurazaka46',
      member: null,
    })
  })

  it('returns null for sections it does not own, including retired shapes', () => {
    for (const h of [
      '#/thread/test-member',
      '#/gallery/test-member',
      '#/thread/test-member/7',
      '#/blog/nogizaka46',
      '#/search/nogizaka46',
      '#/blog-search/nogizaka46',
      '#/member-search/nogizaka46/test-member',
      '#/blog-member-search/nogizaka46/test-member',
      '#/misplaced',
    ])
      expect(parseTalkHash(h)).toBeNull()
  })
})

describe('talkHash', () => {
  it('serializes the site directory', () => {
    expect(talkHash(base)).toBe('#/talk/nogizaka46')
  })

  it('serializes thread, scroll target and gallery under the site', () => {
    expect(talkHash({ ...base, view: 'thread', slug: 'test-member' })).toBe(
      '#/talk/nogizaka46/test-member',
    )
    expect(talkHash({ ...base, view: 'thread', slug: 'test-member', focus: 42 })).toBe(
      '#/talk/nogizaka46/test-member?msg=42',
    )
    expect(
      talkHash({ ...base, site: 'sakurazaka46', view: 'thread', slug: '長嶋_凛桜' }),
    ).toBe(`#/talk/sakurazaka46/${encodeURIComponent('長嶋_凛桜')}`)
    expect(talkHash({ ...base, view: 'gallery', slug: 'test-member' })).toBe(
      '#/talk/nogizaka46/test-member/gallery',
    )
  })

  it('the open message lightbox owns the address, whatever screen is behind', () => {
    expect(
      talkHash({ ...base, view: 'gallery', slug: 'test-member', media: { slug: 'test-member', id: 7 } }),
    ).toBe('#/media/nogizaka46/test-member?msg=7')
    expect(
      talkHash({ ...base, view: 'thread', slug: 'test-member', media: { slug: 'test-member', id: 9 } }),
    ).toBe('#/media/nogizaka46/test-member?msg=9')
    /* a lightbox that doesn't know its opener (never happens) leaves the
       screen behind it as the address */
    expect(talkHash({ ...base, view: 'thread', slug: 'x', media: { slug: null, id: 7 } })).toBe(
      '#/talk/nogizaka46/x',
    )
  })

  it('never emits a focus through a falsy id (0), matching ?msg= semantics', () => {
    expect(talkHash({ ...base, view: 'thread', slug: 'test-member', focus: 0 })).toBe(
      '#/talk/nogizaka46/test-member',
    )
  })

  it('a memberless thread/gallery serializes as the site directory it is indistinguishable from', () => {
    expect(talkHash({ ...base, view: 'thread', slug: null })).toBe('#/talk/nogizaka46')
    expect(talkHash({ ...base, view: 'gallery', slug: null })).toBe('#/talk/nogizaka46')
  })

  it('round-trips every shape the app produces', () => {
    const states: TalkUrlState[] = [
      base,
      { ...base, view: 'thread', slug: 'test-member' },
      { ...base, view: 'thread', slug: '長嶋_凛桜', focus: 42 },
      { ...base, site: 'sakurazaka46', view: 'gallery', slug: 'test-member' },
    ]
    for (const s of states) {
      const r = parseTalkHash(talkHash(s))
      if (s.view === 'home') expect(r).toMatchObject({ kind: 'home', site: s.site })
      else if (s.view === 'thread')
        expect(r).toMatchObject({ kind: 'thread', site: s.site, member: s.slug, focus: s.focus })
      else expect(r).toMatchObject({ kind: 'gallery', site: s.site, member: s.slug })
      expect(r?.stale).toBe(false)
    }
    expect(
      parseTalkHash(talkHash({ ...base, media: { slug: 'test-member', id: 7 } })),
    ).toMatchObject({ kind: 'media', site: 'nogizaka46', member: 'test-member', focus: 7 })
  })
})

describe('threadHash', () => {
  it('is the member-link form the hand-built deep links use', () => {
    expect(threadHash('nogizaka46', 'test-member')).toBe('#/talk/nogizaka46/test-member')
    expect(threadHash('nogizaka46', 'test-member', 42)).toBe(
      '#/talk/nogizaka46/test-member?msg=42',
    )
    expect(threadHash('sakurazaka46', '長嶋_凛桜')).toBe(
      `#/talk/sakurazaka46/${encodeURIComponent('長嶋_凛桜')}`,
    )
    /* same falsy rule as talkHash: no param for 0 */
    expect(threadHash('nogizaka46', 'test-member', 0)).toBe('#/talk/nogizaka46/test-member')
  })
})
