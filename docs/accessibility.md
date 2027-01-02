# Accessibility

The Sakamichi viewer brings the group's talk messages and blog posts to a
phone-first web app. We want everyone who follows these groups to be able to
use it, including people who:

- Use a screen reader or braille display
- Navigate by keyboard only, or can't perform touch gestures
- Need high contrast or are sensitive to motion
- Rely on browser zoom, OS media controls, or IME input

This document describes what the viewer already does for accessibility, the
known barriers that remain, how to report one, and how we work on
accessibility. It is **not a WCAG conformance claim** — it's an honest account
of where the app stands. The detailed audit that produced this state was a
static review plus targeted headless-browser checks, baselined before the
first fix landed (`c07f873`); the item IDs below (`H1`, `C1`, `M13`, `L9`, …)
refer to that audit's tracker, preserved in this file's git history, and are
the same IDs commit messages have always used.

## What the viewer does for accessibility

### Keyboard

- The first tab stop is a bilingual skip link that jumps straight to the
  active screen, so arrow/Page keys scroll immediately (H1, M3).
- Every screen is a labelled `role="main"` scroll plane; after in-app
  navigation focus lands on it instead of falling back to `<body>`. On Blog
  directory / feed / member-list phones, the search field, month chip and
  count/action strip are inside that scroll plane (`.blog-chrome`) so they stay
  in normal reading order and scroll away with the list rather than eating
  pinned vertical space; at 45rem+ the same block is sticky. The compact phone
  count keeps the page range for multi-page lists (`1–25 of 105 · 0 read`) and
  the First unread / Mark all read actions remain reachable buttons.
- The responsive shell keeps one navigation path at each width: below 45rem
  the bottom tab bar (three core destinations: Talk, Blog, Digest), inline
  site pills and one top-right Menu button (profile avatar) opening the modal
  Menu / Profile sheet for News ↗ / Official site ↗, Archive info, Appearance
  (Light / Dark / System), Reading text size and reader account controls; at
  45rem and up a labelled left `Sidebar` rail + main scroll plane (full section
  list including News / Official / Info, plus the footer Display Settings
  popover and profile account controls), with the bottom bar, inline pills
  and phone Menu trigger hidden; at 73.75rem and up an optional labelled
  context rail after the main plane (`Post context`, `Member context` or
  `Digest filters`). Hidden rails use `display:none`, so the same destination
  is never a hidden duplicate tab stop. The main screen, the
  left rail's conversation list and the right rail scroll independently while
  the shell stays pinned. The desktop site switcher renders each group as a
  circular logo bubble whose artwork is `alt=""` and whose group name and
  unread count come from hidden text — the logo is a visual mark, never the
  accessible name.
