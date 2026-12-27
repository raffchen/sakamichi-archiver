/* Shape of public/index.json, produced by scripts/build-index.mjs.
   Message fields mirror the upstream API (see ../docs/api.md). */

export type MessageType = 'text' | 'picture' | 'video' | 'voice'

/** one stored English translation (+ the model that produced it) */
export interface MsgTranslation {
  en: string
  /** message_trans.src — 'gemma4' (26B backfill), 'e2b'/'e4b' (server
      sidecar, docs/search-db.md §3.2) or the legacy 'fugumt' filler */
  src?: string | null
}

export interface Msg {
  id: number
  type: MessageType
  at: string // published_at, ISO 8601 UTC
  updated: string
  /** text body, or the caption of a picture/video message; %%% / ％％％ stays
      in the index and is expanded with the reader's preferred name at render */
  text: string | null
  silent: boolean // is_silent -> "This video has no audio"
  fav: boolean
  mime: string | null
  file: string | null // /media/<slug>/<type>/<file>
  thumb: string | null // /thumbs/... (local, ffmpeg-generated)
  poster: string | null // video poster == thumb
  ratio: number | null // width/height from the API thumbnail dims
  dur: number | null // seconds (ffprobe), video/voice only — for the media-list badge
  missing: boolean // message exists but the file was never archived
}

export interface Member {
  slug: string
  name: string
  roman: string | null
  site: string | null
  group_id: number | null
  member_id: number | null
  home: string | null // single/ artwork -> home grid
  avatar: string | null // profile/ picture -> thread avatar
  first: string | null
  last: string | null
  counts: Record<string, number>
  message_count: number
  media_count: number
  missing: number
  source: string
  messages: Msg[]
  /* stage 4: set by the slim /api/index when older messages' texts were
     dropped (full texts come from /api/member/<slug> on thread open) */
  textsTruncated?: boolean
}

export interface Site {
  name: string
  roman: string
  origin?: string
  official?: string // the group's own website (the Official tab's link)
  news?: string // official news list, with a {dy}=yyyyMM (JST) placeholder
}

export interface BlogMemberInfo {
  key: string // directory name under media/blogs/
  site: string | null
  uuid: string // message/blog member_uuid (joins blog-generations.json)
  name: string
  kana: string | null // reading (blog-generations.json) — the reliable sort key
  roman: string | null // romanized name (official JSONP / en-wiki) — the .sub line
  gen: string | null
  gen_num: number | null
  relay: boolean // 期生リレー shared account — pinned ahead of its gen's members
  graduated: boolean
  count: number
  first: string | null
  last: string | null
  thumb: string | null // latest post's thumbnail -> directory card
  /* the filter sheet's member chips: the Talk tab's current-single artwork
     (members[].home) when this blog member is a subscribed talk member, else
     the latest post's thumb (the directory card's image), else null */
  home: string | null
}

export interface BlogEntry {
  /* STRING on the wire — grab-blog writes _blogs.json ids as strings and
     the list API passes them through (blogHash Number()s them into
     ui.blogPost). lib/blogRead.svelte normalizes both forms. */
  id: number | string
  title: string | null
  creator: string | null
  at: string // "YYYY/MM/DD HH:mm:ss" site-local
  link: string | null
  thumbnail: string | null // "files/..." relative to the member's blog dir
  thumb?: string | null // /thumbs/blog/<key>/<name>.jpg square crop for list rows
  content: string | null // post HTML (detail view only; list has `lead`)
  lead?: string | null
}

/* global group Digest feed (/api/digests/notable) */
export interface NotableKeyPost {
  post_id: string
  member_key: string
  member_name: string
  angle: string
  site: string | null
  at: string
  title: string | null
}

export interface NotablePost {
  post_id: string
  member_key: string
  member_name: string
  site: string | null
  at: string
  title: string | null
  angle: string
  attached: boolean
}

export interface NotableStoryline {
  id: string
  site: string | null
  month: string // 'YYYY-MM' anchor month
  kind: string // release | live | roster | solo | milestone
  title: string
  summary: string
  significance: string
  anchor_post_id: string
  anchor_at: string
  first_at: string
  last_at: string
  date_range: { start: string; end: string }
  post_count: number
  post_ids: string[]
  key_posts: NotableKeyPost[]
  posts: NotablePost[]
}

