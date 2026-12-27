/* SQLite search index — a derived, rebuildable cache. The media files
   (_messages.json, _blogs.json) stay the source of truth; this module only
   ever mirrors them for stage-2+ search. Everything here is skippable: if
   the DB can't be opened, built, or written, the viewer still serves the
   JSON index exactly as before.

   Written by build-index.mjs only (single writer). node:sqlite keeps this
   native-dependency-free; WAL so a future server-side reader never blocks
   the indexer. */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { EMBED_DIM, EMBED_MODEL, EN_DIM, EN_MODEL_ID } from './embed.mjs'
import { hasTranslatableJapanese } from './translate-llm.mjs'

export const SCHEMA_VERSION = 16

/* identifies the *derived* search-DB shape: a change here (schema step, model,
   dim) means every vector must be rebuilt even when the media is unchanged —
   build-index compares this against the DB's stored build_sig to decide. */
export const dbSignature = () => `v${SCHEMA_VERSION}:${EMBED_MODEL}:${EMBED_DIM}`
const md5 = (s) => createHash('md5').update(s ?? '').digest('hex')

const SCHEMA = `
CREATE TABLE IF NOT EXISTS posts (
  member_key  TEXT NOT NULL,     -- directory name under media/blogs/
  site        TEXT NOT NULL,
  post_id     TEXT NOT NULL,
  member_uuid TEXT,
  member_name TEXT,
  title       TEXT,
  at          TEXT,              -- "YYYY/MM/DD HH:mm:ss" (sorts as-is)
  body        TEXT,              -- HTML-stripped plain text (stage 2)
  body_md5    TEXT NOT NULL,     -- skip re-tokenizing unchanged posts
  src_mtime   INTEGER,           -- _blogs.json mtime (ms) at index time — the detail route's freshness guard
  reading     TEXT,              -- kuromoji readings, hiragana (stage 3)
  chunks_md5  TEXT,              -- stage 5: set once the body's chunks are embedded
  thumb       TEXT,              -- thumbnail filename (stage 6: /api/blog feed from DB)
  content_html TEXT,             -- v12: archived post HTML, verbatim (detail route)
  content_md5 TEXT,              -- v12: gates content_html updates; NOT part of body_md5
  PRIMARY KEY (member_key, post_id)
);
/* the feed's hot path: /api/blog pages by at, and siteNeighbors' rank is a
   COUNT over (site, at). Without these, SQLite scans all ~37k rows (each
   carrying a ~900-char body; 172 MB) and sorts them through a temp b-tree:
   measured 44 ms per feed page and 73 ms per ?scope=site post view, vs ~1 ms
   with the indexes. The (…, post_id, member_key) tail is the total order the
   feed query, the neighbour lookups and the file scan all share — ties are
   real, relay accounts post several entries in the same minute. IF NOT
   EXISTS, so this is a no-op on every later open. */
CREATE INDEX IF NOT EXISTS posts_at ON posts(at, post_id, member_key);
CREATE INDEX IF NOT EXISTS posts_site_at ON posts(site, at, post_id, member_key);
CREATE TABLE IF NOT EXISTS messages (
  slug       TEXT NOT NULL,      -- member slug (thread routing)
  site       TEXT,               -- v10: archive site key (site-scoped search)
  msg_id     INTEGER NOT NULL,
  at         TEXT,
  type       TEXT,
  text       TEXT,
  body_md5   TEXT NOT NULL,
  reading    TEXT,               -- kuromoji readings, hiragana (stage 3)
  vec_rowid  INTEGER,            -- stage 6: rowid in vec_messages (whole-message embed)
  embed_md5  TEXT,               -- stage 6: md5(text) when the vector was stored
  PRIMARY KEY (slug, msg_id)
);
CREATE TABLE IF NOT EXISTS meta (   -- build bookkeeping (content hash of the last completed sync)
  key   TEXT PRIMARY KEY,
  value TEXT
);`

/* v2: FTS for stage-2 search. Tokenizer decision (bake-off on the real
   archive, 2026-11-15): unicode61 treats a whole CJK run as ONE token, so
   歌合戦 finds zero hits inside 紅白歌合戦 — useless for Japanese. trigram
   gives real substring search (歌合戦への出 → 3 hits) but cannot match
   2-code-point words (卒業, 桜); those go through an instr() path in
   server.mjs instead. Content is duplicated into the FTS tables (external
   content was rejected: node:sqlite's delete path for it is fiddly and the
   corpus is only a few MB). FTS rowid mirrors the base-table rowid.

   v3 (stage 3): `reading` columns — kuromoji readings (hiragana) in both the
   base tables (for the instr() short-query path) and the FTS tables (for
   MATCH). MATCH without a column filter searches surface OR reading, and
   bm25 column weights rank surface matches above reading matches. */
const SCHEMA_FTS = `
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts    USING fts5(title, body, reading, tokenize='trigram');
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, reading, tokenize='trigram');`
const BACKFILL_FTS = `
INSERT INTO posts_fts (rowid, title, body, reading)
  SELECT rowid, title, body, reading FROM posts WHERE rowid NOT IN (SELECT rowid FROM posts_fts);
INSERT INTO messages_fts (rowid, text, reading)
  SELECT rowid, text, reading FROM messages WHERE rowid NOT IN (SELECT rowid FROM messages_fts);`

/* stage 5: semantic layer. Per post: one standalone cleaned-title vector
   (idx -1) plus ≈280-char sentence-boundary body chunks, embedded by a local
   ONNX model (scripts/embed.mjs); the vec0 table is sqlite-vec (cosine
   distance). chunk id == vec rowid. The vec table is only created when an
   embedder is wired in; without one the search stays exact-only. Both tables
   are derived from posts and dropped on migration — the next build re-embeds
   everything (chunks_md5 gate makes it one-time). */
const SCHEMA_VEC = `
CREATE TABLE IF NOT EXISTS post_chunks (
  id         INTEGER PRIMARY KEY,
  vec_rowid  INTEGER NOT NULL,     -- vec_posts rowid (vec0 only accepts autoassigned rowids)
  post_rowid INTEGER NOT NULL,
  idx        INTEGER NOT NULL,
  md5        TEXT NOT NULL,
  UNIQUE (post_rowid, idx)
);
/* v13: the search's per-hit resolve joins this table by vec_rowid (450-800
   hits per query), and nothing indexed that column — every lookup scanned all
   211k rows. Measured on prod: resolving 450 KNN hits took 1785 ms, 16 ms
   with this index (a site-scoped search: 1.19 s → 0.53 s wall). post_rowid is
   already covered by the UNIQUE(post_rowid, idx) autoindex. */
CREATE INDEX IF NOT EXISTS post_chunks_vec_rowid ON post_chunks(vec_rowid);
-- v14: site is a vec0 PARTITION KEY, so a site-scoped KNN scans only that
-- site's vectors. The viewer always sends its active site and the scan is
-- brute force over every row: on prod this was 424 ms for the whole corpus
-- (unpartitioned) vs 112 ms for one site, served top-20 identical
-- (search-db.md E27). NULL sites (never attributed) stay invisible to
-- filtered queries, exactly like the post-KNN site filter behaved before.
CREATE VIRTUAL TABLE IF NOT EXISTS vec_posts USING vec0(site text partition key, embedding float[${EMBED_DIM}] distance_metric=cosine);
CREATE VIRTUAL TABLE IF NOT EXISTS vec_messages USING vec0(embedding float[${EMBED_DIM}] distance_metric=cosine);`

/* v7: the routed/hybrid English index (search-db.md §5.7). Latin-script
   queries route to an EN index over ja→en translations of the body; CJK
   queries keep the JA index. The translations live in post_trans (src marks
   which model produced them — gemma4 backfill vs fugumt filler, §7.1), the
   chunked vectors in post_chunks_en/vec_posts_en. Both are derived from
   post_trans, never from posts themselves, so re-translating re-embeds via
   the en_md5 gate without touching the JA tables. EN has no title vector —
   the translation already starts with the title (translate_all prepends it). */
const SCHEMA_EN_PLAIN = `
CREATE TABLE IF NOT EXISTS post_trans (
  post_rowid INTEGER PRIMARY KEY,   -- posts.rowid
  src        TEXT NOT NULL,         -- 'gemma4' | 'fugumt' | ...
  en_md5     TEXT,                  -- gate: md5(chunks digest + en embed sig)
  body_md5   TEXT,                  -- posts.body_md5 as known at translation time —
                                    -- a mismatch means the body was edited after
                                    -- translating (the filler's staleness signal)
  body_en    TEXT NOT NULL
);
-- messages (§7 item 8): same shape, one row per message. Messages are short
-- (avg ~40 chars), so no chunk table — one EN vector per message, allocated
-- implicitly (message_trans.vec_rowid), mirroring messages.vec_rowid.
CREATE TABLE IF NOT EXISTS message_trans (
  message_rowid INTEGER PRIMARY KEY, -- messages.rowid
  src           TEXT NOT NULL,       -- 'fugumt'
  en_md5        TEXT,                -- gate: md5(body_en + en embed sig)
  vec_rowid     INTEGER,             -- rowid in vec_messages_en
  body_md5      TEXT,                -- messages.body_md5 at translation time
  body_en       TEXT NOT NULL
);`
/* the vec half needs sqlite-vec loaded, so it applies only alongside SCHEMA_VEC */
const SCHEMA_EN_VEC = `
CREATE TABLE IF NOT EXISTS post_chunks_en (
  id         INTEGER PRIMARY KEY,
  vec_rowid  INTEGER NOT NULL,
  post_rowid INTEGER NOT NULL,
  idx        INTEGER NOT NULL,
  md5        TEXT NOT NULL,
  UNIQUE (post_rowid, idx)
);
/* v13: same missing index on the EN side (405k rows, so the scan hurt ~2×):
   the EN-routed related section resolved its KNN hits by full scan too. */
CREATE INDEX IF NOT EXISTS post_chunks_en_vec_rowid ON post_chunks_en(vec_rowid);
CREATE VIRTUAL TABLE IF NOT EXISTS vec_posts_en USING vec0(site text partition key, embedding float[${EN_DIM}] distance_metric=cosine);
CREATE VIRTUAL TABLE IF NOT EXISTS vec_messages_en USING vec0(embedding float[${EN_DIM}] distance_metric=cosine);`

/* v15: shared AI digests / member cards / fan-wiki career facts
   (docs/digests.md §1). Plain tables (no vectors, no FTS): read paths are
   per-member or per-month keyed lookups, and everything here is derived from
   posts + the reference sources, so it is safe to rebuild. `input_hash` is the
   regeneration gate (digestInputHash / cardInputHash / factsInputHash below);
   `src` + `prompt` carry the model/prompt provenance and the tier rule
   (stronger src may replace weaker; prompt bump invalidates). */
