/* Reader accounts and stateless sessions.

   The login gate has two modes:
   - legacy: VIEWER_PASSWORD is a single owner account (plaintext env, kept for
     existing deployments);
   - accounts: VIEWER_USERS_FILE points at a JSON file of username → scrypt
     password hash. No plaintext password is accepted in that file.

   Sessions carry the username plus an expiry, signed with a stable secret
   (VIEWER_AUTH_SECRET when set; otherwise derived from the configured
   credentials). Nothing is stored server-side, so restarts keep sessions. */

import crypto from 'node:crypto'
import fs from 'node:fs'
import { promisify } from 'node:util'

export const AUTH_TTL_MS = 30 * 864e5 // 30 days
export const USERNAME_RE = /^[A-Za-z0-9_-]{1,32}$/
export const DEFAULT_LEGACY_USER = 'owner'
/* reserved for the public/guest localStorage namespace (lib/readerScope.ts) */
export const RESERVED_USERNAMES = new Set(['guest'])

const scryptAsync = promisify(crypto.scrypt)
const PHC_RE = /^scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/

/** fixed-length constant-time string comparison (hash both sides first) */
export function safeEqStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

/** parse a PHC-style scrypt hash into usable parameters, or null */
export function parsePasswordHash(value) {
  if (typeof value !== 'string') return null
  const m = PHC_RE.exec(value)
  if (!m) return null
  const ln = Number(m[1])
  const r = Number(m[2])
  const p = Number(m[3])
  if (!Number.isInteger(ln) || ln < 10 || ln > 20) return null
  if (!Number.isInteger(r) || r < 1 || r > 32) return null
  if (!Number.isInteger(p) || p < 1 || p > 16) return null
  const salt = Buffer.from(m[4], 'base64url')
  const hash = Buffer.from(m[5], 'base64url')
  if (salt.length < 8 || salt.length > 64) return null
  if (hash.length < 16 || hash.length > 64) return null
  return { ln, r, p, N: 2 ** ln, salt, hash }
}

function scryptMaxmem(N, r) {
  // OpenSSL needs roughly 128 * N * r bytes; leave headroom for its overhead.
  return Math.max(64 * 1024 * 1024, 128 * N * r * 2)
}

/** hash a password for storage; the CLI helper uses this too */
export function hashPassword(password, { ln = 15, r = 8, p = 1 } = {}) {
  if (typeof password !== 'string' || !password) throw new Error('password must not be empty')
  if (Buffer.byteLength(password, 'utf8') > 1024) throw new Error('password is too long')
  if (!Number.isInteger(ln) || ln < 10 || ln > 20) throw new Error('invalid scrypt ln')
  if (!Number.isInteger(r) || r < 1 || r > 32) throw new Error('invalid scrypt r')
  if (!Number.isInteger(p) || p < 1 || p > 16) throw new Error('invalid scrypt p')
  const N = 2 ** ln
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 32, { N, r, p, maxmem: scryptMaxmem(N, r) })
  return `scrypt$ln=${ln},r=${r},p=${p}$${salt.toString('base64url')}$${hash.toString('base64url')}`
}

/** verify a password against a stored PHC hash */
export async function verifyPassword(password, stored) {
  const parsed = parsePasswordHash(stored)
  if (!parsed || typeof password !== 'string' || !password) return false
  try {
    const got = await scryptAsync(password, parsed.salt, parsed.hash.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: scryptMaxmem(parsed.N, parsed.r),
    })
    return got.length === parsed.hash.length && crypto.timingSafeEqual(got, parsed.hash)
  } catch {
    return false
  }
}

