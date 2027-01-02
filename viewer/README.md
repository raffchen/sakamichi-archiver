# viewer — local web viewer for the archive

A small Svelte 5 + Vite app that renders `../media/` like the real
Nogizaka46 / 櫻坂46 Message apps: Talk list → chat thread → photo/video/voice
bubbles, plus the Blog tab (official-site diaries), a media gallery,
cross-member search and an archive info sheet.

Everything is local. No server-side DB, nothing uploaded. The only network
calls are to the viewer's own `/api/*` routes — the message/blog data always
comes off disk.

## Run

```sh
cd viewer
npm install     # once
npm run dev     # → http://localhost:5173  (also on your LAN, e.g. phone)
```

`predev` builds the index first. **The dev server also watches `../media`** —
after `python tools/grab-media.py` lands new files, the index rebuilds
automatically (debounced, skipped when content is unchanged) and open tabs
live-reload. `/api` is proxied to the local docker viewer
(`http://127.0.0.1:8080`), so API-backed views work while iterating; with no
container running the API calls simply fail.

| script | what it does |
|---|---|
| `npm run index` | scan `../media/`, write `public/index.json`, generate video/photo posters + blog card crops into `public/thumbs/` (needs `ffmpeg`), build the SQLite search index |
| `npm run dev` | dev server on :5173, `host: true` so a phone on the same Wi-Fi can open it |
| `npm run build` + `npm run preview` | production build, served on :4173 |
| `npm run check` | `svelte-check` (types + a11y) |
| `npm run test` | `vitest run` (unit tests, happy-dom) |
| `npm run test:a11y` | Playwright + axe browser scans and keyboard/focus tests (fixture-based; no `media/` needed) |
| `npm run build:static` / `npm run serve:static` | bundle-only build + preview on :4187 (what the a11y suite uses) |

Index flags: `npm run index -- --no-thumbs` (skip ffmpeg), `--force-thumbs`
(re-encode every poster), `--quiet`.

## Taskfile

