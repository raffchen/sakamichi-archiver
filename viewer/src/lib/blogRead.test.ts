import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { encodeRanges, decodeRanges, READ_PCT } from './blogRead.svelte'

/* Blog read/unread state is module-level $state seeded from localStorage at
   import; re-import it fresh for every test so tests can't leak reads into
   each other (same pattern as mediaPersist.test). Persistence round-trips
   re-import a SECOND time after a mutation to simulate a reload. */
let br: typeof import('./blogRead.svelte')

let rs: typeof import('./readSync.svelte')

beforeEach(async () => {
  /* storage is read once at import — clear it BEFORE the fresh import, or
     the previous test's writes leak into this one's module state */
  localStorage.clear()
  vi.resetModules()
  rs = await import('./readSync.svelte') // ops queue lives here
  br = await import('./blogRead.svelte') // registers its merge on import
})

afterEach(() => {
  rs.stopReadSync() // polling timers + listeners must not leak into the next test
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (document as { visibilityState?: unknown }).visibilityState // undo a fake
})

/* fake the tab's visibility (the polling tests); `delete` in afterEach puts
   the real accessor back */
const setVisibility = (v: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v })

const stored = () => {
  const raw =
    localStorage.getItem('sakamichi-viewer:guest:blog-read') ??
    localStorage.getItem('sakamichi-viewer:blog-read')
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

  it('snapshot/restore undoes a wildcard mark exactly', () => {
    br.markBlogRead('山川_宇衣', 1)
    br.setBlogProgress('山川_宇衣', 2, 40)
    const snap = br.snapshotBlogRead(['山川_宇衣'])

    br.markAllBlogRead('山川_宇衣')
    expect(br.isBlogRead('山川_宇衣', 2)).toBe(true)
    expect(br.blogProgress('山川_宇衣', 2)).toBeNull()

    br.restoreBlogRead(snap)
    expect(br.isBlogRead('山川_宇衣', 1)).toBe(true)
    expect(br.isBlogRead('山川_宇衣', 2)).toBe(false)
    expect(br.blogProgress('山川_宇衣', 2)).toBe(40)
  })

  it('snapshot/restore keeps a prior wildcard unread exception', () => {
    br.markAllBlogRead('a')
    br.markBlogUnread('a', 2)
    const snap = br.snapshotBlogRead(['a'])

    br.markAllBlogRead('a') // undo target: exception cleared
    expect(br.isBlogRead('a', 2)).toBe(true)

    br.restoreBlogRead(snap)
    expect(br.isBlogRead('a', 2)).toBe(false)
    expect(br.isBlogRead('a', 3)).toBe(true)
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

describe('server sync (phase 2)', () => {
  it('a tombstone (another device\'s unmark) subtracts from the local read set', () => {
    // device B merged the read earlier; the server now reports 5 unmarked
    br.mergeServerState({ a: { r: [1, 5] } })
    expect(br.isBlogRead('a', 5)).toBe(true)
    br.mergeServerState({ a: { r: [1], u: [5] } })
    expect(br.isBlogRead('a', 5)).toBe(false) // the unmark propagates
    expect(br.isBlogRead('a', 1)).toBe(true)
    expect(br.blogReadCount('a', 10)).toBe(1)
  })

  it('re-reading a tombstoned post marks it read again locally', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ members: {} }) })))
    await rs.initReadSync() // sync on, so the re-read records its op
    br.mergeServerState({ a: { r: [1], u: [5] } })
    expect(br.isBlogRead('a', 5)).toBe(false)
    br.markBlogRead('a', 5)
    expect(br.isBlogRead('a', 5)).toBe(true)
    expect(rs.pendingOpsForTests()).toEqual([{ t: 'read', k: 'a', id: 5 }]) // clears it server-side too
  })

  it('tombstones become unread exceptions when this device is wildcard for the member', () => {
    br.markAllBlogRead('b')
    br.mergeServerState({ b: { u: [7] } }) // server member is plain; local is wildcard
    expect(br.isBlogRead('b', 7)).toBe(false)
    expect(br.blogReadCount('b', 10)).toBe(9)
  })

  it('a u-only member entry (server tombstoned everything it knew) still subtracts', () => {
    br.markBlogRead('c', 3)
    br.mergeServerState({ c: { u: [3] } }) // no r at all
    expect(br.isBlogRead('c', 3)).toBe(false)
  })

  it('a tombstone also voids stale local scroll progress (the 70% chip case)', () => {
    br.setBlogProgress('a', 5, 70) // device B merged this depth earlier
    br.mergeServerState({ a: { r: [1], u: [5] } }) // device A unmarked 5
    expect(br.isBlogRead('a', 5)).toBe(false)
    expect(br.blogProgress('a', 5)).toBeNull() // progress revoked, not maxed
    expect(br.blogProgress('a', 1)).toBeNull() // untouched posts unaffected
    br.setBlogProgress('a', 6, 40)
    br.mergeServerState({ a: { all: 1, u: [6] } }) // wildcard shape too
    expect(br.blogProgress('a', 6)).toBeNull()
  })

  it('mergeServerState unions reads, wildcards + exceptions, and keeps the deepest progress', () => {
    br.mergeServerState({
      a: { r: [1, 2] },
      b: { all: 1, u: [7] },
      c: { p: { 9: 40 } },
    })
    expect(br.isBlogRead('a', 1)).toBe(true)
    expect(br.isBlogRead('a', 3)).toBe(false)
    expect(br.isBlogRead('b', 999)).toBe(true) // wildcard
    expect(br.isBlogRead('b', 7)).toBe(false) // exception
    expect(br.blogReadCount('b', 10)).toBe(9)
    expect(br.blogProgress('c', 9)).toBe(40)

    br.setBlogProgress('c', 9, 60) // local, deeper
    br.mergeServerState({ c: { p: { 9: 30 } } }) // server, shallower
    expect(br.blogProgress('c', 9)).toBe(60)
    br.mergeServerState({ c: { p: { 9: 80 } } }) // server, deeper
    expect(br.blogProgress('c', 9)).toBe(80)
  })

  it('init syncs the server state in without generating ops back', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('/api/blog-read')
      return { ok: true, status: 200, json: async () => ({ v: 1, members: { a: { r: [1, 2] } } }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    await rs.initReadSync()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(br.isBlogRead('a', 1)).toBe(true)
    expect(rs.pendingOpsForTests()).toEqual([]) // a merge is not a mutation
  })

  it('mutations record ops and the debounced flush POSTs them grouped', async () => {
    /* fake timers go up FIRST — the flush timer is scheduled at the first
       mutation, so installing them later would leave it a real timer */
    vi.useFakeTimers()
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ members: {} }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    await rs.initReadSync()
    br.markBlogRead('a', 5)
    br.setBlogProgress('a', 6, 40)
    br.markAllBlogRead('b')
    expect(rs.pendingOpsForTests()).toEqual([
      { t: 'read', k: 'a', id: 5 },
      { t: 'progress', k: 'a', id: 6, pct: 40 },
      { t: 'all', k: 'b' },
    ])
    await vi.advanceTimersByTimeAsync(800)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({
        read: [['a', 5]],
        unread: [],
        all: ['b'],
        restore: [],
        progress: { a: { 6: 40 } },
        seen: {},
      }),
    )
    expect(rs.pendingOpsForTests()).toEqual([])
  })

  it('a failed flush keeps the ops (order intact) and retries', async () => {
    let fail = true
    vi.useFakeTimers() // before any mutation schedules its flush timer
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST' && fail) throw new Error('offline')
        return { ok: true, status: 200, json: async () => ({ members: {} }) }
      }),
    )
    await rs.initReadSync()
    br.markBlogRead('a', 1)
    br.markBlogRead('a', 2)
    await vi.advanceTimersByTimeAsync(800) // first flush fails
    expect(rs.pendingOpsForTests()).toEqual([
      { t: 'read', k: 'a', id: 1 },
      { t: 'read', k: 'a', id: 2 },
    ])
    fail = false
    await vi.advanceTimersByTimeAsync(5000) // the retry lands
    expect(rs.pendingOpsForTests()).toEqual([])
  })

  it('a 404 (dev server / old image) disables sync instead of looping', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })))
    await rs.initReadSync()
    br.markBlogRead('a', 1)
    expect(br.isBlogRead('a', 1)).toBe(true) // still works locally
    expect(rs.pendingOpsForTests()).toEqual([]) // and records nothing to send
  })

  it('anon on a gated deployment never syncs (no requests at all)', async () => {
    const auth = await import('./auth.svelte')
    auth.auth.required = true
    auth.auth.authed = false
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await rs.initReadSync()
    br.markBlogRead('a', 1)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(br.isBlogRead('a', 1)).toBe(true) // localStorage only
  })

  it('talk seen markers ride the same pipeline: op on advance, none otherwise', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ members: {} }) })))
    const store = await import('./store.svelte')
    await rs.initReadSync() // fires BOTH registered mergers (blog + seen)
    store.markSeen('yamakawa', '2025-06-01T00:00:00Z')
    store.markSeen('yamakawa', '2025-05-01T00:00:00Z') // older — no advance, no op
    expect(rs.pendingOpsForTests()).toEqual([{ t: 'seen', k: 'yamakawa', at: '2025-06-01T00:00:00Z' }])
    await vi.advanceTimersByTimeAsync(800)
    expect(rs.pendingOpsForTests()).toEqual([])
    expect(store.seenAt('yamakawa')).toBe('2025-06-01T00:00:00Z')
  })

  it('the server seen map folds in newest-wins and never echoes back as ops', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          members: { a: { r: [1] } },
          seen: { yamakawa: '2025-06-01T00:00:00Z', ogawa: '2025-07-01T00:00:00Z' },
        }),
      })),
    )
    const store = await import('./store.svelte')
    store.markSeen('yamakawa', '2025-05-01T00:00:00Z') // local marker, older
    await rs.initReadSync()
    expect(store.seenAt('yamakawa')).toBe('2025-06-01T00:00:00Z') // advanced
    expect(store.seenAt('ogawa')).toBe('2025-07-01T00:00:00Z')
    expect(br.isBlogRead('a', 1)).toBe(true) // blog merge still fires
    expect(rs.pendingOpsForTests()).toEqual([]) // merges generate no ops
  })
})

