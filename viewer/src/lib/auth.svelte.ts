import { markPendingAdoption } from './readerScope'

/* login gate state (server env VIEWER_USERS_FILE, or legacy VIEWER_PASSWORD
   — server.mjs §login gate). The talk/message side needs a login; the blog
   archive stays public. checkAuth() asks the server once at startup: on vite
   dev there is no /api/auth (404), which leaves required=false — the gate is
   production-only. */

export const auth = $state({
  required: false,
  authed: false,
  checked: false,
  user: null as string | null, // session username
  name: null as string | null, // preferred name (username until phase 4)
  usernameRequired: false, // credentials-file mode vs legacy single password
  open: false, // the login screen is visible
  busy: false,
  error: '',
})

export async function checkAuth() {
  try {
    const r = await fetch('/api/auth')
    if (r.ok) {
      const v = await r.json()
      auth.required = !!v.required
      auth.authed = !!v.authed
      auth.user = typeof v.user === 'string' ? v.user : null
      auth.name = typeof v.display_name === 'string' ? v.display_name : null
      auth.usernameRequired = !!v.username_required
    }
  } catch {
    /* offline / old server — assume no gate */
  }
  auth.checked = true
}

/** open the login screen (no-op when the gate is off or already passed) */
export function requireLogin() {
  if (auth.required && !auth.authed) auth.open = true
}

/** POST the password. A success reloads the page: the anon-slimmed index is
    replaced by the full one and every <img>/<video> (which can't retry a
    401 themselves) starts fresh with the session cookie in place. */
/* Clear the session cookie and reload so the anon index replaces the full
   one. Returns false (the session is untouched) on a network/server error. */
export async function logout(): Promise<boolean> {
  try {
    // JSON content-type is required by the server (A5 — blocks cross-site form posts)
    const r = await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
    if (!r.ok) return false
    location.reload()
    return true
  } catch {
    return false
  }
}

export async function login(username: string, password: string): Promise<boolean> {
  auth.busy = true
  auth.error = ''
  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    if (r.ok) {
      const v = await r.json().catch(() => ({}))
      if (typeof v?.user === 'string') markPendingAdoption(v.user)
      location.reload()
      return true
    }
    auth.error =
      r.status === 429
        ? 'Too many attempts — wait a moment and try again'
        : 'Wrong username or password'
  } catch {
    auth.error = 'Network error'
  } finally {
    auth.busy = false
  }
  return false
}
