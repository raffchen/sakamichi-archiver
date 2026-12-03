import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { encodeRanges, decodeRanges, READ_PCT } from './blogRead.svelte'

/* Blog read/unread state is module-level $state seeded from localStorage at
   import; re-import it fresh for every test so tests can't leak reads into
   each other (same pattern as mediaPersist.test). Persistence round-trips
   re-import a SECOND time after a mutation to simulate a reload. */
let br: typeof import('./blogRead.svelte')

beforeEach(async () => {
  /* storage is read once at import — clear it BEFORE the fresh import, or
     the previous test's writes leak into this one's module state */
  localStorage.clear()
  vi.resetModules()
  br = await import('./blogRead.svelte')
})

afterEach(() => {
  vi.useRealTimers()
})

const stored = () => {
  const raw = localStorage.getItem('sakamichi-viewer:blog-read')
  return raw ? JSON.parse(raw) : null
}

describe('range codec', () => {
  it('round-trips sorted ids through compressed ranges', () => {
    const ids = [1, 2, 3, 7, 9, 10, 11, 200]
    expect(encodeRanges(ids)).toBe('1-3,7,9-11,200')
    expect(decodeRanges(encodeRanges(ids))).toEqual(ids)
  })

  it('encodeRanges collapses singletons and sorts input', () => {
    expect(encodeRanges([5, 1, 5, 3])).toBe('1,3,5')
  })

  it('decodeRanges skips junk segments and absurd ranges instead of throwing', () => {
    expect(decodeRanges('4-6, garbage, 99-1, 8, 1-99999999')).toEqual([4, 5, 6, 8])
    expect(decodeRanges('')).toEqual([])
  })
})

describe('read state', () => {
  it('nothing stored = every post unread', () => {
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(false)
    expect(br.blogUnreadCount('山川_宇衣', 300)).toBe(300)
  })

  it('mark read / unread round-trips and persists as ranges', () => {
    br.markBlogRead('山川_宇衣', 102301)
    br.markBlogRead('山川_宇衣', 102305)
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(true)
    expect(br.blogReadCount('山川_宇衣', 300)).toBe(2)
    expect(br.blogUnreadCount('山川_宇衣', 300)).toBe(298)
    expect(stored().members['山川_宇衣'].r).toBe('102301,102305')

    br.markBlogUnread('山川_宇衣', 102301)
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(false)
    expect(br.blogReadCount('山川_宇衣', 300)).toBe(1)
  })

  it('members are independent, and untouched members stay out of storage', () => {
    br.markBlogRead('山川_宇衣', 1)
    br.markBlogRead('小林由依', 2)
    expect(br.isBlogRead('山川_宇衣', 2)).toBe(false)
    expect(br.isBlogRead('小林由依', 1)).toBe(false)
    expect(Object.keys(stored().members)).toEqual(['山川_宇衣', '小林由依'])
  })

  it('marking a read post read again is a no-op; unmarking an unread one too', () => {
    br.markBlogRead('山川_宇衣', 1)
    br.markBlogRead('山川_宇衣', 1)
    expect(br.blogReadCount('山川_宇衣', 10)).toBe(1)
    br.markBlogUnread('山川_宇衣', 2) // never read
    expect(br.blogReadCount('山川_宇衣', 10)).toBe(1)
    expect(stored().members['山川_宇衣'].r).toBe('1')
  })

  it('new posts (ids never seen) read as unread without any bookkeeping', () => {
    br.markAllBlogRead('山川_宇衣')
    expect(br.isBlogRead('山川_宇衣', 99999999)).toBe(true) // wildcard
    // (the "new post arrives" case is the NON-wildcard path below)
    br.markBlogRead('小林由依', 1)
    expect(br.isBlogRead('小林由依', 2)).toBe(false)
  })
})

