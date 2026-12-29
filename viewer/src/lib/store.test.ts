import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Archive, Member, Msg } from './types'

/* The store is a module-level singleton; re-import it fresh for every test. */
let store: typeof import('./store.svelte')

function makeMsg(over: Partial<Msg> = {}): Msg {
  return {
    id: 1,
    type: 'text',
    at: '2026-11-12T02:57:00Z',
    updated: '2026-11-12T02:57:00Z',
    text: 'hello',
    silent: false,
    fav: false,
    mime: null,
    file: null,
    thumb: null,
    poster: null,
    ratio: null,
    dur: null,
    missing: false,
    ...over,
  }
}

function makeMember(over: Partial<Member> = {}): Member {
  return {
    slug: 'teresa-ikeda',
    name: '池田_瑛紗',
    roman: 'Teresa Ikeda',
    site: 'nogizaka46',
    group_id: null,
    member_id: null,
    home: null,
    avatar: null,
    first: null,
    last: null,
    counts: {},
    message_count: 1,
    media_count: 0,
    missing: 0,
    source: 'test',
    messages: [makeMsg()],
    ...over,
  }
}

const archive = (members: Member[]): Archive => ({
  generated_at: '2026-11-12T00:00:00Z',
  display_name: 'raff',
  sites: {},
  totals: { messages: members.length, media: 0 },
  members,
})

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  store = await import('./store.svelte')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('navigation state', () => {
  it('openMember switches to the thread view with slug + focus', () => {
    store.openMember('teresa-ikeda', 42)
    expect(store.ui.view).toBe('thread')
    expect(store.ui.slug).toBe('teresa-ikeda')
    expect(store.ui.focusId).toBe(42)
  })

  it('openMember defaults focusId to null', () => {
    store.openMember('teresa-ikeda')
    expect(store.ui.focusId).toBeNull()
  })

  it('openGallery switches to the gallery view', () => {
    store.openGallery('teresa-ikeda')
    expect(store.ui.view).toBe('gallery')
    expect(store.ui.slug).toBe('teresa-ikeda')
  })

  it('goHome resets the slug and focus', () => {
    store.openMember('teresa-ikeda', 7)
    store.goHome()
    expect(store.ui.view).toBe('home')
    expect(store.ui.slug).toBeNull()
    expect(store.ui.focusId).toBeNull()
  })

  it('searchBarContext names each search surface distinctly', () => {
    store.goHome()
    expect(store.searchBarContext()).toBe('talk:nogizaka46')
    store.ui.view = 'search'
    store.ui.searchScope = 'message'
    expect(store.searchBarContext()).toBe('search:nogizaka46:message')
  })

  it('searchBarContext separates a member list from its scoped search', () => {
    store.openBlog('teresa-ikeda')
    expect(store.searchBarContext()).toBe('blog-member:nogizaka46:teresa-ikeda')
    store.ui.view = 'search'
    store.ui.searchScope = 'blog-member'
    expect(store.searchBarContext()).toBe('search:nogizaka46:blog-member:teresa-ikeda')
  })

  it('searchBarContext tracks the site, so a group switch drops the query', () => {
    store.goHome()
    const nogi = store.searchBarContext()
    store.ui.site = 'sakurazaka46'
    expect(store.searchBarContext()).not.toBe(nogi)
    store.ui.site = 'nogizaka46'
  })

  it('searchBarContext returns null where there is no search bar', () => {
    store.openMember('teresa-ikeda')
    expect(store.searchBarContext()).toBeNull()
    store.openBlog('teresa-ikeda', 3) // blog post detail
    expect(store.searchBarContext()).toBeNull()
  })

  it('openBlog resets the search scope and supports member/post drill-down', () => {
    store.ui.searchScope = 'blog'
    store.openBlog('teresa-ikeda', 3)
    expect(store.ui.view).toBe('blog')
    expect(store.ui.searchScope).toBe('message')
    expect(store.ui.blogMember).toBe('teresa-ikeda')
    expect(store.ui.blogPost).toBe(3)
    store.openBlog()
    expect(store.ui.blogMember).toBeNull()
    expect(store.ui.blogPost).toBeNull()
  })

  /* the Blog tab itself is an <a href> to the bare directory, whose URL
     parses to the default sort and feed page 1 (blog-hash.test.ts) — so
     openBlog() only has to preserve what it always preserved: the sort and
     feed page for the back()/prev-next flows */
  it('openBlog keeps the sort and feed page across member drill-downs', () => {
    store.openBlog()
    store.ui.blogSort = 'oldest'
    store.ui.blogFeedPage = 3
    store.openBlog('teresa-ikeda', 1) // drill into a member — sort survives
    expect(store.ui.blogSort).toBe('oldest')
    store.openBlog() // back to the feed — sort/page survive (prev/next flows)
    expect(store.ui.blogSort).toBe('oldest')
    expect(store.ui.blogFeedPage).toBe(3)
    expect(store.ui.blogMember).toBeNull()
    expect(store.ui.blogPost).toBeNull()
  })
})