- List rows, back targets, and post images are real `<a href>` and
  `<button>` elements — ctrl/middle-click, context menus, Enter and Space all
  behave natively (H6). The same holds for everything that is navigation:
  the back chevrons, the member cells, the blog pagers, the gallery tiles and
  the two external links in the phone Menu sheet (real
  `target="_blank" rel="noopener"` anchors with a visible ↗ cue and an announced "opens in a
  new tab") carry the address they open, while actions that change state on
  the current screen (toggles, mark-read, media controls, dialogs) stay
  buttons.
- Dialogs (lightbox, search palette, info sheet, phone Menu sheet, month
  picker sheet, login gate, filter sheets, confirm sheet) take focus, trap
  Tab, close on Esc, and restore focus to their opener; the app behind them
  is `inert` (H2, M8, L4).
  The search palette is a centred modal above 45rem and a full-width top sheet
  below it; focus starts in its single persistent input, scope pills are
  `aria-pressed` buttons (the third labelled `Current Member · Posts` or
  `Current Member · Messages`, disabled with the screen-appropriate suffix
  when no member is in context), and the result list exposes a polite status
  region with arrow-key navigation + Enter over real hit anchors. The phone Menu
  sheet is mounted outside `.phone` (`aria-modal="true"`, labelled "Menu",
  trigger exposes `aria-expanded`/`aria-controls`, hidden at ≥45rem and
  closed automatically if the window resizes into the desktop shell). Its
  Archive info row closes the menu, opens the existing InfoSheet and returns
  focus to the header Menu trigger when the InfoSheet closes. At 45rem and up
  the info, blog filter and Digest filter sheets become right-side drawers
  (28rem) with the same modal semantics; the login gate and confirm dialog
  stay centred and the lightbox stays full-window. The Digest filter sheet is
  mounted outside `.phone` so the inert background covers the whole shell, and
  its trigger exposes `aria-expanded`/`aria-controls`.
- No tab is ever disabled (M2). The phone tab bar only offers the three core
  in-app links (Talk, Blog, Digest); a site with no blog archive still opens
  the Blog tab and says so in place, exactly as the Talk directory does. News
  and Official are real external links in the Menu sheet (and desktop rail),
  omitted when a site configures no URL, leaving only Archive info there.

### Screen readers

- A single polite announcement region narrates SPA view changes and action
  outcomes ("marked all 25 posts read", copy-link results); screens keep
  their own loading and search-status regions next to the content they
  describe, and failures announce with `role="alert"` (M9).
- State is never colour-only: the active tab and the current site pill/bubble
  carry `aria-current` plus a shape marker (accent fill or active ring), and
  the media/filter toggles expose `aria-pressed` (M1). Digest's active month
  carries `aria-current` plus an accent left bar; its kind toggles expose
  `aria-pressed` and a drawn check box; the header filter funnel carries
  `aria-expanded`, `aria-controls` and an active-filter count badge, and the
  "Showing X of Y happenings" summary is a polite live region. On the desktop
  right rail the Kinds and Months cards are native `<details>` disclosures:
  the summary carries the native expanded state and rotating chevron, and the
  closed body is `inert` + `visibility: hidden` so hidden controls drop out of
  the tab order and accessibility tree. Below the cards a muted **Digest
  generated** line exposes a machine-readable `<time datetime="…">` with the
  local formatted stamp (`fmtFull`, 11px floor, `tabular-nums`), omitted until
  a valid per-site timestamp is present. Key/related post citations are
  full-row 48px+ links whose decorative avatar is `aria-hidden`/`alt=""`,
  whose metadata reads in DOM order (member, angle, date, title), and whose
  Japanese post title carries `lang="ja"`; the related `<details>` body keeps
  its inert/visibility-hidden closed state. The `N happenings · M months`
  summary sits inside the `#main` scroll plane before the month headings (so
  screen-reader reading order matches visual order and it scrolls away on
  phones); it is muted 12px tabular text with no extra landmark. Returning to
  Digest from a cited post restores the per-site kind filters (`aria-pressed`),
  active month (`aria-current`), expanded related `<details>` (and matching
  non-inert bodies), paging limit and scroll offset, so control state stays
  consistent after Back without refetching the feed. Digest views are also
  shareable via `#/digest/<site>?kind=…&month=YYYY-MM`: reloading or opening
  such a link applies the visible-kind subset and active month to the same
  `aria-pressed`/`aria-current` controls, reveals a deep-linked month past the
  4-month page, and keeps the address canonical (invalid/unknown query tails
  are rewritten in place). The Digest feed is fetched per active group
  (`?site=<site>`), so its loading status, empty state and error alert always
  describe the group on screen rather than another site's cached storylines.
  The shell's **Display Settings** (desktop
  `NavRail` disclosure with `aria-expanded`/`aria-controls`; phone Menu sheet)
  exposes Theme as a 3-way Light / Dark / System `aria-pressed` group, Reading
  as five `aria-pressed` size pills, and Account as its own labelled section
  (signed-in only) with explicit labels and `role="alert"` / `role="status"`
  feedback. System includes a visible "Follows device · currently Dark/Light"
  hint, so the resolved side is never colour-only.
- Every view has exactly one `<h1>`; the bottom nav is a labelled landmark
  (M3).
