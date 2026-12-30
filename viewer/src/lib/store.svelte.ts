import type { Archive, Member, Msg, MsgTranslation } from './types'
import { requireLogin } from './auth.svelte'
import { announce } from './announce.svelte'
import { loadFilterPrefs, saveFilterPrefs } from './blogFiltersPersist'
import { recordOp, registerMerge } from './readSync.svelte'
import { GUEST_SCOPE, IS_GUEST, guestSeenKeys, legacyKey, scopedKey } from './readerScope'
import { MEDIA_NAME, canAnimate, runMediaTransition, runViewTransition } from './view-transition.svelte'
import { defaultPaletteScope, resolvePaletteScope, type PaletteScope } from './searchPalette'

/* Shared app state (Svelte 5 runes in a .svelte.ts module). */

export type View = 'home' | 'thread' | 'gallery' | 'search' | 'blog' | 'notable'

/* the Blogs ⇅ menu: every mode ascends/descends — generation, name, or the
   cross-member newest-posts feed */
export type BlogSort = 'gen-asc' | 'gen-desc' | 'name-asc' | 'name-desc' | 'latest' | 'oldest'
/* the same ids as a runtime list — App.svelte's hash router validates the
   #/blog/<site>/<sort> segment against this */
export const BLOG_SORT_IDS: readonly BlogSort[] = [
  'gen-asc',
  'gen-desc',
  'name-asc',
  'name-desc',
  'latest',
  'oldest',
]
/* a member's list is flat — only the two feed directions apply */
export type MemberSort = 'latest' | 'oldest'

/* dark mode: a stored device preference, persisted like volume. 'system'
   follows the OS live through matchMedia; light/dark stay explicit overrides.
   index.html reads the same key before first paint so a reload in dark (or
   system-under-dark) doesn't flash light. (The blog filters are only
   half-persisted: their SAVED DEFAULTS live in lib/blogFiltersPersist.ts,
   but the state on screen is URL content — see blogHiddenGens.) */
export type Theme = 'light' | 'dark' | 'system'
const THEME_KEY = 'sakamichi-viewer:theme'

/* the OS preference: default when no key is saved, or when the stored
   preference is 'system'. Existing light/dark keys stay valid, and a
   hand-edited/unknown value falls back to following the device. */
function osDark(): boolean {
  return typeof matchMedia === 'function' &&
    matchMedia('(prefers-color-scheme: dark)').matches
}

function loadTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'dark' || saved === 'light' || saved === 'system') return saved
  } catch {
    /* private mode — fall through to the OS-following default */
  }
  return 'system'
}

/* reactive OS preference for live 'system' changes (initSystemTheme wires
   matchMedia in App's onMount; the initial value is read at module load so
   the first effect paints the right side before any change event) */
export const systemTheme = $state({ dark: osDark() })

export function initSystemTheme(): () => void {
  if (typeof matchMedia !== 'function') return () => {}
  const mq = matchMedia('(prefers-color-scheme: dark)')
  const sync = () => {
    systemTheme.dark = mq.matches
  }
  sync()
  mq.addEventListener('change', sync)
  return () => mq.removeEventListener('change', sync)
}

/* blog post text size: a device reading preference, like theme — it must not
   ride the URL (a shared link shouldn't carry someone's eyesight) nor the
   read-sync. One global multiplier on the post column's text: the archived
   markup keeps its own relative typography (em, %, headings), cleanStyle()
   wraps the absolute inline sizes in the same variable, and images keep
   their size — 2× is a bigger page, not a magnified screenshot.
   index.html applies the saved value pre-paint (same key, same preset list)
   so a reload doesn't flash the previous size. */
export type PostScale = 1 | 1.25 | 1.5 | 1.75 | 2
export const POST_SCALES: readonly PostScale[] = [1, 1.25, 1.5, 1.75, 2]
const POST_SCALE_KEY = 'sakamichi-viewer:post-scale'

/* only a preset is a usable value: a stale entry or a hand-edited one falls
   back to 1:1 rather than to an unreadable page */
function loadPostScale(): PostScale {
  try {
    const saved = Number(localStorage.getItem(POST_SCALE_KEY))
    if ((POST_SCALES as readonly number[]).includes(saved)) return saved as PostScale
  } catch {
    /* private mode — 1:1, and the choice just won't survive reloads */
  }
  return 1
}

/** the pill label for a scale: 1 → 100%, 1.25 → 125% */
export function postScaleLabel(s: PostScale): string {
  return `${Math.round(s * 100)}%`
}

/* posts per member-list page. Read by the pager and the member list's
   fetch; a candidate for a user setting, so it lives here rather than in
   the BlogMember component. back() doesn't need it anymore — the post URL
   carries the page it was opened from. */
export const BLOG_PER_PAGE = 25

