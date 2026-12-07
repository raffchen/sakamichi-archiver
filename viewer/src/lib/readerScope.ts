/* Which local reader namespace this browser is using.

   The server sets a non-secret `sakamichi_reader` cookie on login. Reading it
   synchronously lets the read trackers (blogRead, seen markers) choose their
   localStorage keys at module load, before /api/auth resolves. No cookie (or
   a malformed one) means the public/guest scope.

   Existing unnamespaced keys from the single-reader era are treated as guest
   data: they are read as a fallback for guests and adopted into a logged-in
   account exactly once (see adoptGuest* in the trackers + App.svelte). */

export const GUEST_SCOPE = 'guest'

const READER_COOKIE = 'sakamichi_reader'
const SCOPE_RE = /^[A-Za-z0-9_-]{1,32}$/
const PREFIX = 'sakamichi-viewer:'
const BLOG_READ = 'blog-read'
const SEEN_PREFIX = 'seen:'
const ADOPT_PREFIX = 'sakamichi-viewer:adopt-guest:'

/** a valid username, else the guest scope */
export function normalizeReaderScope(value: string | null | undefined): string {
  const v = (value ?? '').trim()
  return SCOPE_RE.test(v) && v !== GUEST_SCOPE ? v : GUEST_SCOPE
}

/** parse the JS-readable identity cookie; malformed/missing means guest */
export function scopeFromCookie(cookie: string | null | undefined): string {
  if (!cookie) return GUEST_SCOPE
  for (const part of cookie.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() !== READER_COOKIE) continue
    try {
      return normalizeReaderScope(decodeURIComponent(part.slice(i + 1).trim()))
    } catch {
      return GUEST_SCOPE
    }
  }
  return GUEST_SCOPE
}

export function currentReaderScope(): string {
  try {
    return scopeFromCookie(typeof document === 'undefined' ? '' : document.cookie)
  } catch {
    return GUEST_SCOPE
  }
}

/** the scope this module instance was loaded with */
export const READER_SCOPE = currentReaderScope()
export const IS_GUEST = READER_SCOPE === GUEST_SCOPE

/** `sakamichi-viewer:<scope>:<base>` */
export function scopedKey(base: string, scope = READER_SCOPE): string {
  return `${PREFIX}${scope}:${base}`
}

/** the pre-accounts key for `base` — read as guest data, never written */
export function legacyKey(base: string): string {
  return `${PREFIX}${base}`
}

export function guestBlogReadKeys(): string[] {
  return [scopedKey(BLOG_READ, GUEST_SCOPE), legacyKey(BLOG_READ)]
}

export function guestSeenKeys(): string[] {
  const out: string[] = []
  try {
    const guestPrefix = scopedKey(SEEN_PREFIX, GUEST_SCOPE)
    const legacyPrefix = legacyKey(SEEN_PREFIX)
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && (k.startsWith(guestPrefix) || k.startsWith(legacyPrefix))) out.push(k)
    }
  } catch {
    /* private mode — nothing to adopt */
  }
  return out
}

/** true when there is browser-local guest progress waiting to be adopted */
export function hasGuestReaderState(): boolean {
  try {
    if (guestBlogReadKeys().some((k) => localStorage.getItem(k) != null)) return true
    return guestSeenKeys().length > 0
  } catch {
    return false
  }
}

/* login writes this before reloading: the next boot folds the guest state
   into that account and queues the equivalent sync ops. The guest data is
   cleared afterwards, so this is a one-time migration. */
export function markPendingAdoption(user: string): void {
  const scope = normalizeReaderScope(user)
  if (scope === GUEST_SCOPE) return
  try {
    localStorage.setItem(ADOPT_PREFIX + scope, '1')
  } catch {
    /* private mode — no guest adoption marker, the guest data still exists */
  }
}

export function hasPendingAdoption(user: string): boolean {
  const scope = normalizeReaderScope(user)
  if (scope === GUEST_SCOPE) return false
  try {
    return localStorage.getItem(ADOPT_PREFIX + scope) === '1'
  } catch {
    return false
  }
}

export function clearPendingAdoption(user: string): void {
  const scope = normalizeReaderScope(user)
  if (scope === GUEST_SCOPE) return
  try {
    localStorage.removeItem(ADOPT_PREFIX + scope)
  } catch {
    /* nothing to clear */
  }
}