- Controls have unique, informative names — gallery tiles name the action,
  position, member and stamp; decorative images are `alt=""`; unread dots and
  chart data are real hidden text rather than labels AT would drop (M4, M5).
  Inactive site switcher controls append their exact cross-site Talk unread
  count, and the mobile Talk tab names which other sites have unread messages
  when its site-colour dots are visible. The blog rail month calendar labels the year
  select and older/newer year controls, and names each month cell with its full
  month/year and post count (or "no posts" when disabled); the post-rail calendar is a native
  `<details>` disclosure whose summary names the current Latest/month state;
  its closed body is inert and hidden from the tab order.
- Sort and context popovers are plain named button groups with
  `aria-expanded`/`aria-controls` and Esc-to-trigger, not fake `role="menu"`
  patterns (M7).
- List loading states stay announced and navigable (4.3): each Blog/BlogMember
  screen keeps one polite `role="status"` region outside the busy subtree
  (`Loading posts`, `Refreshing page 2` / `Refreshing posts`, `Page 2 of 5,
  25 posts`, `No posts yet` / `No posts in YYYY.MM.`). `aria-busy="true"` sits
  on `.rows-region` (cold skeleton or stale refresh) and on the reserved
  `.digest-slot` while its skeleton is showing, never on the live region.
  Skeleton cards, strip/pager placeholders, the progress bar and the digest
  skeleton are `aria-hidden`. Stale rows stay in the accessibility tree and
  clickable during a refresh (dimmed only). Refresh failures render an inline
  `role="alert"` banner with a real **Retry** button; empty/failed digest
  payloads collapse and remove the reserved slot. A pager-triggered refresh
  puts focus on the new `.pg-num.cur` marker (`tabindex="-1"`,
  `preventScroll`), and clearing the month chip moves focus to the month
  trigger / header calendar button instead of losing it to `<body>`.
- Accordion/disclosure surfaces are native `<details>/<summary>` (MemberDigests
  facts/profile/month digest, blog filter generations, post-rail calendar,
  Digest rail cards and related posts). Summaries keep native keyboard and
  expanded semantics; mounted closed bodies are marked `inert` and get delayed
  `visibility: hidden`, so their links/buttons are not tabbable while closed.

### Contrast and colour

- Text and links use dedicated ink tokens (`--accent-ink`, `--on-accent`)
  chosen for AA contrast on each surface, in both themes, while the official
  accent *fills* stay untouched (C1).
- Focus indicators come from shared tokens: a two-tone overlay ring survives
  both pale gradient headers and the deep-purple/blue lightbox, and the
  globally hidden row checkboxes reveal themselves on focus (H5, L2).
- No state, count, or explanation is carried by a `title` tooltip alone —
  tooltips are pointer extras, never the only carrier (L3).

### Motion, theme, and preferences

- There is no app-level CSS `zoom`. Layout uses standard CSS px/rem/em tokens,
  so browser zoom and OS display scaling work normally; the shell's Reading
  control (Display Settings / phone Menu) is the only text multiplier
  (`--post-scale`) and scales post typography without images. At 4K at 110% browser zoom with 125% post text the article keeps its
  45em reading measure and the shell has no horizontal overflow. On desktop
  (45rem+), Digest's feed + count strip, Search's field + results and Talk
  threads cap at 48rem and centre in the main plane, so long lines never run
  edge-to-edge; Thread's 48rem cap applies in the 2-pane range too. Every
  vertical scroller (screens, right rails, conversation list, search results,
  filter sheets, dialog bodies and the lightbox full-caption dialog) now uses the same
  decorative custom overlay scrollbar, while the native scroller remains the
  accessible surface; Digest's screen rail sits at the scroll-plane edge, not
  inside the 48rem column.
