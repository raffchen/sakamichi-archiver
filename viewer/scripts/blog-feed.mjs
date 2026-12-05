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

/* "YYYY/MM/DD HH:mm:ss" sorts lexicographically */
export const byAt = (desc) => (a, b) =>
  a.at < b.at ? (desc ? 1 : -1) : a.at > b.at ? (desc ? -1 : 1) : 0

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
          lead: blogLead(e.content),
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

/* one feed page from the posts table (the DB path behind siteNeighbors) */
function dbFeedRows(db, { site, exclude, order }) {
  const { where, args } = postsWhere(site, exclude)
  return db
    .prepare(
      `SELECT member_key AS key, post_id AS id, title, at FROM posts ${where} ORDER BY at ${order === 'asc' ? 'ASC' : 'DESC'}`,
    )
    .all(...args)
}

/* siteNeighbors — prev/next/rank for one post in the cross-member feed
   context. DB first (O(1)), file scan when the DB is absent/corrupt OR
   simply stale (the post isn't in it yet — files are authoritative). Null
   when neither source can place the post (excluded member, unknown id): the
   caller falls back to the member-scoped chain so navigation never
   dead-ends. */
export function siteNeighbors({ db, media, site, key, id, order, exclude }) {
  if (db) {
    try {
      const hit = feedNeighbors(dbFeedRows(db, { site, exclude, order }), key, id, order)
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
