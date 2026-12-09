#!/usr/bin/env node
/* Generate one account entry for VIEWER_USERS_FILE.

   The password is read from stdin so it never lands in argv or shell
   history. Example:

     read -rsp 'Password: ' PW; echo
     printf '%s' "$PW" | node scripts/hash-password.mjs raff "Raff"
     unset PW

   Output is a JSON object ready to paste under "users". Hashes are argon2id on
   Node 24.8+ and scrypt on older runtimes (pass --scrypt to force scrypt);
   both verify fine either way. */

import fs from 'node:fs'
import { DEFAULT_HASH_ALGO, HAS_ARGON2, hashPassword, RESERVED_USERNAMES, USERNAME_RE } from './auth.mjs'

const args = process.argv.slice(2)
const forceScrypt = args[0] === '--scrypt'
const [username, displayName = ''] = forceScrypt ? args.slice(1) : args
if (!username || !USERNAME_RE.test(username) || RESERVED_USERNAMES.has(username)) {
  console.error('usage: printf %s "$PASSWORD" | node scripts/hash-password.mjs [--scrypt] <username> [display-name]')
  console.error('username: A-Z, a-z, 0-9, _ or -; max 32 characters')
  process.exit(2)
}
if (Buffer.byteLength(displayName, 'utf8') > 60) {
  console.error('display name is too long (max 60 bytes)')
  process.exit(2)
}
if (process.stdin.isTTY) {
  console.error('password must arrive on stdin (never argv)')
  process.exit(2)
}

const password = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '')
if (!password) {
  console.error('empty password')
  process.exit(2)
}

const algo = forceScrypt ? 'scrypt' : DEFAULT_HASH_ALGO
if (!forceScrypt && !HAS_ARGON2)
  console.error(`note: ${process.version} has no crypto.argon2 — writing a scrypt hash (verifies fine, Node 24.8+ preferred)`)

const account = { password_hash: hashPassword(password, { algo }) }
if (displayName) account.display_name = displayName
process.stdout.write(`${JSON.stringify({ [username]: account }, null, 2)}\n`)