- `prefers-reduced-motion: reduce` collapses CSS transitions and keyframes,
  and JS-driven motion (Svelte fades/flights/scale, lightbox zoom, the inertial
  fling) routes through a shared helper that reads the same preference (M11).
  Modal sheets use the shared `sheetFly()` transform flight (desktop right
  drawers x, phone bottom sheets y, 240ms cubicOut) rather than animating
  layout height/padding; reduced motion makes open and close instant. Native
  `<details>` disclosures animate their bodies through the shared `.disc`
  grid-row wrapper over 180ms on `--e-view`; Digest's Show older months
  arrival uses fade + 6px rise over 220ms with a 28ms stagger, is skipped
  under reduced motion (instant scroll too), moves programmatic focus to the
  first new month's `tabindex="-1"` heading and announces the count via a
  polite live status; every anchored popover/context
  menu (sort menus, member month picker, message kebab, row menu, Display
  Settings) grows from its origin corner via shared `popoverScale()` (110ms
  scale + opacity). Loading states use skeleton blocks / a 3px progress sweep
  only while busy; under reduced motion both become static (flat block, 35%
  accent bar) and dims are instant, while the same state still reads through
  `aria-busy`, the live status and the Retry button. The lightbox slide commit
  listens to the track's transform `transitionend` with a 400ms token-guarded
  fallback (queued rapid steps replay one per settle); reduced motion still
  flips synchronously with no settle class or timers. Hover/
  press feedback itself — timings, press scales, which control gets which
  wash — is the vocabulary in **`docs/interaction.md`**.
- Theme follows the stored preference: explicit `light` / `dark`, or `system`
  (also the no-key default) resolving via `prefers-color-scheme` and reacting
  live to OS changes; `index.html` applies the resolved side pre-paint so
  there's no flash. Display Settings is the one shell home for Theme, Reading
  and Account — headers carry no duplicated theme toggles and BlogPost has no
  `Aa` shortcut.
- The lightbox caption is a fixed one-line strip on every item (no layout
  shift from caption length); it is a button that opens the full caption
  dialog, where overflowing text becomes a real keyboard scroll stop and
  short text stays out of the tab order (L8).
- Static content cards (member digest panels, Digest storylines, rail cards and
  calendar panels) have no hover treatment — only clickable `.blog-post-row` /
  `.bp-nav-btn` cards and controls react on hover — so hover never suggests a
  non-interactive card is clickable. The 5.1 card surface/canvas tokens keep
  the existing ink/muted contrast ratios; `--bubble` remains the chat-bubble and
  pill surface.
- Typography has an **11px floor** (12px for meta/prose) across chrome,
  rails, Digest, member digests, the search palette and Info chart labels;
  keycaps/`kbd` hints are 11px monospace. `body` stacks Latin UI faces
  (`system-ui`, Segoe UI Variable/Segoe UI, Roboto, Inter) before CJK
  fallbacks (`Hiragino Sans`, `Yu Gothic UI`, `Meiryo`, `Noto Sans JP`), so
  Windows Latin text is not rendered in Yu Gothic UI while kanji still fall
  back to Japanese faces. Dates, counts, percentages and chart/table numbers
  use tabular numerals; the post body keeps the reader's `--post-scale`
  typography unchanged. Digest's month headings lead at 18px (sticky within
  their own month with a translucent canvas/blur wash), headlines at 16px,
  summaries at 13.5px and meta/badges at 12px; the sticky heading stays
  programmatically focusable (`tabindex="-1"`) for 6.8 arrivals and never
  obscures the next month heading.
- All UI icons are inline stroke SVGs from `lib/icons.ts`; `icon()` marks
  every SVG `aria-hidden="true"` so icon-only links/buttons take their
  accessible name from the control's `aria-label`/`title` (never from CSS
  pseudo-element font glyphs). The 5.4 replacement removed the last Font
  Awesome Solid glyphs and the webfont/CSS payload; headers are 20px,
  post-nav 14px, pager 14/12px compact, selection ✕ 16px and voice volume
  14px. The Gallery silent-video badge keeps its existing filled custom
  `mute` icon.

### Touch and input methods

- Text inputs are 16px, the floor below which iOS Safari zooms the page on
  focus (H8).
