import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let rs: typeof import('./readSync.svelte')
let br: typeof import('./blogRead.svelte')
let store: typeof import('./store.svelte')

const BLOG_GUEST = 'sakamichi-viewer:guest:blog-read'
const BLOG_LEGACY = 'sakamichi-viewer:blog-read'
const SEEN_GUEST = 'sakamichi-viewer:guest:seen:'
const SEEN_LEGACY = 'sakamichi-viewer:seen:'

beforeEach(async () => {
  localStorage.clear()
  document.cookie = 'sakamichi_reader=raff; Path=/'
  vi.resetModules()
  vi.restoreAllMocks()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify({ ok: true }), { status: 200 })
        : new Response(JSON.stringify({ v: 1, rev: 1, members: {}, seen: {} }), { status: 200 }),
    ),
  )
  rs = await import('./readSync.svelte') // ops queue first
  br = await import('./blogRead.svelte') // registers its merge
  store = await import('./store.svelte') // registers seen merge
  await rs.initReadSync() // adoption must run with the queue live
})

afterEach(() => {
  rs.stopReadSync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.cookie = 'sakamichi_reader=; Path=/; Max-Age=0'
})

describe('guest → account adoption', () => {
  it('folds guest + legacy reads, tombstones, progress, wildcards and seen marks', () => {
    localStorage.setItem(
      BLOG_GUEST,
      JSON.stringify({
        v: 1,
        members: {
          a: { r: '1-2', u: '2', p: { 3: 40 } },
          b: { r: '*', u: '7' },
        },
      }),
    )
    localStorage.setItem(BLOG_LEGACY, JSON.stringify({ v: 1, members: { c: { r: '9' } } }))
    localStorage.setItem(SEEN_GUEST + 'm1', '2026-01-02T00:00:00Z')
    localStorage.setItem(SEEN_LEGACY + 'm2', '2026-01-03T00:00:00Z')

    br.adoptGuestBlogRead()
    store.adoptGuestSeen()

    // 2 is a guest tombstone, so it beats the union; progress survives
    expect(br.isBlogRead('a', 1)).toBe(true)
    expect(br.isBlogRead('a', 2)).toBe(false)
    expect(br.blogProgress('a', 3)).toBe(40)
    // wildcard + exception
    expect(br.isBlogRead('b', 999)).toBe(true)
    expect(br.isBlogRead('b', 7)).toBe(false)
    // legacy unnamespaced data is guest data too
    expect(br.isBlogRead('c', 9)).toBe(true)
    expect(store.seenAt('m1')).toBe('2026-01-02T00:00:00Z')
    expect(store.seenAt('m2')).toBe('2026-01-03T00:00:00Z')

    // persisted under this account, not the guest namespace
    expect(localStorage.getItem('sakamichi-viewer:raff:blog-read')).not.toBeNull()
    expect(localStorage.getItem('sakamichi-viewer:raff:seen:m1')).toBe('2026-01-02T00:00:00Z')

    // guest/legacy keys are cleared after adoption
    expect(localStorage.getItem(BLOG_GUEST)).toBeNull()
    expect(localStorage.getItem(BLOG_LEGACY)).toBeNull()
    expect(localStorage.getItem(SEEN_GUEST + 'm1')).toBeNull()
    expect(localStorage.getItem(SEEN_LEGACY + 'm2')).toBeNull()

    // the adopted state is queued as ops for the server
    expect(rs.pendingOpsForTests()).toEqual(
      expect.arrayContaining([
        { t: 'read', k: 'a', id: 1 },
        { t: 'read', k: 'a', id: 2 },
        { t: 'unread', k: 'a', id: 2 },
        { t: 'progress', k: 'a', id: 3, pct: 40 },
        { t: 'all', k: 'b' },
        { t: 'unread', k: 'b', id: 7 },
        { t: 'read', k: 'c', id: 9 },
        { t: 'seen', k: 'm1', at: '2026-01-02T00:00:00Z' },
        { t: 'seen', k: 'm2', at: '2026-01-03T00:00:00Z' },
      ]),
    )
  })

  it('is a one-time migration: a second call finds no guest keys and queues nothing new', () => {
    localStorage.setItem(BLOG_GUEST, JSON.stringify({ v: 1, members: { a: { r: '1' } } }))
    br.adoptGuestBlogRead()
    const afterFirst = rs.pendingOpsForTests().length
    br.adoptGuestBlogRead()
    expect(rs.pendingOpsForTests().length).toBe(afterFirst)
    expect(localStorage.getItem(BLOG_GUEST)).toBeNull()
  })
})
