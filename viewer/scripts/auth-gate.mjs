/* Which request paths need a logged-in reader.

   The talk/message side of the archive is subscription content; the blog
   archive itself is public. Derived digest summaries quote post content, so
   they sit behind the same login boundary as the other member payloads
   (docs/digests.md §3 — the API route checks this before serving).

   Extracted from server.mjs so the boundary is unit-tested directly: a
   missing/mistyped prefix here would silently expose private message data. */
export function needsAuth(p, qp) {
  if (p.startsWith('/api/member/')) return true
  if (p.startsWith('/api/translations/')) return true // translations of private messages
  if (p.startsWith('/api/digests/')) return true // shared summaries of post content (login boundary)
  if (p === '/api/search') return qp.get('type') !== 'blog' // blog search stays public
  /* the reader's state (blog read/unread + talk seen markers) — personal
     data, so it rides the login boundary even though the blog archive
     itself is public */
  if (p === '/api/blog-read') return true
  if (p === '/index.json') return true
  if (/^\/thumbs\//.test(p)) return !/^\/thumbs\/blog(\/|$)/.test(p)
  if (/^\/media\//.test(p)) {
    try {
      return !/\/blogs\//.test(decodeURIComponent(p))
    } catch {
      return true // un-decodable path — treat as sensitive
    }
  }
  return false
}