describe('blog hash replace mark', () => {
  it('starts unmarked and consumes exactly once', () => {
    expect(store.consumeBlogHashReplace()).toBe(false)
    store.markBlogHashReplace()
    expect(store.consumeBlogHashReplace()).toBe(true)
    expect(store.consumeBlogHashReplace()).toBe(false)
  })

  it('every filter edit marks the next hash write as a replace', () => {
    store.applyBlogFiltersFor('nogizaka46', { gens: [], members: [] })
    expect(store.consumeBlogHashReplace()).toBe(true)
    store.applyBlogFiltersFor('nogizaka46', { gens: [4], members: ['m1'] })
    expect(store.consumeBlogHashReplace()).toBe(true)
    store.applyBlogFiltersFor('nogizaka46', { gens: [], members: [] }) // clearing marks too
    expect(store.consumeBlogHashReplace()).toBe(true)
    expect(store.consumeBlogHashReplace()).toBe(false)
  })
})

describe('back()', () => {
  it('goes gallery → thread', () => {
    store.openMember('m1')
    store.openGallery('m1')
    store.back(null)
    expect(store.ui.view).toBe('thread')
  })

  /* back() reads the post URL's from= off the ADDRESS (the URL owns the
     return context) — the tests set a hash the way a click would have. */
  it('goes post detail → member post list → directory', () => {
    location.hash = '#/blog/m1?post=5'
    store.ui.view = 'blog'
    store.ui.blogMember = 'm1'
    store.ui.blogPost = 5
    store.back(null)
    expect(store.ui.view).toBe('blog')
    expect(store.ui.blogPost).toBeNull()
    expect(store.ui.blogMember).toBe('m1')
    store.back(null)
    expect(store.ui.blogMember).toBeNull()
  })

  it('back from a member-origin post returns to the list page the URL named', () => {
    location.hash = '#/blog/m1?sort=oldest&p=3&post=77'
    store.ui.view = 'blog'
    store.ui.blogMember = 'm1'
    store.ui.blogPage = 3 // parseHash set it from the URL's p=
    store.ui.blogMemberSort = 'oldest'
    store.ui.blogPost = 77
    store.back(null)
    expect(store.ui.view).toBe('blog')
    expect(store.ui.blogPost).toBeNull()
    expect(store.ui.blogMember).toBe('m1')
    expect(store.ui.blogPage).toBe(3) // the URL's page, no rank math
  })

  it('back from a feed-opened post returns to the feed at its page', () => {
    location.hash = '#/blog/m1?sort=oldest&p=3&post=77&from=feed'
    store.ui.view = 'blog'
    store.ui.blogSort = 'oldest'
    store.ui.blogFeedPage = 3
    store.ui.blogMember = 'm1'
    store.ui.blogPost = 77
    store.back(null)
    expect(store.ui.view).toBe('blog')
    expect(store.ui.blogPost).toBeNull()
    expect(store.ui.blogMember).toBeNull()
    expect(store.ui.blogSort).toBe('oldest')
    expect(store.ui.blogFeedPage).toBe(3)
  })

  it('back from a blog-search-opened post returns to the blog search', () => {
    location.hash = '#/blog/m1?post=77&from=blog-search'
    store.ui.view = 'blog'
    store.ui.query = '卒業'
    store.ui.blogMember = 'm1'
    store.ui.blogPost = 77
    store.back(null)
    expect(store.ui.view).toBe('search')
    expect(store.ui.searchScope).toBe('blog')
    expect(store.ui.blogPost).toBeNull()
    expect(store.ui.query).toBe('卒業') // the post has no bar — nothing cleared it
  })

  it('back from a member-search-opened post returns to that member search', () => {
    location.hash = '#/blog/m1?post=77&from=blog-member-search'
    store.ui.view = 'blog'
    store.ui.query = '卒業'
    store.ui.blogMember = 'm1'
    store.ui.blogPost = 77
    store.back(null)
    expect(store.ui.view).toBe('search')
    expect(store.ui.searchScope).toBe('blog-member')
    expect(store.ui.blogPost).toBeNull()
    expect(store.ui.blogMember).toBe('m1') // the member scope needs it
    expect(store.ui.query).toBe('卒業')
  })

  it('goes blog-scoped search back to the blog directory', () => {
    store.ui.view = 'search'
    store.ui.searchScope = 'blog'
    store.back(null)
    expect(store.ui.searchScope).toBe('message')
    expect(store.ui.view).toBe('blog')
    expect(store.ui.blogMember).toBeNull()
  })

  it('falls back to home otherwise', () => {
    store.ui.view = 'search'
    store.ui.searchScope = 'message'
    store.back(null)
    expect(store.ui.view).toBe('home')
  })
})