export interface NotableMonth {
  month: string // 'YYYY-MM'
  start: string // YYYY-MM-DD
  end: string // YYYY-MM-DD
  storylines: NotableStoryline[]
  generated_at?: string | null
}

export interface NotablePayload {
  months: NotableMonth[]
  generated: { months: number; storylines: number; entries: number; latest_at: string | null }
}

/* monthly AI digest / member card payload (/api/digests/member/<key>) */
export interface DigestBullet {
  text: string
  post_ids: string[]
}

export interface DigestNotable {
  post_id: string
  kind: string
  blurb: string
}

export interface DigestMonth {
  month: string // 'YYYY-MM' (URL/UI month form)
  post_count: number
  title: string
  summary: string
  bullets: DigestBullet[]
  notable: DigestNotable[]
  src: string // translationSourceLabel keys: e4b/e2b/gemma4...
  prompt: string
  generated_at: string
}

/* fan-wiki reference facts (member_facts, rendered verbatim) */
export interface FactSingle {
  title: string
  role?: string | null
}

export interface MemberFacts {
  birthdate?: string
  birthplace?: string
  hometown?: string
  blood_type?: string
  height_cm?: number
  generation?: string
  joined?: string
  graduated?: string
  active_years?: { start?: number | null; end?: number | null }
  teams?: string[]
  groups?: string[]
  agency?: string
  nicknames?: string[]
  singles_a_sides?: FactSingle[]
  source?: string | null
  source_rev?: number | null
  fetched_at?: string | null
}

export type CardSectionKey =
  | 'themes'
  | 'people'
  | 'places'
  | 'shows'
  | 'pets'
  | 'foods'
  | 'catchphrases'
  | 'milestones'

export interface CardItem {
  text: string
  evidence: string[]
  class?: 'timeless' | 'current'
  first_seen?: string
  last_seen?: string
}

export interface MemberCardStats {
  total_posts?: number
  active_months?: number
  first_month?: string | null
  last_month?: string | null
  posts_per_active_month_all_time?: number
  as_of?: string | null
  recent_posts?: number
  recent_active_months?: number
  posts_per_active_month_recent?: number
  top_co_mentioners?: { name: string; roman?: string | null; posts: number }[]
}

export interface MemberDigestCard {
  as_of?: string
  stats?: MemberCardStats
  sections?: Partial<Record<CardSectionKey, CardItem[]>>
  src?: string | null
  prompt?: string | null
  generated_at?: string | null
  [key: string]: unknown
}

export interface MemberDigests {
  card: MemberDigestCard | null
  facts: MemberFacts | null
  months: DigestMonth[]
  generated: {
    count: number
    newest_month: string | null
    oldest_month: string | null
    latest_at: string | null
  }
}

/* trailing windows for the Info panel's timescale selector (1m / 6m / 1y),
   anchored at the newest dated post and bounded to the longest window — see
   build-index.mjs. Days are site-local calendar labels ('YYYY/MM/DD'). */
export interface BlogRecent {
  end: string // newest post day; every window ends here (inclusive)
  /* posts per day per site key ('' = legacy flat-tree posts), oldest first,
     trimmed to the 1y window */
  siteDays: Record<string, [string, number][]>
  /* posts per member inside each window, keyed `${site}/${uuid}`; a window
     with no posts is omitted */
  members: Record<string, Partial<Record<'m1' | 'm6' | 'y1', number>>>
  /* image files/bytes attached to posts inside each window */
  images: Record<'m1' | 'm6' | 'y1', { files: number; bytes: number }>
}

export interface BlogStats {
  years: Record<string, number> // posts per year ('2016': 1149), all sites
  siteYears: Record<string, Record<string, number>> // the same, per site key
  busiestDay: { date: string; count: number } | null // site-local day, e.g. '2025/12/31'
  siteBusiestDay?: Record<string, { date: string; count: number } | null> // the same, per site key
  images: { files: number; bytes: number } // blog/files originals across all members
  recent?: BlogRecent // timescale windows; absent on older indexes
}

export interface Archive {
  generated_at: string
  display_name: string
  sites: Record<string, Site>
  totals: {
    messages: number
    media: number
    disk?: { files: number; bytes: number } // archived message media on disk
  }
  members: Member[]
  blogs?: { members: BlogMemberInfo[]; stats?: BlogStats }
  /* stage 4: true when the served index dropped old message texts */
  textsTruncated?: boolean
}