const SCHEMA_DIGEST = `
CREATE TABLE IF NOT EXISTS member_facts (
  member_key TEXT PRIMARY KEY,
  site       TEXT,
  facts      TEXT NOT NULL,     -- JSON: birthdate, birthplace, height_cm, blood_type, generation,
                                --       joined, graduated, active_years, teams, units, singles_a_sides,
                                --       nicknames, agency (absent fields simply omitted)
  source     TEXT NOT NULL,     -- wiki host, e.g. 'akb48.fandom.com'
  source_rev INTEGER,           -- wiki revision id at crawl time
  fetched_at TEXT NOT NULL,
  input_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS member_digests (
  member_key  TEXT NOT NULL,
  month       TEXT NOT NULL,     -- 'YYYY/MM' — same prefix as posts.at
  post_count  INTEGER NOT NULL,
  title       TEXT,
  summary     TEXT,
  bullets     TEXT,              -- JSON [{ text, post_ids: [id] }]
  notable     TEXT,              -- JSON [{ post_id, kind, blurb }]
  src         TEXT NOT NULL,     -- e4b | e2b | gemma4 | ...
  prompt      TEXT NOT NULL,     -- 'md-v1' ...
  input_hash  TEXT NOT NULL,     -- digestInputHash(posts in bucket)
  generated_at TEXT NOT NULL,
  PRIMARY KEY (member_key, month)
);
CREATE INDEX IF NOT EXISTS member_digests_month ON member_digests(month);
CREATE TABLE IF NOT EXISTS member_cards (
  member_key TEXT PRIMARY KEY,
  card       TEXT NOT NULL,      -- JSON { as_of, stats, sections: { ...items with evidence/first_seen/last_seen } }
  src        TEXT NOT NULL,
  prompt     TEXT NOT NULL,      -- 'card-v1' ...
  input_hash TEXT NOT NULL,      -- cardInputHash(digest hashes + stats + factsHash + as_of)
  generated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notable_weeks (
  week       TEXT PRIMARY KEY,   -- ISO 'YYYY-Www'
  payload    TEXT NOT NULL,      -- JSON { entries: [...] }
  src        TEXT,
  prompt     TEXT,
  input_hash TEXT NOT NULL,
  generated_at TEXT NOT NULL
);
/* v16: month-grouped happening storylines (group Digest page). Keyed by
   (site, month) with one Editor Pass payload per site/month; the legacy
   notable_weeks table above stays readable until the read-side cutover. */
CREATE TABLE IF NOT EXISTS notable_months (
  site         TEXT NOT NULL,
  month        TEXT NOT NULL,     -- 'YYYY/MM' anchor month
  payload      TEXT NOT NULL,      -- JSON { storylines: [...], attachments: [...] }
  src          TEXT,
  prompt       TEXT,
  input_hash   TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  PRIMARY KEY (site, month)
);
CREATE INDEX IF NOT EXISTS notable_months_month ON notable_months(month);`

/* --------------------------------- hashing ---------------------------------
   Canonical input hashes for the digest/card/facts regeneration gates
   (docs/digests.md §1). Stable JSON sorts object keys so the same fact object
   from a re-crawl produces the same hash regardless of key order. */