describe('automatic pull (no reload)', () => {
  const GET = (_url: string, init?: RequestInit) => init?.method !== 'POST'

  it('merges the other device\'s progress on a poll, sending the revision it holds', async () => {
    vi.useFakeTimers()
    let state = { rev: 1, v: 1, members: {} as Record<string, unknown> }
    const fetchMock = vi.fn(async (_url: string) => ({ ok: true, status: 200, json: async () => state }))
    vi.stubGlobal('fetch', fetchMock)
    await rs.initReadSync()
    expect(br.isBlogRead('a', 1)).toBe(false)
    state = { rev: 2, v: 1, members: { a: { r: [1] } } } // the phone marked it read
    await vi.advanceTimersByTimeAsync(30_000)
    expect(br.isBlogRead('a', 1)).toBe(true)
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/blog-read?rev=1')
  })

  it('an unchanged revision costs nothing and is never merged', async () => {
    vi.useFakeTimers()
    let n = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        n++
        if (n === 1)
          return { ok: true, status: 200, json: async () => ({ rev: 5, v: 1, members: { a: { r: [1] } } }) }
        expect(url).toBe('/api/blog-read?rev=5')
        return {
          ok: true,
          status: 200,
          json: async () => ({ rev: 5, unchanged: true, members: { z: { r: [9] } } }),
        }
      }),
    )
    await rs.initReadSync()
    await vi.advanceTimersByTimeAsync(60_000) // two ticks
    expect(br.isBlogRead('a', 1)).toBe(true) // the first, full response merged
    expect(br.isBlogRead('z', 9)).toBe(false) // the short-circuit reply did not
  })

  it('a hidden tab re-arms but does not fetch; becoming visible pulls at once', async () => {
    vi.useFakeTimers() // waitFor advances them, so the visible pull still lands
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ rev: 1, v: 1, members: {} }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    await rs.initReadSync()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(90_000) // three ticks pass with the tab hidden
    expect(fetchMock).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('flushes queued ops before merging, so a tombstone cannot flicker a re-read', async () => {
    vi.useFakeTimers()
    let server: { rev: number; v: number; members: Record<string, unknown> } = {
      rev: 1,
      v: 1,
      members: { a: { r: [1], u: [5] } },
    }
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(GET(url, init) ? `GET ${url}` : 'POST')
        if (!GET(url, init)) {
          /* the fold applies the re-read and clears the tombstone */
          server = { rev: 2, v: 1, members: { a: { r: [1, 5] } } }
          return { ok: true, status: 200, json: async () => ({ ok: true, applied: 1, rev: 2 }) }
        }
        return { ok: true, status: 200, json: async () => server }
      }),
    )
    await rs.initReadSync() // rev 1 merged: post 5 tombstoned by the other device
    expect(br.isBlogRead('a', 5)).toBe(false)
    br.markBlogRead('a', 5) // queued, flush timer not yet fired
    document.dispatchEvent(new Event('visibilitychange')) // pull now
    await vi.advanceTimersByTimeAsync(50) // microtasks only — the 800 ms flush is still pending
    expect(calls).toEqual(['GET /api/blog-read', 'POST', 'GET /api/blog-read?rev=1'])
    expect(br.isBlogRead('a', 5)).toBe(true) // re-read survived the merge
  })

  it('a 404 on a poll stops the loop instead of retrying every tick', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    vi.stubGlobal('fetch', fetchMock)
    await rs.initReadSync()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fetchMock).toHaveBeenCalledTimes(1) // init only — no polling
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

