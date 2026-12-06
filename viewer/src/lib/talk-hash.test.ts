import { describe, expect, it } from 'vitest'

import { parseTalkHash, talkHash, threadHash, type TalkUrlState } from './talk-hash'

/* parseTalkHash + talkHash: the talk tab's URL contract, extracted from
   App.svelte with no shape change. The round-trip tests below are the safety
   net the old `#/${view}/…` template provided implicitly. */

const base: TalkUrlState = {
  site: 'nogizaka46',
  view: 'home',
  slug: null,
  focus: null,
}

describe('parseTalkHash', () => {
  it('a bare hash reads as the site-less talk directory', () => {
    /* App verifies the site key against archive.sites, so an unnamed (or
       unknown) site is state, not a parse error */
    for (const h of ['', '#/', '#/talk', '#/talk/']) {
      expect(parseTalkHash(h)).toEqual({ kind: 'home', site: null })
    }
  })

  it('reads the site directory', () => {
    expect(parseTalkHash('#/talk/nogizaka46')).toEqual({
      kind: 'home',
      site: 'nogizaka46',
    })
    /* extra segments are the parser's business only when they name a screen;
       App's site check decides whether the route is real */
    expect(parseTalkHash('#/talk/nogizaka46/junk')).toMatchObject({
      kind: 'home',
      site: 'nogizaka46',
    })
  })

  it('reads a thread and its message focus, percent-decoded', () => {
    expect(parseTalkHash('#/thread/長嶋_凛桜')).toEqual({
      kind: 'thread',
      slug: '長嶋_凛桜',
      focus: null,
    })
    expect(
      parseTalkHash('#/thread/%E9%95%B7%E5%B6%8B_%E5%87%9B%E6%A1%9C/42'),
    ).toEqual({ kind: 'thread', slug: '長嶋_凛桜', focus: 42 })
    /* missing member segment: slugless, App's archive lookup rejects it */
    expect(parseTalkHash('#/thread')).toEqual({ kind: 'thread', slug: null, focus: null })
  })

  it('junk focus degrades to NaN, like the pre-extraction parser', () => {
    const r = parseTalkHash('#/thread/m1/abc')
    expect(r).toMatchObject({ kind: 'thread', slug: 'm1' })
    expect(Number.isNaN((r as { focus: number }).focus)).toBe(true)
  })

  it('reads gallery and the media overlay', () => {
    expect(parseTalkHash('#/gallery/m1')).toEqual({ kind: 'gallery', slug: 'm1' })
    expect(parseTalkHash('#/gallery')).toEqual({ kind: 'gallery', slug: null })
    expect(parseTalkHash('#/media/m1/7')).toEqual({ kind: 'media', slug: 'm1', focus: 7 })
    /* a media route without an item id: App opens no lightbox and shows the
       thread behind it, same as before */
    expect(parseTalkHash('#/media/m1')).toEqual({ kind: 'media', slug: 'm1', focus: null })
  })

  it('returns null for sections it does not own', () => {
    for (const h of [
      '#/blog/nogizaka46',
      '#/blog/%E4%BA%94%E7%99%BE%E5%9F%8E_%E8%8C%89%E5%AE%AE',
      '#/search',
      '#/member-search/m1',
      '#/blog-search',
      '#/blog-member-search/%E4%BA%94%E7%99%BE%E5%9F%8E_%E8%8C%89%E5%AE%AE',
      '#/misplaced',
    ])
      expect(parseTalkHash(h)).toBeNull()
  })
})

describe('talkHash', () => {
  it('serializes the site directory', () => {
    expect(talkHash(base)).toBe('#/talk/nogizaka46')
    expect(talkHash({ ...base, site: 'sakurazaka46' })).toBe('#/talk/sakurazaka46')
  })

  it('serializes thread, focus and gallery with the member path-encoded', () => {
    expect(talkHash({ ...base, view: 'thread', slug: 'm1' })).toBe('#/thread/m1')
    expect(talkHash({ ...base, view: 'thread', slug: 'm1', focus: 42 })).toBe('#/thread/m1/42')
    expect(talkHash({ ...base, view: 'thread', slug: '長嶋_凛桜' })).toBe(
      `#/thread/${encodeURIComponent('長嶋_凛桜')}`,
    )
    expect(talkHash({ ...base, view: 'gallery', slug: 'm1' })).toBe('#/gallery/m1')
  })

  it('the open message lightbox owns the address, whatever screen is behind', () => {
    expect(
      talkHash({ ...base, view: 'gallery', slug: 'm1', media: { slug: 'm1', id: 7 } }),
    ).toBe('#/media/m1/7')
    expect(talkHash({ ...base, view: 'thread', slug: 'm1', media: { slug: 'm1', id: 9 } })).toBe(
      '#/media/m1/9',
    )
    /* the pre-extraction template also emitted an empty member segment for an
       unknown opener slug */
    expect(talkHash({ ...base, media: { slug: null, id: 7 } })).toBe('#/media//7')
  })

  it('never emits a focus through a falsy id (0 / NaN), matching the template', () => {
    expect(talkHash({ ...base, view: 'thread', slug: 'm1', focus: 0 })).toBe('#/thread/m1')
    expect(talkHash({ ...base, view: 'thread', slug: 'm1', focus: Number.NaN })).toBe(
      '#/thread/m1',
    )
  })

  it('round-trips every shape the app produces', () => {
    const states: TalkUrlState[] = [
      base,
      { ...base, view: 'thread', slug: 'm1' },
      { ...base, view: 'thread', slug: '長嶋_凛桜', focus: 42 },
      { ...base, view: 'gallery', slug: 'm1' },
    ]
    for (const s of states) {
      const r = parseTalkHash(talkHash(s))
      if (s.view === 'home') expect(r).toEqual({ kind: 'home', site: s.site })
      else if (s.view === 'thread')
        expect(r).toEqual({ kind: 'thread', slug: s.slug, focus: s.focus })
      else expect(r).toEqual({ kind: 'gallery', slug: s.slug })
    }
    expect(parseTalkHash(talkHash({ ...base, media: { slug: 'm1', id: 7 } }))).toEqual({
      kind: 'media',
      slug: 'm1',
      focus: 7,
    })
  })
})

describe('threadHash', () => {
  it('is the member-link form the hand-built deep links use', () => {
    expect(threadHash('m1')).toBe('#/thread/m1')
    expect(threadHash('m1', 42)).toBe('#/thread/m1/42')
    expect(threadHash('長嶋_凛桜')).toBe(`#/thread/${encodeURIComponent('長嶋_凛桜')}`)
    /* same falsy rule as talkHash: no segment for 0 */
    expect(threadHash('m1', 0)).toBe('#/thread/m1')
  })
})