The repository root has a `Taskfile.yml` (requires
[go-task](https://taskfile.dev/)); run `task --list` from the root:

```sh
task check      # svelte-check
task test       # Vitest
task test:a11y  # Playwright axe + keyboard/focus tests
task verify     # all three
task dev        # Vite dev server
task build      # index + production bundle (local media required)
task deploy     # ./deploy.sh
```

`task test:a11y` installs the Playwright Chromium on first use. The suite
serves a fixture archive and mocks `/api/*`, so it does not need `../media/`.
The deliberate brand-chrome contrast exceptions are listed in
`test/a11y/a11y.spec.ts`; keep that list small and limited to the documented
C1 exceptions.

## Why the media is served, not copied

`vite.config.ts` mounts `../media` at `/media/**` with `sirv` (dev **and**
preview). Two things this buys that a naive file server does not:

- **HTTP Range requests** — `<video>`/`<audio>` seeking needs them. ⚠️
  `python -m http.server` does *not* support Range; don't swap it in.
- **Japanese folder names** — the archive paths are percent-encoded on the
  wire and decoded by `sirv`. `.jfif` is forced to `image/jpeg`.

The multi-GB archive is never copied into `public/`.

## Routing

Hash routes, so Back / reload / pasting a link all work. Every route names
its site (`#/talk/<site>/<member>`, `#/blog/<site>/<member-key>`, …) and the
site in the address drives the theme. A member key belongs to exactly one
site: an address naming a member that lives elsewhere is a not-found, not a
redirect — the router lands on that section's index for the site, rewrites
the address in place, and explains the move in a short notice (also announced
to screen readers). Retired shapes (site-less `#/talk/<member>` or
`#/blog/<member-key>`, old blog path segments like `/<sort>/<post-id>`) are
dead addresses too: the router keeps the nearest screen and rewrites the
address in place, so an old link doesn't leave itself in history.

```
#/                                 → rewritten to the current site's Talk directory
#/talk/<site-key>                  Talk list for a site (e.g. #/talk/nogizaka46)
#/talk/<site-key>/<member-slug>    chat thread (opens at the newest message)
#/talk/<site-key>/<member-slug>?msg=<msg-id>
                                   jump to one message (deep link / search hit);
                                   ?msg= is stripped in place after scrolling there
#/media/<site-key>/<member-slug>?msg=<msg-id>
                                   the open lightbox is itself a route — every
                                   photo/video/voice is deep-linkable
#/talk/<site-key>/<member-slug>/gallery
                                   that member's media
#/search/<site-key>                legacy full-screen message search route (old
                                   links still open it; the server filters
                                   /api/search with ?site=)
#/member-search/<site-key>/<member-slug>  legacy member-message search route
#/blog-search/<site-key>           legacy site-blog search route
#/blog-member-search/<site-key>/<member-key>  legacy member-blog search route
#/<any-route>?q=<query>&scope=messages|blogs|member
                                   shareable search-palette URL — the palette
                                   opens over the named screen and scope; a
                                   missing member context falls back to the
                                   screen's default scope
#/blog                             → rewritten to #/blog/<current-site>
#/blog/<site-key>                  Blog directory for a site; ?sort=<id>&p=<n>
                                   for the feed sorts, ?hide=<gens>&hide_m=<keys>
                                   (comma lists) for the filters (shareable). A
                                   URL that names no filters means YOUR saved
                                   defaults for that site, and gets rewritten in
                                   place to spell them out
#/blog/<site-key>/<member-key>     one member's blog post list (?sort=&p=)
#/blog/<site-key>/<member-key>?…&post=<id>
                                   one blog post (deep-linkable) — the URL embeds
                                   the listing it was opened from (sort/page/
                                   filters, plus from=feed / from=blog-search /
                                   from=blog-member-search), so the post footer's
                                   prev/next walk that listing and the in-app
                                   back button returns to it
```

Inside a thread or blog post, tapping any photo/video opens the same shared
lightbox (`←` `→` step, `Esc`/backdrop close, `1 / N` counter, download;
swipe/drag on touch — the track follows the finger and spring-settles,
X-style). The slide commit is driven by the track's own transform
`transitionend` (with a 400ms token-guarded fallback), rapid steps queue and
replay one per settle after a frame, and reduced motion flips synchronously.
On touch the edge arrows stay visible while the chrome is up, a
top-bar zoom toggle switches fit ↔ 2× (capped at natural), a single tap on a
photo or a video's picture surface toggles the chrome (header, caption +
arrows, plus on touch a video's own control bar: play/pause, scrubber, time,
mute, fullscreen), and a downward swipe on a fitted photo follows the finger
with a fading backdrop — past ~100px or a downward flick it closes, otherwise
it snaps back. The caption is a fixed-height one-line strip on every item
(tap or activate it to read the full text in a dialog); the open lightbox is
the `#/media/…` route, so Back closes it.
Timestamps are stored UTC and shown in your browser's timezone.

## Responsive layout & scaling

Physical scale belongs to the browser/OS zoom, not the app: there is no CSS
`zoom` or whole-app `transform: scale()`. The only content multiplier is the
blog reader's **Reading** preference in Display Settings, `--post-scale`
(100/125/150/175/200%), which scales post typography while images keep their
size. Layout uses standard viewport CSS and rem/em tokens so browser zoom, OS
text settings and the post preference compose predictably.

Tokens in `src/app.css`: `--head-h` (56px), `--gutter`,
`--shell-max` (104rem), `--rail-left` (12.5–15.5rem), `--rail-right` (20rem),
`--measure` (45em), and intrinsic grid minimums `--card-min`, `--tile-min`,
`--face-min`, `--chip-min`.

- **Below 45rem (720px)**: the phone stack — full-width single column, bottom
tab bar with the three core destinations (Talk, Blog, Digest) and inline site
pills; both rails and their content are `display:none` so no hidden duplicate
tab stops exist. Every phone header carries one top-right profile avatar
(`MobileMenuButton`, hidden at ≥45rem) that opens the modal `MobileMenuSheet`
bottom sheet: profile summary, **Appearance** (Light / Dark / System),
**Reading** text size (100–200%), current-site News ↗ / Official site ↗ links,
Archive info and signed-in reader account controls in their own Account section
(preferred name + Log out). Headers carry no per-screen theme toggle or post
`Aa` button at any width — the shell owns them. On Blog directory,
Blog feed and BlogMember, the search field, month chip and count/action strip
live in a `.blog-chrome` block inside the scroll plane, so they scroll away
with the list on phones and only the header (plus site pills on the directory)
stays pinned; the mobile count summary is compact and page-aware (`24 posts ·
0 read`, or `1–25 of 105 · 0 read` on a multi-page list) with small action
pills. `--phone-w` is `100%` below 45rem, so narrow desktop windows (480–719px)
use the same edge-to-edge responsive column rather than a centered 430px phone
strip over gray desk gutters, and the phone-frame shadow below the shell
breakpoint is removed.
- **45rem and up**: two panes — a sticky left navigation rail (`NavRail`:
site-logo bubbles, sections, thread conversations, profile) + the scrolling
main column, with the site header gradient band full-bleed across both and
one left-aligned header-title axis (Talk, member blog, and post titles align
with Blogs / Digest / Thread; the mobile centred headers are unchanged). The
bottom tab bar, inline site pills and phone Menu trigger are hidden; their
controls live in the rail (full section list including News / Official / Info,
plus the footer Display Settings popover and profile account controls). The Blog
`.blog-chrome` block is pinned with `position: sticky; top: 0` inside the
scroll plane, so desktop keeps the search field, month chip and full “Showing
1-25 of N blogs” + progress strip in view while the list scrolls. Info,
blog-filter and Digest-filter sheets become 28rem right-side drawers (login
gate and confirm dialog keep their centred sheet treatment; lightbox stays
full-window). All non-login/confirm sheets use the shared `sheetFly()`
geometry-matched transition (4.1): 240ms cubicOut transform flight — `x: 100%`
on right drawers at ≥45rem and `y: 100%` on phone bottom sheets, in and out,
under the existing 120ms scrim fade, with no height/padding reflow and instant
reduced motion. At this breakpoint Digest's feed (including its in-plane
count summary), Search's field + results, and Talk threads all cap at a 48rem
reading measure and centre in the main plane; Thread's cap now starts here
instead of waiting for the right rail.
- **73.75rem (1180px) and up**: a third pane appears when the view has
context — `.has-rail-right` gives the main column a 20rem right rail
(`BlogPostRail` on a blog post, `ThreadRail` on a talk thread, `NotableRail`
on Digest). The main column and right rail live inside one `.app-stage` grid,
so the stage keeps the full width right of the left rail and route transitions
move it as one box instead of squeezing the main column when a rail appears. Member post
lists and the cross-member feed switch to two intrinsic columns
(`minmax(min(100%, 30rem), 1fr)`).
- **Ultra-wide**: the shell caps at `104rem` and centres inside the full-bleed
header/page surface; grids and rows do not stretch prose or bubbles.
- **Intrinsic grids**: directory/blog cards, gallery tiles, member faces and
filter chips use
`repeat(auto-fill, minmax(min(100%, var(--*-min)), 1fr))` rather than monitor
breakpoints. The blog pager's numbered window is sized from the measured
column width, not the viewport.
- **Desktop site-logo bubbles**: the left rail switcher shows each group's
logo in a 52px circular bubble (Talk-home avatar language) with a sr-only
name, corner unread badge, and an active ring that appears on the selected
bubble immediately on a site switch. The marks live in
`src/assets/site-logos/` normalized to a shared 240×300 viewBox (equal
wordmark height, aligned mark bottom-right corner); mobile keeps the inline
text site pills.
- **Context rails by view**: a blog post's right rail holds the member
profile, Blog list / Talk links (Gallery belongs to Talk, not Blog), reading
state and a Recent posts card with a compact calendar month picker. A talk
thread's right rail holds the member profile and Media card; its
**View gallery →** link is the single desktop gallery entry and the header
Media icon is hidden only when the rail is present. Digest's right rail holds two
collapsible cards — kind filters on top (Release / Live / Roster / Solo /
Milestone with counts, pressed checkboxes and Reset) and the Months jump list
below; each card is a native `<details>` disclosure with a summary header, a
rotating chevron and an animated `.disc` body. Below 73.75rem the header funnel opens the same controls
in a bottom sheet on phones or a right-side drawer at 45rem+, with an
active-filter badge on the trigger. Below the two cards the rail shows a muted
**Digest generated** timestamp — the local `fmtFull` time of the current
site's newest month `generated_at` (derived per site, not from another site's
global payload max), in tabular numerals and omitted until a valid timestamp
loads; it sits outside the collapsible cards so collapsing them never hides
provenance. The phone/2-pane filter sheet does not repeat it. Digest's custom
scrollbar hugs the scroll-plane edge (next to the context rail at ≥73.75rem)
rather than the 48rem reading column; the right rail itself uses the same
custom rail when its cards overflow. Blog
directory/member feeds and the gallery use density instead of a right rail
(the gallery keeps its All/Photos/Videos/Voice tabs, month headings and
header item count).

### Display Settings (theme, reading, account)

- **One persistent shell control (3.5).** Theme and reading size live in
  **Display Settings**, not in per-screen headers. At ≥45rem the `NavRail`
  footer row (live summary like `System (Light) · 100%`) opens an upward
  anchored, non-modal `role="group"` popover (`aria-expanded`/`aria-controls`;
  Esc/outside press closes and returns focus to the trigger). Below 45rem the
  same sections live in the modal `MobileMenuSheet`; no per-screen `.head`
  theme toggle or BlogPost `Aa` shortcut remains at any width.
- **Theme:** `light | dark | system` stored under `sakamichi-viewer:theme`.
  `system` (also the no-key default) follows `prefers-color-scheme` live via
  `initSystemTheme` and resolves pre-paint in `index.html`; explicit `light` /
  `dark` stay saved overrides. `setTheme` announces the choice.
- **Reading:** 100/125/150/175/200% (`--post-scale`, pre-painted, post
  typography only). Reading widths stay fixed (48rem Thread/Digest/Search,
  45em blog post). Changing size while a post is open fires
  `POST_SCALE_BEFORE_EVENT`/`POST_SCALE_AFTER_EVENT` so `BlogPost` anchors the
  reader's scroll position across the reflow.
- **Account:** its own `Account` section inside the desktop popover and the
  mobile sheet (only when signed in) with preferred-name save feedback and
  Log out. If account settings grow they can become their own section/surface
  without disturbing Theme + Reading.

### Disclosures & popovers (4.2)

- All accordion panels are native `<details>/<summary>`: MemberDigests Career
  facts / Profile / Monthly digest, blog filter generations, the post-rail
  calendar, Digest rail Kinds / Months and Digest related posts. Bodies animate
  height through the shared `.disc` grid-row wrapper (180ms on `--e-view`),
  chevrons share the curve, closed bodies are `inert` + `visibility: hidden`,
  and `::details-content` is kept rendered (inside `@supports`) so closing
  animates too.