- Search bars are click-to-open palette triggers, not route-changing fields —
  tabbing to one moves focus to its button without navigating, and typing
  happens in one persistent palette input so IME composition is never
  interrupted by a remount (H7). Desktop `⌘K` / `Ctrl+K` opens from anywhere
  outside another dialog; `/` opens only when focus is not in an editable
  field. Both ignore IME composition, and the shareable `?q=&scope=` address
  is updated in place without a route transition.
- On touch, the voice popover hides but the speaker button stays as a mute
  escape, and the device's own media buttons own volume; media autoplay on
  open is a deliberate exception, since opening an item is already an
  explicit gesture (H4, L6).
- Small visual controls carry invisible **44×44px hit areas** (`::after`, the
  `.bfs-apply` pattern) without changing their look: header icon buttons,
  message kebab, translate chip, month-clear (the chip gains 12px gap/right
  padding on touch so the target stays clear of its label), compact blog pager
  circles (30px visuals, 10px touch gaps; still fits at 360px) and lightbox
  top-bar controls. See `docs/interaction.md` for the recipe.
- The touch lightbox exposes non-gesture paths: edge arrows stay visible while
  the chrome is up, a top-bar zoom toggle swaps fit ↔ 2× (capped at natural),
  a single tap toggles the chrome/controls on a picture or a video's picture
  surface, touch videos get a lightbox-owned control bar (play/pause,
  scrubber, time, mute, fullscreen) that hides and returns with the chrome
  instead of browser-native controls (which mobile browsers auto-hide or fail
  to paint on open; the mute toggle shares the persisted volume preference,
  and hidden lightbox controls remain in the tab order and reveal on
  `:focus-within`), and swiping down a fitted photo moves it with a fading
  backdrop, dismissing past ~100px or a downward flick and snapping back
  otherwise. Reduced motion makes the dismiss instant (H3, L9).
- The BlogMember month/year archive picker is reachable at every width (3.3):
  below 45rem a pinned header calendar button (34px visual + 5px invisible
  hit area = 44px, active count badge/aria-expanded) opens a modal bottom
  sheet with 44px close/year-step/year-select controls, 50px 3-column month
  cells (disabled empty months stay in the grid), `All months`, Esc/backdrop
  close and focus restored to the header button. At 45rem+ a labelled toolbar
  pill inside sticky `.blog-chrome` opens a non-modal anchored popover with
  the same calendar semantics (4-column grid, year arrows/select, active
  month `aria-pressed`, full accessible month labels with counts).
- The pointer-only `confirm()` dialogs are gone; bulk read actions go through
  a real alertdialog with a 12-second undo that restores the exact prior read
  state and syncs the undo to other devices (L4).
- The static shell carries a self-contained `<noscript>` fallback with its
  own light/dark styling, so the page says something useful even before any
  app JavaScript loads (L7).

### Language

The UI language is English (`lang="en"`) so screen readers use the right
voice for chrome, while names, generation labels (`N期生`, `その他`, `(卒)`),
Japanese dates, and all Japanese content are tagged `lang="ja"` (M10).

## Known limitations

These are known barriers in the viewer, with workarounds where we have them.
The open tracker items are **M12** (parked at maintainer request) and **L1**
(partially addressed).

- **Brand chrome deliberately fails contrast.** White text on the official
  Sakurazaka/Hinatazaka header gradients, the login gate's official solid,
  count numerals on pale badges, and the selected site pill's label measure
  between roughly 1.9:1 and 3:1. The official app look was chosen over
  compliance here; the axe scans exclude exactly these selectors, and the
  exception list in `viewer/test/a11y` is the place to extend if a new brand
  exception appears (C1).
- **The desktop volume slider's track is 4px** (L1). On touch the volume
  popover is hidden and the device's hardware buttons own the level; desktop
  keeps the slider thumb and keyboard arrows.
