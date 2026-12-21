/* Fan-wiki facts bridge (Phase 3): reads the syncer's cached
   logs/wiki-members-<site>.json files (shared /data/logs volume) and turns
   each member's v2 `facts` entry into a member_facts row. Kept separate from
   build-index so the cache/signature/mapping rules are unit-tested.

   Cache v1 files (the older portrait-only shape with no `_meta.v === 2`) are
   ignored gracefully: missing/partial coverage just yields fewer entries. */
import fs from 'node:fs'
import path from 'node:path'
import { factsInputHash } from './db.mjs'

export const WIKI_SITES = ['nogizaka46', 'sakurazaka46', 'hinatazaka46']
export const WIKI_SOURCE = 'akb48.fandom.com'
export const WIKI_CACHE_VERSION = 2

/** Same normalization as build-index's normKey + grab-blog's norm_name. */
export function normalizeFactName(name) {
  return String(name ?? '')
    .replace(/_/g, ' ')
    .replace(/﨑/g, '崎')
    .replace(/\s+/g, '')
    .toLowerCase()
}

/** Stat-based signature over the three cache files (size + mtime seconds). */
export function wikiCacheSig(logsDir, sites = WIKI_SITES) {
  return sites
    .map((site) => {
      const file = path.join(logsDir, `wiki-members-${site}.json`)
      try {
        const st = fs.statSync(file)
        if (!st.isFile()) return `${site}:notfile`
        return `${site}:${st.size}:${Math.floor(st.mtimeMs / 1000)}`
      } catch {
        return `${site}:missing`
      }
    })
    .join('|')
}

/**
 * Load facts entries from the wiki cache files.
 * @param {string} logsDir
 * @param {Array<{member_key:string, site?:string|null, name?:string, roman?:string|null}>} members
 * @param {{sites?: string[]}} [opts]
 */
export function loadWikiFacts(logsDir, members = [], { sites = WIKI_SITES } = {}) {
  const byName = new Map()
  const add = (name, val) => {
    const key = normalizeFactName(name)
    if (key && !byName.has(key)) byName.set(key, val)
  }
  for (const m of members ?? []) {
    if (!m?.member_key) continue
    const val = { member_key: m.member_key, site: m.site ?? null }
    add(m.member_key, val)
    add(m.name, val)
    add(m.roman, val)
  }
  const entries = []
  const seenKeys = new Set()
  let files = 0
  let skipped = 0
  let unmatched = 0
  for (const site of sites) {
    const file = path.join(logsDir, `wiki-members-${site}.json`)
    let stat = null
    try {
      stat = fs.statSync(file)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      skipped++
      continue
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      skipped++
      continue
    }
    const meta = raw._meta && typeof raw._meta === 'object' ? raw._meta : null
    const fetchedFallback = new Date(stat.mtimeMs).toISOString()
    let used = false
    for (const [title, entry] of Object.entries(raw)) {
      if (title === '_meta') continue
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        skipped++
        continue
      }
      const facts = entry.facts
      if (
        !facts ||
        typeof facts !== 'object' ||
        Array.isArray(facts) ||
        Object.keys(facts).length === 0 ||
        (meta && meta.v != null && meta.v !== WIKI_CACHE_VERSION)
      ) {
        skipped++
        continue
      }
      const resolved =
        byName.get(normalizeFactName(entry.jp)) || byName.get(normalizeFactName(title)) || null
      if (!resolved) {
        unmatched++
        continue
      }
      if (seenKeys.has(resolved.member_key)) continue
      const sourceRev = Number.isFinite(Number(entry.rev)) && entry.rev != null ? Number(entry.rev) : null
      const fetchedAt =
        meta && typeof meta.refreshed_at === 'string' && meta.refreshed_at
          ? meta.refreshed_at
          : fetchedFallback
      const inputHash = factsInputHash({ source: WIKI_SOURCE, sourceRev, facts })
      entries.push({
        member_key: resolved.member_key,
        site: resolved.site ?? site,
        facts,
        source: WIKI_SOURCE,
        source_rev: sourceRev,
        fetched_at: fetchedAt,
        input_hash: inputHash,
      })
      seenKeys.add(resolved.member_key)
      used = true
    }
    if (used) files++
  }
  return { entries, files, skipped, unmatched }
}