describe('id type normalization (wire ids are strings, ui.blogPost is a number)', () => {
  it('a post read under a NUMBER id shows read when the list asks with a STRING', () => {
    br.markBlogRead('山川_宇衣', 51687) // how the post view records it (ui.blogPost)
    expect(br.isBlogRead('山川_宇衣', '51687')).toBe(true) // how list rows ask (e.id on the wire)
    expect(br.blogReadCount('山川_宇衣', 10)).toBe(1)
  })

  it('and the mirror image: string-marked, number-queried', () => {
    br.markBlogRead('山川_宇衣', '51687')
    expect(br.isBlogRead('山川_宇衣', 51687)).toBe(true)
  })

  it('unread works across both forms too', () => {
    br.markBlogRead('山川_宇衣', 51687)
    br.markBlogUnread('山川_宇衣', '51687')
    expect(br.isBlogRead('山川_宇衣', 51687)).toBe(false)
  })

  it('progress recorded from the post view is found by string-id rows', () => {
    br.setBlogProgress('山川_宇衣', 51687, 40)
    expect(br.blogProgress('山川_宇衣', '51687')).toBe(40)
  })

  it('junk ids (NaN) never match anything', () => {
    br.markBlogRead('山川_宇衣', Number('nope'))
    expect(br.blogReadCount('山川_宇衣', 10)).toBe(0)
    expect(br.isBlogRead('山川_宇衣', Number('nope'))).toBe(false)
  })
})

describe('scroll-depth progress', () => {
  it('records depth below the read threshold and reports it for resume', () => {
    br.setBlogProgress('山川_宇衣', 102301, 47)
    expect(br.blogProgress('山川_宇衣', 102301)).toBe(47)
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(false)
    expect(br.blogUnreadCount('山川_宇衣', 10)).toBe(10) // in-progress still counts unread
  })

  it('sub-1% depths are treated as untouched', () => {
    br.setBlogProgress('山川_宇衣', 102301, 0.4)
    expect(br.blogProgress('山川_宇衣', 102301)).toBeNull()
    expect(stored()?.members['山川_宇衣']?.p).toBeUndefined()
  })

  it(`reaching ${READ_PCT}% marks the post read and drops its progress entry`, () => {
    br.setBlogProgress('山川_宇衣', 102301, 90)
    br.setBlogProgress('山川_宇衣', 102301, READ_PCT)
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(true)
    expect(br.blogProgress('山川_宇衣', 102301)).toBeNull()
    expect(stored().members['山川_宇衣'].r).toBe('102301')
  })

  it('manual mark unread resets progress so the post starts fresh', () => {
    br.setBlogProgress('山川_宇衣', 102301, 60)
    br.markBlogUnread('山川_宇衣', 102301)
    expect(br.blogProgress('山川_宇衣', 102301)).toBeNull()
  })

  it('manual mark read clears a stale progress entry', () => {
    br.setBlogProgress('山川_宇衣', 102301, 60)
    br.markBlogRead('山川_宇衣', 102301)
    expect(br.blogProgress('山川_宇衣', 102301)).toBeNull()
  })

  it('coalesces scroll updates into one storage write per quiet 400ms', async () => {
    vi.useFakeTimers()
    br.setBlogProgress('山川_宇衣', 102301, 10)
    br.setBlogProgress('山川_宇衣', 102301, 20)
    br.setBlogProgress('山川_宇衣', 102301, 30)
    expect(stored()?.members['山川_宇衣']?.p?.['102301']).toBeUndefined() // not yet
    vi.advanceTimersByTime(400)
    expect(stored().members['山川_宇衣'].p['102301']).toBe(30)
  })

  it('explicit read/unread actions save immediately, not debounced', () => {
    br.setBlogProgress('山川_宇衣', 102301, 10) // arms a pending debounced save
    br.markBlogRead('山川_宇衣', 102305)
    expect(stored().members['山川_宇衣'].r).toBe('102305')
  })
})