- Every anchored popover/context menu shares `popoverScale()` (110ms scale
  0.96→1 + opacity): blog directory and member sort menus, member month
  picker, message kebab menu, feed/member row right-click menu (origin flips at
  clamped viewport edges), and Display Settings. Reduced motion makes both
  disclosures and popovers instant.

### Loading states & stale-while-revalidate (4.3)

- Cold loads show matched `--surface`/`--line` skeleton cards (106px thumb box),
  a count-strip placeholder and a pager placeholder; no list ever flashes a
  bare `Loading…` note. The `MemberDigests` slot is reserved with a
  matched-height facts/profile/timeline skeleton before rows paint, so the
  rows land at their final y; an empty or failed digest payload collapses the
  slot smoothly over the disclosure timing and removes it.
- Page/filter refreshes use stale-while-revalidate only within the same list
  identity (same member, or same site + feed sort): previous rows, count strip
  and pager stay mounted while rows dim to 55% and a 3px accent bar runs under
  the chrome. Member/site switches fall back to skeletons. The count strip
  keeps the loaded page's range and appends a muted `· Updating…` suffix
  (phone compact summaries temporarily drop the read part to fit 360px); old
  rows stay clickable. A pager-triggered refresh moves focus to the new current
  page marker (`tabindex="-1"`, `preventScroll`); clearing the month chip hands
  focus to `.month-trigger` on desktop or the header calendar button on phone.
- Empty results show the explicit `No posts yet.` / `No posts in YYYY.MM.`
  note with `aria-busy` cleared. Refresh failures keep stale rows under an
  inline `role="alert"` banner with a **Retry** button targeting the failed
  page; cold failures show the alert alone. Each screen's polite status region
  announces loading, refreshing, settled pages (`Page 2 of 5, 25 posts`) and
  empty states; `aria-busy` sits on the rows region / digest slot, not the live
  region. Under `prefers-reduced-motion` the skeleton shimmer and bar sweep
  become static blocks/bar.

### Surfaces, canvas & cards (5.1)

- Tokens: `--canvas` (`#f9f9fb` light / `#121216` dark) is the tinted screen,
  column, chrome, search, rail and count-strip canvas (`--page` remains a legacy
  alias for it); `--surface` (`#ffffff` / `#1c1c22`) is the elevated content-card
  surface with crisp `--line` border (`#e5e7ed` / `#2e2f38`), 12px radius and
  `--surface-shadow`. `--bar` is `#f2f3f7` / `#19191f`; `--pill-bg` is
  `#eef0f4` / `#252630`. (`--card: 0.98` is the existing press-scale token, so
  the surface token is deliberately named `--surface`.)
- Card surfaces: `.blog-post-row`, member digest panels (`.facts-panel`,
  `.card-panel`, `.digest-panel`), Digest `.notable-storyline`, `.rail-card`,
  `.bp-nav-btn`, search triggers and pager circles. `--bubble` stays reserved
  for chat bubbles and subtle pills/chips (month/timeline chips, mark-all,
  compact triggers, menu rows); placeholders use `--ph`. Search hits remain flat
  rows on the canvas, and directory/gallery tiles stay art-first.
- Hover elevation is interactive-only: clickable `.blog-post-row` and
  `.bp-nav-btn` cards get an ink surface wash + accent-mixed border + elevated
  shadow (6% light / 12% dark wash; dark adds an accent rim and deeper shadow),
  no movement. Static cards — member digest panels, Digest storylines, rail
  cards, calendar panels — stay at rest with no card hover, so they do not imply
  clickability; links/buttons inside keep their own feedback. Reduced motion
  collapses the hover transitions to instant.

### Typography, font stack & numerals (5.3)

- **Latin-first font stack.** `body` (and the `<noscript>` fallback) uses
  `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI Variable',
  'Segoe UI', 'Inter', Roboto, 'Helvetica Neue', Arial, 'Hiragino Sans',
  'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Meiryo', 'Noto Sans JP',
  sans-serif`. Latin UI and digits resolve to the OS UI face (SF / Segoe UI
  Variable / Segoe UI / Roboto); kanji fall through to Hiragino Sans / Yu
  Gothic UI / Noto Sans JP only for missing glyphs. No webfont is bundled.
- **11px floor, 12px meta.** Every former sub-11px declaration now sits at
  11px (caps, badges, dates, counts, compact controls, kbd keycaps, chart
  labels) or 12px (rail notes/links, Digest meta/stats, notable angles and
  related toggles, Display Settings hints). Existing 11–11.5px text
  (`.rail-sub`, `.rail-mini-title`, `.digest-month-chip`,
  `.notable-key-post`, `.notable-kind-summary`) stays put. The smallest
  climbers: `.rail-cal-n` 8.5→11px, search `.badge`/`.sim` and Info `.tlabel`
  9→11px, `.head .cal-badge`/`.rail-cal-count`/`.rail-mini-date`/
  `.notable-kind`/`.digest-kind`/`.card-item-seen` 9.5→11px, `.rail-card h3`
  / dropdown/calendar/list caps 10→11px, `.rail-btn`/`.rail-progress-line`
  10.5→11.5px, `.rail-note`/`.rail-link`/`.notable-angle`/
  `.notable-related-toggle`/`.digest-meta`/`.card-stats` 10.5→12px. Search
  hit badges/sim values, `.sp-esc` and footer keycaps share the 11px floor;
  mobile/desktop `kbd` hints are 11px monospace.
- **Tabular numerals.** `font-variant-numeric: tabular-nums` covers unread/
  count/read badges (`.count-badge`, `.site-unread`, `.pill`,
  `.rail-nav-count`, `.rail-conv-count`, `.rail-cal-count`, `.rail-cal-n`,
  `.blog-card .unread-badge`, `.rd-chip`), timestamps/dates (`.bp-date`,
  `.rail-mini-date`, `.blog-card .dt`, `.blog-post-row .dt`, `.msg .when`,
  `.notable-date`, `.notable-post-date`, `.digest-meta`, `.card-stats`,
  `.card-item-seen`, `.digest-cite`), progress/stats/count strips
  (`.rail-progress-line`, `.rail-prefs-txt span`, `.rail-profile-text span`,
  `.blog-count`, `.notable-count`, `.blog-count-strip .rd-progress`,
  `.notable-month-count`, `.notable-kind-summary`), search meta/count
  (`.sp-meta`, `.sp-count`),
  Info chart/table values (`.tlabel`, `.ycount`, `.xlab`, `.sheet td.r`) and
  filter counts (`.notable-month-jump-count`, `.notable-kind-filter-count`,
  `.month-trigger .mt-count`, `.head .cal-badge`). Prose numbers stay
  proportional; pager/notable counts already had it.
- **Geometry kept in step:** `.rail-cal-grid button` grows
  `min-height: 32 → 38px` (gap 2px, padding 4px 2px), `.rail-cal-count`
  18→20px pill, `.head .cal-badge` 16→18px, `.rail-nav-count`/`.rail-conv-count`
  20–21px; InfoSheet chart gutter grows `38 → 48px` (`.chart`/`.tline`/
  `.xlabels` 48px, `.grid` left −48px, `.tlabel` width 44px, `.xlabels`
  height 16px, `.ycount` padding 3×6px); the MemberDigests skeleton's phone
  wrapped-meta spacing tracks the 12px/1.5 meta line so the reserved digest
  slot still settles with no shift.

### Digest typography hierarchy (6.11)