/* where the on-screen post was opened FROM — the return route its URL
   names in from= (absent = the member's list, the fallback). The store
   only MIRRORS this from the address (parseHash keeps it in sync); the
   URL is the owner, so back() re-reads it from the hash and a shared or
   refreshed post link carries its origin with it. The values name the
   return ROUTES: 'feed' = the site's cross-member feed, 'blog-search' /
   'blog-member-search' = the search screens (their hashes are addressable,
   only the query isn't), and the chained prev/next links keep the value
   byte-identical. Null = unknown (programmatic open) — the URL serializes
   as the member form. */
export type BlogPostFrom = 'feed' | 'blog-search' | 'blog-member-search' | 'notable'

/* the filters this user saved as their per-site defaults (empty arrays =
   nothing stored = every site starts unfiltered). Read once at load, like
   theme/volume; from here on the URL owns the screen. */
const filterPrefs = loadFilterPrefs()

export const ui = $state({
  view: 'home' as View,
  slug: null as string | null,
  focusId: null as number | null,
  site: 'nogizaka46',
  query: '',
  /* search scope: the Talk page's bar searches messages, the Blog directory's
     searches all posts, and a member's bar/icon searches just their own posts
     or messages (?type=message|blog plus ?member=<key> on /api/search) */
  searchScope: 'message' as 'message' | 'message-member' | 'blog' | 'blog-member',
  /* blog tab: directory -> member post list -> post detail */
  blogMember: null as string | null, // directory key under media/blogs/
  blogPost: null as number | null,
  blogPage: 1 as number, // member-list page (1-based); baked into the URL as #/blog/<key>?p=<n> (bare = 1)
  blogMonth: null as string | null, // member-list month filter (#/blog/<key>?month=YYYY-MM; bare = all months)
  blogPostFrom: null as BlogPostFrom | null,
  /* from=notable only: the Digest kind/month query carried on the post URL
     so its back chevron returns to the filtered Digest view (6.5) */
  blogNotableKinds: null as string[] | null,
  blogNotableMonth: null as string | null,
  /* directory sort (the official ⇅ menu) */
  blogSort: 'gen-asc' as BlogSort,
  blogFeedPage: 1 as number, // cross-member feed page (1-based); #/blog/<site>?sort=<id>&p=<n>
  /* member list order (the ⇅ menu on the member's list). 'latest' is the
     default and stays bare in the URL; 'oldest' shows as ?sort=oldest.
     parseHash sets it explicitly from the URL on every member navigation
     (and post URLs carry it in their listing context), and it rides along
     through prev/next via the post links so back() computes the page in
     the same ordering. */
  blogMemberSort: 'latest' as MemberSort,
  /* directory setting: hidden generations (the filter sheet, per site) —
     genSettingKey entries ("<site>:<gen>", null gen → "other"), mirrored
     to the URL as one hide=<gens> comma list. URL content state: the
     directory's address carries hide=, parseHash reconciles the current
     site's entry from it, and blogFiltersPersist seeds a bare URL's
     default — see blogHiddenMembers below for the full lifecycle. */
  blogHiddenGens: filterPrefs.gens,
  /* directory setting: individually hidden members (the filter sheet, per site) —
     "<site>:<key>" entries (blog directory keys), mirrored to the URL as one
     hide_m=<keys> comma list. URL content state: the address carries
     hide_m=, parseHash reconciles it, blogFiltersPersist seeds a bare URL's
     default, and App's hash effect rewrites that address to carry the seeded
     params — so the URL on screen still names everything, and a URL that
     names filters always beats storage (parseHash reconciles; only the filter
     sheet + Reset write storage; Reset clears both, which is what makes
     "cleared this session" and "no stored default" impossible to tell
     apart). The filter sheet's "Hide graduated members" / "Hide relay blogs"
     buttons have NO state of their own — they just bulk-write member keys
     here (the graduated/relay members' hides ride the same state as any
     hand-picked one). */
  blogHiddenMembers: filterPrefs.members,
  /* light/dark/system preference (index.html resolves it pre-paint; App
     applies the effective light/dark value and keeps it in sync). The
     per-site header colors are theme-independent for now. */
  theme: loadTheme(),
  /* blog post text size (now chosen from Display Settings) — App mirrors it
     onto :root as --post-scale, which the post CSS and cleanStyle() read */
  postScale: loadPostScale(),
})

/* one-shot: the next blog hash write REPLACES the current history entry
   instead of pushing — set by the view-adjustment actions (the ⇅ sort
   toggles, the filter toggles) so browser Back skips the adjustment and
   lands on the previous SCREEN, not the previous sort/filter. Navigation
   (open post, change page, switch member/site) keeps pushing: a page is
   content. Consumed (reset) by App.svelte's hash-writing effect.
   It's $state because parseHash also sets it when the ADDRESS is behind the
   state — a bare #/blog/<site> seeded from the saved defaults may change no
   ui field at all, and the effect only re-runs on state it reads. Reading it
   in consumeBlogHashReplace() is what registers that dependency. */