function readUsersFile(file) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (e) {
    throw new Error(`cannot read VIEWER_USERS_FILE (${file}): ${e.message}`)
  }
  let j
  try {
    j = JSON.parse(raw)
  } catch (e) {
    throw new Error(`VIEWER_USERS_FILE is not valid JSON: ${e.message}`)
  }
  if (!j || j.v !== 1 || !j.users || typeof j.users !== 'object' || Array.isArray(j.users))
    throw new Error('VIEWER_USERS_FILE must be { "v": 1, "users": { ... } }')
  const users = new Map()
  for (const [username, rawAccount] of Object.entries(j.users)) {
    if (!USERNAME_RE.test(username))
      throw new Error(`invalid username ${JSON.stringify(username)} (use A-Z, a-z, 0-9, _ or -; max 32)`)
    if (RESERVED_USERNAMES.has(username))
      throw new Error(`reserved username ${JSON.stringify(username)}`)
    if (!rawAccount || typeof rawAccount !== 'object' || Array.isArray(rawAccount))
      throw new Error(`account ${username} must be an object`)
    if (Object.hasOwn(rawAccount, 'password') || Object.hasOwn(rawAccount, 'plaintext_password'))
      throw new Error(`account ${username} has a plaintext password field — use password_hash`)
    if (!parsePasswordHash(rawAccount.password_hash))
      throw new Error(`account ${username} has an invalid or missing password_hash`)
    if (rawAccount.display_name != null && typeof rawAccount.display_name !== 'string')
      throw new Error(`account ${username} display_name must be a string`)
    const displayName = typeof rawAccount.display_name === 'string' ? rawAccount.display_name.trim() : ''
    if (displayName.length > 60) throw new Error(`account ${username} display_name is too long`)
    users.set(username, {
      passwordHash: rawAccount.password_hash,
      displayName: displayName || username,
    })
  }
  if (!users.size) throw new Error('VIEWER_USERS_FILE has no accounts')
  return users
}

function deriveSecret(users, authSecret) {
  const material = authSecret
    ? `secret\0${authSecret}`
    : [...users]
        .map(([user, a]) => `${user}\0${a.passwordHash ?? a.legacyPassword ?? ''}`)
        .sort()
        .join('\n')
  return crypto.createHash('sha256').update(`sakamichi-auth-v1:${material}`).digest()
}

/**
 * Build the auth configuration from env-like values.
 *
 *   usersFile        VIEWER_USERS_FILE — when set, it is authoritative
 *   legacyPassword   VIEWER_PASSWORD — single-owner fallback when no file
 *   legacyUser       VIEWER_OWNER — username for the legacy account
 *   authSecret       VIEWER_AUTH_SECRET — stable cookie-signing secret
 */
export function makeAuthConfig({
  usersFile = '',
  legacyPassword = '',
  legacyUser = '',
  authSecret = '',
} = {}) {
  const users = new Map()
  const usernameRequired = Boolean(usersFile)
  if (usersFile) {
    for (const [user, account] of readUsersFile(usersFile)) users.set(user, account)
  } else if (legacyPassword) {
    const user = legacyUser || DEFAULT_LEGACY_USER
    if (!USERNAME_RE.test(user)) throw new Error(`invalid VIEWER_OWNER ${JSON.stringify(user)}`)
    if (RESERVED_USERNAMES.has(user)) throw new Error(`reserved VIEWER_OWNER ${JSON.stringify(user)}`)
    users.set(user, { passwordHash: null, legacyPassword, displayName: user })
  }
  const enabled = users.size > 0
  const owner = usernameRequired ? users.keys().next().value : legacyUser || DEFAULT_LEGACY_USER
  return {
    enabled,
    usernameRequired,
    owner,
    secret: enabled ? deriveSecret(users, authSecret) : null,
    users,
    displayName: (user) => users.get(user)?.displayName ?? user ?? '',
    async verify(user, password) {
      const account = users.get(user)
      if (!account || typeof password !== 'string' || !password) return false
      return account.passwordHash
        ? verifyPassword(password, account.passwordHash)
        : safeEqStr(password, account.legacyPassword)
    },
  }
}

export function sessionCookieValue(user, exp, secret) {
  const sig = crypto.createHmac('sha256', secret).update(`auth:${user}|${exp}`).digest('hex')
  return `${user}|${exp}.${sig}`
}

/** return the username from a signed session cookie, or null */
export function parseSessionCookie(raw, secret, now = Date.now()) {
  if (!secret || typeof raw !== 'string') return null
  const dot = raw.lastIndexOf('.')
  if (dot <= 0) return null
  const payload = raw.slice(0, dot)
  const sig = raw.slice(dot + 1)
  const bar = payload.indexOf('|')
  if (bar <= 0) return null
  const user = payload.slice(0, bar)
  const exp = Number(payload.slice(bar + 1))
  if (!USERNAME_RE.test(user)) return null
  if (!Number.isFinite(exp) || exp < now) return null
  if (!/^[0-9a-f]{64}$/.test(sig)) return null
  return safeEqStr(sig, crypto.createHmac('sha256', secret).update(`auth:${user}|${exp}`).digest('hex'))
    ? user
    : null
}