- Digest's month `<h2>` now leads the type scale at **18px / 1.25, 700**
  (accent-ink), followed by storyline `<h3>` at **16px / 1.35** and summaries
  at **13.5px / 1.6**; citation titles stay 13px, and month counts, kind
  badges, significance kickers, date spans, post dates and citation meta sit
  at **12px** (related toggle and Show older months at 12.5px). This fixes the
  inverted 12px month heading / 14px headline hierarchy while keeping 5.3's
  11px floor and tabular numerals intact.
- `.notable-month-head` is sticky (`position: sticky; top: 0; z-index: 1`)
  with `margin: -6px 0; padding: 6px 0` (layout height unchanged), a translucent
  `color-mix(in srgb, var(--canvas) 88%, transparent)` wash and a 10px
  `backdrop-filter` blur. It pins only while its own month is in view and is
  pushed out by the next month heading; the 6.8 arrival focus ring and
  `scroll-margin-top: 12px` landing pad remain.

### Icon set & Font Awesome removal (5.4)

- **One inline SVG icon set.** `lib/icons.ts` is the single source for UI
  icons: 24-viewBox stroke SVGs (`fill="none"`, `stroke="currentColor"`,
  round caps/joins) sized by CSS width/height. The last 11 Font Awesome
  Solid glyphs are gone: 3 reuse existing icons (`fa-chevron-left` → `back`,
  `fa-chevron-right` → `forward`, `fa-xmark` → `xmark`) and 8 are new
  (`angles-left`, `angles-right`, `comment-dots`, `images`, `volume-xmark`,
  `volume-low`, `volume-medium`, `volume-high`). `icon()` injects
  `aria-hidden="true"` on every SVG so icon-only controls keep their
  `aria-label`/`title` as the accessible name.
- **Sizing:** header icons (back/search/thread-search/media/comment-dots)
  are 20px via `.head .ic svg`; BlogPost prev/next chevrons are 14px
  (`.bp-nav-btn svg` with the same hover nudge); pager first/prev/next/last
  are 14px desktop / 12px compact (`.blog-pager .pg-btn svg`); SelectionBar
  cancel ✕ is 16px (`.sel-bar .sel-x svg`); VoiceMsg volume is 14px
  (`.vol-toggle svg`). All hit areas, press scales and focus rings are
  unchanged.
- **Font Awesome removed:** `main.ts` no longer imports the FA CSS,
  `@fortawesome/fontawesome-free` is out of `package.json`/lock, and the
  `.fa-solid` / `.head .ic.back .fa-solid` / `.bp-nav-btn i` /
  `.vol-toggle .fa-solid` overrides are gone. The `dist` build no longer
  ships `fa-solid-900.woff2` (~117KB) or the FA base CSS. No webfont, no
  sprite, no new dependency. The existing filled custom `mute` icon on the
  Gallery silent-video badge is intentionally left alone.
- **Not a replacement library:** the traced official tab icons and site marks
  stay bespoke; no Lucide or other icon package is added. The `<noscript>`
  fallback uses no icons.

### Custom scrollbars everywhere (5.5)

- **One scrollbar at every width and on every vertical scroll surface.**
  `Scrollbar.svelte` stays mounted everywhere (no desktop disable/native
  fallback). The former 32px inboard `.sb-hit` grab band is removed everywhere
  — DOM and CSS — so the 14px `.sb-rail` remains the hover/track click-jump
  target on screen rails and the 5px thumb (7px on hover/drag) is the sole
  drag target on both screen and nested rails. Fade timing stays 1.1s desktop /
  3.2s touch; native vertical scrollbars stay hidden on every custom scroller.
- **Converted surfaces:** desktop right rails (`App.svelte` wraps each
  BlogPost / Thread / Digest rail in `.rail-right-scroll` + `<Scrollbar nested
  scroller={…} flashOnMount />`), left-rail conversation list
  (`.rail-conv-wrap`); SearchPalette results (`.sp-results-wrap`); Notable
  filter sheet `.dfs-body` (`.dfs-scrollwrap`); Blog filter sheet already
  custom; all dialog sheet bodies via `.card.sheet-scrollcard` >
  `.sheet-scrollwrap` > `.sheet-scroll` (InfoSheet, MobileMenuSheet, Login,
  ConfirmSheet, BlogMonthSheet) with the original sheet padding moved onto the
  inner scroller; Lightbox full-caption dialog (`.lb-cap-full-wrap` with light
  `--sb-thumb` override for the dark scrim). Horizontal chip strips (`sp-scopes`,
  `digest-timeline-chips`) hide their native scrollbars; native thin
  declarations were removed from `.rail-left` / `.rail-conv-list` /
  `.rail-right`.
- **Layout & wrappers:** `.rail-right` is a non-scrolling flex column with an
  inner `.rail-right-scroll` (padding `18px 16px 28px`); `.rail-conv-list`
  gains `padding-right: 8px` for the overlay rail; `.sheet .card.sheet-
  scrollcard` zeroes the card padding and clips it for the inner scroller;
  MobileMenu close button gains `z-index: 3` to stay above the wrapped
  content; InfoSheet close stays pinned in the wrapper. `.msg .menu-anchor` /
  `.msg .translate` z-index 30 and `.jump-bottom` 31 are retained for now
  (originally for the removed hit band). Digest main-plane `screenEdge` stays
  unchanged.

### Thread message grouping (5.6)

- **Same-minute groups only.** `Thread.svelte` marks each visible message block
  with `groupStart` / `groupEnd` using `isSameMinute()` from
  `lib/format.ts` — a local clock-minute bucket (`YYYY-MM-DD HH:MM` in
  `minuteKey`, so messages at `02:57:00` and `02:57:59` group, `02:58:00` starts
  a new group). Day separators, the `New` divider and the first visible row
  break runs; the day/New interleaving is untouched. Only the group start
  renders the 52px avatar and `.who-row` (`Name  timestamp  ★?  ···`).
- **Follow-up geometry.** Follow-ups (`.msg.grouped`) omit the avatar and
  header, align to the group-start bubble column with `padding-left: 74px`
  (12px row padding + 52px avatar + 10px gap), and use `.msg.group-tight`
  (`margin-bottom: 6px`) until `groupEnd`, which keeps the normal 20px rhythm.
  A deep-linked grouped follow-up (`.msg.grouped.linked`) keeps `padding-left:
  74px` inside the tinted `.linked` band.
- **The existing kebab menu stays on every message — hidden by default.**
  The 5.6 proposal's direct copy icon was declined; `Message.svelte` shares
  one `messageMenu` snippet. Group starts render it in `.who-row`; grouped
  follow-ups put the same `.menu-anchor` + `.kebab` + `.menu` in
  `.msg-overlay-menu`, absolutely positioned at the bubble's top-right. Every
  message kebab trigger shares one 30px circular surface-chip look (border +
  soft shadow, 44×44 hit area via `::after`), whether in a group-start header
  or a follow-up overlay. Every message's
  `.msg .menu-anchor` starts hidden (`opacity: 0; pointer-events: none`, no
  layout shift). On hover-capable pointers (`@media (hover: hover)`) row hover
  reveals the trigger; keyboard `:focus-visible` reveals it via
  `:has(.kebab:focus-visible)`; touch opens the same one-item `copy link`
  menu on a 500ms long-press (cancelled by >10px movement/scroll) and
  suppresses the release click so long-pressing a photo/video doesn't also
  open the lightbox; `.menu-open` keeps the trigger + menu visible while open.
  Menu behaviour (`copyLink()`, 900ms `copied!`/check state, Esc focus return)
  is unchanged.