let blogHashReplaceNext = $state(false)
export function markBlogHashReplace() {
  blogHashReplaceNext = true
}
export function consumeBlogHashReplace(): boolean {
  const v = blogHashReplaceNext
  if (v) blogHashReplaceNext = false // writing only when set: a write re-triggers the reader
  return v
}

/* the store's own arrays ARE the saved defaults' shape (per-site keys), so
   any user-intent change writes them straight through */
function persistFilterPrefs() {
  saveFilterPrefs(ui.blogHiddenGens, ui.blogHiddenMembers)
}

/* how many filters this site has on (hidden gens + hidden members) — the
   filter button's badge and Reset's disabled state. Persisted defaults are
   invisible six months later, which is exactly when the count matters. */
export function activeFiltersFor(site: string): number {
  const gens = ui.blogHiddenGens.filter((k) => k.startsWith(site + ':')).length
  const members = ui.blogHiddenMembers.filter((k) => k.startsWith(site + ':')).length
  return gens + members
}

/* Reset: stop filtering this site for this user — clears the in-session
   state AND its saved default (applyBlogFiltersFor persists), so the bare
   URL means "everything shown" again and nothing re-seeds it later. Other
   sites' filters and defaults are left alone (same per-site scoping as
   App.svelte's reconcileFilters). replaceState: the address drops back to
   bare in place, so Back still walks screens, not filter edits. */
export function resetFiltersFor(site: string) {
  if (!activeFiltersFor(site)) return
  applyBlogFiltersFor(site, { gens: [], members: [] })
}

/* the key for one generation of one site; "other" covers members with no
   generation (the その他 section). blog-hash.ts's genOfKey is the inverse
   (key → gen) for the URL side. */
export function genSettingKey(site: string, gen: number | null): string {
  return `${site}:${gen ?? 'other'}`
}

/* the key for one individually-hidden member of one site ("<site>:<key>",
   the blog directory key). blog-hash.ts's memberOfKey is the inverse for
   the URL side. */
export function memberSettingKey(site: string, key: string): string {
  return `${site}:${key}`
}

/* one-shot apply for the filter sheet: it computes the whole desired
   state for THIS site (hidden gens + hidden members, already normalized —
   a fully-hidden generation is carried by `gens`, never by its members'
   keys) and hands it over; the store writes the arrays, marks the URL
   replace (a filter edit is a view adjustment — Back skips it) and
   persists the saved default. Reset runs the same function with everything
   empty. App's hash effect mirrors the state into the directory's URL
   (hide=/hide_m=) — that's the memory for the screen; a URL naming its own
   filters still wins (parseHash reconciles without writing back). */
export function applyBlogFiltersFor(
  site: string,
  f: { gens: (number | null)[]; members: string[] },
) {
  ui.blogHiddenGens = [
    ...ui.blogHiddenGens.filter((k) => !k.startsWith(site + ':')),
    ...f.gens.map((g) => genSettingKey(site, g)),
  ]
  ui.blogHiddenMembers = [
    ...ui.blogHiddenMembers.filter((k) => !k.startsWith(site + ':')),
    ...f.members.map((k) => memberSettingKey(site, k)),
  ]
  markBlogHashReplace()
  persistFilterPrefs()
}

/** the effective light/dark side — 'system' resolves through the live OS
    preference (read in an effect/template so OS flips re-run it) */
export function effectiveTheme(): 'light' | 'dark' {
  return ui.theme === 'system' ? (systemTheme.dark ? 'dark' : 'light') : ui.theme
}

/** human label for the current Theme setting, e.g. 'Light', 'Dark', or
    'System (Dark)' when system currently resolves to dark */
export function themeLabel(t: Theme = ui.theme): string {
  if (t === 'system') return `System (${systemTheme.dark ? 'Dark' : 'Light'})`
  return t === 'dark' ? 'Dark' : 'Light'
}

export function setTheme(t: Theme) {
  ui.theme = t
  try {
    /* persist all three values: 'system' is a stored preference like the
       explicit sides, and light/dark must survive a dark-OS reload */
    localStorage.setItem(THEME_KEY, t)
  } catch {
    /* private mode — the toggle just won't survive reloads */
  }
  announce(`Theme: ${themeLabel(t)}`)
}

export function toggleTheme() {
  setTheme(effectiveTheme() === 'dark' ? 'light' : 'dark')
}

/* BlogPost listens for these around a shell-driven text-size change so the
   article can anchor its scroll position across the reflow (the control now
   lives in the shell, not in the post header). */
export const POST_SCALE_BEFORE_EVENT = 'sakamichi-viewer:post-scale-before'
export const POST_SCALE_AFTER_EVENT = 'sakamichi-viewer:post-scale-after'