describe('mark all read (wildcard)', () => {
  it('reads every post without knowing the ids, counting against the total', () => {
    br.markAllBlogRead('山川_宇衣')
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(true)
    expect(br.isBlogRead('山川_宇衣', 88888888)).toBe(true)
    expect(br.blogReadCount('山川_宇衣', 300)).toBe(300)
    expect(br.blogUnreadCount('山川_宇衣', 300)).toBe(0)
    expect(stored().members['山川_宇衣'].r).toBe('*')
  })

  it('clears the member\'s in-progress entries', () => {
    br.setBlogProgress('山川_宇衣', 102301, 40)
    br.markAllBlogRead('山川_宇衣')
    expect(br.blogProgress('山川_宇衣', 102301)).toBeNull()
  })

  it('mark unread afterwards becomes an exact exception, not a broken wildcard', () => {
    br.markAllBlogRead('山川_宇衣')
    br.markBlogUnread('山川_宇衣', 102301)
    expect(br.isBlogRead('山川_宇衣', 102301)).toBe(false)
    expect(br.isBlogRead('山川_宇衣', 102305)).toBe(true)
    expect(br.blogReadCount('山川_宇衣', 300)).toBe(299)
    expect(br.blogUnreadCount('山川_宇衣', 300)).toBe(1)
    expect(stored().members['山川_宇衣'].u).toBe('102301')

    br.markBlogRead('山川_宇衣', 102301) // exception retracts
    expect(br.blogReadCount('山川_宇衣', 300)).toBe(300)
    expect(stored().members['山川_宇衣'].u).toBeUndefined()
  })
})

describe('aggregate stats', () => {
  it('blogReadStats sums read/total across members', () => {
    br.markBlogRead('a', 1)
    br.markBlogRead('a', 2)
    br.markAllBlogRead('b')
    expect(br.blogReadStats([{ key: 'a', count: 10 }, { key: 'b', count: 5 }])).toEqual({
      read: 7,
      total: 15,
    })
  })
})

describe('persistence', () => {
  it('state survives a simulated reload (fresh module import from storage)', async () => {
    br.setBlogProgress('山川_宇衣', 102301, 55) // still pending its debounced write…
    br.markBlogRead('山川_宇衣', 102305) // …but this immediate write flushes it too
    br.markAllBlogRead('小林由依')

    vi.resetModules()
    const reloaded = await import('./blogRead.svelte')
    expect(reloaded.isBlogRead('山川_宇衣', 102305)).toBe(true)
    expect(reloaded.isBlogRead('山川_宇衣', 102301)).toBe(false)
    expect(reloaded.blogProgress('山川_宇衣', 102301)).toBe(55)
    expect(reloaded.blogReadCount('小林由依', 42)).toBe(42)
  })

  it('junk on disk falls back to all-unread instead of throwing', async () => {
    localStorage.setItem('sakamichi-viewer:blog-read', 'not json')
    vi.resetModules()
    const reloaded = await import('./blogRead.svelte')
    expect(reloaded.blogUnreadCount('山川_宇衣', 10)).toBe(10)

    localStorage.setItem(
      'sakamichi-viewer:blog-read',
      JSON.stringify({ v: 1, members: { a: { r: 7 }, b: { r: '1', p: { x: 'y' } } } }),
    )
    vi.resetModules()
    const reloaded2 = await import('./blogRead.svelte')
    expect(reloaded2.isBlogRead('a', 1)).toBe(false) // non-string r dropped
    expect(reloaded2.isBlogRead('b', 1)).toBe(true) // good entry survives
  })

  it('out-of-range progress entries are dropped on load', async () => {
    localStorage.setItem(
      'sakamichi-viewer:blog-read',
      JSON.stringify({ v: 1, members: { a: { r: '', p: { 1: 0, 2: 99, 3: 40 } } } }),
    )
    vi.resetModules()
    const reloaded = await import('./blogRead.svelte')
    expect(reloaded.blogProgress('a', 3)).toBe(40)
    expect(reloaded.blogProgress('a', 1)).toBeNull()
    expect(reloaded.blogProgress('a', 2)).toBeNull()
  })
})