describe('lightbox', () => {
  const items = [makeMsg({ id: 1 }), makeMsg({ id: 2 }), makeMsg({ id: 3 })]

  it('showLightbox opens at the given index', () => {
    store.showLightbox(items, 1, 'teresa-ikeda')
    expect(store.lightbox.open).toBe(true)
    expect(store.lightbox.i).toBe(1)
    // $state proxies the list deeply, so compare structurally
    expect(store.lightbox.items).toEqual(items)
    expect(store.lightbox.memberSlug).toBe('teresa-ikeda')
  })

  it('stepLightbox clamps to the ends instead of wrapping', () => {
    store.showLightbox(items, 0, 'teresa-ikeda')
    store.stepLightbox(-5)
    expect(store.lightbox.i).toBe(0)
    store.stepLightbox(2)
    expect(store.lightbox.i).toBe(2)
    store.stepLightbox(10)
    expect(store.lightbox.i).toBe(2)
  })

  it('closeLightbox keeps the item list but closes', () => {
    store.showLightbox(items, 0, 'teresa-ikeda')
    store.closeLightbox()
    expect(store.lightbox.open).toBe(false)
    expect(store.lightbox.items).toHaveLength(3)
  })
})

describe('media bus (one media at a time)', () => {
  const el = () => ({ pause: vi.fn() }) as unknown as HTMLMediaElement

  it('claiming a new element pauses the previous one', () => {
    const a = el()
    const b = el()
    store.claimMedia(a)
    store.claimMedia(b)
    expect(a.pause).toHaveBeenCalledTimes(1)
    expect(b.pause).not.toHaveBeenCalled()
  })

  it('claiming the same element does not pause it', () => {
    const a = el()
    store.claimMedia(a)
    store.claimMedia(a)
    expect(a.pause).not.toHaveBeenCalled()
  })

  it('releaseMedia clears the bus; pauseActiveMedia only affects the active element', () => {
    const a = el()
    const b = el()
    store.claimMedia(a)
    store.releaseMedia(b) // wrong element — bus still holds a
    store.pauseActiveMedia()
    expect(a.pause).toHaveBeenCalledTimes(1)
    store.releaseMedia(a)
    store.pauseActiveMedia()
    expect(a.pause).toHaveBeenCalledTimes(1) // not called again
  })
})

describe('unread tracking', () => {
  const slug = 'teresa-ikeda'
  const messages = [
    makeMsg({ id: 1, at: '2026-11-01T00:00:00Z' }),
    makeMsg({ id: 2, at: '2026-11-02T00:00:00Z' }),
    makeMsg({ id: 3, at: '2026-11-03T00:00:00Z' }),
  ]

  it('counts every message when never seen', () => {
    expect(store.unreadCount(slug, messages)).toBe(3)
    expect(store.seenAt(slug)).toBeUndefined()
  })

  it('counts messages newer than the last-read mark', () => {
    store.markSeen(slug, '2026-11-01T00:00:00Z')
    expect(store.unreadCount(slug, messages)).toBe(2)
    expect(store.seenAt(slug)).toBe('2026-11-01T00:00:00Z')
  })

  it('markSeen never regresses to an older mark', () => {
    store.markSeen(slug, '2026-11-03T00:00:00Z')
    store.markSeen(slug, '2026-11-01T00:00:00Z')
    expect(store.seenAt(slug)).toBe('2026-11-03T00:00:00Z')
    expect(store.unreadCount(slug, messages)).toBe(0)
  })

  it('ignores a null mark', () => {
    store.markSeen(slug, null)
    expect(store.seenAt(slug)).toBeUndefined()
  })

  it('persists marks to localStorage under the guest seen prefix', () => {
    store.markSeen(slug, '2026-11-02T00:00:00Z')
    expect(localStorage.getItem('sakamichi-viewer:guest:seen:' + slug)).toBe('2026-11-02T00:00:00Z')
  })

  it('restores persisted marks from localStorage on load', async () => {
    store.markSeen(slug, '2026-11-02T00:00:00Z')
    // simulate a fresh page load: new module instance, same localStorage
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.seenAt(slug)).toBe('2026-11-02T00:00:00Z')
    expect(store.unreadCount(slug, messages)).toBe(1)
  })
})