export function setPostScale(s: PostScale) {
  const changed = s !== ui.postScale
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(POST_SCALE_BEFORE_EVENT))
  }
  ui.postScale = s
  try {
    localStorage.setItem(POST_SCALE_KEY, String(s))
  } catch {
    /* private mode — the size just won't survive reloads */
  }
  if (changed) {
    announce(`Text size ${postScaleLabel(s)}`)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(POST_SCALE_AFTER_EVENT))
    }
  }
}

export const lightbox = $state({
  open: false,
  items: [] as Msg[],
  i: 0,
  memberSlug: null as string | null,
  /* message lightboxes are deep-linkable (App maps them onto #/media/...);
     blog-image ones keep the post's own address instead */
  kind: 'message' as 'message' | 'blog',
  /* the viewer is opening or closing under a view transition that morphs the
     clicked thumbnail into the viewer's image (lib/view-transition.svelte.ts).
     The snapshots are the animation then, so the viewer's own fade must not
     also run — read at mount/unmount, cleared when the transition settles. */
  morph: false,
})

export const info = $state({ open: false })

/* phone-only top-right Menu / Profile sheet (2.1); desktop keeps its left
   rail + header controls and never opens this sheet */
export const mobileMenu = $state({ open: false })

/* desktop command-palette / phone top-sheet search overlay (3.2). Query and
   scope are URL-addressable on the current route (`?q=&scope=`) — App's hash
   writer mirrors this state; opening it never changes the route. */
export const searchPalette = $state({
  open: false,
  query: '',
  scope: 'messages' as PaletteScope,
})

/* 3.3 phone month/year picker bottom sheet: mounted from App outside .phone
   so the inert background + dialog trap cover the shell; the desktop popover
   stays local to BlogMember. Opening snapshots the member's month list. */
export const monthSheet = $state({
  open: false,
  selected: null as string | null,
  months: [] as { month: string; count: number }[],
})
let monthSheetOpener: HTMLElement | null = null
export function openMonthSheet(
  selected: string | null,
  months: { month: string; count: number }[],
  opener?: Element | null,
) {
  monthSheet.selected = selected
  monthSheet.months = months
  monthSheet.open = true
  monthSheetOpener =
    opener instanceof HTMLElement
      ? opener
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
}
export function closeMonthSheet() {
  if (!monthSheet.open) return
  monthSheet.open = false
}
export function monthSheetReturnFocus(): HTMLElement | null {
  return monthSheetOpener
}
let paletteOpener: HTMLElement | null = null

export function openSearchPalette(scope?: PaletteScope, opener?: Element | null) {
  searchPalette.open = true
  searchPalette.query = ''
  searchPalette.scope = resolvePaletteScope(scope ?? null, ui)
  paletteOpener =
    opener instanceof HTMLElement
      ? opener
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
}
export function closeSearchPalette() {
  if (!searchPalette.open) return
  searchPalette.open = false
  searchPalette.query = ''
}
export function setSearchPaletteScope(scope: PaletteScope) {
  searchPalette.scope = resolvePaletteScope(scope, ui)
}
export function paletteReturnFocus(): HTMLElement | null {
  return paletteOpener
}

/* D2: the blog filter sheet renders OUTSIDE .phone next to the other
   dialogs (InfoSheet, Lightbox, Login, Confirm), so App.svelte's inert
   effect covers the whole app — header, content, sites row and the tab
   bar — while role="dialog" aria-modal="true" is up. State lives here
   (not in Blog.svelte) because the sheet and the filter trigger mount from
   different scopes; like the lightbox, closing returns focus to the
   opener so the keyboard user isn't stranded behind its backdrop. */
export const blogFilter = $state({ open: false })
let blogFilterOpener: HTMLElement | null = null

export function openBlogFilterSheet() {
  if (!blogFilter.open) blogFilterOpener = (document.activeElement as HTMLElement | null) ?? null
  blogFilter.open = true
}

export function closeBlogFilterSheet() {
  blogFilter.open = false
}

export function restoreBlogFilterOpener() {
  blogFilterOpener?.focus({ preventScroll: true })
  blogFilterOpener = null
}

export function openMember(slug: string, focusId: number | null = null) {
  ui.view = 'thread'
  ui.slug = slug
  ui.focusId = focusId
}
export function openGallery(slug: string) {
  ui.view = 'gallery'
  ui.slug = slug
}
export function goHome() {
  ui.view = 'home'
  ui.slug = null
  ui.focusId = null
}
/* search one member's messages, opened from the thread header's magnifier */
/* Identifies the search context a visible search bar belongs to. The App
   clears the shared query whenever this changes, so a query typed for one
   scope (talk / a member's blog / the full blog list) never lingers in
   another. Search is site-scoped (schema v10 + the #/…search/<site> URLs), so
   the site is part of the context: switching group drops a query that was
   meant for the other group's archive. Screens with no search bar (thread,
   gallery, blog post) return null — the context is left untouched, so opening
   a hit and returning keeps the search. A list and its own search screen are
   deliberately distinct contexts, so going back from a member's blog search
   clears that bar. */
