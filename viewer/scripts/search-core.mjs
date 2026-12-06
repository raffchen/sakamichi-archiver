/* search-core.mjs — the /api/search computation, independent of the HTTP
   layer.

   It lives here rather than in server.mjs because it is the one route that
   blocks: FTS5 + a brute-force KNN + ONNX inference, 0.25 s (CJK) to 0.8 s
   (EN-routed), all synchronous. Running it on the request thread meant every
   other route waited it out — four simultaneous searches stalled the feed for
   4.8 s and /api/index for 10.2 s (docs/perf-audit.md §3.5). Extracted so it
   can run inside a worker thread: the HTTP thread then only awaits a message.

   `createSearchCore` takes its dependencies as arguments — DB path, a member
   directory (name/avatar per slug, which the worker does not build itself),
   the model loaders, and a logger — so the same code can run in-process
   (tests, `npm run preview`) or in a worker.

   The read-only DB handle is cached here and revalidated per query: a rebuild
   that replaces the file (inode change) or a deleted DB is picked up on the
   next search instead of pinning a handle to an unlinked inode. */
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const CJK_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
/* other non-latin scripts (E21): hangul, Cyrillic, Greek, Arabic, Hebrew,
   Indic, Thai/Lao, Tibetan/Myanmar, Georgian, Khmer. bge-small-en scores
   these queries at 0.000 — noise — while granite (multilingual) retrieves
   them cross-lingually on the JA index for free, so they route there. */
const NON_EN_SCRIPT_RE = /[\u0370-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u0dff\u0e00-\u0eff\u0f00-\u109f\u10a0-\u10ff\u1100-\u11ff\u1780-\u17ff\u3130-\u318f\uac00-\ud7af]/

/* semantic cutoffs: absolute cosines are model-specific (median body-chunk cos
   ≈0.83 e5-small / 0.59 granite / 0.39 bge-m3), so the default tracks the
   configured model — here granite-embedding-278m (the scripts/eval-semantic
   harness). The floor alone can't separate, so hits must also be within GAP of
   the best hit. Both tunable per env. */
const SEMANTIC_MIN_COS = Number(process.env.SEMANTIC_MIN_COS) || 0.45
const SEMANTIC_GAP = Number(process.env.SEMANTIC_GAP) || 0.06
/* EN cutoffs, measured on the live EN index over the 213 EN-routed v3 eval
   queries (search-db.md E18): the top-150 KNN pool floor never falls below
   0.610 and the worst labeled-target cosine is 0.620, so bge-small's score
   band is compressed — no floor inside 0.61–0.62 can separate targets from
   junk, and MRR is flat across the whole cutoff grid. 0.60 is therefore
   inert on the Gemma-only index (current behavior unchanged) but becomes a
   real junk floor the moment scores drift down — e.g. once the FuguMT filler
   (§7.1) starts mixing lower-quality translations into the index. Checked at
   34 filler posts (E20): fugumt chunks sit inside the gemma band, no drift —
   re-run the live-eval check as filler volume grows. GAP 0.06 matches the JA side: pre-cap lists
   average ~19 candidates (cap still binds), junk −15 % for −0.15 hits/query
   vs the old 0.1 placeholder. */
const EN_MIN_COS = Number(process.env.EN_MIN_COS) || 0.6
const EN_GAP = Number(process.env.EN_GAP) || 0.06
/* unscoped (mixed-corpus) related budgets per group; a scoped search gives the
   active group the full 20 */
const BLOG_CAP = 12
const MSG_CAP = 8
/* stage 6: set SEMANTIC_LOG=1 to log per-query score distributions (tuning aid) */
const SEMANTIC_LOG = process.env.SEMANTIC_LOG === '1'
/* v10 site scoping: warn once if a pre-migration DB is still being read
   (see the /api/search probe) instead of logging per request */
let siteScopeWarned = false

/* A2: search snippets are transported as structured {s, hit} parts, not
   pre-built HTML — the client renders the <mark> itself, so indexed text
   (blog bodies carry entity-decoded <...>, titles/messages are verbatim)
   can never inject markup. windowParts builds a ±context window around the
   first (case-insensitive) needle occurrence; markParts parses SQLite
   snippet() output (<mark> tags) — a literal '<mark>' in the source text
   reads as a marker, which costs at most a spurious highlight. */
