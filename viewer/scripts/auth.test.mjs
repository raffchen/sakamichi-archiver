import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AUTH_TTL_MS,
  hashPassword,
  makeAuthConfig,
  parsePasswordHash,
  parseSessionCookie,
  sessionCookieValue,
  verifyPassword,
} from './auth.mjs'

const dirs = []
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true })
})

function usersFile(users) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakamichi-auth-'))
  dirs.push(dir)
  const file = path.join(dir, 'users.json')
  fs.writeFileSync(file, JSON.stringify({ v: 1, users }))
  return file
}

describe('password hashes', () => {
  it('uses a unique salt and scrypt PHC format', () => {
    const a = hashPassword('correct horse')
    const b = hashPassword('correct horse')
    expect(a).toMatch(/^scrypt\$ln=15,r=8,p=1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
    expect(a).not.toBe(b)
    expect(parsePasswordHash(a)).not.toBeNull()
  })

  it('verifies only the matching password', async () => {
    const stored = hashPassword('correct horse')
    await expect(verifyPassword('correct horse', stored)).resolves.toBe(true)
    await expect(verifyPassword('wrong', stored)).resolves.toBe(false)
    await expect(verifyPassword('correct horse', 'not-a-hash')).resolves.toBe(false)
  })
})

describe('makeAuthConfig', () => {
  it('keeps the legacy VIEWER_PASSWORD mode working', async () => {
    const cfg = makeAuthConfig({ legacyPassword: 'hunter2', legacyUser: 'raff' })
    expect(cfg.enabled).toBe(true)
    expect(cfg.usernameRequired).toBe(false)
    expect(cfg.owner).toBe('raff')
    expect(cfg.displayName('raff')).toBe('raff')
    await expect(cfg.verify('raff', 'hunter2')).resolves.toBe(true)
    await expect(cfg.verify('raff', 'wrong')).resolves.toBe(false)
  })

  it('loads hashed accounts from VIEWER_USERS_FILE', async () => {
    const h = hashPassword('secret')
    const file = usersFile({
      raff: { password_hash: h, display_name: 'Raff' },
      friend: { password_hash: hashPassword('other'), display_name: 'Mio' },
    })
    const cfg = makeAuthConfig({ usersFile: file, authSecret: 'stable' })
    expect(cfg.enabled).toBe(true)
    expect(cfg.usernameRequired).toBe(true)
    expect(cfg.owner).toBe('raff')
    expect(cfg.displayName('friend')).toBe('Mio')
    await expect(cfg.verify('raff', 'secret')).resolves.toBe(true)
    await expect(cfg.verify('friend', 'other')).resolves.toBe(true)
    await expect(cfg.verify('friend', 'secret')).resolves.toBe(false)
    await expect(cfg.verify('missing', 'secret')).resolves.toBe(false)
  })

  it('rejects plaintext passwords and bad usernames', () => {
    expect(() => makeAuthConfig({ usersFile: usersFile({ raff: { password: 'x' } }) })).toThrow(
      /plaintext password/,
    )
    expect(() => makeAuthConfig({ usersFile: usersFile({ 'bad name': { password_hash: hashPassword('x') } }) })).toThrow(
      /invalid username/,
    )
    expect(() => makeAuthConfig({ usersFile: usersFile({ guest: { password_hash: hashPassword('x') } }) })).toThrow(
      /reserved username/,
    )
  })

  it('is disabled when nothing is configured', () => {
    const cfg = makeAuthConfig()
    expect(cfg.enabled).toBe(false)
    expect(cfg.secret).toBeNull()
  })
})

describe('session cookies', () => {
  const secret = Buffer.from('test-secret')

  it('round-trips the user and rejects tampering/expiry', () => {
    const exp = Date.now() + AUTH_TTL_MS
    const raw = sessionCookieValue('raff', exp, secret)
    expect(parseSessionCookie(raw, secret)).toBe('raff')
    expect(parseSessionCookie(raw, Buffer.from('other'))).toBeNull()
    expect(parseSessionCookie(`${raw.slice(0, -1)}0`, secret)).toBeNull()
    expect(parseSessionCookie(raw, secret, exp + 1)).toBeNull()
  })

  it('rejects malformed values', () => {
    expect(parseSessionCookie('', secret)).toBeNull()
    expect(parseSessionCookie('raff|1234.nothex', secret)).toBeNull()
    expect(parseSessionCookie('bad name|9999999999999.' + 'a'.repeat(64), secret)).toBeNull()
  })
})