- **Bubbles keep the group-start width.** Follow-up favourites sit in the
  empty avatar gutter (`.msg-followup-fav`, `left: 48px; top: 8px`), and the
  menu trigger is an overlay, so nothing occupies layout next to the bubble.
  Full-width follow-ups stay 300px on 390px phones, equal to the group-start
  and caption picture bubbles, with no wrapped action row and no width hack on
  `.bubble-content`/media wrappers. Translations stay anchored at the bubble's
  corner and visually attached to their own message: `.bubble-stack` wraps the
  bubble row + translation, and `.bubble-en` sits inset 14px under the bubble
  with a 3px gap, a 4px/14px top-left corner, a subtle `--line` outline and an
  accent elbow (`::before`) from the original bubble's bottom-left. Since the
  gap to the next grouped message is still 6px, a translation can no longer
  read as the follow-up's bubble. Captioned pictures keep their captions
  inside the bubble.
- **Coverage:** `viewer/test/a11y/thread-grouping.spec.ts` covers five same-day
  messages spanning two clock minutes (text follow-up with fav, captioned
  picture follow-up, next-minute group + follow-up) at 390px: class flags,
  2 avatars / 2 headers / 5 kebabs, 6px vs 20px margins, shared bubble-column
  x-axis, equal 300px bubble widths across group-start / follow-up / picture,
  hidden-at-rest/focus-hover-revealed overlay kebab opening the same one-item
  menu + Esc focus, touch long-press (scroll cancellation, release-click
  suppression on a photo, overlay visible), and deep-link highlight alignment.
  `translate.spec.ts` covers the attached translation geometry (3px gap vs 6px
  to the next grouped bubble, 14px inset, elbow connector present, chip stays
  fixed) for same-minute grouped messages. `format.test.ts` covers `minuteKey`
  / `isSameMinute` including seconds inside the same minute.

## Configuration — `archive.config.json`

The archive folders are named `山川_宇衣` and carry no site attribution, so the
viewer keeps that in one place: which site a member belongs to, the romanized
name used in the UI, and the default `display_name`. The app's `%%%` /
`％％％` placeholder is preserved in `index.json` and expanded at render time
with the signed-in reader's preferred name; `display_name` is the fallback for
signed-out/guest browsing and the legacy single-password mode. Sites also
carry their `official`/`news` URLs — the News tab's `{dy}` template is filled
with the current JST month at click time.

```json
{
  "display_name": "raff",
  "sites": { "nogizaka46": { "name": "乃木坂46", "roman": "Nogizaka46" } },
  "members": { "山川_宇衣": { "site": "sakurazaka46", "roman": "Ui Yamakawa" } }
}
```

