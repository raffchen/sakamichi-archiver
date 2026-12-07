import { beforeEach, describe, expect, it, vi } from 'vitest'

/* the auth store is a module-level singleton; re-import it fresh per test
   (same pattern as store.test.ts) */
let mod: typeof import('./auth.svelte')
let auth: (typeof import('./auth.svelte'))['auth'] // the $state proxy

beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  vi.restoreAllMocks()
  mod = await import('./auth.svelte')
  auth = mod.auth
})

describe('checkAuth', () => {
  it('marks the gate required+locked when the server says so', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              required: true,
              authed: false,
              user: null,
              display_name: null,
              username_required: true,
            }),
            { status: 200 },
          ),
      ),
    )
    await mod.checkAuth()
    expect(auth.required).toBe(true)
    expect(auth.authed).toBe(false)
    expect(auth.usernameRequired).toBe(true)
    expect(auth.checked).toBe(true)
  })

  it('remembers the session user and preferred name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              required: true,
              authed: true,
              user: 'raff',
              display_name: 'Raff',
              username_required: true,
            }),
            { status: 200 },
          ),
      ),
    )
    await mod.checkAuth()
    expect(auth.user).toBe('raff')
    expect(auth.name).toBe('Raff')
    expect(auth.usernameRequired).toBe(true)
  })

  it('stays open (no gate) when the server has no accounts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ required: false, authed: true }), { status: 200 })),
    )
    await mod.checkAuth()
    expect(auth.required).toBe(false)
    expect(auth.authed).toBe(true)
    expect(auth.user).toBeNull()
    expect(auth.name).toBeNull()
  })

  it('treats a missing endpoint (vite dev) as no gate', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })))
    await mod.checkAuth()
    expect(auth.required).toBe(false)
  })
})

describe('requireLogin', () => {
  it('opens the login screen only when gated and not yet authed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ required: true, authed: false }), { status: 200 })),
    )
    await mod.checkAuth()
    mod.requireLogin()
    expect(auth.open).toBe(true)

    auth.open = false
    auth.authed = true
    mod.requireLogin()
    expect(auth.open).toBe(false)

    auth.authed = false
    auth.required = false // gate off (dev) — fetches never need to prompt
    mod.requireLogin()
    expect(auth.open).toBe(false)
  })
})

describe('login', () => {
  it('sends the username and password, then reloads on success', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, user: 'raff' }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    expect(await mod.login('raff', 'good')).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
    const calls = fetch.mock.calls as unknown as [string, RequestInit][]
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ username: 'raff', password: 'good' })
    expect(localStorage.getItem('sakamichi-viewer:adopt-guest:raff')).toBe('1')
  })

  it('surfaces the generic error text on bad credentials', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'wrong credentials' }), { status: 401 })),
    )
    expect(await mod.login('raff', 'bad')).toBe(false)
    expect(auth.error).toContain('Wrong username or password')
  })

  it('shows the throttle message on 429', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 429 })))
    expect(await mod.login('raff', 'x')).toBe(false)
    expect(auth.error).toContain('Too many attempts')
  })
})