export function searchBarContext(): string | null {
  if (ui.view === 'search') {
    const member =
      ui.searchScope === 'blog-member' ? ui.blogMember : ui.searchScope === 'message-member' ? ui.slug : ''
    return `search:${ui.site}:${ui.searchScope}${member ? ':' + member : ''}`
  }
  if (ui.view === 'home') return `talk:${ui.site}`
  if (ui.view === 'blog') {
    if (ui.blogPost != null) return null // post detail has no bar
    return ui.blogMember ? `blog-member:${ui.site}:${ui.blogMember}` : `blog:${ui.site}`
  }
  return null // thread / gallery — no bar
}

export function openMemberSearch(slug: string) {
  ui.view = 'search'
  ui.slug = slug
  ui.searchScope = 'message-member'
}
/* programmatic blog open — the URL owns sorts/pages/filters now, so this
   only resets the member-list page when the MEMBER switches (back from a
   member's blog search re-opens their list at the page the user left:
   same member = page kept). Post URLs are never serialized from here —
   they are address-complete (listing context + post id) and every app
   path into a post is an anchor click. */
export function openBlog(member: string | null = null, post: number | null = null) {
  ui.view = 'blog'
  ui.searchScope = 'message'
  if (member !== ui.blogMember) {
    ui.blogPage = 1
    ui.blogMonth = null
  }
  ui.blogMember = member
  ui.blogPost = post
}
export function back(archiveMembers: { slug: string }[] | null) {
  if (ui.view === 'gallery' && ui.slug) ui.view = 'thread'
  else if (ui.view === 'blog' && ui.blogPost != null) {
    /* the URL owns the return context: its from= names the listing the
       post was opened from, and the listing's own params (sort/page/
       filters) are ALREADY state — parsed from the same URL. Dropping the
       post makes the hash writer re-emit the stripped listing address.
       (No rank math, no page reconstruction: the post URL carries p=.) */
    const from = location.hash.match(/[?&]from=([a-z-]+)/)?.[1] ?? null
    ui.blogPost = null
    if (from === 'feed') {
      ui.blogMember = null // back to the site's feed: same sort/filters/page
    } else if (from === 'blog-search' || from === 'blog-member-search') {
      /* back to the search that surfaced the post — the search routes are
         addressable (only the query isn't, and ui.query survived: the post
         view has no bar, so the context-clear effect ignored it) */
      ui.view = 'search'
      ui.searchScope = from === 'blog-search' ? 'blog' : 'blog-member'
    }
    // absent: the member's list — nothing else to drop
  }
  else if (ui.view === 'blog' && ui.blogMember) openBlog()
  else if (ui.view === 'search' && ui.searchScope === 'message-member') ui.view = 'thread'
  else if (ui.view === 'search' && ui.searchScope === 'blog-member') openBlog(ui.blogMember)
  else if (ui.view === 'search' && ui.searchScope === 'blog') {
    ui.searchScope = 'message'
    openBlog()
  } else goHome()
}

/* stage 4: full texts on demand
   The served index is slim (old message texts dropped). Thread/Gallery fetch
   the full member from /api/member/<slug> once and cache it here; setArchive
   drops entries for members whose data changed, so a swap never serves
   stale texts from this cache (see docs/inplace-reindex.md). */
const fullMembers = new Map<string, Member>()
const fullInflight = new Map<string, Promise<void>>()
let fullTick = $state(0)

export function getMember(archive: Archive, slug: string | null): Member | null {
  if (!slug) return null
  void fullTick // track cache fills so callers re-derive
  return fullMembers.get(slug) ?? archive.members.find((m) => m.slug === slug) ?? null
}

export function ensureFullTexts(member: Member) {
  if (!member.textsTruncated || fullMembers.has(member.slug) || fullInflight.has(member.slug)) return
  fullInflight.set(
    member.slug,
    fetch(`/api/member/${encodeURIComponent(member.slug)}`)
      .then((r) => {
        if (r.status === 401) {
          requireLogin() // the talk side is gated — open the login screen
          throw new Error('auth required')
        }
        return r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))
      })
      .then((m: Member) => {
        fullMembers.set(m.slug, m)
        fullTick++
      })
      .catch(() => {
        /* offline / old server: thread renders with slim texts (media still
           shows; old text bubbles empty) — same graceful stance as ever */
      })
      .finally(() => fullInflight.delete(member.slug)),
  )
}