const windowParts = (window, needle, lead, tail) => {
  const parts = []
  const li = window.toLowerCase().indexOf(needle.toLowerCase())
  if (li < 0) return [{ s: window }]
  if (li > 0) parts.push({ s: window.slice(0, li) })
  parts.push({ s: window.slice(li, li + needle.length), hit: true })
  if (li + needle.length < window.length) parts.push({ s: window.slice(li + needle.length) })
  if (lead) parts.unshift({ s: '…' })
  if (tail) parts.push({ s: '…' })
  return parts
}

const markParts = (marked) => {
  const parts = []
  let hit = false
  for (const seg of marked.split(/(<\/\/mark>)/)) {
    if (seg === '<mark>') hit = true
    else if (seg === '</mark>') hit = false
    else if (seg) parts.push(hit ? { s: seg, hit: true } : { s: seg })
  }
  return parts
}

/**
 * @param {object} deps
 * @param {string} deps.dbPath        search DB file (read-only)
 * @param {number} [deps.busyMs]      SQLite busy timeout for the reader
 * @param {(msg: string) => void} [deps.log]
 * @param {() => Map} [deps.memberMap]  slug → { name, roman, site, avatar } (index.json's bySlug)
 * @returns {{ run: (params: object) => Promise<object>, warm: () => Promise<void>, close: () => void }}
 */
export function createSearchCore({ dbPath, busyMs = 5000, log = () => {}, memberMap = () => new Map() } = {}) {
  /* one read-only handle, reopened when the file behind it changes: a rebuild
     that replaces the file (new inode) or a deleted DB must not leave this
     pinned to an unlinked inode. The stat also keys the page-cache identity —
     statSync on the DB is ~2 µs against a 250-800 ms query. */
  let handle = null
  let handleSig = null
  let vecPromise = null
  const openDb = async () => {
    let st = null
    try {
      st = fs.statSync(dbPath)
    } catch {
      return null
    }
    /* identity only: content changes arrive through the WAL and a live handle
       sees them, while a replaced/deleted file (a restore, a VACUUM INTO +
       rename) changes the inode and must be reopened. Keying on mtime or size
       would reopen on every commit of a running build for no benefit. */
    const sig = `${st.dev}:${st.ino}`
    if (handle && handleSig === sig) return handle
    const prev = handle
    handle = null
    handleSig = null
    if (prev) {
      try {
        prev.close()
      } catch {}
    }
    let db
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, timeout: busyMs, allowExtension: true })
    } catch (e) {
      log(`! search DB unreadable (${e.message}) — client falls back`)
      return null
    }
    /* sqlite-vec must be loaded per connection (it registers SQL functions and
       the vec0 module); without it the handle still answers the FTS half. */
    vecPromise ??= import('sqlite-vec').catch((e) => {
      log(`! sqlite-vec unavailable (${e.message}) — related stays empty`)
      return null
    })
    const vec = await vecPromise
    try {
      if (vec) vec.load(db)
    } catch (e) {
      log(`! sqlite-vec load failed (${e.message}) — related stays empty`)
    }
    handle = db
    handleSig = sig
    return db
  }

  /* kuromoji, lazy: only the reading-snippet fallback needs token positions,
     so the ~0.5 s dictionary load happens on the first search that needs it */
  let tokenizerPromise = null
  const getTokenizer = () =>
    (tokenizerPromise ??= import('./tokenize.mjs')
      .then((m) => m.buildTokenizer(log))
      .catch(() => null))

  /* stage 5: embedding model, lazy — ~5 s model load + a few hundred MB RAM on
     the first search; null ⇒ related stays empty and search stays exact-only */
  let embedderPromise = null
  const getEmbedder = () =>
    (embedderPromise ??= import('./embed.mjs')
      .then((m) => m.buildEmbedder(log))
      .catch(() => null))

  /* routed/hybrid EN index (search-db.md §5.7): latin-script queries route to
     the EN index (vec_posts_en over ja→en translations), CJK queries keep the
     JA index. Hard route, not a score merge — the two models' cosines don't
     share a scale. The EN side is lazy on top of lazy: model loads + tables
     probed on the first latin query, then cached; any failure (no model, no
     table, empty index) falls back to the JA path. Only blog posts are routed —
     messages have no translations, so they always stay on the JA vectors. */
  let enStatePromise = null
  async function getEnState() {
    enStatePromise ??= import('./embed.mjs')
      .then(async (m) => {
        const embedder = await m.buildEmbedder(log, m.EN_MODEL_ID)
        if (!embedder) return null
        return { embedder, dims: m.EN_DIM }
      })
      .catch(() => null)
    return enStatePromise
  }
  /* cross-encoder reranker for the EN-routed related section (search-db.md
     E19): reranks the top-K posts by relevance logits over the whole
     translated body. Measured +35 % served MRR over the cosine order at
     ~0.7 s/query (top-20, ms-marco-MiniLM q8). EN_RERANK=0 disables; any
     load/score failure falls back to the cosine order. */
  const EN_RERANK = process.env.EN_RERANK !== '0'
  const EN_RERANK_K = Number(process.env.EN_RERANK_K) || 20
  let rerankerPromise = null
  async function getReranker() {
    if (!EN_RERANK) return null
    rerankerPromise ??= import('./rerank.mjs')
      .then((m) => m.buildReranker(log))
      .catch(() => null)
    return rerankerPromise
  }

  const warm = async () => {
    await Promise.all([getTokenizer(), getEmbedder(), getEnState(), getReranker()].map((p) => p.catch(() => null)))
  }

  const close = () => {
    try {
      handle?.close()
    } catch {}
    handle = null
    handleSig = null
  }