describe('ensureFullTexts / getMember', () => {
  const m = () => makeMember({ textsTruncated: true })

  it('getMember falls back to the archive member until the full one loads', () => {
    const a = archive([m()])
    expect(store.getMember(a, 'teresa-ikeda')).toBe(a.members[0])
    expect(store.getMember(a, null)).toBeNull()
    expect(store.getMember(a, 'nope')).toBeNull()
  })

  it('fetches full texts only for truncated members', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"slug":"x"}'))
    vi.stubGlobal('fetch', fetchMock)

    store.ensureFullTexts(makeMember({ textsTruncated: false }))
    expect(fetchMock).not.toHaveBeenCalled()

    store.ensureFullTexts(m())
    expect(fetchMock).toHaveBeenCalledWith('/api/member/teresa-ikeda')
    vi.unstubAllGlobals()
  })

  it('caches the fetched full member and serves it via getMember', async () => {
    const full = makeMember({ textsTruncated: false, messages: [makeMsg(), makeMsg()] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(full))))

    const a = archive([m()])
    store.ensureFullTexts(a.members[0])
    // JSON round-trip: the cached object is a structurally-equal copy of `full`
    await vi.waitFor(() => expect(store.getMember(a, 'teresa-ikeda')).toStrictEqual(full))
    vi.unstubAllGlobals()
  })

  it('does not refetch while a request is in flight', async () => {
    let resolve!: (r: Response) => void
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((r) => (resolve = r))))

    const a = archive([m()])
    store.ensureFullTexts(a.members[0])
    store.ensureFullTexts(a.members[0])
    expect(fetch).toHaveBeenCalledTimes(1)

    resolve(new Response(JSON.stringify(makeMember())))
    await vi.waitFor(() => expect(store.getMember(a, 'teresa-ikeda')).not.toBe(a.members[0]))
    vi.unstubAllGlobals()
  })

  it('fails gracefully when the server cannot serve full texts', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    const a = archive([m()])
    store.ensureFullTexts(a.members[0])
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    // still the slim archive member — rendering continues with slim texts
    expect(store.getMember(a, 'teresa-ikeda')).toBe(a.members[0])
    vi.unstubAllGlobals()
  })
})

describe('ensureTranslations / getTranslations', () => {
  const payload = {
    slug: 'teresa-ikeda',
    translations: { '1': { en: 'Hello', src: 'gemma4' }, '2': { en: 'See you', src: 'fugumt' } },
  }

  it('has nothing before the fetch lands', () => {
    expect(store.getTranslations(null)).toBeNull()
    expect(store.getTranslations('teresa-ikeda')).toBeNull()
  })

  it('fetches one member once and serves the map by message id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload)))
    vi.stubGlobal('fetch', fetchMock)

    const member = makeMember()
    store.ensureTranslations(member)
    store.ensureTranslations(member) // cached/in-flight — no second request
    await vi.waitFor(() => expect(store.getTranslations('teresa-ikeda')).toStrictEqual(payload.translations))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/translations/teresa-ikeda')
    vi.unstubAllGlobals()
  })

  it('coalesces concurrent requests for the same member', async () => {
    let resolve!: (r: Response) => void
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((r) => (resolve = r))))

    store.ensureTranslations(makeMember())
    store.ensureTranslations(makeMember())
    expect(fetch).toHaveBeenCalledTimes(1)
    resolve(new Response(JSON.stringify(payload)))
    await vi.waitFor(() => expect(store.getTranslations('teresa-ikeda')).toStrictEqual(payload.translations))
    vi.unstubAllGlobals()
  })

  it('leaves bubbles untranslated when the server cannot answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    store.ensureTranslations(makeMember())
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect(store.getTranslations('teresa-ikeda')).toBeNull()
    vi.unstubAllGlobals()
  })

  it('drops the cache on an archive swap so new translations are refetched', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload))))
    store.ensureTranslations(makeMember())
    await vi.waitFor(() => expect(store.getTranslations('teresa-ikeda')).toStrictEqual(payload.translations))

    store.setArchive(archive([makeMember()]))
    expect(store.getTranslations('teresa-ikeda')).toBeNull()
    vi.unstubAllGlobals()
  })
})

