#!/usr/bin/env node
/* Generate one account entry for VIEWER_USERS_FILE.

   The password is read from stdin so it never lands in argv or shell
   history. Example:

     read -rsp 'Password: ' PW; echo
     printf '%s' "$PW" | node scripts/hash-password.mjs raff "Raff"
     unset PW

   Output is a JSON object ready to paste under "users". */

import fs from 'node:fs'
import { hashPassword, RESERVED_USERNAMES, USERNAME_RE } from './auth.mjs'

const [username, displayName = ''] = process.argv.slice(2)
if (!username || !USERNAME_RE.test(username) || RESERVED_USERNAMES.has(username)) {
  console.error('usage: printf %s "$PASSWORD" | node scripts/hash-password.mjs <username> [display-name]')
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

const account = { password_hash: hashPassword(password) }
if (displayName) account.display_name = displayName
process.stdout.write(`${JSON.stringify({ [username]: account }, null, 2)}\n`)