const stableJson = (v) => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  const keys = Object.keys(v)
    .filter((k) => v[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`
}

/** Hash over one bucket's posts: sorted (post_id, at, trimmed title, body_md5).
 *  Titles are trimmed here so callers that render/trim a title (digestBucketPosts)
 *  and callers reading the raw column (digestBuckets) hash the same thing —
 *  otherwise whitespace-padded titles look pending forever (caught in prod). */
export function digestInputHash(posts = []) {
  const lines = posts
    .map((p) => {
      const id = String(p.post_id ?? p.id ?? '')
      return [id, String(p.at ?? ''), String(p.title ?? '').trim(), String(p.body_md5 ?? '')].join('\u0000')
    })
    .sort()
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

/** Hash over a wiki-facts entry + the revision it was parsed from. */
export function factsInputHash({ source = '', sourceRev = null, facts = null } = {}) {
  return createHash('sha256')
    .update(stableJson({ source, sourceRev: sourceRev ?? null, facts: facts ?? null }))
    .digest('hex')
}

/** Hash over everything a member card is derived from. */
export function cardInputHash({ digests = [], stats = null, factsHash = '', asOf = '' } = {}) {
  const ds = digests
    .map((d) => [String(d.month ?? ''), String(d.input_hash ?? d.inputHash ?? '')])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return createHash('sha256')
    .update(stableJson({ digests: ds, stats: stats ?? null, factsHash: String(factsHash ?? ''), asOf: String(asOf ?? '') }))
    .digest('hex')
}

/* sentence-boundary chunking for the embedding model's context. ~280 chars is
   ~160 tokens for XLM-R on Japanese — comfortably inside the 512-token window,
   while small enough that one chunk ≈ one topic (the eval in
   scripts/eval-semantic.mjs found 480-char chunks blur subtopics; halving the
   size roughly halved the excerpt mean rank). Hard-splits pathological
   sentences. Sentences join with NO space after CJK text (the tokenizer else
   injects a standalone '▁' token per join — measured noise), but keep a space
   after ASCII so English doesn't glue. */
export function chunkText(text, size = 280, overlap = 60, splitRe = /(?<=[。！？!?\n])/) {
  const body = String(text ?? '').trim()
  if (!body) return []
  const sentences = body.split(splitRe)
  // CJK ideographs / kana / fullwidth forms (incl. long-vowel ー) → no space
  const sepAfter = (s) =>
    /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/.test(s.replace(/\s+$/, '').slice(-1)) ? '' : ' '
  const out = []
  let cur = ''
  for (const s of sentences) {
    if (s.length > size) {
      if (cur) { out.push(cur.trim()); cur = '' }
      for (let i = 0; i < s.length; i += size - overlap) out.push(s.slice(i, i + size).trim())
      continue
    }
    const joined = cur + (cur && !/\s$/.test(cur) ? sepAfter(cur) : '') + s
    if (joined.trim().length > size) {
      if (cur) out.push(cur.trim())
      cur = s
    } else cur = joined
    if (cur.length >= size - overlap) { out.push(cur); cur = '' }
  }
  if (cur.trim()) out.push(cur.trim())
  return out.filter(Boolean)
}

/* The stored title repeats the member name and hashtag (e.g.
   "はじまるよ五百城 茉央 #きっきのにっき") across a member's posts, which turns
   their title vectors into near-duplicates. The title VECTOR embeds this
   cleaned form (the eval's clean-title variant lifted title R@1 0.87→0.99);
   the stored/displayed title is unchanged. */
export function cleanTitle(title, memberName) {
  let t = String(title ?? '').replace(/#\S+/g, ' ')
  const tc = t.replace(/\s+/g, '')
  const mn = String(memberName ?? '').replace(/\s+/g, '')
  const i = mn ? tc.indexOf(mn) : -1
  if (i >= 0) t = tc.slice(0, i)
  return t.replace(/\s+/g, ' ').trim()
}

/* The per-post vector set: a standalone cleaned-title vector (idx -1) plus the
   body chunks (idx 0..n-1). The digest gates re-embedding and covers both. */
export function postVectors(body, title, memberName) {
  const clean = cleanTitle(title, memberName)
  const work = []
  if (clean) work.push({ idx: -1, text: clean })
  for (const [i, c] of chunkText(body).entries()) work.push({ idx: i, text: c })
  return { work, digest: md5(work.map((w) => w.text).join('\u0000')) }
}

/* English chunking for the routed EN index: sentence boundaries are ASCII
   periods (plus .!?), not 。 — otherwise a translated post would chunk into
   one giant block. Everything else (size/overlap/packing) matches the JA
   chunker so both indexes stay comparable. */
export function enChunkText(text, size = 280, overlap = 60) {
  return chunkText(text, size, overlap, /(?<=[.!?])\s+|\n/)
}

/* The EN per-post vector set: body-translation chunks only (idx 0..n-1). The
   digest covers the translation + the EN embed signature, so swapping the EN
   model or re-translating re-embeds; a no-op build doesn't. */
export function enVectors(bodyEn) {
  const work = [...enChunkText(bodyEn).entries()].map(([i, c]) => ({ idx: i, text: c }))
  return { work, digest: md5(`${bodyEn}\u0000${work.map((w) => w.text).join('\u0000')}`) }
}

/* ------------------------------ digest store -------------------------------
   Read/write helpers for the v15 digest tables (docs/digests.md). Shared by
   the full search-DB handle (build-index) and the lightweight
   openDigestStore() handle (generate-digests CLI / build hook) so both go
   through the same serialization + bucketing rules. */
function digestStore(db) {
  const parseJson = (s, fallback) => {
    try {
      return JSON.parse(s)
    } catch {
      return fallback
    }
  }
  const rowToDigest = (r) =>
    r
      ? {
          member_key: r.member_key,
          month: r.month,
          post_count: Number(r.post_count ?? 0),
          title: r.title ?? '',
          summary: r.summary ?? '',
          bullets: parseJson(r.bullets, []),
          notable: parseJson(r.notable, []),
          src: r.src,
          prompt: r.prompt,
          input_hash: r.input_hash,
          generated_at: r.generated_at,
        }
      : null
  return {
    /**
     * All non-empty (member, month) buckets with the compact post fields the
     * input hash covers — no bodies. Used to compute pending work without
     * loading the corpus text.
     */
    digestBuckets() {
      const rows = db
        .prepare(
          `SELECT member_key, site, member_name, post_id, at, title, body_md5
             FROM posts
            WHERE at IS NOT NULL AND length(at) >= 7
            ORDER BY member_key, at, post_id`,
        )
        .all()
      const map = new Map()
      for (const r of rows) {
        const month = String(r.at).slice(0, 7)
        if (!/^\d{4}\/\d{2}$/.test(month)) continue
        const key = `${r.member_key}\u0000${month}`
        let b = map.get(key)
        if (!b) {
          b = {
            member_key: r.member_key,
            month,
            site: r.site ?? null,
            member_name: r.member_name ?? '',
            posts: [],
          }
          map.set(key, b)
        }
        if (!b.site && r.site) b.site = r.site
        if (!b.member_name && r.member_name) b.member_name = r.member_name
        b.posts.push({
          post_id: String(r.post_id),
          at: r.at ?? '',
          title: r.title ?? '',
          body_md5: r.body_md5 ?? '',
        })
      }
      const out = [...map.values()].map((b) => ({ ...b, post_count: b.posts.length }))
      out.sort((a, b) =>
        a.member_key !== b.member_key
          ? a.member_key < b.member_key
            ? -1
            : 1
          : a.month < b.month
            ? -1
            : a.month > b.month
              ? 1
              : 0,
      )
      return out
    },
    /**
     * Full text for one bucket, chronological. English translation wins
     * (post_trans.body_en already carries the translated title); a post with
     * no translation falls back to "<title>\n\n<body>".
     */
    digestBucketPosts(memberKey, month) {
      const rows = db
        .prepare(
          `SELECT p.post_id, p.at, p.title, p.body, p.body_md5, t.body_en AS en, t.src AS en_src
             FROM posts p
             LEFT JOIN post_trans t ON t.post_rowid = p.rowid
            WHERE p.member_key = ? AND substr(p.at, 1, 7) = ?
            ORDER BY p.at, p.post_id`,
        )
        .all(String(memberKey), String(month))
      return rows.map((r) => {
        /* `title` stays RAW here: digestInputHash runs over this list and
           must match the compact post list digestBuckets() hashes. A trimmed
           title made whitespace-padded titles hash differently between the
           two paths, so the bucket looked pending forever (caught on prod
           by the second-run CLI no-op check). Trim only the rendered text. */
        const titleRaw = String(r.title ?? '')
        const titleText = titleRaw.trim()
        const body = String(r.body ?? '').trim()
        const en = String(r.en ?? '').trim()
        return {
          post_id: String(r.post_id),
          at: r.at ?? '',
          title: titleRaw,
          body_md5: r.body_md5 ?? '',
          en: en || [titleText, body].filter(Boolean).join('\n\n'),
          en_src: r.en_src ?? null,
        }
      })
    },
    /** Lightweight metadata for every stored digest row (no JSON parse). */
    digestRows() {
      return db
        .prepare(
          `SELECT member_key, month, src, prompt, input_hash, generated_at
             FROM member_digests`,
        )
        .all()
    },
    getDigest(memberKey, month) {
      const r = db
        .prepare('SELECT * FROM member_digests WHERE member_key = ? AND month = ?')
        .get(String(memberKey), String(month))
      return rowToDigest(r)
    },
    /** Stored digests with parsed JSON; optional filters for API/CLI use. */
    listDigests({ memberKey = null, site = null, from = null, to = null } = {}) {
      const where = []
      const params = []
      if (memberKey) {
        where.push('member_key = ?')
        params.push(String(memberKey))
      }
      if (site) {
        where.push('member_key IN (SELECT DISTINCT member_key FROM posts WHERE site = ?)')
        params.push(String(site))
      }
      if (from) {
        where.push('month >= ?')
        params.push(String(from).replace('-', '/'))
      }
      if (to) {
        where.push('month <= ?')
        params.push(String(to).replace('-', '/'))
      }
      const sql =
        'SELECT * FROM member_digests' +
        (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
        ' ORDER BY member_key, month'
      return db
        .prepare(sql)
        .all(...params)
        .map(rowToDigest)
    },
    /** Insert/replace one digest row; JSON columns accept arrays or strings. */
    upsertDigest(row) {
      if (!row || !row.member_key || !row.month) throw new Error('upsertDigest: member_key and month required')
      const json = (v, fallback) => (typeof v === 'string' ? v : JSON.stringify(v ?? fallback))
      const existed = !!db
        .prepare('SELECT 1 FROM member_digests WHERE member_key = ? AND month = ?')
        .get(row.member_key, row.month)
      db.prepare(
        `INSERT INTO member_digests
           (member_key, month, post_count, title, summary, bullets, notable, src, prompt, input_hash, generated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_key, month) DO UPDATE SET
           post_count = excluded.post_count,
           title = excluded.title,
           summary = excluded.summary,
           bullets = excluded.bullets,
           notable = excluded.notable,
           src = excluded.src,
           prompt = excluded.prompt,
           input_hash = excluded.input_hash,
           generated_at = excluded.generated_at`,
      ).run(
        String(row.member_key),
        String(row.month),
        Number(row.post_count ?? 0),
        String(row.title ?? ''),
        String(row.summary ?? ''),
        json(row.bullets, []),
        json(row.notable, []),
        String(row.src ?? ''),
        String(row.prompt ?? ''),
        String(row.input_hash ?? ''),
        String(row.generated_at ?? new Date().toISOString()),
      )
      return existed ? 'updated' : 'added'
    },
    /* member_facts: deterministic wiki reference facts (source + revision
       stamped; unchanged crawls do not rewrite the row) */
    factsRows() {
      return db
        .prepare(
          `SELECT member_key, site, facts, source, source_rev, fetched_at, input_hash
             FROM member_facts ORDER BY member_key`,
        )
        .all()
        .map((r) => ({
          member_key: r.member_key,
          site: r.site ?? null,
          facts: parseJson(r.facts, {}),
          source: r.source,
          source_rev: r.source_rev ?? null,
          fetched_at: r.fetched_at,
          input_hash: r.input_hash,
        }))
    },
    getFact(memberKey) {
      const r = db
        .prepare(
          `SELECT member_key, site, facts, source, source_rev, fetched_at, input_hash
             FROM member_facts WHERE member_key = ?`,
        )
        .get(String(memberKey))
      if (!r) return null
      return {
        member_key: r.member_key,
        site: r.site ?? null,
        facts: parseJson(r.facts, {}),
        source: r.source,
        source_rev: r.source_rev ?? null,
        fetched_at: r.fetched_at,
        input_hash: r.input_hash,
      }
    },
    upsertFact(row) {
      if (!row || !row.member_key) throw new Error('upsertFact: member_key required')
      const factsObj = typeof row.facts === 'string' ? parseJson(row.facts, {}) : (row.facts ?? {})
      const factsJson = typeof row.facts === 'string' ? row.facts : JSON.stringify(factsObj)
      const source = String(row.source ?? '')
      const sourceRev = row.source_rev == null ? null : Number(row.source_rev)
      const inputHash =
        row.input_hash ?? factsInputHash({ source, sourceRev, facts: factsObj })
      const prev = db.prepare('SELECT input_hash FROM member_facts WHERE member_key = ?').get(String(row.member_key))
      if (prev && prev.input_hash === inputHash) return 'unchanged'
      db.prepare(
        `INSERT INTO member_facts
           (member_key, site, facts, source, source_rev, fetched_at, input_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_key) DO UPDATE SET
           site = excluded.site,
           facts = excluded.facts,
           source = excluded.source,
           source_rev = excluded.source_rev,
           fetched_at = excluded.fetched_at,
           input_hash = excluded.input_hash`,
      ).run(
        String(row.member_key),
        row.site ?? null,
        factsJson,
        source,
        Number.isFinite(sourceRev) ? sourceRev : null,
        String(row.fetched_at ?? new Date().toISOString()),
        inputHash,
      )
      return prev ? 'updated' : 'added'
    },
    /* member_cards: one LLM profile card per member */
    cardsRows() {
      return db
        .prepare(
          `SELECT member_key, src, prompt, input_hash, generated_at
             FROM member_cards ORDER BY member_key`,
        )
        .all()
    },
    getCard(memberKey) {
      const r = db
        .prepare(
          `SELECT member_key, card, src, prompt, input_hash, generated_at
             FROM member_cards WHERE member_key = ?`,
        )
        .get(String(memberKey))
      if (!r) return null
      return {
        member_key: r.member_key,
        card: parseJson(r.card, null),
        src: r.src,
        prompt: r.prompt,
        input_hash: r.input_hash,
        generated_at: r.generated_at,
      }
    },
    upsertCard(row) {
      if (!row || !row.member_key) throw new Error('upsertCard: member_key required')
      const cardObj = typeof row.card === 'string' ? parseJson(row.card, {}) : (row.card ?? {})
      const cardJson = typeof row.card === 'string' ? row.card : JSON.stringify(cardObj)
      const src = String(row.src ?? '')
      const prompt = String(row.prompt ?? '')
      const inputHash = String(row.input_hash ?? '')
      const prev = db
        .prepare('SELECT input_hash, src, prompt FROM member_cards WHERE member_key = ?')
        .get(String(row.member_key))
      if (prev && prev.input_hash === inputHash && prev.src === src && prev.prompt === prompt) return 'unchanged'
      db.prepare(
        `INSERT INTO member_cards (member_key, card, src, prompt, input_hash, generated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_key) DO UPDATE SET
           card = excluded.card,
           src = excluded.src,
           prompt = excluded.prompt,
           input_hash = excluded.input_hash,
           generated_at = excluded.generated_at`,
      ).run(
        String(row.member_key),
        cardJson,
        src,
        prompt,
        inputHash,
        String(row.generated_at ?? new Date().toISOString()),
      )
      return prev ? 'updated' : 'added'
    },
    /** Replace stored card text without changing its generation hash (targeted
     *  song-title repairs preserve the existing card/generation provenance). */
    updateCardContent({ member_key, card, generated_at = new Date().toISOString() } = {}) {
      if (!member_key) throw new Error('updateCardContent: member_key required')
      const cardObj = typeof card === 'string' ? parseJson(card, {}) : (card ?? {})
      const cardJson = typeof card === 'string' ? card : JSON.stringify(cardObj)
      const info = db
        .prepare('UPDATE member_cards SET card = ?, generated_at = ? WHERE member_key = ?')
        .run(cardJson, String(generated_at), String(member_key))
      return info.changes ? 'updated' : 'missing'
    },
    /* post corpus slices for stats/card generation */
    latestPostMonth() {
      const r = db
        .prepare("SELECT MAX(substr(at, 1, 7)) AS m FROM posts WHERE at IS NOT NULL AND length(at) >= 7")
        .get()
      return r?.m ? String(r.m).replace('/', '-') : null
    },
    memberInfo(memberKey) {
      const r = db
        .prepare(
          `SELECT member_key, MIN(site) AS site, MAX(member_name) AS member_name
             FROM posts WHERE member_key = ?`,
        )
        .get(String(memberKey))
      return r ? { member_key: r.member_key, site: r.site ?? null, member_name: r.member_name ?? '' } : null
    },
    memberPosts(memberKey) {
      return db
        .prepare(
          `SELECT post_id, at, title, body
             FROM posts WHERE member_key = ? ORDER BY at, post_id`,
        )
        .all(String(memberKey))
        .map((r) => ({
          post_id: String(r.post_id),
          at: r.at ?? '',
          title: r.title ?? '',
          body: r.body ?? '',
        }))
    },
    /* notable feed derivation (Phase 4/3): monthly digest `notable` entries.
       Optional filters keep the site/month Editor Pass input queries small. */
    digestNotables({ site = null, month = null } = {}) {
      const where = []
      const params = []
      if (month) {
        where.push('d.month = ?')
        params.push(String(month).replace('-', '/'))
      }
      if (site) {
        where.push('EXISTS (SELECT 1 FROM posts p WHERE p.member_key = d.member_key AND p.site = ?)')
        params.push(String(site))
      }
      const sql =
        'SELECT d.member_key, d.month, d.notable FROM member_digests d' +
        (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
        ' ORDER BY d.member_key, d.month'
      return db
        .prepare(sql)
        .all(...params)
        .map((r) => ({
          member_key: r.member_key,
          month: r.month,
          notable: parseJson(r.notable, []),
        }))
    },
    postMetaRows({ site = null, month = null } = {}) {
      const where = []
      const params = []
      if (site) {
        where.push('site = ?')
        params.push(String(site))
      }
      if (month) {
        where.push('substr(at, 1, 7) = ?')
        params.push(String(month).replace('-', '/'))
      }
      const sql =
        'SELECT member_key, post_id, at, title, site, member_name FROM posts' +
        (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
        ' ORDER BY member_key, at, post_id'
      return db
        .prepare(sql)
        .all(...params)
        .map((r) => ({
          member_key: r.member_key,
          post_id: String(r.post_id),
          at: r.at ?? '',
          title: r.title ?? null,
          site: r.site ?? null,
          member_name: r.member_name ?? null,
        }))
    },
    memberSites() {
      return db
        .prepare('SELECT member_key, MIN(site) AS site FROM posts GROUP BY member_key')
        .all()
        .map((r) => ({ member_key: r.member_key, site: r.site ?? null }))
    },
    /* v16 notable-month storylines (group Digest Editor Pass output) */
    notableMonthRows({ site = null, month = null } = {}) {
      const where = []
      const params = []
      if (site) {
        where.push('site = ?')
        params.push(String(site))
      }
      if (month) {
        where.push('month = ?')
        params.push(String(month).replace('-', '/'))
      }
      const sql =
        'SELECT site, month, payload, input_hash, src, prompt, generated_at FROM notable_months' +
        (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
        ' ORDER BY month DESC, site ASC'
      return db
        .prepare(sql)
        .all(...params)
        .map((r) => ({
          site: r.site,
          month: r.month,
          payload: parseJson(r.payload, { storylines: [], attachments: [] }),
          input_hash: r.input_hash,
          src: r.src ?? null,
          prompt: r.prompt ?? null,
          generated_at: r.generated_at,
        }))
    },
    upsertNotableMonth(row) {
      if (!row || !row.site || !row.month) throw new Error('upsertNotableMonth: site and month required')
      const site = String(row.site)
      const month = String(row.month).replace('-', '/')
      const payloadJson =
        typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload ?? { storylines: [], attachments: [] })
      const inputHash = String(row.input_hash ?? '')
      const src = row.src == null ? null : String(row.src)
      const prompt = row.prompt == null ? null : String(row.prompt)
      const prev = db
        .prepare('SELECT input_hash, src, prompt FROM notable_months WHERE site = ? AND month = ?')
        .get(site, month)
      if (prev && prev.input_hash === inputHash && (prev.src ?? null) === src && (prev.prompt ?? null) === prompt)
        return 'unchanged'
      db.prepare(
        `INSERT INTO notable_months (site, month, payload, src, prompt, input_hash, generated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(site, month) DO UPDATE SET
           payload = excluded.payload,
           src = excluded.src,
           prompt = excluded.prompt,
           input_hash = excluded.input_hash,
           generated_at = excluded.generated_at`,
      ).run(
        site,
        month,
        payloadJson,
        src,
        prompt,
        inputHash,
        String(row.generated_at ?? new Date().toISOString()),
      )
      return prev ? 'updated' : 'added'
    },
    pruneNotableMonths(keepKeys = []) {
      const keyOf = (v) => {
        if (typeof v === 'string') {
          const i = v.indexOf('\u0000')
          if (i < 0) return ''
          const site = v.slice(0, i)
          const month = String(v.slice(i + 1)).replace('-', '/')
          return site && month ? `${site}\u0000${month}` : ''
        }
        const site = String(v?.site ?? '')
        const month = String(v?.month ?? '').replace('-', '/')
        return site && month ? `${site}\u0000${month}` : ''
      }
      const keep = new Set((keepKeys ?? []).map(keyOf).filter(Boolean))
      const rows = db.prepare('SELECT site, month FROM notable_months').all()
      const del = db.prepare('DELETE FROM notable_months WHERE site = ? AND month = ?')
      let pruned = 0
      for (const r of rows) {
        if (!keep.has(`${r.site}\u0000${r.month}`)) {
          const info = del.run(r.site, r.month)
          pruned += Number(info.changes ?? 0)
        }
      }
      return pruned
    },
    /* legacy v15 notable-week helpers (kept until the Phase 3 read cutover) */
    notableRows() {
      return db
        .prepare(
          `SELECT week, payload, input_hash, src, prompt, generated_at
             FROM notable_weeks ORDER BY week DESC`,
        )
        .all()
        .map((r) => ({
          week: r.week,
          payload: parseJson(r.payload, { entries: [] }),
          input_hash: r.input_hash,
          src: r.src ?? null,
          prompt: r.prompt ?? null,
          generated_at: r.generated_at,
        }))
    },
    upsertNotableWeek(row) {
      if (!row || !row.week) throw new Error('upsertNotableWeek: week required')
      const payloadJson =
        typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload ?? { entries: [] })
      const inputHash = String(row.input_hash ?? '')
      const prev = db.prepare('SELECT input_hash FROM notable_weeks WHERE week = ?').get(String(row.week))
      if (prev && prev.input_hash === inputHash) return 'unchanged'
      db.prepare(
        `INSERT INTO notable_weeks (week, payload, src, prompt, input_hash, generated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(week) DO UPDATE SET
           payload = excluded.payload,
           src = excluded.src,
           prompt = excluded.prompt,
           input_hash = excluded.input_hash,
           generated_at = excluded.generated_at`,
      ).run(
        String(row.week),
        payloadJson,
        row.src ?? null,
        row.prompt ?? null,
        inputHash,
        String(row.generated_at ?? new Date().toISOString()),
      )
      return prev ? 'updated' : 'added'
    },
    pruneNotableWeeks(keepWeeks = []) {
      const keep = [...new Set((keepWeeks ?? []).map(String))].filter(Boolean)
      if (!keep.length) {
        const info = db.prepare('DELETE FROM notable_weeks').run()
        return Number(info.changes ?? 0)
      }
      const ph = keep.map(() => '?').join(',')
      const info = db.prepare(`DELETE FROM notable_weeks WHERE week NOT IN (${ph})`).run(...keep)
      return Number(info.changes ?? 0)
    },
  }
}

/**
 * Lightweight open for the digest generator (CLI + build hook): only the
 * v15 tables, no tokenizer/embedder/vector/FTS work. Returns null when the DB
 * is missing or unopenable; an existing DB keeps its other tables untouched.
 */
export function openDigestStore(dbPath, log = () => {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return null
  try {
    const db = new DatabaseSync(dbPath, { timeout: 30000 })
    db.exec('PRAGMA journal_mode = WAL')
    db.exec(SCHEMA_DIGEST)
    return {
      ...digestStore(db),
      close() {
        try {
          db.close()
        } catch {
          /* best effort */
        }
      },
    }
  } catch (e) {
    log(`! digest store unavailable (${e.message})`)
    return null
  }
}

/**
 * Open (and migrate) the search DB. Async: loads the vec extension when an
 * embedder is wired in. Returns null when the DB is disabled — missing
 * DB_PATH is fine (defaults to public/index.sqlite for local dev), an
 * unopenable/corrupt file degrades to no-DB instead of failing the build.
 * tokenize: optional (text) => hiragana-reading-string (build-index wires
 * kuromoji here). embed: optional { passage(text) => Float32Array } from
 * scripts/embed.mjs. Either missing ⇒ that feature degrades, never fails.
 */
export async function openSearchDb(dbPath, log = () => {}, tokenize = null, embed = null, memberSites = null) {
  if (!dbPath) return null
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const db = new DatabaseSync(dbPath, { allowExtension: true, timeout: 30000 })
    db.exec('PRAGMA journal_mode = WAL')
    if (embed) {
      try {
        const vec = await import('sqlite-vec')
        vec.load(db)
      } catch (e) {
        log(`! sqlite-vec unavailable (${e.message}) — related section stays empty`)
        embed = null
      }
    }
    db.exec(SCHEMA)
    db.exec(SCHEMA_EN_PLAIN) // plain table: safe on fresh DBs and every migration path
    db.exec(SCHEMA_DIGEST) // plain tables: safe on fresh DBs and every migration path
    const ver = db.prepare('PRAGMA user_version').get().user_version
    if (ver > 0 && ver < 3) {
      // v1/v2 base tables lack the reading columns — add them, then drop FTS
      // (the backfill below rebuilds it, now with readings)
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name)
      if (!cols('posts').includes('reading')) db.exec('ALTER TABLE posts ADD COLUMN reading TEXT')
      if (!cols('messages').includes('reading')) db.exec('ALTER TABLE messages ADD COLUMN reading TEXT')
      db.exec('DROP TABLE IF EXISTS posts_fts; DROP TABLE IF EXISTS messages_fts')
      log('search schema v2 → v3: reading columns added, FTS will be rebuilt')
    }
    if (ver > 0 && ver < 4) {
      // stage 5: chunks_md5 gate + fresh vector tables (derived — re-embedded
      // lazily; chunks_md5 is NULL after the ALTER so the next build embeds all)
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name)
      if (!cols('posts').includes('chunks_md5')) db.exec('ALTER TABLE posts ADD COLUMN chunks_md5 TEXT')
      db.exec('DROP TABLE IF EXISTS post_chunks; DROP TABLE IF EXISTS vec_posts')
      log('search schema v3 → v4: chunk + vector tables reset (will re-embed)')
    }
    if (ver > 0 && ver < 5) {
      // stage 6: message vectors + per-post thumb for the DB-backed /api/blog
      // feed; derived vector table reset (messages re-embed lazily via
      // embed_md5, posts via chunks_md5)
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name)
      if (!cols('messages').includes('vec_rowid')) {
        db.exec('ALTER TABLE messages ADD COLUMN vec_rowid INTEGER')
        db.exec('ALTER TABLE messages ADD COLUMN embed_md5 TEXT')
      }
      if (!cols('posts').includes('thumb')) db.exec('ALTER TABLE posts ADD COLUMN thumb TEXT')
      db.exec('DROP TABLE IF EXISTS vec_messages')
      log('search schema v4 → v5: message vectors + post thumbs')
    }
    if (ver > 0 && ver < 6) {
      // v6: embedding model switched (384→768 dims) + a per-post cleaned-title
      // vector. Everything here is derived → drop the vector tables (they carry
      // the float[N] dim) and NULL the gates so the next build re-embeds all.
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name)
      db.exec('DROP TABLE IF EXISTS post_chunks; DROP TABLE IF EXISTS vec_posts; DROP TABLE IF EXISTS vec_messages')
      if (cols('posts').includes('chunks_md5')) db.exec('UPDATE posts SET chunks_md5 = NULL')
      if (cols('messages').includes('embed_md5')) db.exec('UPDATE messages SET embed_md5 = NULL, vec_rowid = NULL')
      log('search schema v5 → v6: model change (dim bump + title vectors) — vectors reset, will re-embed')
    }
    if (ver > 0 && ver < 7) {
      // v7: routed EN index. Adds the EN tables only — the JA tables (posts,
      // chunks, vec_posts) are untouched, so nothing re-embeds. The vec0 table
      // only when the extension is loaded (same gate as SCHEMA_VEC below);
      // post_trans is plain sqlite and was created above unconditionally.
      if (embed) db.exec(SCHEMA_EN_VEC)
      log('search schema v6 → v7: EN translations + routed index tables added')
    }
    if (ver > 0 && ver < 8) {
      // v8: post_trans.body_md5 — records which body version a translation was
      // made from, so the FuguMT filler (search-db.md §7.1) can re-translate
      // after an edit. Existing rows are backfilled from the current post body
      // (the best known truth; those translations predate this column).
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name)
      if (!cols('post_trans').includes('body_md5')) {
        db.exec('ALTER TABLE post_trans ADD COLUMN body_md5 TEXT')
        db.exec('UPDATE post_trans SET body_md5 = (SELECT body_md5 FROM posts WHERE posts.rowid = post_trans.post_rowid)')
        log('search schema v7 → v8: post_trans.body_md5 added (translation staleness gate)')
      }
    }
    if (ver > 0 && ver < 9) {
      // v9: message EN index (search-db.md §7 item 8) — FuguMT-translated
      // messages get their own whole-message vector table. Fresh tables only;
      // nothing re-embeds (the JA message vectors are untouched).
      db.exec(SCHEMA_EN_PLAIN)
      if (embed) db.exec(SCHEMA_EN_VEC)
      log('search schema v8 → v9: message_trans + vec_messages_en added')
    }
    if (ver > 0 && ver < 10) {
      // v10: site-scoped search. messages carried only slug; the site is a
      // per-member fact from the archive config, so it is backfilled from the
      // caller's map (build-index has the index; this module must not).
      // In place on purpose: rowids are load-bearing (messages_fts mirrors
      // them; message_trans.message_rowid and messages.vec_rowid point at
      // them), so a table rebuild would orphan the FTS and EN indexes.
      const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name)
      if (!cols('messages').includes('site')) db.exec('ALTER TABLE messages ADD COLUMN site TEXT')
      const setSite = db.prepare('UPDATE messages SET site = ? WHERE slug = ?')
      if (memberSites?.size) for (const [slug, site] of memberSites) setSite.run(site, slug)
      const unsited = db.prepare('SELECT COUNT(*) c FROM messages WHERE site IS NULL').get().c
      log(`search schema v9 → v10: messages.site added (${unsited} rows have no site)`)
    } else if (ver >= 10 && memberSites?.size) {
      // self-heal: a config edit can re-attribute a member without any message
      // body changing, so syncMessages' body gate alone would leave the old
      // site (and silently show/hide the member in the wrong site's search)
      const setSite = db.prepare('UPDATE messages SET site = ? WHERE slug = ? AND site IS NOT ?')
      for (const [slug, site] of memberSites) setSite.run(site, slug, site)
    }
    if (ver > 0 && ver < 11) {
      // v11: the feed's indexes (posts_at, posts_site_at). SCHEMA creates them
      // IF NOT EXISTS on every open; the version bump is what makes them land
      // on an EXISTING db, because build-index skips the whole DB block
      // (build_sig) when the media content is unchanged. Recreated rather than
      // left to IF NOT EXISTS: an index of the same NAME with a narrower
      // definition (a dev db from the first cut) would silently survive, and
      // these queries need the full (at, post_id, member_key) order. No data
      // changes, so nothing re-embeds.
      db.exec('DROP INDEX IF EXISTS posts_at; DROP INDEX IF EXISTS posts_site_at')
      db.exec(
        'CREATE INDEX posts_at ON posts(at, post_id, member_key);' +
          'CREATE INDEX posts_site_at ON posts(site, at, post_id, member_key)',
      )
      log('search schema v10 → v11: feed indexes (posts_at, posts_site_at)')
    }
    if (ver > 0 && ver < 15) {
      // v15: digest stack tables (docs/digests.md). Fresh plain tables, no
      // data migration and nothing re-embeds; the version bump only defeats
      // build_sig's skip so an existing DB gets them created on the next
      // open.
      log('search schema v14 → v15: digest tables added (member_facts, member_digests, member_cards, notable_weeks)')
    }
    if (ver > 0 && ver < 16) {
      // v16: month-grouped Digest happenings replace ISO-week rollups. The
      // new notable_months table is created by SCHEMA_DIGEST above; legacy
      // notable_weeks stays readable until the read-side cutover/prune.
      log('search schema v15 → v16: notable_months added (month-grouped Digest storylines)')
    }
    if (ver > 0 && ver < 12) {
      // v12: the post HTML itself (posts.content_html) so the detail route is
      // one indexed row read instead of parsing the member's whole _blogs.json
      // (28 ms for a 1,568-post file; 0.03-0.2 ms as a row). Additive and
      // in place — no rowid moves, nothing re-embeds. Existing rows stay NULL
      // until the next sync fills them, and the route falls back to the file
      // for a NULL (files remain authoritative).
      const cols = db.prepare(`PRAGMA table_info(posts)`).all().map((r) => r.name)
      if (!cols.includes('content_html')) db.exec('ALTER TABLE posts ADD COLUMN content_html TEXT')
      if (!cols.includes('content_md5')) db.exec('ALTER TABLE posts ADD COLUMN content_md5 TEXT')
      log('search schema v11 → v12: posts.content_html + content_md5 added')
    }
    // Robust model/dim switch: the vec tables bake in float[EMBED_DIM], so a
    // different EMBED_MODEL must recreate them even when SCHEMA_VERSION didn't
    // move (the v6 step only covers the first e5→granite transition). Derived
    // data, so a reset is always safe — the gates make the build re-embed it.
    const embedSig = `${EMBED_MODEL}:${EMBED_DIM}`
    const prevEmbedSig = db.prepare('SELECT value FROM meta WHERE key = ?').get('embed_sig')?.value ?? null
    if (embed && ver > 0 && prevEmbedSig && prevEmbedSig !== embedSig) {
      db.exec('DROP TABLE IF EXISTS post_chunks; DROP TABLE IF EXISTS vec_posts; DROP TABLE IF EXISTS vec_messages')
      db.exec('UPDATE posts SET chunks_md5 = NULL')
      db.exec('UPDATE messages SET embed_md5 = NULL, vec_rowid = NULL')
      log(`embedding model changed (${prevEmbedSig} → ${embedSig}) — vectors reset, will re-embed`)
    }
    if (embed) {
      db.exec(SCHEMA_VEC)
      /* v14: vec_posts/vec_posts_en gained a `site` PARTITION KEY so a
         site-scoped KNN only scans that site's vectors (search-db.md E27:
         424 ms whole corpus vs 112 ms for one site, identical served top-20).
         vec0 tables cannot be ALTERed, and ALTER TABLE RENAME leaves the
         shadow tables (vec_posts_rowids, …) behind — verified, it corrupts the
         table. So: stage the vectors in a plain table, drop the vec table,
         recreate it partitioned, copy back. Rowids are preserved, so
         post_chunks.vec_rowid keeps pointing at the right vector and nothing
         re-embeds. One transaction: readers on the old snapshot (WAL) keep
         seeing the previous table until this commits. */
      if (ver > 0 && ver < 14) {
        const tableExists = (t) => !!db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(t)
        const hasColumn = (t, c) => {
          try {
            return db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c)
          } catch {
            return false
          }
        }
        for (const [tbl, chunks, dim] of [
          ['vec_posts', 'post_chunks', EMBED_DIM],
          ['vec_posts_en', 'post_chunks_en', EN_DIM],
        ]) {
          if (!tableExists(tbl) || hasColumn(tbl, 'site')) continue
          const t0 = Date.now()
          db.exec('BEGIN')
          try {
            db.exec('DROP TABLE IF EXISTS vec_stage')
            db.exec(`CREATE TABLE vec_stage AS
                       SELECT v.rowid AS rid, p.site AS site, v.embedding AS emb
                       FROM ${tbl} v JOIN ${chunks} c ON c.vec_rowid = v.rowid
                       JOIN posts p ON p.rowid = c.post_rowid`)
            const staged = db.prepare('SELECT COUNT(*) AS c FROM vec_stage').get().c
            db.exec(`DROP TABLE ${tbl}`)
            db.exec(`CREATE VIRTUAL TABLE ${tbl} USING vec0(site text partition key, embedding float[${dim}] distance_metric=cosine)`)
            db.exec(`INSERT INTO ${tbl}(rowid, site, embedding) SELECT rid, site, emb FROM vec_stage`)
            db.exec('DROP TABLE vec_stage')
            db.exec('COMMIT')
            log(`search schema v13 → v14: ${tbl} partitioned by site (${staged} vectors, rowids preserved) — ${Date.now() - t0}ms`)
          } catch (e) {
            db.exec('ROLLBACK')
            log(`! v14 partition migration failed for ${tbl} (${e.message}) — vectors will re-embed on the next sync`)
            /* a failed partition leaves a half-built table behind; dropping it
               makes the next build re-embed into a correctly shaped one */
            db.exec(`DROP TABLE IF EXISTS vec_stage`)
            db.exec(`DROP TABLE IF EXISTS ${tbl}`)
            db.exec(`UPDATE posts SET chunks_md5 = NULL`)
            db.exec(`UPDATE post_trans SET en_md5 = NULL`)
          }
        }
      }
      db.prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).run('embed_sig', embedSig)
      // same robustness for the EN side: a model/dim switch must recreate the
      // EN vec table (baked-in float[EN_DIM]) and re-embed via the en_md5 gate
      const enSig = `${EN_MODEL_ID}:${EN_DIM}`
      const prevEnSig = db.prepare('SELECT value FROM meta WHERE key = ?').get('en_embed_sig')?.value ?? null
      if (prevEnSig && prevEnSig !== enSig) {
        db.exec('DROP TABLE IF EXISTS post_chunks_en; DROP TABLE IF EXISTS vec_posts_en; DROP TABLE IF EXISTS vec_messages_en')
        db.exec('UPDATE post_trans SET en_md5 = NULL')
        db.exec('UPDATE message_trans SET en_md5 = NULL')
        log(`EN embedding model changed (${prevEnSig} → ${enSig}) — EN vectors reset, will re-embed`)
      }
      db.exec(SCHEMA_EN_VEC)
      db.prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).run('en_embed_sig', enSig)
    }
    db.exec(SCHEMA_FTS)
    // readings for any base row that lacks one (the v3 migration lands here;
    // idempotent — only NULL rows are tokenized, so warm restarts are free).
    // The FTS backfill below then indexes everything incl. the new readings.
    if (tokenize) {
      const missPosts = db.prepare('SELECT rowid, title, body FROM posts WHERE reading IS NULL').all()
      const missMsgs = db.prepare('SELECT rowid, text FROM messages WHERE reading IS NULL').all()
      if (missPosts.length || missMsgs.length) {
        const t0 = Date.now()
        const setP = db.prepare('UPDATE posts SET reading = ? WHERE rowid = ?')
        for (const r of missPosts) {
          const reading = tokenize(`${r.title ?? ''} ${r.body ?? ''}`)
          if (reading) setP.run(reading, r.rowid)
        }
        const setM = db.prepare('UPDATE messages SET reading = ? WHERE rowid = ?')
        for (const r of missMsgs) {
          // '' for empty texts (pure media messages) so they don't re-attempt forever
          const reading = tokenize(r.text ?? '') ?? ''
          if (reading !== null) setM.run(reading, r.rowid)
        }
        log(`readings: ${missPosts.length} posts + ${missMsgs.length} messages tokenized — ${Date.now() - t0}ms`)
      }
    }
    db.exec(BACKFILL_FTS)
    if (ver < SCHEMA_VERSION) {
      // future migrations go here (stage 3 the reading columns, stage 5 the
      // vec table) — bump SCHEMA_VERSION per step
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    }
    const counts = {
      posts: db.prepare('SELECT COUNT(*) c FROM posts').get().c,
      messages: db.prepare('SELECT COUNT(*) c FROM messages').get().c,
    }
    log(`db open: ${dbPath} (v${SCHEMA_VERSION}, ${counts.posts} posts, ${counts.messages} messages)`)
    const fts = {
      postsIns: db.prepare('INSERT INTO posts_fts (rowid, title, body, reading) VALUES (?, ?, ?, ?)'),
      postsDel: db.prepare('DELETE FROM posts_fts WHERE rowid = ?'),
      msgsIns: db.prepare('INSERT INTO messages_fts (rowid, text, reading) VALUES (?, ?, ?)'),
      msgsDel: db.prepare('DELETE FROM messages_fts WHERE rowid = ?'),
    }
    return {
      path: dbPath,
      ...digestStore(db),
      /**
       * Mirror blog posts. rowsByMember: Map<member_key, { site, uuid, name,
       * src_mtime, posts: [{ id, title, at, body, content?, thumb }] }>.
       * Unchanged posts (same body_md5) are skipped; posts missing from the
       * source are deleted. `content` is the archived HTML kept for the
       * detail route and gated by its own content_md5 — an image-only edit
       * moves content_md5 without moving body_md5, so the render copy updates
       * without invalidating translations (post_trans keys off body_md5).
       * Async only because embedding is; returns the delta (+ stat.embedded
       * = chunks vectorized this run). One transaction per member — a killed
       * sync loses at most the current member's work.
       */
      async syncBlogPosts(rowsByMember) {
        const stat = { added: 0, updated: 0, removed: 0, unchanged: 0, embedded: 0 }
        // safety net: an empty input while the DB holds posts means the index
        // walk failed to see the archive (transient mount problem) — wiping
        // everything would be unrecoverable, so refuse and let the next
        // build retry
        if (!rowsByMember.size) {
          const have = db.prepare('SELECT COUNT(*) c FROM posts').get().c
          if (have)
            throw new Error(`empty blog input but ${have} posts in the DB — refusing to wipe (transient mount issue?)`)
        }
        const sel = db.prepare('SELECT post_id, body_md5, rowid, chunks_md5, content_md5 FROM posts WHERE member_key = ?')
        const ins = db.prepare(
          'INSERT INTO posts (member_key, site, post_id, member_uuid, member_name, title, at, body, body_md5, src_mtime, reading, thumb, content_html, content_md5) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        const upd = db.prepare(
          'UPDATE posts SET site = ?, member_uuid = ?, member_name = ?, title = ?, at = ?, body = ?, body_md5 = ?, src_mtime = ?, reading = ?, thumb = ?, content_html = ?, content_md5 = ? WHERE member_key = ? AND post_id = ?',
        )
        /* the render copy can move alone (an image or markup edit that leaves
           the stripped text identical), so it gets its own narrow update.
           src_mtime is NOT in here: it belongs to the member, not the post —
           see the member-level stamp below. */
        const updContent = db.prepare(
          'UPDATE posts SET content_html = ?, content_md5 = ? WHERE member_key = ? AND post_id = ?',
        )
        const del = db.prepare('DELETE FROM posts WHERE member_key = ? AND post_id = ?')
        /* chunk/vector maintenance (stage 5) — no-op without an embedder.
           vec0 only accepts autoassigned rowids, so the vec rowid is stored
           back into post_chunks.vec_rowid for deletes and KNN joins. The
           vector tables only exist when the vec extension loaded (SCHEMA_VEC),
           so these statements are prepared only when embedding is active. */
        let selChunkIds, insChunk, delChunks, vecDel, vecIns, setChunksMd5
        if (embed) {
          selChunkIds = db.prepare('SELECT vec_rowid FROM post_chunks WHERE post_rowid = ?')
          insChunk = db.prepare('INSERT INTO post_chunks (vec_rowid, post_rowid, idx, md5) VALUES (?, ?, ?, ?)')
          delChunks = db.prepare('DELETE FROM post_chunks WHERE post_rowid = ?')
          vecDel = db.prepare('DELETE FROM vec_posts WHERE rowid = ?')
          vecIns = db.prepare('INSERT INTO vec_posts (site, embedding) VALUES (?, ?)')
          setChunksMd5 = db.prepare('UPDATE posts SET chunks_md5 = ? WHERE rowid = ?')
        }
        const embedBody = async (rowid, body, title, memberName, site) => {
          const { work, digest } = postVectors(body, title, memberName)
          for (const r of selChunkIds.all(rowid)) vecDel.run(r.vec_rowid)
          delChunks.run(rowid)
          let ok = true
          for (const { idx, text } of work) {
            const v = await embed.passage(text).catch(() => null)
            if (!v) {
              ok = false
              continue
            }
            const { lastInsertRowid } = vecIns.run(site ?? m.site ?? null, Buffer.from(v.buffer, v.byteOffset, v.byteLength))
            insChunk.run(lastInsertRowid, rowid, idx, md5(text))
            stat.embedded++
          }
          // only mark clean when every vector embedded — partial failures retry
          if (ok) setChunksMd5.run(digest, rowid)
        }
        const dropChunks = (rowid) => {
          if (!embed) return
          for (const r of selChunkIds.all(rowid)) vecDel.run(r.vec_rowid)
          delChunks.run(rowid)
        }
        // one transaction per member: a kill mid-embed loses at most the
        // current member's work, and the WAL can checkpoint along the way
        // instead of growing for the whole run
        const total = rowsByMember.size
        let done = 0
        for (const [memberKey, m] of rowsByMember) {
          db.exec('BEGIN')
          try {
            const existing = new Map(
              sel
                .all(memberKey)
                .map((r) => [r.post_id, { md5: r.body_md5, rowid: r.rowid, chunks: r.chunks_md5, content: r.content_md5 }]),
            )
            const seen = new Set()
            for (const p of m.posts) {
              seen.add(String(p.id))
              // digest covers title + thumb too (they feed /api/blog + the UI)
              const digest = md5(`${p.body}\u0000${p.title ?? ''}\u0000${p.thumb ?? ''}`)
              // the vector digest additionally covers the cleaned-title vector, so
              // a title edit re-embeds even when the body is untouched
              const wantChunks = postVectors(p.body, p.title, m.name).digest
              const prev = existing.get(String(p.id))
              /* archived HTML for the detail route: null when the caller didn't
                 supply one (only build-index does), which keeps older callers
                 and tests writing rows the route will read from the file */
              const html = p.content === undefined ? null : String(p.content)
              const contentMd5 = html === null ? null : md5(html)
              let rowid
              // vector work needed only when the vector set (title + body) changed
              const dirty = !!embed && (!prev || prev.chunks !== wantChunks)
              if (!prev) {
                const reading = tokenize?.(`${p.title ?? ''} ${p.body ?? ''}`) ?? null
                rowid = ins.run(
                  memberKey, m.site, String(p.id), m.uuid, m.name, p.title, p.at, p.body, digest, m.src_mtime, reading, p.thumb ?? null, html, contentMd5,
                ).lastInsertRowid
                fts.postsIns.run(rowid, p.title, p.body, reading)
                stat.added++
              } else if (prev.md5 !== digest) {
                const reading = tokenize?.(`${p.title ?? ''} ${p.body ?? ''}`) ?? null
                upd.run(m.site, m.uuid, m.name, p.title, p.at, p.body, digest, m.src_mtime, reading, p.thumb ?? null, html, contentMd5, memberKey, String(p.id))
                fts.postsDel.run(prev.rowid)
                fts.postsIns.run(prev.rowid, p.title, p.body, reading)
                rowid = prev.rowid
                stat.updated++
              } else if (prev.content !== contentMd5) {
                /* markup/image-only edit: the stripped body (and therefore every
                   translation and vector) is untouched, so only the render copy
                   moves */
                updContent.run(html, contentMd5, memberKey, String(p.id))
                rowid = prev.rowid
                stat.updated++
              } else {
                rowid = prev.rowid
                stat.unchanged++
              }
              if (dirty) await embedBody(rowid, p.body, p.title, m.name, m.site)
            }
            /* The detail route's freshness stamp: the mtime the indexer saw for
               this member's _blogs.json. It must advance even when every post
               is unchanged — a re-grab or a repair pass can rewrite the file
               with identical bytes, and a stale stamp would pin that member to
               the (correct but slow) file-parse path for good. Rows only get a
               stamp when the sync writes them, so they drift apart across
               builds: update when ANY row still carries a different one
               (checking a single sampled row leaves the others stale). */
            if (m.src_mtime != null) {
              const stale = db
                .prepare('SELECT COUNT(*) AS c FROM posts WHERE member_key = ? AND (src_mtime IS NULL OR src_mtime <> ?)')
                .get(memberKey, m.src_mtime).c
              if (stale) db.prepare('UPDATE posts SET src_mtime = ? WHERE member_key = ?').run(m.src_mtime, memberKey)
            }
            for (const [gone, prev] of existing) {
              if (!seen.has(gone)) {
                dropChunks(prev.rowid)
                fts.postsDel.run(prev.rowid)
                del.run(memberKey, gone)
                stat.removed++
              }
            }
            db.exec('COMMIT')
          } catch (e) {
            db.exec('ROLLBACK')
            throw e
          }
          done++
          if (done % 10 === 0 || done === total)
            log(
              `db: ${done}/${total} blog members, +${stat.added}/~${stat.updated}/-${stat.removed}` +
                (stat.embedded ? `, ${stat.embedded} chunks embedded` : ''),
            )
        }
        // members whose blog directory vanished entirely — own transaction
        db.exec('BEGIN')
        try {
          const keys = [...rowsByMember.keys()]
          const stale = db
            .prepare('SELECT DISTINCT member_key FROM posts')
            .all()
            .map((r) => r.member_key)
            .filter((k) => !keys.includes(k))
          if (stale.length) {
            const rowids = db.prepare('SELECT rowid FROM posts WHERE member_key = ?')
            const delMember = db.prepare('DELETE FROM posts WHERE member_key = ?')
            for (const k of stale) {
              for (const r of rowids.all(k)) {
                dropChunks(r.rowid)
                fts.postsDel.run(r.rowid)
              }
              stat.removed += Number(db.prepare('SELECT COUNT(*) c FROM posts WHERE member_key = ?').get(k).c)
              delMember.run(k)
            }
          }
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        return stat
      },
      /** Mirror messages. rowsBySlug: Map<slug, [{ id, at, type, text }]>,
       *  siteBySlug: Map<slug, site> (v10 — the archive's member→site map).
       *  One transaction per member, like syncBlogPosts. */
      async syncMessages(rowsBySlug, siteBySlug = null) {
        const stat = { added: 0, updated: 0, removed: 0, unchanged: 0, embedded: 0, unsited: 0 }
        // same safety net as syncBlogPosts
        if (!rowsBySlug.size) {
          const have = db.prepare('SELECT COUNT(*) c FROM messages').get().c
          if (have)
            throw new Error(`empty message input but ${have} messages in the DB — refusing to wipe (transient mount issue?)`)
        }
        const sel = db.prepare('SELECT msg_id, body_md5, site, rowid, embed_md5, vec_rowid FROM messages WHERE slug = ?')
        const ins = db.prepare(
          'INSERT INTO messages (slug, site, msg_id, at, type, text, body_md5, reading) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        const upd = db.prepare(
          'UPDATE messages SET site = ?, at = ?, type = ?, text = ?, body_md5 = ?, reading = ? WHERE slug = ? AND msg_id = ?',
        )
        const del = db.prepare('DELETE FROM messages WHERE slug = ? AND msg_id = ?')
        /* whole-message vectors (stage 6): messages are short — one embedding
           each, no chunking; empty texts (pure media) get none. vec_messages
           only exists when the vec extension loaded, so these are prepared
           only when embedding is active. */
        let vecDel, vecIns, setVec
        if (embed) {
          vecDel = db.prepare('DELETE FROM vec_messages WHERE rowid = ?')
          vecIns = db.prepare('INSERT INTO vec_messages (embedding) VALUES (?)')
          setVec = db.prepare('UPDATE messages SET vec_rowid = ?, embed_md5 = ? WHERE rowid = ?')
        }
        const embedMsg = async (rowid, text, prevVec) => {
          if (!text || !text.trim()) return
          const v = await embed.passage(text).catch(() => null)
          if (!v) return
          if (prevVec) vecDel.run(prevVec) // clear the previous vector
          const { lastInsertRowid } = vecIns.run(Buffer.from(v.buffer, v.byteOffset, v.byteLength))
          setVec.run(lastInsertRowid, md5(text), rowid)
          stat.embedded++
        }
        for (const [slug, msgs] of rowsBySlug) {
          db.exec('BEGIN')
          try {
            const site = siteBySlug?.get(slug) ?? null
            const existing = new Map(
              sel.all(slug).map((r) => [r.msg_id, { md5: r.body_md5, site: r.site, rowid: r.rowid, embed: r.embed_md5, vec: r.vec_rowid }]),
            )
            const seen = new Set()
            for (const msg of msgs) {
              seen.add(Number(msg.id))
              const digest = md5(msg.text)
              const prev = existing.get(Number(msg.id))
              let rowid
              let vecDirty = true
              if (!prev) {
                const reading = tokenize?.(msg.text ?? '') ?? null
                rowid = ins.run(slug, site, Number(msg.id), msg.at, msg.type, msg.text, digest, reading).lastInsertRowid
                fts.msgsIns.run(rowid, msg.text, reading)
                stat.added++
                if (site == null) stat.unsited++
              } else if (prev.md5 !== digest || prev.site !== site) {
                const reading = tokenize?.(msg.text ?? '') ?? null
                upd.run(site, msg.at, msg.type, msg.text, digest, reading, slug, Number(msg.id))
                fts.msgsDel.run(prev.rowid)
                fts.msgsIns.run(prev.rowid, msg.text, reading)
                rowid = prev.rowid
                stat.updated++
                if (site == null) stat.unsited++
              } else {
                rowid = prev.rowid
                stat.unchanged++
                vecDirty = prev.embed !== digest
              }
              if (embed && vecDirty && msg.text) await embedMsg(rowid, msg.text, prev?.vec ?? null)
            }
            for (const [gone, prev] of existing) {
              if (!seen.has(gone)) {
                if (embed && prev.vec) vecDel.run(prev.vec)
                fts.msgsDel.run(prev.rowid)
                del.run(slug, gone)
                stat.removed++
              }
            }
            db.exec('COMMIT')
          } catch (e) {
            db.exec('ROLLBACK')
            throw e
          }
        }
        // slugs whose member vanished entirely — own transaction
        db.exec('BEGIN')
        try {
          const slugs = [...rowsBySlug.keys()]
          const stale = db
            .prepare('SELECT DISTINCT slug FROM messages')
            .all()
            .map((r) => r.slug)
            .filter((s) => !slugs.includes(s))
          if (stale.length) {
            const rows = db.prepare('SELECT rowid, vec_rowid FROM messages WHERE slug = ?')
            const delMember = db.prepare('DELETE FROM messages WHERE slug = ?')
            for (const s of stale) {
              for (const r of rows.all(s)) {
                if (embed && r.vec_rowid) vecDel.run(r.vec_rowid)
                fts.msgsDel.run(r.rowid)
              }
              stat.removed += Number(db.prepare('SELECT COUNT(*) c FROM messages WHERE slug = ?').get(s).c)
              delMember.run(s)
            }
          }
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        return stat
      },
      /**
       * Mirror ja→en translations (routed index). rowsByPostKey:
       * Map<'${member_key}/${post_id}', { en, src }>. Only upserts rows present
       * in the map (the translations file grows over time — a partial file must
       * not erase earlier rows); translations for posts that no longer exist
       * are dropped. Returns { added, updated, unchanged, orphans }.
       */
      syncTranslations(rowsByPostKey) {
        const stat = { added: 0, updated: 0, unchanged: 0, reconfirmed: 0, orphans: 0 }
        db.exec('BEGIN')
        try {
          const sel = db.prepare('SELECT rowid, body_md5 FROM posts WHERE member_key = ? AND post_id = ?')
          const selTrans = db.prepare('SELECT src, body_en, body_md5 FROM post_trans WHERE post_rowid = ?')
          const ins = db.prepare('INSERT INTO post_trans (post_rowid, src, body_en, body_md5) VALUES (?, ?, ?, ?)')
          const upd = db.prepare('UPDATE post_trans SET src = ?, body_en = ?, body_md5 = ? WHERE post_rowid = ?')
          for (const [key, t] of rowsByPostKey) {
            const i = key.lastIndexOf('/')
            const row = sel.get(key.slice(0, i), key.slice(i + 1))
            if (!row) {
              stat.orphans++
              continue
            }
            const en = String(t.en ?? '')
            const prev = selTrans.get(row.rowid)
            if (prev && prev.body_en === en && prev.src === t.src) {
              /* byte-identical EN: the translation is still current for the
                 current body even when the digest moved (title/thumbnail-only
                 edits flip body_md5 without touching text — the thumbnail
                 repair did that to 161 relay rows). Re-stamp so the row stops
                 counting as stale; otherwise the filler re-translates the
                 same posts every build and the sync blesses nothing — a
                 forever-stale treadmill (hit live 2026-12-02). */
              if (prev.body_md5 !== row.body_md5) {
                upd.run(t.src, en, row.body_md5, row.rowid)
                stat.reconfirmed++
              } else stat.unchanged++
            }
            else if (prev) {
              upd.run(t.src, en, row.body_md5, row.rowid)
              stat.updated++
            } else {
              ins.run(row.rowid, t.src, en, row.body_md5)
              stat.added++
            }
          }
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        return stat
      },
      /**
       * Posts needing filler translation (search-db.md §7.1): no post_trans
       * row, a filler row whose recorded body_md5 no longer matches the post
       * (edited after translating), or — when the caller has upgraded its
       * filler — a row from a weaker filler to re-translate. Stale gemma4 rows
       * are counted but NOT returned: the file tier must not be downgraded;
       * the next Gemma file refresh re-confirms them via syncTranslations.
       *
       * `upgradeFrom` names the srcs the current filler outranks (e.g. an e2b
       * sidecar upgrades ['fugumt']); passing [] never re-translates a current
       * row, which is what the FuguMT fallback must do.
       */
      enFillerTargets({ upgradeFrom = [] } = {}) {
        const up = (upgradeFrom ?? []).filter(Boolean)
        const todo = db
          .prepare(
            `SELECT p.rowid, p.member_key, p.post_id, p.title, p.body
             FROM posts p LEFT JOIN post_trans t ON t.post_rowid = p.rowid
             WHERE t.post_rowid IS NULL
                OR (t.body_md5 IS NOT p.body_md5 AND t.src != 'gemma4')
                ${up.length ? `OR (t.body_md5 IS p.body_md5 AND t.src IN (${up.map(() => '?').join(',')}))` : ''}
             ORDER BY p.rowid`,
          )
          .all(...up)
        const staleGemma = db
          .prepare(
            `SELECT COUNT(*) c FROM post_trans t JOIN posts p ON p.rowid = t.post_rowid
             WHERE t.body_md5 IS NOT p.body_md5 AND t.src != 'fugumt'`,
          )
          .get().c
        return { todo, staleGemma }
      },
      /**
       * Embed the EN translation chunks (routed index, stage: post-sync pass).
       * enEmbedder: { passage(text) => Float32Array(EN_DIM) }. Gated by
       * post_trans.en_md5 = md5(chunks digest + EN embed sig), so re-translations
       * and EN model swaps re-embed; unchanged posts are skipped. Also drops
       * translations/vectors for posts that no longer exist. Returns stats.
       */
      async syncEnChunks(enEmbedder, log = () => {}) {
        const stat = { embedded: 0, failed: 0, orphans: 0 }
        if (!enEmbedder) return stat
        const enSig = `${EN_MODEL_ID}:${EN_DIM}`
        const selChunkIds = db.prepare('SELECT vec_rowid FROM post_chunks_en WHERE post_rowid = ?')
        const insChunk = db.prepare('INSERT INTO post_chunks_en (vec_rowid, post_rowid, idx, md5) VALUES (?, ?, ?, ?)')
        const delChunks = db.prepare('DELETE FROM post_chunks_en WHERE post_rowid = ?')
        const vecDel = db.prepare('DELETE FROM vec_posts_en WHERE rowid = ?')
        const vecIns = db.prepare('INSERT INTO vec_posts_en (site, embedding) VALUES (?, ?)')
        const siteOf = db.prepare('SELECT site FROM posts WHERE rowid = ?')
        const setGate = db.prepare('UPDATE post_trans SET en_md5 = ? WHERE post_rowid = ?')
        const postExists = db.prepare('SELECT 1 FROM posts WHERE rowid = ?')
        const dropTrans = db.prepare('DELETE FROM post_trans WHERE post_rowid = ?')
        // gate = md5(chunks digest + EN embed sig): re-translating or swapping
        // the EN model re-embeds; an unchanged translation is skipped in O(1)
        const all = db.prepare('SELECT post_rowid, body_en, en_md5 FROM post_trans').all()
        const stale = []
        for (const r of all) {
          const want = md5(`${enVectors(r.body_en).digest}\u0000${enSig}`)
          if (r.en_md5 !== want) stale.push({ ...r, want })
        }
        if (stale.length) log(`en chunks: ${stale.length}/${all.length} translations to embed`)
        const t0 = Date.now()
        let done = 0
        // sweep translations whose post vanished — gate state is irrelevant here,
        // so this must run over ALL rows, not just the stale ones
        for (const r of db.prepare('SELECT post_rowid FROM post_trans').all()) {
          if (!postExists.get(r.post_rowid)) {
            for (const c of selChunkIds.all(r.post_rowid)) vecDel.run(c.vec_rowid)
            delChunks.run(r.post_rowid)
            dropTrans.run(r.post_rowid)
            stat.orphans++
          }
        }
        for (const r of stale) {
          if (!postExists.get(r.post_rowid)) continue // swept above
          for (const c of selChunkIds.all(r.post_rowid)) vecDel.run(c.vec_rowid)
          delChunks.run(r.post_rowid)
          let ok = true
          const { work } = enVectors(r.body_en)
          for (const { idx, text } of work) {
            const v = await enEmbedder.passage(text).catch(() => null)
            if (!v) {
              ok = false
              continue
            }
            const site = siteOf.get(r.post_rowid)?.site ?? null
            const { lastInsertRowid } = vecIns.run(site, Buffer.from(v.buffer, v.byteOffset, v.byteLength))
            insChunk.run(lastInsertRowid, r.post_rowid, idx, md5(text))
            stat.embedded++
          }
          // only mark clean when every vector embedded — partial failures retry
          if (ok) setGate.run(r.want, r.post_rowid)
          else stat.failed++
          done++
          if (done % 200 === 0)
            log(`en chunks: ${done}/${stale.length} posts, ${stat.embedded} vectors — ${Date.now() - t0}ms`)
        }
        return stat
      },
      /**
       * Messages needing filler translation (search-db.md §7 item 8): no
       * message_trans row, or a row whose recorded body_md5 no longer matches
       * the message (edited after translating). Media-only messages (no text)
       * are never targets; single-character texts (「ん」,「♡」) and sources
       * with no translatable Japanese (URL-only, emoji, ASCII/digits) are
       * skipped too — feeding those to a translator only invites invention
       * (the 183503/183159 E4B URL hallucinations). Only fillers write this
       * table (src 'fugumt' | 'e2b' | 'e4b'); gemma4
       * file rows are never stale-targeted, and `upgradeFrom` re-translates a
       * weaker filler's rows exactly like enFillerTargets.
       */
      msgFillerTargets({ upgradeFrom = [] } = {}) {
        const up = (upgradeFrom ?? []).filter(Boolean)
        return db
          .prepare(
            `SELECT m.rowid, m.slug, m.msg_id, m.text, m.body_md5
             FROM messages m LEFT JOIN message_trans t ON t.message_rowid = m.rowid
             WHERE m.text IS NOT NULL AND length(trim(m.text)) >= 2
               AND (t.message_rowid IS NULL
                    OR (t.body_md5 IS NOT m.body_md5 AND t.src != 'gemma4')
                    ${up.length ? `OR (t.body_md5 IS m.body_md5 AND t.src IN (${up.map(() => '?').join(',')}))` : ''})
             ORDER BY m.rowid`,
          )
          .all(...up)
          .filter((r) => hasTranslatableJapanese(r.text))
      },
      /**
       * ±radius chronological neighbours of one message, for the LLM filler's
       * context window (search-db.md §7.1): { before, after } oldest-first.
       * Media-only rows are included — they travel as [picture]/[video].
       */
      messageWindow(slug, msgId, radius = 6) {
        if (!radius) return { before: [], after: [] }
        const rows = db
          .prepare(
            `SELECT msg_id, at, type, text FROM messages WHERE slug = ? ORDER BY at, msg_id`,
          )
          .all(slug)
        const i = rows.findIndex((r) => Number(r.msg_id) === Number(msgId))
        if (i < 0) return { before: [], after: [] }
        return {
          before: rows.slice(Math.max(0, i - radius), i),
          after: rows.slice(i + 1, i + 1 + radius),
        }
      },
      /**
       * Mirror filler message translations. rowsByKey: Map<'${slug}/${msg_id}',
       * { en, src }>. Same upsert semantics as syncTranslations; rows for
       * vanished messages are swept by syncMsgEnVectors, not here.
       */
      syncMessageTranslations(rowsByKey) {
        const stat = { added: 0, updated: 0, unchanged: 0, reconfirmed: 0, orphans: 0 }
        db.exec('BEGIN')
        try {
          const sel = db.prepare('SELECT rowid, body_md5 FROM messages WHERE slug = ? AND msg_id = ?')
          const selTrans = db.prepare('SELECT src, body_en, body_md5 FROM message_trans WHERE message_rowid = ?')
          const ins = db.prepare('INSERT INTO message_trans (message_rowid, src, body_en, body_md5) VALUES (?, ?, ?, ?)')
          const upd = db.prepare('UPDATE message_trans SET src = ?, body_en = ?, body_md5 = ? WHERE message_rowid = ?')
          for (const [key, t] of rowsByKey) {
            const i = key.lastIndexOf('/')
            const row = sel.get(key.slice(0, i), Number(key.slice(i + 1)))
            if (!row) {
              stat.orphans++
              continue
            }
            const en = String(t.en ?? '')
            const prev = selTrans.get(row.rowid)
            /* re-stamp on digest-only drift, same rationale as
               syncTranslations above */
            if (prev && prev.body_en === en && prev.src === t.src) {
              if (prev.body_md5 !== row.body_md5) {
                upd.run(t.src, en, row.body_md5, row.rowid)
                stat.reconfirmed++
              } else stat.unchanged++
            }
            else if (prev) {
              upd.run(t.src, en, row.body_md5, row.rowid)
              stat.updated++
            } else {
              ins.run(row.rowid, t.src, en, row.body_md5)
              stat.added++
            }
          }
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        return stat
      },
      /**
       * Embed the EN message translations (whole message, one vector each;
       * the vec rowid is allocated implicitly and stored in
       * message_trans.vec_rowid). Gated by message_trans.en_md5
       * = md5(body_en + EN embed sig); also sweeps translations whose message
       * no longer exists. Returns stats.
       */
      async syncMsgEnVectors(enEmbedder, log = () => {}) {
        const stat = { embedded: 0, failed: 0, orphans: 0 }
        if (!enEmbedder) return stat
        const enSig = `${EN_MODEL_ID}:${EN_DIM}`
        const vecDel = db.prepare('DELETE FROM vec_messages_en WHERE rowid = ?')
        const vecIns = db.prepare('INSERT INTO vec_messages_en (embedding) VALUES (?)')
        const setGate = db.prepare('UPDATE message_trans SET en_md5 = ?, vec_rowid = ? WHERE message_rowid = ?')
        const msgExists = db.prepare('SELECT 1 FROM messages WHERE rowid = ?')
        const dropTrans = db.prepare('DELETE FROM message_trans WHERE message_rowid = ?')
        const all = db.prepare('SELECT message_rowid, body_en, en_md5, vec_rowid FROM message_trans').all()
        const stale = []
        for (const r of all) {
          const want = md5(`${r.body_en}\u0000${enSig}`)
          if (r.en_md5 !== want) stale.push({ ...r, want })
        }
        if (stale.length) log(`msg en vectors: ${stale.length}/${all.length} translations to embed`)
        // sweep translations whose message vanished — over ALL rows, stale or not
        for (const r of all) {
          if (!msgExists.get(r.message_rowid)) {
            if (r.vec_rowid != null) vecDel.run(r.vec_rowid)
            dropTrans.run(r.message_rowid)
            stat.orphans++
          }
        }
        for (const r of stale) {
          if (!msgExists.get(r.message_rowid)) continue // swept above
          if (r.vec_rowid != null) vecDel.run(r.vec_rowid)
          const v = await enEmbedder.passage(r.body_en).catch(() => null)
          if (!v) {
            stat.failed++
            continue
          }
          const { lastInsertRowid } = vecIns.run(Buffer.from(v.buffer, v.byteOffset, v.byteLength))
          setGate.run(r.want, lastInsertRowid, r.message_rowid)
          stat.embedded++
        }
        return stat
      },
      getMeta(key) {
        return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null
      },
      setMeta(key, value) {
        db.prepare(
          'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        ).run(key, value)
      },
      close() {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
          db.close()
        } catch {
          /* closing is best-effort; the OS cleans up WAL anyway */
        }
      },
    }
  } catch (e) {
    log(`! search DB unavailable (${e.message}) — continuing without it`)
    return null
  }
}

/** Cheap meta read without loading the tokenizer/embedder: used by the
 *  index build's no-op path to check whether the DB already mirrors a given
 *  content hash. Returns null when the DB is missing/corrupt/has no entry. */
export function readDbMeta(dbPath, key) {
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
    const v = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null
    db.close()
    return v
  } catch {
    return null
  }
}