Add a new member folder → add one line here → `npm run index`. (A folder that
isn't listed is still indexed under the first site, with a warning.)

A per-folder `media/<slug>/_member.json` (`{site, name, group_id, member_id}`)
overrides this file if present.

## Layout

```
src/App.svelte              hash router + which screen is mounted
src/assets/site-logos/      normalized 240×300 group marks for the desktop rail bubbles
src/lib/store.svelte.ts     shared $state: view/slug/site, lightbox, "seen" markers,
                            on-demand full-text member cache
src/lib/notableView.svelte.ts  shared Digest feed/filter state: active-site
                            payload + per-site feed cache (site + generated
                            stamp), per-site UI snapshots (visible kinds, active
                            month, month limit, expanded related lists, scroll
                            offset), URL-ready state, month jump, sheet open
src/lib/notable-params.ts    Digest query grammar: canonical kind order,
                            ?kind= visible-subset parser/serializer + month keys
src/lib/auth.svelte.ts      login-gate state (user/name) — asks /api/auth once
src/lib/readerScope.ts      per-reader localStorage namespace + guest adoption
src/lib/readerName.ts       runtime %%% expansion with the preferred name
scripts/auth.mjs            credential-file loading, argon2id/scrypt hashes, signed sessions
scripts/profiles.mjs        preferred-name sidecar (reader-profiles.json)
scripts/hash-password.mjs   CLI: password on stdin → one VIEWER_USERS_FILE entry
src/lib/mediaPersist.ts     playback volume → localStorage (persists), per-clip
                            position → in-memory Map (session-scoped)
src/lib/blogFiltersPersist.ts  the blog filters' saved per-site DEFAULTS →
                            localStorage (what a bare #/blog/<site> means); a URL
                            naming its filters wins and never rewrites them
src/lib/blogRead.svelte.ts  blog read/unread state → localStorage (per-member
                            read sets, range-compressed; mark-all wildcard;
                            scroll-depth progress) — see Screens › Blog
src/lib/readSync.svelte.ts  op-based reader-state sync for authed sessions
                            (blog marks + talk seen markers → /api/blog-read;
                            server folds ops, devices merge, never clobber;
                            a 30 s revision-checked poll pulls the other
                            device's progress in without a reload)
src/lib/blog-html.ts        post HTML sanitizer (light/dark-safe images, dead
                            images, inline margins)
src/lib/format.ts           UTC archive stamps → local display
src/components/Login.svelte the login screen (only when the gate is on)
scripts/build-index.mjs     media/ → public/index.json + public/thumbs/ + the
                            SQLite search index (FTS5 + readings + embeddings)
scripts/db.mjs              schema + incremental sync for the search index
scripts/tokenize.mjs        kuromoji readings (hiragana) for kana↔kanji search
scripts/embed.mjs           local ONNX embedder (semantic related section)
scripts/slim-index.mjs      the slimmed /api/index payload (texts kept only for
                            the 5 newest messages per member)
scripts/rerank.mjs          cross-encoder reranker for EN-routed related hits
scripts/shot.mjs            optional: screenshot every screen in headless Chrome
scripts/media-bus.mjs       dev-only: verify only-one-media-playing in headless Chrome
scripts/wide-lb.mjs         dev-only: verify lightbox nav/backdrop at desktop size

src/lib/*.test.ts           vitest unit tests (happy-dom); `npm run test`
```

`public/index.json`, `public/thumbs/` and `public/index.sqlite` are generated
and gitignored. Search-related env vars (container): `DB_PATH` (index
location), `MODEL_DIR` (embedding-model cache volume), `EMBED_MODEL`
(override the model), `SEMANTIC_MIN_COS`/`SEMANTIC_GAP` and
`EN_MIN_COS`/`EN_GAP` (related-section cutoffs, JA vs EN index), `EN_RERANK=0`
(disable the EN reranker), `SEMANTIC_LOG=1` (log per-query score
distributions).

## Screens

Styled after the official Message apps (bottom nav icons traced from the real
thing). Below the desktop shell breakpoint the phone layout keeps the bottom
tab bar; wide screens replace it with the navigation and context rails
described above.

- **Talk list** — per-site tabs, unread pills, Online/Offline grouping
  relative to the newest archived message, member artwork from `single/`;
  the footer shows when the syncer last checked the Message API (live from
  `/api/sync/status`, refreshed every minute — falls back to the index
  timestamp when no container answers). Unread pills follow the account's
  seen markers, which sync across logged-in devices and pick up the other
  device's reading without a reload (the same 30 s poll as the blog side).
  Inactive site-pill/bubble controls carry their own site's unread count (capped at 99+);
  on phone views without site pills the bottom Talk tab shows a small
  site-colour dot per other site with unread messages, with the exact counts
  in its accessible label
- **Thread** — day separators, `New` divider, same-minute message grouping
  (follow-ups omit the repeated avatar/name header but keep their own kebab
  menu; see 5.6 below), inline video with poster and
  play overlay, "no audio" badge for `is_silent`, voice bubbles with a scrub
  bar. Every message with a stored English translation gets the chat-app
  **文A toggle** anchored to the original bubble's bottom-right corner — one
  tap appends the machine translation as its own block beneath (so the chip
  never moves), inset from the bubble edge and joined to it by an accent
  elbow with a 3px gap (tighter than the 6px same-minute group spacing) so
  the annotation stays attached to its original bubble; the label names the
  model that produced it (Gemma 4 backfill vs FuguMT filler); with the
  original still visible and `%%%` expanded to the reader's name. Playback
  **volume persists across reloads** (localStorage, a device preference)
  while the **per-clip position is session-scoped** (in-memory — closing the
  clip or reloading starts it fresh, and per-message memory keeps `seen`
  marking honest). On desktop the left rail lists conversations and a right
  rail holds the member profile and Media card; the header Media icon is
  hidden only when that rail is present
- **Gallery** — All / Photos / Videos / Voice tabs. Photos & videos use an
  intrinsic auto-fill square grid grouped in ascending month sections, with
  duration badges on videos and an item count in the desktop header; the
  Voice tab is a flat list with unread dots and a bottom player bar (leaving
  the tab stops playback). No right rail: the tabs and month headings are the
  navigation
- **Search palette** — the Talk page bar, Blog directory bar, BlogMember bar
  and Thread header magnifier are click-to-open triggers (desktop also has
  `⌘K` / `Ctrl+K` and `/` outside editable fields) for an overlay on the
  current screen: a centred modal above `45rem`, a full-width top sheet with
  Cancel below it. The route stays mounted; the palette owns one persistent
  input so IME composition is never interrupted, and it puts scope pills
  inside the overlay: **Messages**, **Blogs**, and **Current Member · Posts**
  (on a blog member/post screen) or **Current Member · Messages** (on a
  thread/gallery) — the member pill is disabled with the screen-appropriate
  suffix where no member is in context. Switching scopes re-queries in place;
  arrow keys move the active result and Enter opens it; Esc, the scrim,
  Cancel or a hit navigation closes it (focus returns to the trigger where it
  still exists). The palette's `q` and `scope` ride the current hash as
  `?q=<query>&scope=messages|blogs|member` (updated in place, stripped on
  close), so copying the address bar or reloading reopens the same search over
  the same screen; old `#/search/…` routes remain for existing links and the
  full-screen `SearchScreen` fallback. Every scope hits the same server search
  (`/api/search?type=message|blog&site=…`, plus `&member=<key>` for a member
  scope) and gets two sections: **完全一致 / exact** via FTS5 (trigram
  tokenizer — real substring matching for Japanese; reading-aware, so ひかり
  finds 光 and さくら finds 桜) with `<mark>`-highlighted snippets and
  bm25 ranking. A signed-in reader's preferred name is rewritten to the app's
  `%%%` placeholder wherever it occurs in a message query, so `raffおつかれさま`
  finds `%%%おつかれさま` (no reindex; whitespace stays literal, so
  `raff おつかれさま` still does not; the related section is skipped for that
  placeholder query), and
  **おすすめ / related** by embedding similarity (local
  ONNX granite-embedding-278m via sqlite-vec, whole corpus — English queries
  surface Japanese content; each blog post also gets a standalone
  cleaned-title vector, so title-like queries land; hits carry a %
  similarity chip, exact hits are never duplicated, the section hides when
  empty). Latin-script blog queries route to a separate **EN index**
  (bge-small-en, fed by `translations/en.jsonl` + in-build FuguMT filler)
  with a cross-encoder rerank on the related section — see
  `docs/search-db.md`. The unscoped API search shows both corpora as two
  labelled subgroups (ブログ / メッセージ) since their scores don't share a
  scale. Opening the palette starts fresh; a shared `?q=` URL restores the
  query, and browser Back from an opened hit returns to the previous history
  entry (which keeps the palette query in its URL). The legacy full-screen
  search clears its shared query when the search surface changes; opening a
  result and returning keeps it. The Talk-side search falls back to an
  instant client-side scan (messages only) only when the served index still
  carries full texts — i.e. no local container is answering
- **Digest** — site-scoped month-grouped happenings (`#/digest/<site>`) whose
  feed + count strip cap at 48rem, with the custom scrollbar pinned to the
  scroll-plane edge; the right filter rail uses the same custom rail when it
  overflows. Month headers group storylines with domain
  kind badges (Release / Live / Roster / Solo / Milestone), significance tags,
  key perspectives and collapsed related posts (every related row carries its
  Editor Pass angle; older rows without one stay readable). Every citation is one
  full-row `.notable-cite` link — 28px circular avatar from
  `archive.blogs.members` (`home` single artwork → latest post `thumb` →
  initial fallback, decorative `alt=""`), two-line body (member · truncating
  muted angle · right-aligned
  tabular date, then a 13px `lang="ja"` title) and a trailing right chevron;
  rows keep a 48px minimum target, use the row hover/press wash instead of a
  title underline, and return to Digest (`from=notable`). The
  `N happenings · M months` summary (`.notable-count`) sits at the top of the
  scrolling `.notable-col`, scrolls away with the feed on every width instead
  of occupying a pinned strip, and updates with kind filters. At ≥73.75rem a
  sticky right rail has two collapsible cards: Kinds on
  top (pressed checkboxes with counts, live summary and Reset) and Months below
  (jumps reveal older months past the 4-month page and scroll the feed while
  tracking the active month). `Show older months` appends the next 4-month
  slice with a one-shot arrival motion (opacity + 6px rise, 220ms `--e-view`,
  28ms stagger), anchors the first new month 12px below the top of the scroll
  plane, moves programmatic focus to its `tabindex="-1"` `h2` heading, and
  announces the added months through a polite status. Reduced motion skips the
  animation and scrolls instantly; initial load, month jumps, filter changes
  and Back restoration never animate. Below that breakpoint the header funnel (with
  active-filter count badge) opens the same controls in a phone bottom sheet or
  a 45rem+ right-side drawer; choosing a month closes the sheet and jumps the
  feed. The fetched payload and per-site UI state (kind filters, `monthLimit`,
  expanded related disclosures, scroll offset) stay cached in `notableView`:
  opening a cited post and pressing Back restores the exact Digest position
  instantaneously without refetching, and switching sites keeps independent
  per-site snapshots. The view state is also in the address (6.5):
  `#/digest/<site>` carries `?kind=` (the visible kinds in fixed order, omitted
  when all are visible; `kind=none` when none) and `?month=YYYY-MM` (the active
  month, synced with the scroll spy and omitted for the newest visible month).
  Deep links apply the filter, reveal a month past the 4-month page and scroll
  to it; control changes replace the current history entry; citation links
  carry the query through `from=notable` so the post back chevron returns to the
  same filtered Digest address, while the Digest tab and site links stay bare
  (default all-kinds/newest). The feed itself is fetched per group
  (`GET /api/digests/notable?site=<site>`) and cached per site with its
  `generated.latest_at` stamp: switching sites downloads only that group,
  revisiting a visited group activates its cached payload without refetching,
  in-flight requests are deduped per site, and the active payload/loading/error
  mirror `ui.site`.
- **Info sheet** — per-member counts and date ranges; opened from the desktop
  rail's Info entry or the phone Menu sheet's Archive info row (the sheet
  mirrors the side it was opened from: message stats on Talk views, blog stats
  on Blog / Digest views)
- **Blog** — mirrors the official-site diaries (`tools/grab-blog.py`, see
  the root README). Directory groups every known member by 期生 (members
  whose backfill hasn't landed yet are greyed out); site switcher pills; the
  ⇅ menu switches the directory sort (asc/desc) or the cross-member posts
  feed. The URL carries the site and its view state — sort, feed page, and
  the filters (`hide=<gens>` + `hide_m=<keys>`) — so a filtered feed is a
  shareable URL, and the filter menu *also* saves those choices per site in
  localStorage as the defaults a bare `#/blog/<site>` starts from (a URL
  that spells its filters out wins and leaves the saved defaults alone; the
  filter button badges the count, its Reset row clears that site's filters
  *and* saved defaults). **Read/unread tracking** (`src/lib/blogRead.svelte.ts`,
  browser-local in a per-reader localStorage namespace
  (`sakamichi-viewer:<user>:blog-read`; anonymous visitors use a `guest`
  namespace and never sync): a post
  AUTO-READS at 95% scroll depth (thin progress bar under the header; short
  posts read on open; shallower depth resumes on reopen), the header ✓
  toggles manually, unread posts carry dots/% chips everywhere and directory
  cards badge their unread count, the member strip shows
  `N unread · read/total` with a mark-all-read button (a wildcard — a later
  manual unread becomes an exact exception, which syncs as a tombstone so
  other devices subtract it). Logged-in devices sync all of this (plus the
  talk side's seen markers under `sakamichi-viewer:<user>:seen:*`) through
  `GET/POST /api/blog-read` (`src/lib/readSync.svelte.ts`, ops folded
  newest-wins — see server.mjs). On the first login, the browser's guest
  progress is adopted into the account once (including unread tombstones and
  progress) and queued as normal sync ops. Message text keeps the `%%%` /
  `％％％` placeholder in the index and search DB; the display layer expands it
  with the current preferred name, so a rename never needs a rebuild and
  preferred names stay out of the indexed corpus. Occurrences of the signed-in
  reader's name in a message query are rewritten to the `%%%` placeholder at
  query time, so they find those messages without a per-user index; surrounding
  text and whitespace stay literal.
  Both directions run on their own: a mark POSTs within a second, and a
  30 s poll (visible tabs only; immediately on becoming visible) pulls the
  other device's progress in without a reload — the revision check makes
  an idle tick a ~24-byte answer, and queued ops flush before each pull so
  a merge can't flicker over work that hasn't landed yet.
  Member view is a thumbnail post list with a member-scoped search bar; on
  phones that search bar, the optional month chip and the compact page-aware
  count/read strip scroll with the list inside `.blog-chrome` (desktop pins the
  same block sticky at the top of the plane). The member list also carries the
  month/year archive picker at every width (3.3): below 45rem a pinned header
  calendar icon (44px hit area, active count badge) opens a bottom sheet with
  44px year controls, a 3-column month grid and an All months row; at 45rem+
  a labelled toolbar pill beside the search field (`All months` / `Nov 2025`
  + count) opens an anchored popover reusing the post rail's compact calendar
  (4-column grid, year arrows/select, active month ring). Picking a month
  drives the same `?month=YYYY-MM` filter/chip as the rail and digest links;
  the post rail keeps its own preview calendar at 73.75rem+. Both surfaces
  share `MonthCalendar.svelte` (`rail-cal-*` CSS); the phone sheet is mounted
  outside `.phone` (`BlogMonthSheet.svelte`) for the modal/inert contract. Post
  view renders the archived HTML (sanitized); post URLs embed the listing
  they were opened from, so prev/next walk that feed **across members** in
  reading order and back returns to the exact feed page even after a hard
  refresh (browser Back skips sort/filter flips — they replace the history
  entry; pages and posts push; clearing a member-list month filter pushes so
  Back restores the filtered month list). On desktop a `BlogPostRail` context
  rail shows the member profile, Blog list / Talk links, reading state and a
  Recent posts card whose compact calendar month picker (older/newer year
  buttons + year select + 12-month grid) previews a month in the rail and
  links to the member's filtered post list (`?month=YYYY-MM`); empty months
  stay in the grid disabled and selecting Latest clears the scope. The same
  calendar grid component now also powers the all-width BlogMember picker
  described above; the rail keeps its preview role. The
  filtered member list shows a removable `Month: YYYY.MM` chip and scopes the
  count/empty state/pagination to that month; this month filter applies only
  to the member's post list, never the directory or cross-member feed, and
  there is no helper hint text under the picker. **Text size**: the shell's Display Settings / phone Menu
  Reading control sets 100/125/150/175/200% — a device reading preference
  (localStorage, like the theme; `index.html` applies it pre-paint) that
  multiplies the post's text only, images keep their size. The post header no
  longer carries an `Aa` shortcut; changing size while a post is open anchors
  the article's scroll position across the reflow. `--post-scale` on `:root`
  carries it:
  the body's base font size reads it, and `cleanStyle()` (`src/lib/blog-html.ts`)
  wraps the archived posts' own absolute inline sizes (`font-size: 20px`,
  `font: 700 18px/1.5 …`, fixed `line-height`) in the same `calc()`, so a
  post keeps its typographic ratios while everything scales. Relative
  sizes (`em`, `%`, the size keywords) are left alone — they inherit the
  scaled base, and headings scale through the UA's `em` sizes.
- **News / Official** — external links to the group's own pages
  (`archive.config.json`); the news list is month-scoped, JST. On desktop
  they sit in the left rail; on phones they live in the Menu sheet as real
  new-tab links with a visible ↗ cue and "opens in a new tab" announcement. A
  site configured with neither simply omits those rows/entries

## Blog data

`blogs/` lives inside each site's tree (`media/<site>/blogs/<member>/blog/`),
indexed into `index.json` as `blogs.members[]`:

```json
{ "key": "川﨑_桜", "site": "nogizaka46", "uuid": "55400",
  "name": "川﨑 桜", "gen": "5期生", "gen_num": 5, "graduated": false,
  "count": 95, "first": "...", "last": "...",
  "thumb": "/media/nogizaka46/blogs/..." }
```

- the **full roster** comes from `logs/blog-members-<site>.json` (grabbed once
  from `GET /v2/blog-members`), joined with the static generation map in
  `public/blog-generations.json` — so not-yet-archived members still show up
  (greyed)
- post **bodies stay lazy**: the index carries directory metadata only; the
  list endpoint strips HTML to a 140-char lead and the detail endpoint returns
  the full post

## Semantic model evaluation

The `related` section is only as good as its embedding model.
`scripts/eval-semantic.mjs` is a dev-only harness that scores a model +
chunking configuration against automatic title/excerpt retrieval checks and
hand-written paraphrase queries (`scripts/eval-queries.json`); vectors are
built in memory with the real q8 ONNX models, nothing touches the search DB:

```sh
node --no-warnings scripts/eval-semantic.mjs --model=e5       # multilingual-e5-small (384d)
node --no-warnings scripts/eval-semantic.mjs --model=granite  # granite-embedding-278m-multilingual (768d)
node --no-warnings scripts/eval-semantic.mjs --model=bge      # bge-m3 (1024d)
```

Findings (the archive ships **granite-embedding-278m**, switched from e5-small
on this evidence; numbers for the current archive live in the harness output,
not here):

- e5-small was clearly the weakest on cross-lingual paraphrase queries.
- bge-m3 is the strongest cross-lingual retriever but ~2× granite's size and
  3–4× slower on CPU — not worth it for a personal archive. granite gives
  near-bge quality at a fraction of the cost, and the best body localization.
- Model conventions differ and are wired per model: e5 uses mean pooling with
  `query:`/`passage:` prefixes; bge-m3 and granite use CLS pooling + L2 norm
  and no prefixes. Cosine scales differ sharply, so `SEMANTIC_MIN_COS` is
  model-specific (default `0.45` for granite; e5 used `0.65`).
- The harness settled the chunking design now in production: ~280-char body
  chunks, a separate cleaned-title vector per post, no ASCII-space joins.
  Switching model or chunking is a `SCHEMA_VERSION` bump + full re-embed.

## Login gate and reader accounts

The **Talk/message side requires a login while the Blog tab stays publicly
browsable** — no basic-auth popup, the SPA renders its own login screen
(`src/components/Login.svelte`, state in `src/lib/auth.svelte.ts`).

On phones the signed-in account controls (preferred name + Log out) live in
the top-right Menu sheet; on desktop they live in the rail profile menu.
Preferred setup: `VIEWER_USERS_FILE` points at a mounted JSON file of reader
accounts with **argon2id password hashes** (never plaintext):

```json
{ "v": 1, "users": {
  "raff":   { "password_hash": "argon2id$m=19456,t=2,p=1$…$…", "display_name": "raff" },
  "friend": { "password_hash": "argon2id$m=19456,t=2,p=1$…$…", "display_name": "Mio" }
} }
```

Generate an entry with the password on stdin, not in argv/history:

```sh
read -rsp 'Password: ' PW; echo
printf '%s' "$PW" | node scripts/hash-password.mjs friend "Mio"
unset PW
```

`hash-password.mjs` writes **argon2id** (`crypto.argon2`, Node 24.8+; OWASP
baseline m=19456 KiB, t=2, p=1) and falls back to scrypt with a note on older
runtimes (`--scrypt` forces it). Legacy `scrypt$ln=…` entries in an existing
file keep verifying, so no rotation is needed — a runtime too old for argon2
refuses to boot on an argon2id file instead of silently rejecting logins.

The file lives outside git, mode `0600`, mounted read-only at the path named by
`VIEWER_USERS_FILE`. `docs/runbook.md` has the server-side mount/deploy steps.

- `GET /api/auth` returns `{required, authed, user, display_name,
  username_required}`. `display_name` is the resolved **preferred name**
  (profile → credentials `display_name` → username; legacy mode falls back to
  `archive.config.json`). In dev that call is proxied to the local docker
  viewer; with no container running it fails silently and the gate stays off.
- `POST /api/login` accepts `{username, password}`, verifies the hash, and
  sets a **30-day signed session cookie** (`sakamichi_auth`, HttpOnly) plus a
  non-secret `sakamichi_reader` cookie carrying the username for client-side
  storage scoping. The signing key comes from `VIEWER_AUTH_SECRET`; changing
  that logs everyone out, while changing one account's password does not.
  Sessions survive container restarts (nothing is stored server-side).
- `POST /api/profile` (`{display_name}`) lets the signed-in reader change
  their preferred name at any time. Names are 1–40 characters, trimmed, and
  stored per username in `reader-profiles.json` next to the DB; the username
  itself never changes. Other devices pick the new name up on their next load.
- The legacy `VIEWER_PASSWORD` path is still supported as a single owner
  account (`VIEWER_OWNER`, default `owner`). It is ignored when
  `VIEWER_USERS_FILE` is set. It remains plaintext in the environment and is
  documented as legacy.
- Failed logins get a naive **per-IP escalating lockout** (in-memory, resets
  on restart); errors are generic so usernames can't be enumerated.
  `POST /api/logout` clears both cookies.
- The boundary is path-based (`needsAuth` in `server.mjs`): member/thread API
  routes and `media/<site>/messages/**` URLs are gated; blog routes, blog
  media and the health/version endpoints stay public.

Unset (the default) everything is public — right for a purely local archive.

## HTTP API

The docker viewer serves a few JSON routes alongside the static bundle
(`viewer/server.mjs`). The dev server doesn't implement them — it proxies
`/api` to the local docker viewer.

| Route | Purpose |
|---|---|
| `GET /api/health` | liveness (used by docker healthcheck + uptime monitor) |
| `GET /api/auth` | login-gate check: `{required, authed, user, display_name, username_required}` |
| `POST /api/login` | `{username, password}` → 30-day signed session cookie + reader-scope cookie (per-IP throttle on failures) |
| `POST /api/profile` | change the signed-in reader's preferred name (`{display_name}`) |
| `POST /api/logout` | clear the session + reader-scope cookies |
| `GET /api/sync/status` | public — when the syncer last talked to the Message API per site (Talk footer) |
| `GET /api/version` | index build stamp — clients poll it and reload when the index changes |
| `GET /api/index` | the built `index.json`, **slimmed**: message texts for all but the 5 most recent messages per member are dropped (`textsTruncated` flags mark it) |
| `GET /api/member/<slug>` | one member, full texts — thread/gallery fetch this when the slim index says `textsTruncated` |
| `GET /api/translations/<slug>` | one member's message translations (`{translations: {"<msg id>": {en, src}}}`) — the thread's per-bubble 文A toggle; `src` names the model (`gemma4` / `fugumt`), stale rows (Japanese edited after translating) are withheld |
| `GET /api/search` | two-section search (`?q=&limit=&type=message\|blog&site=…`, optional `&member=<key>`) — FTS5 exact + semantic related; `SEMANTIC_LOG=1` logs score distributions |
| `GET /api/blog` | newest-posts feed — served from the search DB when present (O(1)), file-scan fallback otherwise. Entries carry `thumbnail` (the archived original) plus `thumb` (the square `/thumbs/blog/...` crop list views should fetch) |
| `GET /api/blog/<key>` | one member's posts, newest first, `content` stripped to a `lead`; paginated — `?limit=` (default 25, max 200) + `?offset=`, response includes `total`; entries carry `thumbnail` + `thumb` as above |
| `GET /api/blog/<key>/<id>` | one full post (HTML content, images prefixed with `/media/<site>/blogs/...`) + `prev`/`next` neighbor stubs (chronological; `?scope=site` computes neighbors across the whole site's feed for posts opened from the cross-member feed) |
| `GET/POST /api/blog-read` | **per-account** reader-state sync for logged-in devices (blog marks + talk seen markers, ops folded server-side into `reader-state/<user>.json`); `GET ?rev=N` answers `{rev, unchanged:true}` when that user's state hasn't moved, so the clients' 30 s poll is nearly free |
| `GET /api/translation-status` | `/status` data: per-site Talk/Blog last-sync + next-sync timings plus EN-index coverage (per-source counts of translated posts/messages) |
| `POST /api/secrets/session` | syncer uploads rotated session cookies here (guarded by `UPLOAD_TOKEN`) |
| `GET /api/secrets/status` | token/cookie freshness for monitoring |

The same data is rendered for humans at `/status`, alongside the syncer's
schedule (`sync-state.json`, written after every round) and the per-site
`<site>-session-status.json` / `<site>-blog-status.json` records.

A `/thumbs/blog/<key>/<name>.jpg` URL whose crop hasn't been generated yet
(`--no-thumbs` build, no ffmpeg, brand-new post before a re-index)
302-redirects to the archived original, so cards keep rendering either way.

Member keys are matched leniently: 川﨑 (U+FA11) and 崎 (U+5D0E) are treated as
the same character, so keyboards that normalize the name still resolve.