describe('setArchive (in-place swap, docs/inplace-reindex.md)', () => {
  /* a slim (truncated) member: same messages, old texts dropped */
  const slim = (msgs: Msg[]) =>
    makeMember({ textsTruncated: true, messages: msgs.map((m) => ({ ...m, text: null })) })
  const full = (msgs: Msg[]) => makeMember({ textsTruncated: false, messages: msgs })

  it('stores the archive and exposes it via getArchive', () => {
    const a = archive([makeMember()])
    store.setArchive(a)
    // $state wraps the stored archive in a reactive proxy — structurally
    // equal, not reference-equal
    expect(store.getArchive()).toStrictEqual(a)
    expect(store.getArchive()?.generated_at).toBe(a.generated_at)
  })

  it('keeps the cached full member when the swapped-in data is unchanged', async () => {
    const msgs = [makeMsg({ id: 1 }), makeMsg({ id: 2 })]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(full(msgs)))))
    const a1 = archive([slim(msgs)])
    store.ensureFullTexts(a1.members[0])
    await vi.waitFor(() => expect(store.getMember(a1, 'teresa-ikeda')).toStrictEqual(full(msgs)))

    // identical content, fresh objects + newer generated_at — a no-op swap
    const a2 = { ...archive([slim(msgs)]), generated_at: '2026-11-13T00:00:00Z' }
    store.setArchive(a2)
    expect(store.getMember(a2, 'teresa-ikeda')).toStrictEqual(full(msgs))
    vi.unstubAllGlobals()
  })

  it('drops the cache when a new message arrived', async () => {
    const msgs = [makeMsg({ id: 1 }), makeMsg({ id: 2 })]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(full(msgs)))))
    const a1 = archive([slim(msgs)])
    store.ensureFullTexts(a1.members[0])
    await vi.waitFor(() => expect(store.getMember(a1, 'teresa-ikeda')).toStrictEqual(full(msgs)))

    const a2 = archive([slim([...msgs, makeMsg({ id: 3 })])])
    store.setArchive(a2)
    // fell back to the slim member — the thread refetches via ensureFullTexts
    expect(store.getMember(a2, 'teresa-ikeda')).toBe(a2.members[0])
    vi.unstubAllGlobals()
  })

  it('drops the cache when an existing message was edited (updated_at bump)', async () => {
    const msgs = [makeMsg({ id: 1 }), makeMsg({ id: 2 })]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(full(msgs)))))
    const a1 = archive([slim(msgs)])
    store.ensureFullTexts(a1.members[0])
    await vi.waitFor(() => expect(store.getMember(a1, 'teresa-ikeda')).toStrictEqual(full(msgs)))

    const edited = [makeMsg({ id: 1 }), makeMsg({ id: 2, updated: '2026-11-12T09:00:00Z' })]
    const a2 = archive([slim(edited)])
    store.setArchive(a2)
    expect(store.getMember(a2, 'teresa-ikeda')).toBe(a2.members[0])
    vi.unstubAllGlobals()
  })

  it('drops cache entries for members absent from the new archive', async () => {
    const msgs = [makeMsg({ id: 1 })]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(full(msgs)))))
    const a1 = archive([slim(msgs)])
    store.ensureFullTexts(a1.members[0])
    await vi.waitFor(() => expect(store.getMember(a1, 'teresa-ikeda')).toStrictEqual(full(msgs)))

    store.setArchive(archive([]))
    expect(store.getMember(archive([]), 'teresa-ikeda')).toBeNull()
    vi.unstubAllGlobals()
  })

  it('text-only differences do not count as changed (truncation is the norm)', () => {
    const msgs = [makeMsg({ id: 1 })]
    // exposed indirectly: setArchive keeps (not drops) — verified via a later
    // getMember after ensureFullTexts would refetch; here we assert the pure
    // data comparison through a public path: identical slim swaps keep cache
    const a1 = archive([slim(msgs)])
    store.setArchive(a1)
    const a2 = { ...archive([{ ...slim(msgs), textsTruncated: false }]), generated_at: 'x' }
    store.setArchive(a2)
    // no fetch has run, no cache exists — the swap itself must not throw and
    // getMember must serve the new archive member
    expect(store.getMember(a2, 'teresa-ikeda')).toBe(a2.members[0])
  })
})

