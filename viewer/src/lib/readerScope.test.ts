import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { normalizeReaderScope, scopeFromCookie, legacyKey, scopedKey, GUEST_SCOPE } from './readerScope'

beforeEach(() => {
  localStorage.clear()
  document.cookie = 'sakamichi_reader=; Path=/; Max-Age=0'
})

afterEach(() => {
  vi.resetModules()
  localStorage.clear()
  document.cookie = 'sakamichi_reader=; Path=/; Max-Age=0'
})

describe('reader scope', () => {
  it('accepts a valid username and falls back to guest otherwise', () => {
    expect(normalizeReaderScope('raff')).toBe('raff')
    expect(normalizeReaderScope('friend-2')).toBe('friend-2')
    expect(normalizeReaderScope('bad name')).toBe(GUEST_SCOPE)
    expect(normalizeReaderScope('guest')).toBe(GUEST_SCOPE)
    expect(normalizeReaderScope('')).toBe(GUEST_SCOPE)
    expect(normalizeReaderScope(null)).toBe(GUEST_SCOPE)
  })

  it('parses only the reader cookie and decodes it', () => {
    expect(scopeFromCookie('theme=dark; sakamichi_reader=raff')).toBe('raff')
    expect(scopeFromCookie('sakamichi_reader=friend%2D2')).toBe('friend-2')
    expect(scopeFromCookie('sakamichi_reader=%E0%A4%A')).toBe(GUEST_SCOPE) // bad escape
    expect(scopeFromCookie('sakamichi_reader=bad%20name')).toBe(GUEST_SCOPE)
    expect(scopeFromCookie('theme=dark')).toBe(GUEST_SCOPE)
  })

  it('builds namespaced and legacy keys', () => {
    expect(scopedKey('blog-read', 'raff')).toBe('sakamichi-viewer:raff:blog-read')
    expect(scopedKey('seen:', 'raff')).toBe('sakamichi-viewer:raff:seen:')
    expect(legacyKey('blog-read')).toBe('sakamichi-viewer:blog-read')
  })

  it('reads the cookie synchronously at module load', async () => {
    document.cookie = 'sakamichi_reader=raff; Path=/'
    vi.resetModules()
    const mod = await import('./readerScope')
    expect(mod.READER_SCOPE).toBe('raff')
    expect(mod.IS_GUEST).toBe(false)
    expect(mod.scopedKey('blog-read')).toBe('sakamichi-viewer:raff:blog-read')
  })

  it('detects guest/legacy reader state without counting device prefs', async () => {
    localStorage.setItem('sakamichi-viewer:guest:blog-read', '{}')
    localStorage.setItem('sakamichi-viewer:guest:seen:m1', '2026-01-01T00:00:00Z')
    localStorage.setItem('sakamichi-viewer:seen:m2', '2026-01-01T00:00:00Z')
    localStorage.setItem('sakamichi-viewer:theme', 'dark')
    vi.resetModules()
    const mod = await import('./readerScope')
    expect(mod.hasGuestReaderState()).toBe(true)
    expect(mod.guestSeenKeys()).toHaveLength(2)
  })

  it('migrates legacy keys into the guest namespace on a guest load', async () => {
    localStorage.setItem('sakamichi-viewer:blog-read', JSON.stringify({ v: 1, members: { a: { r: '1' } } }))
    localStorage.setItem('sakamichi-viewer:seen:m', '2026-01-01T00:00:00Z')
    vi.resetModules()
    await import('./blogRead.svelte')
    await import('./store.svelte')
    expect(localStorage.getItem('sakamichi-viewer:blog-read')).toBeNull()
    expect(localStorage.getItem('sakamichi-viewer:guest:blog-read')).not.toBeNull()
    expect(localStorage.getItem('sakamichi-viewer:seen:m')).toBeNull()
    expect(localStorage.getItem('sakamichi-viewer:guest:seen:m')).toBe('2026-01-01T00:00:00Z')
  })

  it('keeps two accounts\' local marks apart on the same browser', async () => {
    document.cookie = 'sakamichi_reader=raff; Path=/'
    vi.resetModules()
    let br = await import('./blogRead.svelte')
    let store = await import('./store.svelte')
    br.markBlogRead('member', 1)
    store.markSeen('member', '2026-01-02T00:00:00Z')
    expect(localStorage.getItem('sakamichi-viewer:raff:blog-read')).not.toBeNull()

    document.cookie = 'sakamichi_reader=friend; Path=/'
    vi.resetModules()
    br = await import('./blogRead.svelte')
    store = await import('./store.svelte')
    expect(br.isBlogRead('member', 1)).toBe(false)
    expect(store.seenAt('member')).toBeUndefined()
    br.markBlogRead('member', 2)
    store.markSeen('member', '2026-01-03T00:00:00Z')

    document.cookie = 'sakamichi_reader=raff; Path=/'
    vi.resetModules()
    br = await import('./blogRead.svelte')
    store = await import('./store.svelte')
    expect(br.isBlogRead('member', 1)).toBe(true)
    expect(br.isBlogRead('member', 2)).toBe(false)
    expect(store.seenAt('member')).toBe('2026-01-02T00:00:00Z')
  })

  it('round-trips the pending adoption marker per account', async () => {
    const mod = await import('./readerScope')
    expect(mod.hasPendingAdoption('raff')).toBe(false)
    mod.markPendingAdoption('raff')
    expect(mod.hasPendingAdoption('raff')).toBe(true)
    expect(mod.hasPendingAdoption('friend')).toBe(false)
    mod.markPendingAdoption('guest')
    expect(mod.hasPendingAdoption(GUEST_SCOPE)).toBe(false)
    mod.clearPendingAdoption('raff')
    expect(mod.hasPendingAdoption('raff')).toBe(false)
  })
})
