/* Group Digest read model + API (schema v16 notable_months).

   Reads month-anchored happening storylines produced by the Editor Pass
   (generate-notables.mjs / import-notables.mjs), folds cross-month attachments
   into their target storylines, enriches posts with metadata and canonical
   romanized member names, and serves the site/month read API
   (/api/digests/notable). Also owns the deterministic boot/CLI sync that
   prunes months whose source candidate notables vanished without touching
   stale-but-present rows (regeneration is the Editor Pass CLI's job). */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeMonth } from './member-stats.mjs'
import { buildAliasMap, replaceMemberAliases } from './member-aliases.mjs'
import { notableStorylineId } from './notable-kinds.mjs'
import { canonicalizeShowTitles } from './shows.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function emptyNotablePayload() {
  return {
    months: [],
    generated: { months: 0, storylines: 0, entries: 0, latest_at: null },
  }
}

/** Accepts YYYY-MM or YYYY/MM; returns YYYY-MM or null. */
export function normalizeMonthParam(value) {
  const m = /^(\d{4})[/-](\d{2})$/.exec(String(value ?? '').trim())
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null
  return `${m[1]}-${m[2]}`
}

/** Calendar month bounds as ISO dates (YYYY-MM-01 .. last day). */
export function monthBounds(month) {
  const m = normalizeMonthParam(month)
  if (!m) return null
  const [y, mo] = m.split('-').map(Number)
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return { month: m, start: `${m}-01`, end: `${m}-${String(last).padStart(2, '0')}` }
}

const normMember = (s) =>
  String(s ?? '')
    .replace(/[\s_\u3000]+/g, '')
    .replace(/﨑/g, '崎')
    .replace(/髙/g, '高')
    .toLowerCase()

function addName(map, jp, roman) {
  const j = String(jp ?? '').trim()
  const r = String(roman ?? '').trim()
  if (!j || !r) return
  const key = normMember(j)
  if (key && !map.has(key)) map.set(key, r)
  const tight = j.replace(/[\s_\u3000]+/g, '')
  if (tight.length >= 2 && tight.length <= 10) {
    for (let i = 1; i < tight.length; i++) {
      const form = `${tight.slice(0, i)} ${tight.slice(i)}`
      const k = normMember(form)
      if (k && !map.has(k)) map.set(k, r)
    }
  }
}

/** Build normalized-name -> romanized-name map from config + generations. */
export function buildMemberNameMap({ config = null, generations = null } = {}) {
  const map = new Map()
  for (const [slug, m] of Object.entries(config?.members ?? {})) addName(map, slug, m?.roman)
  for (const [site, entries] of Object.entries(generations ?? {})) {
    if (String(site).startsWith('_') || !entries || typeof entries !== 'object') continue
    for (const g of Object.values(entries)) {
      if (!g || typeof g !== 'object') continue
      addName(map, g.name, g.roman)
    }
  }
  return map
}

/** Load the canonical romanized-name map from the tracked/archived JSON files. */
export function loadMemberNameMap({
  configFile = path.join(HERE, '..', 'archive.config.json'),
  generationsFile = path.join(HERE, '..', 'public', 'blog-generations.json'),
} = {}) {
  let config = null
  let generations = null
  try {
    config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  } catch {
    /* optional in stripped deployments/tests */
  }
  try {
    generations = JSON.parse(fs.readFileSync(generationsFile, 'utf8'))
  } catch {
    /* optional */
  }
  return buildMemberNameMap({ config, generations })
}

function toNameLookup(memberNames) {
  if (memberNames instanceof Map) return memberNames
  if (memberNames && typeof memberNames === 'object') {
    const map = new Map()
    for (const [k, v] of Object.entries(memberNames)) {
      const n = normMember(k)
      if (n && v) map.set(n, String(v))
    }
    return map
  }
  return null
}