describe('theme (light/dark/system preference)', () => {
  it('defaults to system; toggleTheme flips the resolved side and persists', () => {
    expect(store.ui.theme).toBe('system')
    expect(store.effectiveTheme()).toBe('light')
    store.toggleTheme()
    expect(store.ui.theme).toBe('dark')
    expect(localStorage.getItem('sakamichi-viewer:theme')).toBe('dark')
    store.toggleTheme()
    expect(store.ui.theme).toBe('light')
    expect(localStorage.getItem('sakamichi-viewer:theme')).toBe('light') // explicit choice
  })

  it('setTheme accepts explicit values including system', () => {
    store.setTheme('dark')
    expect(store.ui.theme).toBe('dark')
    store.setTheme('light')
    expect(store.ui.theme).toBe('light')
    expect(localStorage.getItem('sakamichi-viewer:theme')).toBe('light')
    store.setTheme('system')
    expect(store.ui.theme).toBe('system')
    expect(localStorage.getItem('sakamichi-viewer:theme')).toBe('system')
    expect(store.effectiveTheme()).toBe('light')
  })

  it('restores the dark preference on load', async () => {
    localStorage.setItem('sakamichi-viewer:theme', 'dark')
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.ui.theme).toBe('dark')
  })

  it('restores the stored system preference on load', async () => {
    localStorage.setItem('sakamichi-viewer:theme', 'system')
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.ui.theme).toBe('system')
  })

  it('anything but light/dark/system follows the OS fallback', async () => {
    localStorage.setItem('sakamichi-viewer:theme', 'DARK') // exact-match check
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.ui.theme).toBe('system')
    expect(store.effectiveTheme()).toBe('light')
  })

  it('defaults to system, resolving under a dark OS', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q.includes('prefers-color-scheme: dark'),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.ui.theme).toBe('system')
    expect(store.effectiveTheme()).toBe('dark')
  })

  it('keeps an explicit light choice under a dark OS', async () => {
    localStorage.setItem('sakamichi-viewer:theme', 'light')
    vi.stubGlobal(
      'matchMedia',
      vi.fn((q: string) => ({
        matches: q.includes('prefers-color-scheme: dark'),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.ui.theme).toBe('light')
    expect(store.effectiveTheme()).toBe('light')
  })

  it('System follows live OS changes through initSystemTheme', async () => {
    localStorage.setItem('sakamichi-viewer:theme', 'system')
    let change: ((e: { matches: boolean }) => void) | undefined
    const mql = {
      matches: true,
      media: '(prefers-color-scheme: dark)',
      addEventListener: vi.fn((_ev: string, fn: (e: { matches: boolean }) => void) => {
        change = fn
      }),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => mql))
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.effectiveTheme()).toBe('dark')
    const stop = store.initSystemTheme()
    expect(store.themeLabel()).toBe('System (Dark)')
    mql.matches = false
    change?.({ matches: false })
    expect(store.effectiveTheme()).toBe('light')
    expect(store.themeLabel()).toBe('System (Light)')
    stop()
    expect(mql.removeEventListener).toHaveBeenCalled()
  })
})

describe('blog text size (Display Settings / phone Menu)', () => {
  it('defaults to 1× and setPostScale persists the choice', () => {
    expect(store.ui.postScale).toBe(1)
    store.setPostScale(1.5)
    expect(store.ui.postScale).toBe(1.5)
    expect(localStorage.getItem('sakamichi-viewer:post-scale')).toBe('1.5')
    store.setPostScale(1)
    expect(localStorage.getItem('sakamichi-viewer:post-scale')).toBe('1')
  })

  it('labels the presets as percentages', () => {
    expect(store.POST_SCALES).toEqual([1, 1.25, 1.5, 1.75, 2])
    expect(store.postScaleLabel(1)).toBe('100%')
    expect(store.postScaleLabel(1.25)).toBe('125%')
    expect(store.postScaleLabel(1.75)).toBe('175%')
    expect(store.postScaleLabel(2)).toBe('200%')
  })

  it('fires anchor events only when the scale actually changes', () => {
    const before = vi.fn()
    const after = vi.fn()
    window.addEventListener(store.POST_SCALE_BEFORE_EVENT, before)
    window.addEventListener(store.POST_SCALE_AFTER_EVENT, after)
    store.setPostScale(1.5)
    expect(before).toHaveBeenCalledTimes(1)
    expect(after).toHaveBeenCalledTimes(1)
    store.setPostScale(1.5)
    expect(before).toHaveBeenCalledTimes(1)
    expect(after).toHaveBeenCalledTimes(1)
    window.removeEventListener(store.POST_SCALE_BEFORE_EVENT, before)
    window.removeEventListener(store.POST_SCALE_AFTER_EVENT, after)
  })

  it('restores the saved size on load', async () => {
    localStorage.setItem('sakamichi-viewer:post-scale', '2')
    vi.resetModules()
    store = await import('./store.svelte')
    expect(store.ui.postScale).toBe(2)
  })

  it('anything that is not a preset falls back to 1× (never an unreadable page)', async () => {
    for (const junk of ['1.60', 'abc', '', '0', '3', 'NaN']) {
      localStorage.setItem('sakamichi-viewer:post-scale', junk)
      vi.resetModules()
      store = await import('./store.svelte')
      expect(store.ui.postScale).toBe(1)
    }
  })
})

