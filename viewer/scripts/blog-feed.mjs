/* blog-feed.mjs — the cross-member blog feed's shared machinery, extracted
 * from server.mjs so it can be unit-tested without booting the server
 * (server.mjs listens + spawns an index build on import). Everything here is
 * pure given its inputs: a MEDIA dir, a post row list, or a DatabaseSync
 * handle over the search DB's `posts` table.
 *
 * Two sources of truth for the feed, with graceful fallback between them:
 *   - the search DB's `posts` table (O(1); built by scripts/db.mjs)
 *   - each member's _blogs.json on disk (authoritative; what /api/blog's
 *     file-scan fallback reads)
 * `siteNeighbors()` is the entry point the post-detail route uses: neighbors
 * (and rank) for one post *in the feed's ordering* — across members — trying
 * the DB first, then the file scan, and returning null when the post can't
 * be placed in the feed at all (its member excluded, or missing from both
 * sources) so the caller can fall back to the member-scoped chain.
 */
import fs from 'node:fs'
import path from 'node:path'

/* blog member dirs live at media/<site>/blogs/<key>/blog (group-first
   layout); the legacy flat tree media/blogs/<key> is still honored so the
   server works before and after a migration. blogMedia() builds /media URLs
   that match wherever the member's dir physically is. */
export const blogRoots = (media) => {
  const roots = []
  try {
    for (const d of fs.readdirSync(media, { withFileTypes: true }))
      if (d.isDirectory() && d.name !== 'blogs' && !d.name.startsWith('.'))
        roots.push({ root: path.join(media, d.name, 'blogs'), site: d.name })
  } catch {}
  roots.push({ root: path.join(media, 'blogs'), site: null }) // legacy flat tree
  return roots.filter((r) => fs.existsSync(r.root))
}

export const blogMedia = (site, key, rest) =>
  site
    ? `/media/${site}/blogs/${encodeURIComponent(key)}/blog/${rest}`
    : `/media/blogs/${encodeURIComponent(key)}/blog/${rest}`

/* the portrait mirror lives at blogs/<key>/single — a SIBLING of blog/, not
   inside it (grab-blog syncs the official portraits there), so unlike
   blogMedia there is no blog/ segment (B5: the thumb fallback's face-crop
   recovery must redirect here, not to a guaranteed-404 blog/files/ URL). */
export const blogMirrorUrl = (site, key, rest) =>
  site
    ? `/media/${site}/blogs/${encodeURIComponent(key)}/single/${rest}`
    : `/media/blogs/${encodeURIComponent(key)}/single/${rest}`

/* square card crops live under public/thumbs/blog/<key>/ (build-index
   generates them alongside the chat grid thumbs). build-index's thumbName()
   must stay in sync — files/<n>.<ext> -> <n>.jpg. */
export const blogThumbName = (t) => {
  const base = t.split('?')[0].split('/').pop() ?? ''
  const i = base.lastIndexOf('.')
  return (i > 0 ? base.slice(0, i) : base) + '.jpg'
}
export const blogThumb = (key, t) =>
  `/thumbs/blog/${encodeURIComponent(key)}/${encodeURIComponent(blogThumbName(t))}`

/* strip tags for the two-line lead. Official blog posts embed mail-app CSS
   (p.p1 {margin: ...}) inside <style> blocks — drop block CONTENT first or
   every lead would start with CSS (same rule as build-index's stripHtml) */