function resolveMemberName(memberKey, fallbackName, nameMap) {
  for (const candidate of [memberKey, fallbackName, String(memberKey ?? '').replace(/_?リレー$/, '')]) {
    const n = normMember(candidate)
    if (n && nameMap?.has(n)) return nameMap.get(n)
  }
  return String(fallbackName ?? '').trim() || String(memberKey ?? '').replace(/_/g, ' ').trim()
}

const parsePayload = (value) => {
  let p = value
  if (typeof p === 'string') {
    try {
      p = JSON.parse(p)
    } catch {
      return { storylines: [], attachments: [] }
    }
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { storylines: [], attachments: [] }
  return {
    storylines: Array.isArray(p.storylines) ? p.storylines : [],
    attachments: Array.isArray(p.attachments) ? p.attachments : [],
  }
}

/**
 * Merge stored notable_months rows into the public month/storyline feed.
 * Cross-month attachments are folded into their target storyline even when
 * the target month is outside the requested filter. Storylines within a month
 * are ordered by notable date (first/anchor date, newest first).
 */
export function buildNotableFeed({
  rows = [],
  posts = [],
  memberNames = null,
  facts = [],
  site = null,
  month = null,
} = {}) {
  const siteFilter = site ? String(site).trim().toLowerCase() : null
  const monthParamProvided = month != null && String(month).trim() !== ''
  const requestedMonth = monthParamProvided ? normalizeMonthParam(month) : null
  if (monthParamProvided && !requestedMonth) return emptyNotablePayload()

  const postBySiteKey = new Map()
  const postBySiteId = new Map()
  for (const p of posts ?? []) {
    if (!p || p.post_id == null) continue
    const pSite = String(p.site ?? '').trim().toLowerCase()
    const memberKey = String(p.member_key ?? '')
    const postId = String(p.post_id)
    const entry = {
      post_id: postId,
      member_key: memberKey,
      site: pSite,
      at: String(p.at ?? ''),
      title: p.title == null ? null : String(p.title),
      member_name: p.member_name == null ? '' : String(p.member_name),
    }
    postBySiteKey.set(`${pSite}\u0000${memberKey}\u0000${postId}`, entry)
    const idKey = `${pSite}\u0000${postId}`
    const prev = postBySiteId.get(idKey)
    if (!prev || (/リレー$/.test(prev.member_key) && !/リレー$/.test(memberKey))) postBySiteId.set(idKey, entry)
  }

  const parsedRows = []
  const latestGenByMonth = new Map()
  const storyById = new Map()
  const stories = []

  /* pass 1: parse rows and collect every storyline (attachments may live in
     a later month row processed before the earlier target row) */
  for (const row of rows ?? []) {
    if (!row || !row.site || !row.month) continue
    const rowSite = String(row.site).trim().toLowerCase()
    const rowMonth = normalizeMonth(row.month)
    if (!rowMonth) continue
    const payload = parsePayload(row.payload)
    const genAt = row.generated_at == null ? null : String(row.generated_at)
    parsedRows.push({ payload })
    if (genAt && (!siteFilter || rowSite === siteFilter)) {
      const prev = latestGenByMonth.get(rowMonth)
      if (!prev || genAt > prev) latestGenByMonth.set(rowMonth, genAt)
    }
    for (const raw of payload.storylines) {
      if (!raw || typeof raw !== 'object') continue
      const anchorId = raw.anchor_post_id == null ? '' : String(raw.anchor_post_id)
      let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : ''
      if (!id && anchorId) {
        try {
          id = notableStorylineId(rowSite, anchorId)
        } catch {
          id = ''
        }
      }
      if (!id || storyById.has(id)) continue
      const kind = String(raw.kind ?? '').trim()
      const title = String(raw.title ?? '').trim()
      if (!kind || !title) continue
      const basePostIds = [
        ...new Set((Array.isArray(raw.post_ids) ? raw.post_ids : []).map((x) => String(x)).filter(Boolean)),
      ]
      const keyPostsRaw = Array.isArray(raw.key_posts)
        ? raw.key_posts.filter((kp) => kp && kp.post_id != null)
        : []
      const postAnglesRaw = {}
      if (raw.post_angles && typeof raw.post_angles === 'object' && !Array.isArray(raw.post_angles)) {
        for (const [pid, angle] of Object.entries(raw.post_angles)) {
          const id = String(pid ?? '').trim()
          const text = String(angle ?? '').trim()
          if (id && text) postAnglesRaw[id] = text
        }
      }
      const story = {
        id,
        site: rowSite,
        month: rowMonth,
        kind,
        title,
        summary: String(raw.summary ?? '').trim(),
        significance: String(raw.significance ?? '').trim(),
        anchor_post_id: anchorId || basePostIds[0] || '',
        anchor_at: String(raw.anchor_at ?? raw.anchor_date ?? ''),
        basePostIds,
        keyPostsRaw,
        postAnglesRaw,
        attachments: [],
      }
      storyById.set(id, story)
      stories.push(story)
    }
  }

  /* pass 2: fold attachments into targets across months */
  for (const { payload } of parsedRows) {
    for (const att of payload.attachments) {
      if (!att || att.storyline_id == null || att.post_id == null) continue
      const target = storyById.get(String(att.storyline_id))
      if (!target) continue // stale/orphan attachment target is skipped
      target.attachments.push({
        post_id: String(att.post_id),
        member_key: String(att.member_key ?? ''),
        angle: String(att.angle ?? '').trim(),
      })
    }
  }

  const nameMap = toNameLookup(memberNames)
  const aliasMap = buildAliasMap({ memberNames: nameMap, facts })
  const cleanText = (v) => canonicalizeShowTitles(replaceMemberAliases(v, aliasMap))
  const enriched = []
  for (const story of stories) {
    if (siteFilter && story.site !== siteFilter) continue
    if (requestedMonth && story.month !== requestedMonth) continue
    const keyRawById = new Map()
    for (const kp of story.keyPostsRaw) {
      const pid = String(kp.post_id)
      if (!pid || keyRawById.has(pid)) continue
      keyRawById.set(pid, {
        post_id: pid,
        member_name: String(kp.member_name ?? '').trim(),
        angle: String(kp.angle ?? '').trim(),
      })
    }
    const postsById = new Map()
    const addPost = ({ postId, memberKey = '', angle = '', attached = false }) => {
      if (!postId) return
      const id = String(postId)
      const prev = postsById.get(id)
      const keyRaw = keyRawById.get(id)
      if (prev) {
        /* duplicate base/attached post_id: merge into the first entry */
        const nextAngle = keyRaw?.angle || angle
        if (!prev.angle && nextAngle) prev.angle = cleanText(nextAngle)
        return
      }
      const meta =
        (memberKey && postBySiteKey.get(`${story.site}\u0000${memberKey}\u0000${id}`)) ||
        postBySiteId.get(`${story.site}\u0000${id}`)
      const resolvedKey = String(memberKey || meta?.member_key || '')
      const resolvedName =
        keyRaw?.member_name || resolveMemberName(resolvedKey, meta?.member_name ?? '', nameMap)
      postsById.set(id, {
        post_id: id,
        member_key: resolvedKey,
        member_name: resolvedName,
        site: story.site,
        at: meta?.at ?? '',
        title: meta?.title == null ? null : String(meta.title),
        angle: cleanText(keyRaw?.angle || angle || ''),
        attached: Boolean(attached),
      })
    }
    for (const pid of story.basePostIds) {
      addPost({ postId: pid, angle: story.postAnglesRaw[pid] ?? '' })
    }
    for (const att of story.attachments) {
      const prev = postsById.get(att.post_id)
      if (prev) {
        if (!prev.angle && att.angle) prev.angle = cleanText(att.angle)
        continue
      }
      addPost({ postId: att.post_id, memberKey: att.member_key, angle: att.angle, attached: true })
    }
    const posts = [...postsById.values()].sort((a, b) => {
      if (a.at !== b.at) return a.at < b.at ? -1 : 1
      if (a.post_id !== b.post_id) return a.post_id < b.post_id ? -1 : 1
      return a.member_key < b.member_key ? -1 : a.member_key > b.member_key ? 1 : 0
    })
    const key_posts = []
    const seenKey = new Set()
    for (const [pid, raw] of keyRawById) {
      if (seenKey.has(pid)) continue
      seenKey.add(pid)
      const p = postsById.get(pid)
      key_posts.push({
        post_id: pid,
        member_key: p?.member_key ?? '',
        member_name: raw.member_name || p?.member_name || resolveMemberName('', '', nameMap),
        angle: cleanText(raw.angle || p?.angle || ''),
        site: story.site,
        at: p?.at ?? '',
        title: p?.title ?? null,
      })
    }
    const ats = posts.map((p) => p.at).filter(Boolean).sort()
    const first_at = ats[0] ?? story.anchor_at ?? ''
    const last_at = ats[ats.length - 1] ?? story.anchor_at ?? ''
    enriched.push({
      id: story.id,
      site: story.site,
      month: story.month,
      kind: story.kind,
      title: cleanText(story.title),
      summary: cleanText(story.summary),
      significance: cleanText(story.significance),
      anchor_post_id: story.anchor_post_id,
      anchor_at: story.anchor_at || first_at,
      first_at,
      last_at,
      date_range: { start: first_at, end: last_at },
      post_count: posts.length,
      post_ids: posts.map((p) => p.post_id),
      key_posts,
      posts,
    })
  }

  const byMonth = new Map()
  for (const s of enriched) {
    if (!byMonth.has(s.month)) byMonth.set(s.month, [])
    byMonth.get(s.month).push(s)
  }
  const outMonths = []
  for (const m of [...byMonth.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))) {
    const list = byMonth.get(m)
    list.sort((a, b) => {
      const ad = a.first_at || a.anchor_at || a.last_at || ''
      const bd = b.first_at || b.anchor_at || b.last_at || ''
      if (ad !== bd) return ad > bd ? -1 : 1
      const al = a.last_at || ''
      const bl = b.last_at || ''
      if (al !== bl) return al > bl ? -1 : 1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const b = monthBounds(m)
    outMonths.push({
      month: m,
      start: b.start,
      end: b.end,
      storylines: list,
      generated_at: latestGenByMonth.get(m) ?? null,
    })
  }
  if (requestedMonth && !outMonths.some((m) => m.month === requestedMonth)) {
    const b = monthBounds(requestedMonth)
    outMonths.push({
      month: requestedMonth,
      start: b.start,
      end: b.end,
      storylines: [],
      generated_at: latestGenByMonth.get(requestedMonth) ?? null,
    })
    outMonths.sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))
  }
  const totalStorylines = outMonths.reduce((n, m) => n + m.storylines.length, 0)
  const totalEntries = outMonths.reduce(
    (n, m) => n + m.storylines.reduce((k, s) => k + s.post_count, 0),
    0,
  )
  const latest_at =
    outMonths.reduce((max, m) => (m.generated_at && m.generated_at > max ? m.generated_at : max), '') || null
  return {
    months: outMonths,
    generated: { months: outMonths.length, storylines: totalStorylines, entries: totalEntries, latest_at },
  }
}