/* per-message English translations (search-db.md §7 item 8)
   The same ja→en text that backs the routed EN search index is the reader's
   translation too: one fetch per member on thread open, keyed by message id.
   The payload is small (a few KB for the whole archive), so it is fetched
   eagerly — that is what lets the bubbles show the toggle only where a
   translation actually exists. A rebuild can add messages AND translations,
   so setArchive drops the cache (Thread's effect refetches it). */
const translations = new Map<string, Record<string, MsgTranslation>>()
const translationsInflight = new Map<string, Promise<void>>()
let transGen = 0
let transTick = $state(0)

export function getTranslations(slug: string | null): Record<string, MsgTranslation> | null {
  if (!slug) return null
  void transTick // track cache fills/clears so callers re-derive
  return translations.get(slug) ?? null
}

export function ensureTranslations(member: Member) {
  const slug = member.slug
  if (translations.has(slug) || translationsInflight.has(slug)) return
  const gen = transGen
  translationsInflight.set(
    slug,
    fetch(`/api/translations/${encodeURIComponent(slug)}`)
      .then((r) => {
        if (r.status === 401) {
          requireLogin() // the talk side is gated — open the login screen
          throw new Error('auth required')
        }
        return r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))
      })
      .then((d: { translations?: Record<string, MsgTranslation> } | null) => {
        if (gen !== transGen) return // the archive moved while this was in flight
        translations.set(slug, d?.translations ?? {})
        transTick++
      })
      .catch(() => {
        /* offline / old server / no search DB: bubbles render untranslated */
      })
      .finally(() => translationsInflight.delete(slug)),
  )
}

/* archive: reactive, swappable in place (docs/inplace-reindex.md)
   main.ts polls /api/version and swaps a freshly fetched index into this
   state instead of reloading the page — playback, volume, scroll and the
   open thread all survive. Set before mount, so consumers see a non-null
   archive from the first render on. */
let archive = $state<Archive | null>(null)

export function getArchive(): Archive | null {
  return archive
}

/* a cached member is stale when its message list moved: count changed, or any
   message's id / updated_at / missing-flag differs. Text is compared with
   text nulled out on BOTH sides — the served index truncates old texts, and
   filling them back in is this cache's whole job. Member-level cosmetics
   (avatar / single artwork changes) are accepted-stale until a real reload. */
function memberChanged(cached: Member, fresh: Member): boolean {
  const body = (m: Msg) => ({ ...m, text: null })
  return (
    cached.message_count !== fresh.message_count ||
    JSON.stringify(cached.messages.map(body)) !== JSON.stringify(fresh.messages.map(body))
  )
}

export function setArchive(next: Archive) {
  /* translations follow the archive, not the member cache: an index swap
     means the build ran, which may have added messages/translations */
  transGen++
  translations.clear()
  transTick++
  for (const [slug, cached] of fullMembers) {
    const fresh = next.members.find((m) => m.slug === slug)
    if (!fresh || memberChanged(cached, fresh)) fullMembers.delete(slug)
  }
  archive = next
  fullTick++
}

/* one media at a time
   A voice bubble and a lightbox video are independent elements; whoever plays
   claims the bus, which pauses whatever was playing before. */
let activeEl: HTMLMediaElement | null = null

export function claimMedia(el: HTMLMediaElement) {
  if (activeEl && activeEl !== el) activeEl.pause()
  activeEl = el
}
export function releaseMedia(el: HTMLMediaElement) {
  if (activeEl === el) activeEl = null
}
/* pause whatever the bus holds — closing the lightbox, etc. */
export function pauseActiveMedia() {
  if (activeEl) activeEl.pause()
}

/* the element focus returns to when the media viewer closes. Captured at
   open time: the viewer is a modal, so by the time it closes the opener has
   been blurred (the app behind it is inert) and may have been unmounted. */
let lightboxOpener: HTMLElement | null = null

/* the thumbnail the viewer was opened from (the shared-element morph leaves
   from it and returns to it) and which item it was — stepping inside the
   viewer leaves the pairing, so closing after stepping just fades */
let morphSource: HTMLElement | null = null
let morphIndex = -1
/* opening with a morph waits (briefly) for the full image to decode, so only
   the latest request may open the viewer */
let openSeq = 0

/* the morph's destination is the viewer's media element, which is sized by
   what it shows: an image (or a video poster) that has not decoded yet has
   neither a box nor pixels at snapshot time, and a video with no poster has no
   box until its metadata arrives. Local files settle well inside this budget;
   a slow one opens the viewer without the morph rather than making the tap
   wait. */