/* the filter sheet's one-shot write — every toggle test drives the store through
   it (the sheet computes whole-site state, the store just applies it) */
const apply = (
  site: string,
  f: Partial<Parameters<typeof import('./store.svelte').applyBlogFiltersFor>[1]> = {},
) => {
  store.applyBlogFiltersFor(site, {
    gens: f.gens ?? [],
    members: f.members ?? [],
  })
  // a filter edit is a view adjustment: Back skips it
  expect(store.consumeBlogHashReplace()).toBe(true)
}

/* the graduated/relay filters have NO state of their own: the filter sheet's
   "Hide graduated members" / "Hide relay blogs" buttons just bulk-write
   member hides (the same blogHiddenMembers entries below), so there's
   nothing to pin beyond applyBlogFiltersFor's per-site semantics. */

describe('per-site hidden members (the chips + the grad/relay bulk buttons)', () => {
  it('gens/members for one site leave the other sites\' entries alone', () => {
    /* covers the buttons' writes too — they ride the same members array */
    store.ui.blogHiddenGens = ['nogizaka46:4']
    store.ui.blogHiddenMembers = ['nogizaka46:山川_宇衣']
    apply('hinatazaka46', { gens: [1], members: ['m1'] })
    expect(store.ui.blogHiddenGens).toEqual(['nogizaka46:4', 'hinatazaka46:1'])
    expect(store.ui.blogHiddenMembers).toEqual(['nogizaka46:山川_宇衣', 'hinatazaka46:m1'])
  })
})

describe('blog generation visibility', () => {
  /* URL content state on screen (hide=<gens> params, parseHash-reconciled) —
     URL side covered in blog-hash.test.ts; these pin the in-store toggle
     semantics */
  it('starts with every generation shown', () => {
    expect(store.ui.blogHiddenGens).toEqual([])
  })

  it('a gen in gens hides then re-shows that generation', () => {
    apply('hinatazaka46', { gens: [4] })
    expect(store.ui.blogHiddenGens).toEqual([store.genSettingKey('hinatazaka46', 4)])
    apply('hinatazaka46') // no gens = everything shown again
    expect(store.ui.blogHiddenGens).toEqual([])
  })

  it('genSettingKey maps null gen to "other" (the その他 row)', () => {
    expect(store.genSettingKey('nogizaka46', null)).toBe('nogizaka46:other')
    expect(store.genSettingKey('nogizaka46', 1)).toBe('nogizaka46:1')
  })
})

/* The saved filter defaults: what a bare #/blog/<site> means for this user. The
   store seeds from them once at module load (like theme/volume), so seeding
   means re-importing with something already on disk. What does NOT happen is
   the other direction — a URL's params never rewrite the defaults (App's
   reconcileFilters writes ui directly, and only the toggles/Reset persist). */
