/* Reader accounts and stateless sessions.

   The login gate has two modes:
   - legacy: VIEWER_PASSWORD is a single owner account (plaintext env, kept for
     existing deployments);
   - accounts: VIEWER_USERS_FILE points at a JSON file of username → argon2id
     (or legacy scrypt) password hash. No plaintext password is accepted in
     that file.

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

/* Node 24.8+ ships Argon2 (RFC 9106) as crypto.argon2/crypto.argon2Sync; older
   runtimes only have scrypt. New hashes use argon2id where the runtime has it,
   scrypt otherwise, and verification accepts either format — so scrypt entries
   written before the upgrade keep working without a rotation. */
const argon2Async = typeof crypto.argon2 === 'function' ? promisify(crypto.argon2) : null
export const HAS_ARGON2 = Boolean(argon2Async)
export const DEFAULT_HASH_ALGO = HAS_ARGON2 ? 'argon2id' : 'scrypt'
/* OWASP's argon2id baseline (19 MiB, 2 passes, 1 lane ≈ 25 ms here). */
export const ARGON2_DEFAULTS = Object.freeze({ memory: 19456, passes: 2, parallelism: 1, tagLength: 32 })

const SCRYPT_RE = /^scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/
const ARGON2_RE = /^argon2id\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/

/** fixed-length constant-time string comparison (hash both sides first) */
export function safeEqStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

const saltSizeOk = (salt) => salt.length >= 8 && salt.length <= 64
const hashSizeOk = (hash) => hash.length >= 16 && hash.length <= 64

/* accepted argon2id cost range — bounded so a hostile/typo'd hash cannot make
   a login burn gigabytes, and matching what the Argon2 spec (RFC 9106) allows */
function argon2ParamsOk(memory, passes, parallelism) {
  return (
    Number.isSafeInteger(memory) && memory >= 8 && memory <= 1048576 &&
    Number.isSafeInteger(passes) && passes >= 1 && passes <= 16 &&
    Number.isSafeInteger(parallelism) && parallelism >= 1 && parallelism <= 16 &&
    memory >= 8 * parallelism
  )
}

/** parse a PHC-style hash (argon2id or scrypt) into usable parameters, or null */
export function parsePasswordHash(value) {
  if (typeof value !== 'string') return null
  const a = ARGON2_RE.exec(value)
  if (a) {
    const memory = Number(a[1])
    const passes = Number(a[2])
    const parallelism = Number(a[3])
    if (!argon2ParamsOk(memory, passes, parallelism)) return null
    const salt = Buffer.from(a[4], 'base64url')
    const hash = Buffer.from(a[5], 'base64url')
    if (!saltSizeOk(salt) || !hashSizeOk(hash)) return null
    return { algo: 'argon2id', memory, passes, parallelism, tagLength: hash.length, salt, hash }
  }
  const m = SCRYPT_RE.exec(value)
  if (!m) return null
  const ln = Number(m[1])
  const r = Number(m[2])
  const p = Number(m[3])
  if (!Number.isInteger(ln) || ln < 10 || ln > 20) return null
  if (!Number.isInteger(r) || r < 1 || r > 32) return null
  if (!Number.isInteger(p) || p < 1 || p > 16) return null
  const salt = Buffer.from(m[4], 'base64url')
  const hash = Buffer.from(m[5], 'base64url')
  if (!saltSizeOk(salt) || !hashSizeOk(hash)) return null
  return { algo: 'scrypt', ln, r, p, N: 2 ** ln, salt, hash }
}

function scryptMaxmem(N, r) {
  // OpenSSL needs roughly 128 * N * r bytes; leave headroom for its overhead.
  return Math.max(64 * 1024 * 1024, 128 * N * r * 2)
}

/** hash a password for storage; the CLI helper uses this too */
export function hashPassword(password, opts = {}) {
  const { algo = DEFAULT_HASH_ALGO } = opts
  if (typeof password !== 'string' || !password) throw new Error('password must not be empty')
  if (Buffer.byteLength(password, 'utf8') > 1024) throw new Error('password is too long')
  if (algo === 'argon2id') {
    const {
      memory = ARGON2_DEFAULTS.memory,
      passes = ARGON2_DEFAULTS.passes,
      parallelism = ARGON2_DEFAULTS.parallelism,
      tagLength = ARGON2_DEFAULTS.tagLength,
    } = opts
    if (!HAS_ARGON2)
      throw new Error(
        `argon2id hashing needs Node 24.8+ (crypto.argon2); ${process.version} only has scrypt — pass algo: 'scrypt'`,
      )
    if (!argon2ParamsOk(memory, passes, parallelism))
      throw new Error('invalid argon2id memory/passes/parallelism')
    if (!Number.isInteger(tagLength) || tagLength < 16 || tagLength > 64)
      throw new Error('invalid argon2id tagLength')
    const salt = crypto.randomBytes(16)
    const hash = crypto.argon2Sync('argon2id', {
      message: Buffer.from(password, 'utf8'),
      nonce: salt,
      parallelism,
      tagLength,
      memory,
      passes,
    })
    return `argon2id$m=${memory},t=${passes},p=${parallelism}$${salt.toString('base64url')}$${hash.toString('base64url')}`
  }
  if (algo !== 'scrypt') throw new Error(`unknown hash algo ${JSON.stringify(algo)}`)
  const { ln = 15, r = 8, p = 1 } = opts
  if (!Number.isInteger(ln) || ln < 10 || ln > 20) throw new Error('invalid scrypt ln')
  if (!Number.isInteger(r) || r < 1 || r > 32) throw new Error('invalid scrypt r')
  if (!Number.isInteger(p) || p < 1 || p > 16) throw new Error('invalid scrypt p')
  const N = 2 ** ln
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 32, { N, r, p, maxmem: scryptMaxmem(N, r) })
  return `scrypt$ln=${ln},r=${r},p=${p}$${salt.toString('base64url')}$${hash.toString('base64url')}`
}

/** verify a password against a stored PHC hash (argon2id or scrypt) */
export async function verifyPassword(password, stored) {
  const parsed = parsePasswordHash(stored)
  if (!parsed || typeof password !== 'string' || !password) return false
  try {
    const got =
      parsed.algo === 'argon2id'
        ? // a runtime without crypto.argon2 cannot check these; makeAuthConfig
          // refuses to load such a users file, so this only guards stray calls
          argon2Async &&
          (await argon2Async('argon2id', {
            message: Buffer.from(password, 'utf8'),
            nonce: parsed.salt,
            parallelism: parsed.parallelism,
            tagLength: parsed.tagLength,
            memory: parsed.memory,
            passes: parsed.passes,
          }))
        : await scryptAsync(password, parsed.salt, parsed.hash.length, {
            N: parsed.N,
            r: parsed.r,
            p: parsed.p,
            maxmem: scryptMaxmem(parsed.N, parsed.r),
          })
    return Boolean(got) && got.length === parsed.hash.length && crypto.timingSafeEqual(got, parsed.hash)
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
    if (!HAS_ARGON2) {
      for (const [user, account] of users) {
        if (parsePasswordHash(account.passwordHash)?.algo === 'argon2id')
          throw new Error(
            `account ${JSON.stringify(user)} has an argon2id hash, but ${process.version} has no crypto.argon2 — run Node 24.8+`,
          )
      }
    }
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