describe('oldest-unread jump', () => {
  /* fake the ?order=asc pages: ascending id order, `limit` per page */
  const pages = (ids: number[], limit: number) => {
    let calls = 0
    const fetchPage = async (offset: number, l: number) => {
      calls++
      return ids.slice(offset, offset + l).map((id) => ({ id: String(id) })) // the wire carries strings
    }
    return { fetchPage, calls: () => calls }
  }

  it('returns the first unread with its index across the page walk', async () => {
    const p = pages([1, 2, 3, 4, 5], 2)
    br.markBlogRead('a', 1)
    br.markBlogRead('a', 2)
    await expect(br.findOldestUnreadBlogPost('a', p.fetchPage, 2)).resolves.toEqual({
      id: '3',
      index: 2,
    })
  })

  it('a read prefix spanning pages only costs the pages it covers', async () => {
    const p = pages([...Array.from({ length: 400 }, (_, i) => i + 1), 401], 200)
    for (let i = 1; i <= 400; i++) br.markBlogRead('a', i)
    await expect(br.findOldestUnreadBlogPost('a', p.fetchPage, 200)).resolves.toEqual({
      id: '401',
      index: 400,
    })
    expect(p.calls()).toBe(3) // two full read pages, then the hit's page
  })

  it('an in-progress post is still the target (progress is not read)', async () => {
    const p = pages([1, 2, 3], 2)
    br.markBlogRead('a', 1)
    br.setBlogProgress('a', 2, 40) // mid-read — but not in the read set
    await expect(br.findOldestUnreadBlogPost('a', p.fetchPage, 2)).resolves.toEqual({
      id: '2',
      index: 1,
    })
  })

  it('wildcard members target only their unread exceptions', async () => {
    const p = pages([1, 2, 3, 4, 5], 200)
    br.markAllBlogRead('a')
    br.markBlogUnread('a', 4)
    await expect(br.findOldestUnreadBlogPost('a', p.fetchPage, 200)).resolves.toEqual({
      id: '4',
      index: 3,
    })
  })

  it('everything read resolves null and never fetches past the last page', async () => {
    const p = pages([1, 2, 3, 4], 3)
    br.markAllBlogRead('a')
    await expect(br.findOldestUnreadBlogPost('a', p.fetchPage, 3)).resolves.toBeNull()
    expect(p.calls()).toBe(2) // full page + the 1-entry tail
  })
})

