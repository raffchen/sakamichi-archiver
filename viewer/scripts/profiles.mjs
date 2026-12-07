/* Per-reader preferred names.

   Kept in a small JSON sidecar next to the search DB (the DB is derived;
   names are user state and must survive rebuilds). This file is written only
   by the server, once per name change, and atomically. The username is the
   key from VIEWER_USERS_FILE / VIEWER_OWNER; the preferred name is free text
   (1-40 characters, no control characters) and never changes the username. */

import fs from 'node:fs'
import path from 'node:path'

export const PROFILE_VERSION = 1
export const MAX_NAME = 40
const USER_RE = /^[A-Za-z0-9_-]{1,32}$/
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const CONTROL_RE = /[\u0000-\u001f\u007f]/

/** trim + validate a preferred name; null when unusable */
export function cleanDisplayName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (!name || name.length > MAX_NAME || CONTROL_RE.test(name)) return null
  return name
}

export function emptyProfiles() {
  return { v: PROFILE_VERSION, users: {} }
}

export function sanitizeProfiles(j) {
  if (!j || j.v !== PROFILE_VERSION || !j.users || typeof j.users !== 'object' || Array.isArray(j.users))
    return emptyProfiles()
  const users = {}
  for (const [user, raw] of Object.entries(j.users)) {
    if (!USER_RE.test(user) || DANGEROUS_KEYS.has(user)) continue
    const name = cleanDisplayName(raw?.name)
    if (!name) continue
    users[user] = {
      name,
      ...(typeof raw?.updated_at === 'string' ? { updated_at: raw.updated_at } : {}),
    }
  }
  return { v: PROFILE_VERSION, users }
}

export function loadProfiles(file) {
  try {
    return sanitizeProfiles(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return emptyProfiles() // missing/corrupt/private — names fall back
  }
}

export function saveProfiles(file, profiles) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(profiles))
  fs.renameSync(tmp, file) // atomic — no torn names on crash
}

/** set one name in place; returns the cleaned name or null */
export function setProfileName(profiles, user, value, now = new Date().toISOString()) {
  const name = cleanDisplayName(value)
  if (!name || !USER_RE.test(user || '') || DANGEROUS_KEYS.has(user)) return null
  profiles.users[user] = { name, updated_at: now }
  return name
}

export function profileName(profiles, user) {
  const name = profiles?.users?.[user]?.name
  return typeof name === 'string' ? name : null
}