const MORPH_DECODE_MS = 100
function withMorphBudget(p: Promise<boolean>): Promise<boolean> {
  const timeout = new Promise<boolean>((res) => setTimeout(() => res(false), MORPH_DECODE_MS))
  return Promise.race([p, timeout])
}
function decodeImage(src: string | null | undefined): Promise<boolean> {
  if (!src || typeof Image !== 'function') return Promise.resolve(false)
  const img = new Image()
  img.src = src
  return typeof img.decode === 'function'
    ? img.decode().then(
        () => true,
        () => false,
      )
    : new Promise<boolean>((res) => {
        img.onload = () => res(true)
        img.onerror = () => res(false)
      })
}
function waitVideoMetadata(src: string | null | undefined): Promise<boolean> {
  if (!src || typeof document === 'undefined') return Promise.resolve(false)
  return new Promise<boolean>((res) => {
    const v = document.createElement('video')
    v.preload = 'metadata'
    v.muted = true
    v.onloadedmetadata = () => res(true)
    v.onerror = () => res(false)
    v.src = src
  })
}
/* what the viewer will paint for this item, and therefore what has to be
   ready before the morph's destination has a box:
   - a picture: the full image;
   - a video with a poster: the poster image (a <video> paints its poster and
     takes its size from it until metadata arrives);
   - a video without one: the video metadata (its intrinsic size). */
function decodeForMorph(item: Msg | undefined): Promise<boolean> {
  if (!item) return Promise.resolve(false)
  if (item.type === 'video') {
    const poster = item.poster ?? item.thumb
    return withMorphBudget(poster ? decodeImage(poster) : waitVideoMetadata(item.file))
  }
  return withMorphBudget(decodeImage(item.file ?? item.thumb))
}

/* one door into the viewer: with a thumbnail to leave from, the open runs as
   a shared-element transition; otherwise (deep link, re-target while open) it
   is the plain state change */
function openViewer(
  source: Element | null | undefined,
  index: number,
  item: Msg | undefined,
  open: () => void,
) {
  const seq = ++openSeq
  if (!source || !canAnimate()) {
    morphSource = null
    morphIndex = -1
    open()
    return
  }
  morphSource = source as HTMLElement
  morphIndex = index
  void decodeForMorph(item).then((ready) => {
    if (seq !== openSeq) return // superseded by another open or a close
    if (!ready) {
      open()
      return
    }
    runMediaTransition(
      source,
      () => {
        lightbox.morph = true
        open()
      },
      {
        onFinish: () => {
          lightbox.morph = false
        },
      },
    )
  })
}

export function showLightbox(items: Msg[], index: number, slug: string, source?: Element | null) {
  openViewer(source, index, items[index], () => {
    /* keep the original opener when the viewer is re-targeted while already
       open (history navigation between #/media routes): focus is inside the
       dialog then, and restoring to it would drop focus when it unmounts */
    if (!lightbox.open) lightboxOpener = (document.activeElement as HTMLElement | null) ?? null
    lightbox.items = items
    lightbox.i = index
    lightbox.memberSlug = slug
    lightbox.kind = 'message'
    lightbox.open = true
    /* the URL follows via App.svelte's hash effect: an open lightbox is its
       own #/media/<site>/<slug>?msg=<id> route, whatever screen it was opened
       from */
  })
}
export function closeLightbox({ morph = true }: { morph?: boolean } = {}) {
  openSeq++ // a pending morph open must not land after the close
  const source = morphSource
  const index = morphIndex
  morphSource = null
  morphIndex = -1
  /* the way back is the same shared element in reverse: the viewer's image
     holds MEDIA_NAME in the old state, the thumbnail takes it for the new
     one. Only when the viewer still shows the item it was opened from and
     that thumbnail is still in the document — after stepping inside the
     viewer, closing fades instead. */
  if (!morph || !canAnimate() || !source || !source.isConnected || lightbox.i !== index) {
    lightbox.open = false
    return
  }
  const el = source
  runViewTransition(
    () => {
      el.style.viewTransitionName = MEDIA_NAME
      lightbox.morph = true
      lightbox.open = false
    },
    {
      /* protected: the history pop that follows this close is a parse that
         lands on the screen already showing and must not kill the morph */
      protect: true,
      /* the media's way back is into the page, so the chrome has to sit above
         it (the CSS lifts the header and tab bar into layers for this) */
      media: 'close',
      onFinish: () => {
        lightbox.morph = false
        el.style.viewTransitionName = ''
      },
    },
  )
}
/* Return focus after the viewer closes: the opener when it still exists,
   otherwise the view's scroll plane (a deep link opened it, or the route
   changed under it) so keyboard scrolling keeps working. */
export function restoreLightboxFocus() {
  const back =
    lightboxOpener?.isConnected && lightboxOpener !== document.body
      ? lightboxOpener
      : document.querySelector<HTMLElement>('.screen')
  lightboxOpener = null
  back?.focus({ preventScroll: true })
}
export function stepLightbox(d: number) {
  /* clamp instead of wrap — the ends of the media list are hard stops */
  lightbox.i = Math.min(Math.max(lightbox.i + d, 0), lightbox.items.length - 1)
}

/* blog post images reuse the same viewer as message media — synthetic
   picture items, no deep-link (the post itself owns the address) */