async function run({ raw, limit, scope, memberKey, site, t0 }) {
  // stage 3: match readings, not just surface text. Normalize the query the
  // same way the indexer normalized the readings: katakana → hiragana (incl.
  // half-width kana), latin lowercased. Surface columns match the raw query,
  // reading columns match the normalized one — one MATCH covers both.
  const kataToHira = (s) => s
    .replace(/[ｦ-ﾟ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)) // half-width kana
    .replace(/[\u30A1-\u30F6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)) // katakana
    .toLowerCase()
  const normalized = kataToHira(raw)
  const tokens = normalized ? await getTokenizer().then((t) => t ?? null).catch(() => null) : null
  const empty = { available: false, exact: [], related: [], took_ms: 0 }
  if (!raw) return { ...empty, available: true }
  const db = await openDb()
  if (!db) return empty

  /* v10 deploy window: the server listens before buildIndex migrates the
     DB, so a search can race the schema. Without messages.site the message
     corpus can't be scoped — degrade to unscoped (logged once) rather than
     500 on the missing column. Posts have carried .site since v1, but drop
     the whole scope so the two corpora stay consistent. The probe is one
     cheap PRAGMA on the handle this request already opened. */
  if (site) {
    let hasSite = false
    try {
      hasSite = db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'site')
    } catch {
      hasSite = false
    }
    if (!hasSite) {
      if (!siteScopeWarned) {
        siteScopeWarned = true
        log('! search: messages.site missing (pre-v10 DB) — site scoping disabled until the index rebuilds')
      }
      site = null
    }
  }

  /* B1: the handle must not outlive the request — before this fix every
     search leaked its connection (and its sqlite side files), so a busy
     server burned fds at ~2/search until EMFILE. Per-request reopen is
     also deliberate: the DB is synced in place by the media watcher, and
     openSearchDb recreates it after a manual delete — a long-lived handle
     (like getFeedDb) would go stale in that edge case, so none. */
  try {
    const results = []
    const cps = [...raw]
    /* When the best match lives in the reading column (kana query vs kanji
       text), snippet(-1) happily shows the kana reading dump — replace it
       with a plain window over the real text so cards never show readings. */
    /* A2: snippets leave the server as structured {s, hit} parts, never
       pre-built HTML — the client renders <mark> itself (SearchScreen), so
       no text segment can inject markup. Matters because blog bodies carry
       entity-decoded <...> after stripHtml, and titles/messages are stored
       verbatim. The FTS snippet() column (which emits <mark> tags) is used
       only as a probe for the matched word. */
    const realParts = (snip, baseText) => {
      const m = /<mark>([\s\S]*?)<\/mark>/.exec(snip)
      /* reading-column match (or no mark at all): find the kanji surface
         word whose kuromoji reading contains the query and mark IT
         (ひかり → 光) */
      if (!m || !baseText.toLowerCase().includes(m[1].toLowerCase())) {
        if (tokens) {
          for (const tok of tokens.tokens(baseText)) {
            const reading = tok.reading ? kataToHira(tok.reading) : ''
            if (reading.includes(normalized) && tok.surface_form && baseText.includes(tok.surface_form)) {
              const surface = tok.surface_form
              const i = baseText.indexOf(surface)
              const start = Math.max(0, i - 30)
              const end = i + Math.max(surface.length, 60)
              return windowParts(baseText.slice(start, end), surface, start > 0, end < baseText.length)
            }
          }
        }
        if (!m) return markParts(snip)
      }
      const hit = m[1]
      const needle = [raw, normalized].find((n) => baseText.toLowerCase().includes(n.toLowerCase())) ?? null
      if (!needle) {
        const w = baseText.slice(0, 100)
        return [{ s: w + (baseText.length > 100 ? '…' : '') }]
      }
      const i = baseText.toLowerCase().indexOf(needle.toLowerCase())
      const start = Math.max(0, i - 30)
      const end = i + Math.max(needle.length, 60)
      return windowParts(baseText.slice(start, end), needle, start > 0, end < baseText.length)
    }
    if (cps.length >= 3) {
      // trigram phrase == exact substring; quotes doubled for FTS safety.
      // Column weights (title, body, reading / text, reading): surface hits
      // rank well above reading-only hits.
      if (scope !== 'message') {
        const postWhere = (memberKey ? ' AND p.member_key = ?' : '') + (site ? ' AND p.site = ?' : '')
        const posts = db
        .prepare(
          `SELECT p.member_key AS "key", p.site, p.post_id AS id, p.title, p.member_name AS member,
                  p.at, p.body, bm25(posts_fts, 10.0, 10.0, 1.0) AS score,
                  snippet(posts_fts, -1, '<mark>', '</mark>', '…', 16) AS fts_snip
           FROM posts_fts JOIN posts p ON p.rowid = posts_fts.rowid
           WHERE posts_fts MATCH ?${postWhere} ORDER BY score LIMIT ?`,
        )
        .all(
          `"${raw.replaceAll('"', '""')}" OR "${normalized.replaceAll('"', '""')}"`,
          ...(memberKey ? [memberKey] : []),
          ...(site ? [site] : []),
          limit,
        )
        for (const { fts_snip, ...row } of posts) {
          results.push({ type: 'blog', ...row, parts: realParts(fts_snip, `${row.title ?? ''} ${row.body ?? ''}`) })
        }
      }
      if (scope !== 'blog') {
        // ?member=<slug> narrows the message corpus to one member's thread;
        // ?site= (v10) narrows it to one archive site
        const msgWhere = (memberKey ? ' AND m.slug = ?' : '') + (site ? ' AND m.site = ?' : '')
        const msgs = db
        .prepare(
          /* C1: select the text here — the old code read the member's full
             messages array out of index.json per query just to find it */
          `SELECT m.slug, m.site, m.msg_id AS id, m.at, m.type, m.text, bm25(messages_fts, 10.0, 1.0) AS score,
                  snippet(messages_fts, 0, '<mark>', '</mark>', '…', 16) AS snippet
           FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE messages_fts MATCH ?${msgWhere} ORDER BY score LIMIT ?`,
        )
        .all(
          `"${raw.replaceAll('"', '""')}" OR "${normalized.replaceAll('"', '""')}"`,
          ...(memberKey ? [memberKey] : []),
          ...(site ? [site] : []),
          limit,
        )
        // slug → display name/site comes from the cached index (search DB stays name-free)
        const members = memberMap()
        for (const r of msgs) {
          const mem = members.get(r.slug)
          const text = r.text ?? ''
          results.push({
            type: 'message',
            slug: r.slug,
            id: r.id,
            at: r.at,
            mtype: r.type,
            member: mem ? (mem.roman ?? mem.name) : r.slug.replace(/_/g, ' '),
            site: r.site ?? mem?.site ?? null,
            avatar: mem?.avatar ?? null,
            score: r.score,
            parts: realParts(r.snippet, text),
          })
        }
      }
    } else {
      // <3 code points: below the trigram minimum — instr() scan instead
      // (over surface AND reading columns)
      if (scope !== 'message') {
        const postWhere = (memberKey ? ' AND member_key = ?' : '') + (site ? ' AND site = ?' : '')
        const posts = db
          .prepare(
            `SELECT member_key AS "key", site, post_id AS id, title, member_name AS member, at, body, reading
             FROM posts WHERE (instr(title, ?) > 0 OR instr(body, ?) > 0 OR instr(reading, ?) > 0)${postWhere} LIMIT ?`,
          )
          .all(raw, raw, normalized, ...(memberKey ? [memberKey] : []), ...(site ? [site] : []), limit)
        for (const r of posts) {
          const hay = r.title.includes(raw) ? r.title : r.body
          const i = hay.indexOf(raw)
          const start = Math.max(0, i - 30)
          const end = i + raw.length + 60
          results.push({
            type: 'blog',
            ...r,
            score: 0,
            parts: i < 0
              ? [{ s: (r.reading ?? '').slice(0, 60) }]
              : windowParts(hay.slice(start, end), raw, start > 0, end < hay.length),
          })
        }
      }
      if (scope !== 'blog') {
        const msgWhere = (memberKey ? ' AND slug = ?' : '') + (site ? ' AND site = ?' : '')
        const msgs = db
          .prepare(
            `SELECT slug, site, msg_id AS id, at, type, text, reading FROM messages WHERE (instr(text, ?) > 0 OR instr(reading, ?) > 0)${msgWhere} LIMIT ?`,
          )
          .all(raw, normalized, ...(memberKey ? [memberKey] : []), ...(site ? [site] : []), limit)
        const members = memberMap()
        for (const r of msgs) {
          const mem = members.get(r.slug)
          const text = r.text ?? ''
          const i = text.indexOf(raw)
          const start = Math.max(0, i - 30)
          results.push({
            type: 'message',
            slug: r.slug,
            id: r.id,
            at: r.at,
            mtype: r.type,
            member: mem ? (mem.roman ?? mem.name) : r.slug.replace(/_/g, ' '),
            site: r.site ?? mem?.site ?? null,
            avatar: mem?.avatar ?? null,
            score: 0,
            parts: i < 0
              ? [{ s: text.slice(0, 80) + (text.length > 80 ? '…' : '') }]
              : windowParts(text.slice(start, i + raw.length + 60), raw, start > 0, i + raw.length + 60 < text.length),
          })
        }
      }
    }
    results.sort((a, b) => a.score - b.score) // bm25: lower (more negative) = better
    // stage 5/6: the related (semantic) section — blog posts near the query
    // in embedding space (chunked, vec_posts) plus whole-message vectors
    // (vec_messages). Never fused with exact; exact hits are deduped out.
    const related = []
    const embedder = await getEmbedder()
    if (embedder) {
      /* routed/hybrid (search-db.md §5.7): a latin-script blog query goes to
         the EN index when it has content; CJK and other non-latin-script
         queries (and any EN failure or empty index) keep the JA path —
         granite is multilingual, bge-small-en is not (E21). Messages always
         use the JA vectors. */
      let en = null
      if (!CJK_RE.test(raw) && !NON_EN_SCRIPT_RE.test(raw)) {
        const st = await getEnState()
        if (st) {
          try {
            if (db.prepare('SELECT 1 FROM post_chunks_en LIMIT 1').get()) en = st
          } catch {
            /* no EN tables yet — stay on the JA path */
          }
        }
      }
      const qv = await (en ? en.embedder.query(raw) : embedder.query(raw)).catch(() => null)
      if (qv) {
        const qbuf = Buffer.from(qv.buffer, qv.byteOffset, qv.byteLength)
        const dists = []
        try {
          const members = memberMap()
          // scoped search needs a wider net: most of the nearest chunks can
          // belong to other members, even though only this member is shown.
          // ~280-char chunks (plus a title vector) roughly double the vector
          // count vs the old 480s, so the limits are sized to still cover the
          // same number of distinct posts.
          /* scoped search needs a wider net: a member can be a thin slice of
             the corpus. v14 partitions the vectors by site (vec0 partition key),
             so a site-scoped KNN only scans that site's rows — measured 424 ms
             for the whole corpus vs 112 ms for one site (search-db.md E27),
             which is the floor of every search since the scan cannot be
             interrupted. Member-scoped queries still need the wider net. */
          const knnLimit = memberKey ? 800 : site ? 450 : 150
          const knnPosts = db
            .prepare(
              `SELECT rowid, distance FROM ${en ? 'vec_posts_en' : 'vec_posts'} WHERE embedding MATCH ?${
                site ? ' AND site = ?' : ''
              } ORDER BY distance LIMIT ${knnLimit}`,
            )
            .all(qbuf, ...(site ? [site] : []))
          const resolve = db.prepare(
            `SELECT p.rowid AS pr, p.member_key AS "key", p.site, p.post_id AS id, p.title, p.member_name AS member, p.at, p.body
             FROM ${en ? 'post_chunks_en' : 'post_chunks'} c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = ?`,
          )
          const bodyEn = db.prepare('SELECT body_en FROM post_trans WHERE post_rowid = ?')
          const byPost = new Map()
          for (const k of knnPosts) {
            dists.push(k.distance)
            const p = resolve.get(k.rowid)
            if (!p || (memberKey && p.key !== memberKey) || (site && p.site !== site)) continue
            const cos = 1 - k.distance
            const kkey = `${p.key}/${p.id}`
            const cur = byPost.get(kkey)
            if (!cur || cos > cur.score) byPost.set(kkey, { ...p, score: cos })
          }
          const exactBlog = new Set(results.filter((r) => r.type === 'blog').map((r) => `${r.key}/${r.id}`))
          const exactMsg = new Set(results.filter((r) => r.type === 'message').map((r) => `${r.slug}/${r.id}`))
          /* the search scope applies to related too: Talk search gets messages,
             Blog search gets posts, the unscoped API search mixes both. Scores
             don't share a scale across corpora (passage-length bias), so each
             group ranks with its own gap rule + budget. */
          const blogCap = scope === 'blog' ? 20 : scope === 'message' ? 0 : BLOG_CAP
          const msgCap = scope === 'message' ? 20 : scope === 'blog' ? 0 : MSG_CAP
          const minCos = en ? EN_MIN_COS : SEMANTIC_MIN_COS
          const gap = en ? EN_GAP : SEMANTIC_GAP
          let cand = [...byPost.values()]
            .filter((c) => !exactBlog.has(`${c.key}/${c.id}`) && c.score >= minCos)
            .sort((a, b) => b.score - a.score)
          /* cross-encoder rerank (EN-routed only, search-db.md E19): relevance
             logits over the whole translated body reorder the top-K. Serve
             plain top-cap by rerank score — the measured optimum (a floor or
             gap on logits only cost MRR); scores surface to the client as
             sigmoid(logit) so the % badge stays meaningful. Any failure ⇒
             cosine order as before. */
          let reranked = false
          if (en && cand.length) {
            const reranker = await getReranker()
            if (reranker) {
              const tR = Date.now()
              const top = cand.slice(0, EN_RERANK_K)
              const scores = await reranker(raw, top.map((c) => bodyEn.get(c.pr)?.body_en ?? '')).catch(() => null)
              if (scores) {
                cand = top
                  .map((c, i) => ({ ...c, score: 1 / (1 + Math.exp(-scores[i])) }))
                  .sort((a, b) => b.score - a.score)
                reranked = true
                if (SEMANTIC_LOG) log(`rerank: top ${top.length} of ${byPost.size} reranked in ${Date.now() - tR}ms`)
              }
            }
          }
          const best = cand[0]?.score ?? 0
          let blogAdded = 0
          for (const c of cand) {
            if (!reranked && c.score < best - gap) break
            if (blogAdded >= blogCap) break
            related.push({
              type: 'blog',
              key: c.key,
              site: c.site,
              id: c.id,
              title: c.title,
              member: c.member,
              at: c.at,
              // reranked scores are relevance logits — no honest % form, so
              // they're omitted and the client hides the similarity badge
              score: reranked ? undefined : c.score,
              parts: [{ s: (c.body ?? '').slice(0, 120) + ((c.body ?? '').length > 120 ? '…' : '') }],
            })
            blogAdded++
          }
          // stage 6: whole-message vectors (second rank group, same cutoffs).
          // Skip the query entirely when the scope excludes messages —
          // otherwise sparse blog results would leave room for messages.
          if (msgCap > 0) {
            /* routed like posts (§7 item 8): an EN-routed query searches the
               FuguMT message translations (vec_messages_en, bge on both
               sides, EN cutoffs); CJK/other scripts and any missing EN
               tables keep the JA vectors + granite cutoffs. */
            let msgEn = null
            if (en) {
              try {
                if (
                  db.prepare('SELECT 1 FROM message_trans LIMIT 1').get() &&
                  db.prepare('SELECT 1 FROM vec_messages_en LIMIT 1').get()
                )
                  msgEn = en
              } catch {
                /* no EN message tables yet — JA fallback */
              }
            }
            const jqv = msgEn
              ? await msgEn.embedder.query(raw).catch(() => null)
              : en
                ? await embedder.query(raw).catch(() => null)
                : qv
            const jqbuf = jqv ? Buffer.from(jqv.buffer, jqv.byteOffset, jqv.byteLength) : null
            const msgTable = msgEn && jqbuf ? 'vec_messages_en' : 'vec_messages'
            const minCos = msgEn ? EN_MIN_COS : SEMANTIC_MIN_COS
            const gap = msgEn ? EN_GAP : SEMANTIC_GAP
            // like posts: a member scope needs a wider net to find that
            // member's nearest messages among everyone else's
            const knnLimitMsg = memberKey ? 400 : site ? 180 : 60
            const knnMsgs = jqbuf
              ? db
                  .prepare(`SELECT rowid, distance FROM ${msgTable} WHERE embedding MATCH ? ORDER BY distance LIMIT ${knnLimitMsg}`)
                  .all(jqbuf)
              : []
            // vec_messages maps via messages.vec_rowid; vec_messages_en is
            // allocated implicitly and mapped through message_trans.vec_rowid
            const resolveMsg = db.prepare(
              msgEn
                ? `SELECT m.slug, m.site, m.msg_id AS id, m.at, m.type, m.text FROM message_trans t JOIN messages m ON m.rowid = t.message_rowid WHERE t.vec_rowid = ?`
                : `SELECT m.slug, m.site, m.msg_id AS id, m.at, m.type, m.text FROM messages m WHERE m.vec_rowid = ?`,
            )
            const candMsg = []
            for (const k of knnMsgs) {
              dists.push(k.distance)
              const m = resolveMsg.get(k.rowid)
              if (!m || (memberKey && m.slug !== memberKey) || (site && m.site !== site)) continue
              const cos = 1 - k.distance
              if (exactMsg.has(`${m.slug}/${m.id}`) || cos < minCos) continue
              const mem = members.get(m.slug)
              candMsg.push({
                type: 'message',
                slug: m.slug,
                id: m.id,
                at: m.at,
                mtype: m.type,
                member: mem ? (mem.roman ?? mem.name) : m.slug.replace(/_/g, ' '),
                site: m.site ?? mem?.site ?? null,
                avatar: mem?.avatar ?? null,
                score: cos,
                parts: [{ s: (m.text ?? '').slice(0, 120) + ((m.text ?? '').length > 120 ? '…' : '') }],
              })
            }
            candMsg.sort((a, b) => b.score - a.score)
            const bestMsg = candMsg[0]?.score ?? 0
            let msgAdded = 0
            for (const c of candMsg) {
              if (c.score < bestMsg - gap) break
              if (msgAdded >= msgCap) break
              related.push(c)
              msgAdded++
            }
          }
          /* group order is preserved (blog first, then messages) — the client
             renders them as separate subsections; no cross-corpus merge sort,
             the scores aren't comparable */
          if (SEMANTIC_LOG && dists.length) {
            const sorted = [...dists].sort((a, b) => a - b).map((d) => (1 - d).toFixed(3))
            log(`semantic: "${raw}" n=${dists.length} cos ${sorted[0]}…${sorted.slice(0, 20).join(' ')} min=${sorted.at(-1)}`)
          }
        } catch (e) {
          log(`! related search failed (${e.message}) — exact section unaffected`)
        }
      }
    }
    return { available: true, exact: results.slice(0, limit), related, took_ms: Date.now() - t0 }
  } catch (e) {
    log(`! /api/search failed (${e.message})`)
    return empty
  }
}

  return { run, warm, close }
}