- **The custom scrollbar is pointer-only and transient.** It's decorative to
  assistive tech (correctly), now used on every vertical scroll surface, and
  fades after 1.1s idle / 3.2s touch. Screen rails accept a hover track
  click-jump; nested rails are pass-through on the track with thumb-only drag.
  The 32px inboard `.sb-hit` band was removed everywhere (5.5), so the touch
  drag target is only the 5→7px thumb and there is no persistent native OS
  scrollbar cue/preference (M12, parked).
- **Media autoplays when you open it.** Voice and video items start playing
  on open. The volume popover, the touch mute escapes (voice player and
  lightbox video bar), and OS media controls are the escapes (L6).

## How we check accessibility

Three gates run locally via `task verify` and in CI on every push to `main`
(`.github/workflows/ci.yml`, three parallel jobs):

- **`svelte-check`** must stay at 0 errors / 0 warnings — it catches a class
  of template accessibility issues before they're written.
- **Vitest** covers the read-state, dialog-helper, motion-preference, news-
  date, search-palette URL/scope helpers, and feed machinery that
  accessibility behaviour leans on.
- **Playwright + axe** (`viewer/test/a11y`) scans every major screen and
  dialog with axe, then replays the keyboard/focus regressions: skip link,
  search palette opening/typing in place, shortcut guards, dialog traps and
  focus restore, row-checkbox focusability, focus-ring visibility, scrollable
  captions, and the no-JS fallback. The phone Menu sheet suite covers its trigger on every mobile
  screen, three-tab bar, modal focus trap / Esc / backdrop / focus restore,
  Appearance/Reading controls, external-link cues, Archive info handoff,
  account form and resize-to-desktop close. Display-settings specs cover the
  desktop rail disclosure (Theme 3-way, Reading pills, Account section, guest
  hiding, Esc/outside close + focus return, stored `system` and live OS
  changes) and the mobile sheet's 44px Reading/Appearance controls; text-size
  specs cover live post typography scaling, reload/pre-paint and focus return.
  Blog chrome specs cover the mobile scroll-away
  search/count block, compact page-aware summaries (single- and multi-page,
  live read updates), and desktop sticky chrome. Touch specs cover the 44px
  hit areas (header, message controls, month chip, compact pager) plus the
  touch lightbox arrows, zoom toggle, picture/video tap-to-toggle chrome and
  swipe-down dismiss / snap-back. Search-palette specs cover in-place typing,
  shareable `?q=&scope=` reloads and bad-scope normalization, scope switches
  with the Current Member suffix, `⌘K`/`/`/Esc focus handling, arrow-key +
  Enter hit navigation, and the phone top sheet + Cancel; its axe scan
  includes the open palette with results. Drawer-motion specs cover the shared
  sheet flight (desktop x-axis full-height drawers for Info and Digest
  filters, phone y-axis bottom sheets including Menu close-out, wrapper fade
  and instant reduced motion). Disclosure-motion specs cover the native
  `<details>` grid-row disclosures (inert/visibility + `::details-content`),
  expand/collapse-all, Digest older-month arrival/focus/reduced-motion, Digest
  hierarchy/sticky-heading CSS (including the typography-floor spec), and the
  shared 110ms anchored scale/origin for every
  popover and context menu including clamped right-click origins and reduced
  motion. Lightbox-settle specs cover commit-on-transitionend with target and
  transform-property filtering (ignored child/non-transform events), rapid
  queued steps + clamping, the 400ms fallback when transitionend is missing,
  synchronous reduced motion and a mid-flight preference flip, and cleanup
  when closing mid-settle. Loading-state specs cover cold skeleton geometry and digest-slot
  reservation (390/1440), stale-while-revalidate member/feed refreshes with
  pager focus and live announcements, inline failure alerts + Retry (cold and
  refresh), explicit empty states, digest slot collapse, month-chip focus
  handoff, and static reduced-motion skeleton/bar styles. Card-surface specs
  cover the light/dark canvas + surface tokens, interactive-only row hover
  (wash + accent border + elevation; stronger dark wash), unchanged static
  Digest/member/rail cards on hover, and bubble/pill retention. Typography
  specs cover the Latin-first stack order, the 11px/12px sizes on the post
  rail, Digest and member digests, search hit badges/percentages/keycaps and
  Info chart labels, tabular numerals, 38px calendar cells and the 48px chart
  gutter, plus a computed sweep confirming no visible text under 11px on
  representative screens. Icon-unification specs cover all replaced header/
  gallery/post-nav/pager/selection SVG icons (`aria-hidden`, sizes,
  accessible labels), the four outline volume states via the voice toggle,
  zero `.fa-solid` markup and zero Font Awesome font/asset requests; the
  `icons.test.ts` unit spec checks the eight new stroke SVGs and the
  `aria-hidden` wrapper. Digest citation coverage (`notable.spec.ts`) checks
  the 390px full-width 48px+ row target, avatar/fallback initial, 13px
  `lang="ja"` title, tabular date, row hover wash and related-row parity;
  `reading-widths.spec.ts` covers the count summary's in-plane placement
  (48rem column, 740px inner width at 1440) and phone scroll-away. Scrollbar specs cover custom rails on the
  screen plane, overflowing Digest right rail (with `.sb-hit` absent and native
  scrollbars hidden), left-rail conversation list, search results, blog and
  Digest filter drawers, dialog sheet bodies (Menu/Info/Month/Confirm), login
  gate and the long lightbox caption. Thread-grouping specs cover same-minute
  follow-ups (text + captioned picture) at 390px: no repeated avatar/header,
  6px inside-group vs 20px group-end spacing, aligned bubble column, equal
  300px bubble widths (follow-up actions are overlays/gutter marks, not layout
  columns), hidden-at-rest kebab triggers (group-start header and follow-up
  overlay) revealed on hover/focus and opening the same one-item copy-link
  menu (Esc returns focus), touch long-press with scroll cancellation +
  suppressed release click (no accidental lightbox) and deep-link highlight
  alignment without lost content; `translate.spec.ts` covers translation
  attachment (14px inset, 3px gap tighter than the 6px next-message gap, elbow
  connector present, chip position fixed) in same-minute groups; the `format.test.ts`
  unit spec covers local clock-minute bucketing including seconds within a
  minute. Every message still keeps its own kebab trigger (focusable even when
  the follow-up overlay is visually hidden; each opens its own
  `msg-menu-<id>`), and a follow-up favourite still exposes its sr-only
  “favorite” label in the avatar gutter. Member month-picker specs cover the phone
  bottom sheet (3-column grid, ≥44px controls, focus return, chip/badge
  filtering, Esc/backdrop) and the desktop anchored popover (4-column grid,
  year switching, active-month state, All months, outside/Esc close), plus
  axe scans of both open surfaces. Desktop-width specs also cover the left/right rail
  states, site unread badges, the 48rem reading columns, Digest's desktop rail
  and sheet/drawer kind filters + month jump (including focus restore and
  inert background), and the blog month calendar and history. The suite is
  fixture-backed (mocked `/api/*`, tracked fixture data), so it needs no
  media archive. Contrast scans exclude only the documented C1 brand
  exceptions above.

New interactive features are expected to add to the axe scans and the
keyboard suite the same way the existing screens did.

## How we work on accessibility

These priorities shaped everything above, and new work is measured against
them:

- **Keyboard-first.** Anything a pointer can do, a keyboard must; dialogs
  trap and restore, every overlay has an Esc path, and gestures need a
  non-gesture path before shipping, not after.
- **Semantics over styling.** State lives in `aria-current`/`aria-pressed`/
  `aria-expanded` — never in colour alone.
- **Real names.** Buttons and links carry visible or hidden text with enough
  context (action, item, position); `title` is never the only carrier.
- **Contrast via tokens, not repaints.** Darken text with `--accent-ink`,
  switch foregrounds with `--on-accent`, and leave the official fills alone.
- **Honour the OS.** Reduced motion, colour scheme, and IME composition are
  respected at the framework level, not per-feature.
- **Content is treated as untrusted.** Archived blog HTML always passes
  through `sanitizeBlogContent` before `{@html}`.