export function showBlogLightbox(
  srcs: string[],
  index: number,
  at: string,
  caption: string | null,
  source?: Element | null,
) {
  const items: Msg[] = srcs.map((src, n) => ({
    id: -1 - n,
    type: 'picture',
    at,
    updated: at,
    text: caption,
    silent: false,
    fav: false,
    mime: null,
    file: src,
    thumb: null,
    poster: null,
    ratio: null,
    dur: null,
    missing: false,
  }))
  openViewer(source, index, items[index], () => {
    if (!lightbox.open) lightboxOpener = (document.activeElement as HTMLElement | null) ?? null
    lightbox.items = items
    lightbox.i = index
    lightbox.memberSlug = null
    lightbox.kind = 'blog'
    lightbox.open = true
  })
}

/* "last read" markers -> the unread pill on the home grid + the "New" divider.
   Browser-local (localStorage, one key per member) and — for logged-in
   sessions — synced through lib/readSync.svelte.ts as a `seen` op per
   advance; the server folds with max (ISO stamps compare correctly), so a
   marker only ever moves forward across devices. */
const BASE = 'seen:'
const KEY = scopedKey(BASE)
const LEGACY = legacyKey(BASE)

function readSeen(prefix: string, out: Record<string, string>) {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (!k?.startsWith(prefix)) continue
    const slug = k.slice(prefix.length)
    const at = localStorage.getItem(k)
    if (slug && at && (!out[slug] || out[slug] < at)) out[slug] = at
  }
}

function loadSeen(): Record<string, string> {
  try {
    const out: Record<string, string> = {}
    readSeen(KEY, out)
    /* guest browsing migrates the pre-accounts keys into the guest namespace;
       an account's legacy data is adopted by adoptGuestSeen() instead */
    if (IS_GUEST) {
      const legacy: Record<string, string> = {}
      readSeen(LEGACY, legacy)
      for (const [slug, at] of Object.entries(legacy)) {
        if (!out[slug] || out[slug] < at) out[slug] = at
        try {
          localStorage.setItem(KEY + slug, out[slug])
          localStorage.removeItem(LEGACY + slug)
        } catch {
          /* private mode — keep using the in-memory copy */
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

export const seen = $state<Record<string, string>>(loadSeen())

export function unreadCount(slug: string, messages: Msg[]): number {
  const at = seen[slug]
  if (at === undefined) return messages.length
  return messages.filter((m) => m.at > at).length
}

/* cross-site Talk unread total — the site pills and mobile Talk-tab other-site
   dots share this so they always agree on which site owns a message */
export function siteUnreadCount(archive: Archive, site: string): number {
  return archive.members.reduce(
    (n, m) => n + ((m.site ?? 'nogizaka46') === site ? unreadCount(m.slug, m.messages) : 0),
    0,
  )
}

export function markSeen(slug: string, at: string | null) {
  if (!at) return
  if (seen[slug] && seen[slug] >= at) return
  seen[slug] = at
  try {
    localStorage.setItem(KEY + slug, at)
  } catch {
    /* private mode — unread tracking just won't persist */
  }
  recordOp({ t: 'seen', k: slug, at }) // only fires when the marker advanced
}

/* fold the server's seen map into the local markers — newest wins (ISO
   stamps are lexicographically ordered), and only forward movement, to
   match markSeen's own rule. Direct writes, so a merge never echoes back
   as ops. */
registerMerge((j) => {
  const s = (j as { seen?: Record<string, unknown> })?.seen
  if (!s || typeof s !== 'object') return
  for (const [slug, at] of Object.entries(s)) {
    if (typeof at !== 'string' || !at) continue
    if (!seen[slug] || seen[slug] < at) {
      seen[slug] = at
      try {
        localStorage.setItem(KEY + slug, at)
      } catch {
        /* private mode — nothing to do */
      }
    }
  }
})

/** One-time guest → account adoption of the talk seen markers. Called after
    initReadSync so the `seen` ops queue is live; newest stamp wins, exactly
    like markSeen/merge. */
export function adoptGuestSeen(): void {
  const guestPrefix = scopedKey(BASE, GUEST_SCOPE)
  for (const key of guestSeenKeys()) {
    const prefix = key.startsWith(guestPrefix) ? guestPrefix : LEGACY
    const slug = key.slice(prefix.length)
    const at = localStorage.getItem(key)
    if (!slug || !at) continue
    if (!seen[slug] || seen[slug] < at) {
      seen[slug] = at
      try {
        localStorage.setItem(KEY + slug, at)
      } catch {
        /* private mode — the in-memory marker still works */
      }
      recordOp({ t: 'seen', k: slug, at })
    }
  }
  try {
    for (const key of guestSeenKeys()) localStorage.removeItem(key)
  } catch {
    /* private mode — nothing to clear */
  }
}

export const seenAt = (slug: string) => seen[slug]