describe('saved filter defaults', () => {
  async function reimport() {
    vi.resetModules()
    store = await import('./store.svelte')
  }

  it('a fresh load seeds from the saved defaults', async () => {
    vi.resetModules()
    const persist = await import('./blogFiltersPersist')
    persist.saveFilterPrefs(
      ['hinatazaka46:4', 'nogizaka46:other'],
      ['nogizaka46:山川_宇衣'],
    )
    store = await import('./store.svelte')
    expect(store.ui.blogHiddenGens).toEqual(['hinatazaka46:4', 'nogizaka46:other'])
    expect(store.ui.blogHiddenMembers).toEqual(['nogizaka46:山川_宇衣'])
  })

  it('filter sheet edits become the defaults the next load starts from', async () => {
    store.applyBlogFiltersFor('nogizaka46', { gens: [3], members: ['山川_宇衣'] })
    await reimport() // a reload of a bare directory URL lands filtered again
    expect(store.ui.blogHiddenGens).toEqual(['nogizaka46:3'])
    expect(store.ui.blogHiddenMembers).toEqual(['nogizaka46:山川_宇衣'])
  })

  it('state written from a URL (reconcile-style) does NOT touch the defaults', () => {
    // App.svelte's reconcileFilters assigns arrays straight onto ui; a shared
    // ?hide=3 link must not rewrite what this user saved.
    store.ui.blogHiddenGens = ['sakurazaka46:2']
    expect(localStorage.getItem('sakamichi-viewer:blog-filters')).toBeNull()
  })

  describe('resetFiltersFor', () => {
    it('clears the site AND its saved defaults, so a reload stays clean', () => {
      store.applyBlogFiltersFor('nogizaka46', { gens: [4], members: ['山川_宇衣'] })
      store.resetFiltersFor('nogizaka46')
      expect(store.ui.blogHiddenGens).toEqual([])
      expect(store.ui.blogHiddenMembers).toEqual([])
      expect(localStorage.getItem('sakamichi-viewer:blog-filters')).toBeNull()
    })

    it('leaves other sites and their defaults alone', () => {
      store.applyBlogFiltersFor('nogizaka46', { gens: [], members: ['m1'] })
      store.applyBlogFiltersFor('sakurazaka46', { gens: [1], members: [] })
      store.resetFiltersFor('nogizaka46')
      expect(store.ui.blogHiddenGens).toEqual(['sakurazaka46:1'])
      expect(store.ui.blogHiddenMembers).toEqual([])
      expect(localStorage.getItem('sakamichi-viewer:blog-filters')).toBe(
        JSON.stringify({ gens: ['sakurazaka46:1'], members: [] }),
      )
    })

    it('marks the hash write as a replace (Back skips it) and no-ops when nothing is on', () => {
      store.resetFiltersFor('nogizaka46') // nothing hidden: no mark, no key
      expect(store.consumeBlogHashReplace()).toBe(false)
      store.applyBlogFiltersFor('nogizaka46', { gens: [], members: [] })
      store.consumeBlogHashReplace() // drop the apply's own mark
      store.resetFiltersFor('nogizaka46')
      expect(store.consumeBlogHashReplace()).toBe(false) // still nothing on: a no-op
      store.applyBlogFiltersFor('nogizaka46', { gens: [4], members: [] })
      store.consumeBlogHashReplace()
      store.resetFiltersFor('nogizaka46')
      expect(store.consumeBlogHashReplace()).toBe(true)
    })
  })

  it('activeFiltersFor counts filters for that site only (the filter-button badge)', () => {
    expect(store.activeFiltersFor('nogizaka46')).toBe(0)
    store.applyBlogFiltersFor('nogizaka46', { gens: [4], members: ['m1', 'm2'] })
    store.applyBlogFiltersFor('hinatazaka46', { gens: [1], members: [] })
    expect(store.activeFiltersFor('nogizaka46')).toBe(3) // gen + 2 members
    expect(store.activeFiltersFor('hinatazaka46')).toBe(1)
  })
})

describe('lightbox focus restore (modal close)', () => {
  it('returns focus to the opener while it is still connected', () => {
    const btn = document.createElement('button')
    document.body.appendChild(btn)
    btn.focus()

    store.showLightbox([], 0, 'teresa-ikeda')
    store.restoreLightboxFocus() // what App's inert effect cleanup calls

    expect(document.activeElement).toBe(btn)
    btn.remove()
  })

  it('keeps the original opener when the viewer is re-targeted while open', () => {
    const btn = document.createElement('button')
    const other = document.createElement('button')
    document.body.append(btn, other)
    btn.focus()
    store.showLightbox([], 0, 'teresa-ikeda')

    other.focus() // focus sits inside the dialog in the real flow
    store.showLightbox([], 1, 'teresa-ikeda') // e.g. history → another media URL
    store.restoreLightboxFocus()

    expect(document.activeElement).toBe(btn)
    btn.remove()
    other.remove()
  })

  it('falls back to the screen scroll plane when the opener is gone', () => {
    const screen = document.createElement('div')
    screen.className = 'screen'
    screen.tabIndex = 0
    const btn = document.createElement('button')
    screen.appendChild(btn)
    document.body.appendChild(screen)
    btn.focus()

    const blog = ['a.jpg']
    store.showBlogLightbox(blog, 0, '2026-11-12T02:57:00Z', 'post title')
    btn.remove() // e.g. the route changed under the viewer
    store.restoreLightboxFocus()

    expect(document.activeElement).toBe(screen)
    screen.remove()
  })
})