export const blogLead = (html) =>
  html
    ? html
        .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&[a-z#0-9]+;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140)
    : null

/* Rows carry the archived HTML as a `content` reference, not the derived
   lead: stripping tags is the single most expensive step in the file path
   (~5 ms per MB of entry HTML) and a member can hold 1,500+ posts, so callers
   slice to a page FIRST and derive only what they serve. */
export const withLead = ({ content, ...row }) => ({ ...row, lead: blogLead(content) })

/* "YYYY/MM/DD HH:mm:ss" (or ISO) -> "YYYY-MM"; null if undated. */
export const blogPostMonth = (at) => {
  const m = /^(\d{4})[/-](\d{2})/.exec(String(at ?? ''))
  return m ? `${m[1]}-${m[2]}` : null
}

/* month counts for a member's rows, newest month first: [{ month, count }]. */
export function blogMonths(rows) {
  const counts = new Map()
  for (const r of rows ?? []) {
    const m = blogPostMonth(r.at)
    if (m) counts.set(m, (counts.get(m) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([month, count]) => ({ month, count }))
}

/* rows limited to one "YYYY-MM" month (an absent month returns the list). */
export function filterBlogMonth(rows, month) {
  if (!month) return rows
  return (rows ?? []).filter((r) => blogPostMonth(r.at) === month)
}

/* A window over an oldest-first entry/row list. ?order=asc reads the list as
   stored; the default (newest-first) is the same list reversed, so the window
   is [total-offset-limit, total-offset) in source order. Pure so the server's
   pagination math is unit-tested rather than eyeballed. */
export function blogPage(rows, { offset = 0, limit = 25, order = 'desc' } = {}) {
  const total = rows.length
  if (order === 'asc') {
    const start = Math.min(offset, total)
    return { total, page: rows.slice(start, start + limit) }
  }
  const end = Math.max(0, total - offset)
  const start = Math.max(0, end - limit)
  return { total, page: rows.slice(start, end).reverse() }
}

/* "YYYY/MM/DD HH:mm:ss" sorts lexicographically. The tie-break on (id, key)
   makes this a TOTAL order, matching the DB's (at, post_id, member_key)
   ordering in dbNeighbors — without it the file scan and the SQL path rank
   two same-minute posts differently (relay accounts post several entries in
   one minute: 840 (site, at) groups in the 2026-12 archive), and the post's
   back-to-list page would depend on which source answered. */
export const byAt = (desc) => (a, b) => {
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0)
  const c =
    cmp(String(a.at ?? ''), String(b.at ?? '')) ||
    cmp(String(a.id ?? ''), String(b.id ?? '')) ||
    cmp(String(a.key ?? ''), String(b.key ?? ''))
  return desc ? -c : c
}

/* the WHERE clause shared by every posts-table feed query: ?site= narrows to
   one site, ?exclude=<key,key,…> drops whole members (the viewer's
   hide-graduated / hide-generation settings are client-side state the DB
   doesn't know — without it, oldest-first would return only hidden members'
   posts and the client filter would empty the list). */
export const postsWhere = (site, exclude) => {
  const exKeys = [...exclude]
  const where = [
    site != null ? 'site = ?' : null,
    exKeys.length ? `member_key NOT IN (${exKeys.map(() => '?').join(',')})` : null,
  ]
    .filter(Boolean)
    .join(' AND ')
  return { where: where ? `WHERE ${where}` : '', args: [...(site != null ? [site] : []), ...exKeys] }
}

/* file scan: read every member's _blogs.json (small files; directory
   metadata only, no bodies) and flatten to feed rows — the same shape
   /api/blog's fallback serves */
export function scanBlogPosts({ media, site, exclude }) {
  const posts = []
  for (const { root, site: rootSite } of blogRoots(media)) {
    for (const key of fs.readdirSync(root)) {
      let state = null
      try {
        state = JSON.parse(fs.readFileSync(path.join(root, key, 'blog', '_blogs.json'), 'utf8'))
      } catch {}
      if (!state?.entries?.length) continue
      if (site && (state.site ?? rootSite ?? '') !== site) continue
      if (exclude?.has(key)) continue // whole member hidden — skip their file entirely
      for (const e of state.entries)
        posts.push({
          key,
          member: state.member ?? key.replace(/_/g, ' '),
          site: state.site ?? rootSite ?? null,
          id: e.id,
          title: e.title,
          at: e.at,
          thumbnail: e.thumbnail ? blogMedia(rootSite, key, e.thumbnail) : null,
          thumb: e.thumbnail ? blogThumb(key, e.thumbnail) : null,
          content: e.content,
        })
    }
  }
  return posts
}

/* neighbors (and 0-based rank) for one post within an already-ordered row
   list. `rows` is in READING order — the order the feed is being read in —
   and rank is the position in it. prev/next are CHRONOLOGICAL regardless of
   the reading order (prev = older, next = newer), matching the member scope
   so 前の投稿 (older, left) and 次の投稿 (newer, right) mean the same
   thing in every view — a newest-first feed just numbers rank the other
   way. Stubs carry the owning member's key: a chained post URL needs it
   (the detail route resolves id within ONE member's file). Null when the
   post isn't in the list. */
export function feedNeighbors(rows, key, id, order = 'desc') {
  const idx = rows.findIndex((r) => r.key === key && String(r.id) === String(id))
  if (idx < 0) return null
  const older = order === 'asc' ? rows[idx - 1] : rows[idx + 1]
  const newer = order === 'asc' ? rows[idx + 1] : rows[idx - 1]
  const stub = (r) => (r ? { id: String(r.id), key: r.key, title: r.title ?? null } : null)
  return { rank: idx, prev: stub(older), next: stub(newer) }
}

/* WHERE fragments combine: postsWhere returns 'WHERE …' or '' */
const andWhere = (where, extra) => (where ? `${where} AND ${extra}` : `WHERE ${extra}`)

/* The DB implementation behind siteNeighbors: the post row once, a COUNT for
   the reading-order rank, two LIMIT-1 lookups for the chronological
   neighbours. Indexed (posts_site_at in db.mjs), so this is O(log n) instead
   of materialising every row of the site in JS — 23,176 hinatazaka rows /
   ~73 ms per request before. Ordering is (at, post_id, member_key) so ties
   resolve exactly as byAt() does on the file path. */
function dbNeighbors(db, { site, key, id, order, exclude }) {
  const { where, args } = postsWhere(site, exclude)
  const row = db
    .prepare(
      `SELECT member_key AS key, post_id AS id, title, at FROM posts
       ${andWhere(where, 'member_key = ? AND post_id = ?')} LIMIT 1`,
    )
    .get(...args, key, String(id))
  if (!row) return null // stale DB — the caller falls back to the file scan
  const at = [row.at, String(row.id), row.key]
  /* rank = 0-based reading-order position: count the posts the reader has
     already passed (newer ones for a newest-first feed) */
  const rank = db
    .prepare(
      `SELECT COUNT(*) AS c FROM posts
       ${andWhere(where, `(at, post_id, member_key) ${order === 'asc' ? '<' : '>'} (?, ?, ?)`)}`,
    )
    .get(...args, ...at).c
  const pick = (cmp, dir) =>
    db
      .prepare(
        `SELECT member_key AS key, post_id AS id, title FROM posts
         ${andWhere(where, `(at, post_id, member_key) ${cmp} (?, ?, ?)`)}
         ORDER BY at ${dir}, post_id ${dir}, member_key ${dir} LIMIT 1`,
      )
      .get(...args, ...at) ?? null
  /* prev/next stay CHRONOLOGICAL whatever the reading order */
  const stub = (r) => (r ? { id: String(r.id), key: r.key, title: r.title ?? null } : null)
  return { rank, prev: stub(pick('<', 'DESC')), next: stub(pick('>', 'ASC')) }
}

/* siteNeighbors — prev/next/rank for one post in the cross-member feed
   context. DB first (indexed), file scan when the DB is absent/corrupt OR
   simply stale (the post isn't in it yet — files are authoritative). Null
   when neither source can place the post (excluded member, unknown id): the
   caller falls back to the member-scoped chain so navigation never
   dead-ends. */
export function siteNeighbors({ db, media, site, key, id, order, exclude }) {
  if (db) {
    try {
      const hit = dbNeighbors(db, { site, key, id, order, exclude })
      if (hit) return hit
    } catch {} // corrupt DB — fall back to the file scan
  }
  try {
    const rows = scanBlogPosts({ media, site, exclude })
    return feedNeighbors(rows.sort(byAt(order !== 'asc')), key, id, order)
  } catch {
    return null
  }
}