/** Deterministic sync: prune notable_months rows whose source (site, month)
 *  no longer has eligible non-other member-digest notables. Stale-but-present
 *  rows are intentionally kept (and stay servable) until the Editor Pass CLI
 *  regenerates them. No model calls. */
export function syncNotableMonths(store) {
  let siteByMember
  try {
    siteByMember = new Map((store.memberSites?.() ?? []).map((r) => [r.member_key, r.site]))
  } catch {
    return { months: store.notableMonthRows().length, pruned: 0 }
  }
  const source = new Set()
  for (const row of store.digestNotables()) {
    const site = siteByMember.get(row.member_key)
    if (!site) continue
    const month = normalizeMonthParam(row.month)?.replace('-', '/')
    if (!month) continue
    const hasCandidate = (Array.isArray(row.notable) ? row.notable : []).some(
      (n) =>
        n &&
        n.post_id != null &&
        n.kind !== 'other' &&
        typeof n.blurb === 'string' &&
        n.blurb.trim(),
    )
    if (hasCandidate) source.add(`${String(site).toLowerCase()}\u0000${month}`)
  }
  const keep = []
  for (const row of store.notableMonthRows()) {
    const month = normalizeMonthParam(row.month)?.replace('-', '/')
    if (month && source.has(`${String(row.site ?? '').toLowerCase()}\u0000${month}`)) {
      keep.push({ site: row.site, month: row.month })
    }
  }
  const pruned = store.pruneNotableMonths(keep)
  return { months: keep.length, pruned }
}