describe('first-unread walk, generalized (feed rows carry a member key)', () => {
  /* the feed flavor: rows span members, so the predicate keys read state
     per row — the walk itself stays member-agnostic */
  it('stops at the first row the predicate calls unread, carrying its key', async () => {
    const rows = [
      { id: '10', key: 'a' },
      { id: '11', key: 'b' },
      { id: '12', key: 'a' },
    ]
    br.markBlogRead('a', 10)
    br.markBlogRead('b', 11)
    const hit = await br.findFirstUnread((r) => !br.isBlogRead(r.key!, r.id), async () => rows)
    expect(hit).toEqual({ id: '12', key: 'a', index: 2 })
  })

  it('walks pages until the hit, then reports the ascending index', async () => {
    const pages: { id: string; key: string }[][] = [
      Array.from({ length: 200 }, (_, i) => ({ id: String(i + 1), key: 'a' })),
      [{ id: '201', key: 'b' }],
    ]
    br.markAllBlogRead('a') // wildcard: member a reads except its exceptions
    let call = 0
    const hit = await br.findFirstUnread(
      (r) => !br.isBlogRead(r.key!, r.id),
      async () => pages[call++],
    )
    expect(hit).toEqual({ id: '201', key: 'b', index: 200 })
    expect(call).toBe(2)
  })

  it('a short last page with no hit resolves null', async () => {
    const hit = await br.findFirstUnread(() => false, async () => [{ id: 1, key: 'a' }])
    expect(hit).toBeNull()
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