/** Read-side API for the group Digest feed. `getNotable({ month, site })`
 *  returns the month/storyline payload; null when the DB is absent or a
 *  provided month is malformed. Cached per query while notable_months is
 *  unchanged. */
export function createNotableApi({ getDb, maxEntries = 200, memberNames = null } = {}) {
  if (typeof getDb !== 'function') throw new Error('createNotableApi: getDb function required')
  const cap = Math.max(1, Math.floor(Number(maxEntries) || 200))
  const cache = new Map()

  function revision(db) {
    const rows = db
      .prepare('SELECT site, month, input_hash, generated_at FROM notable_months ORDER BY site, month')
      .all()
    return rows.map((r) => `${r.site}:${r.month}:${r.input_hash}:${r.generated_at}`).join('|')
  }

  function remember(key, stamp, payload) {
    cache.delete(key)
    cache.set(key, { stamp, payload })
    while (cache.size > cap) cache.delete(cache.keys().next().value)
    return payload
  }

  return {
    getNotable(query = {}) {
      const db = getDb()
      if (!db) return null
      const q = typeof query === 'string' ? { month: query } : (query ?? {})
      let month = null
      if (q.month != null && String(q.month).trim() !== '') {
        month = normalizeMonthParam(q.month)
        if (!month) return null
      }
      const site = q.site != null && String(q.site).trim() !== '' ? String(q.site).trim().toLowerCase() : null
      const key = `${month ?? 'all'}|${site ?? 'all'}`
      const stamp = revision(db)
      const hit = cache.get(key)
      if (hit && hit.stamp === stamp) return hit.payload

      let rows = []
      try {
        rows = db
          .prepare(
            `SELECT site, month, payload, input_hash, src, prompt, generated_at
               FROM notable_months ORDER BY month DESC, site ASC`,
          )
          .all()
          .map((r) => ({
            site: r.site,
            month: r.month,
            payload: r.payload,
            input_hash: r.input_hash,
            src: r.src ?? null,
            prompt: r.prompt ?? null,
            generated_at: r.generated_at ?? null,
          }))
      } catch (e) {
        /* a missing table is a hard read error (server turns it into 503) */
        throw e
      }
      let posts = []
      try {
        posts = db
          .prepare(
            'SELECT member_key, post_id, at, title, site, member_name FROM posts',
          )
          .all()
          .map((p) => ({
            member_key: p.member_key,
            post_id: String(p.post_id),
            at: p.at ?? '',
            title: p.title ?? null,
            site: p.site ?? null,
            member_name: p.member_name ?? null,
          }))
      } catch {
        /* older/minimal DBs without posts: enrich what the payload carries */
      }
      let facts = []
      try {
        facts = db
          .prepare('SELECT member_key, facts FROM member_facts')
          .all()
          .map((r) => {
            let factsObj = r.facts
            if (typeof factsObj === 'string') {
              try {
                factsObj = JSON.parse(factsObj)
              } catch {
                factsObj = null
              }
            }
            return { member_key: r.member_key, facts: factsObj }
          })
      } catch {
        /* optional facts table */
      }
      const payload = buildNotableFeed({ rows, posts, memberNames, facts, site, month })
      return remember(key, stamp, payload)
    },
    clearCache() {
      cache.clear()
    },
  }
}
