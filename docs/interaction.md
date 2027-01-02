# Interaction feedback

Hover and press feedback in the viewer is one vocabulary, not a per-component
decision. This document records it: the rules, the tokens, and which recipe a
new control should take. It exists because the feedback pass (`3013d3d` …
`5fdfa4f`) derived the same handful of answers over and over, one commit per
surface, and the drift between the answers was invisible until it was written
down.

Two neighbouring contracts are documented elsewhere and are assumed here:
the keyboard focus ring and the `prefers-reduced-motion` collapse live in
`docs/accessibility.md` (L2/H5, M11).

## The rules

1. **Hover is gated, press is not.** Every `:hover` sits inside
   `@media (hover: hover)`, because an ungated one sticks to a tap on a touch
   screen and never clears. `:active` carries the same feedback on touch,
   where hover never fires, so it is never gated. A *focus*-driven echo is
   gated the same way, on `:focus-visible` rather than `:focus` or
   `:focus-within`: a tap focuses the button too, so the focus flavour of a
   hover sticks to touch exactly like the hover itself (`.vol-toggle`).
2. **State beats hover.** A control that carries a persistent state —
   `aria-pressed`, `aria-expanded`, `.on`, `.cur`, `.sel`, `:disabled` — is
   excluded from the hover wash with `:not(…)`, or keeps its own colour. The
   accent fill is the *state* marker (the current site pill, the current page
   number, the pressed text-size pill); hover is an ink wash. A hover that
   repaints the current item reads as "click me again".
3. **Press scales step with the size of the target.** `--tap` for icon
   buttons, `--chip` for chips, buttons and menu rows, `--card` for cards,
   tiles and rows-as-links. Full-bleed content rows (search hits, gallery
   voice rows, blog post rows) get the wash only: a row that shrinks looks
   like it moved rather than was pushed. Where the press scale would fight a
   hover transform, it goes on a different element (the gallery tile's image
   is hovered, the tile is pressed).
4. **The wash is mixed into the surface it sits on**, never taken from one
   global grey. `--press` covers chrome (menus, sheet cards, popovers);
   `--ink` mixed into `--page`, `--bubble` or `--pill-bg` covers page
   surfaces; `--accent` covers accent-tinted controls; `--page` mixed into
   the inverted undo toast; the white `--overlay-wash` covers the coloured
   site headers and the lightbox. A fixed grey either vanishes in one theme
   or doubles up on a surface that is already tinted — the feed byline's
   pill needed two commits (`8fe2268`, `ac82618`) to settle that.
5. **Nothing underlines on hover.** Underlines are the permanent mark of the
   quiet text buttons (`.logout`, `.undo-btn`). A link-shaped control gets a
   wash, a pill, or a colour step instead.
6. **Feedback is never the only signal.** Hover/press is a pointer extra; the
   state it implies stays in `aria-current`/`aria-pressed`/`aria-expanded`,
   and the focus ring stays the keyboard path.

## Tokens

Defined in `viewer/src/app.css` `:root`, next to `--press`.

| Token | Value | Used for |
| --- | --- | --- |
| `--t-state` | `0.15s ease` | every state change: colour, background, border, filter, box-shadow, opacity, size, and transforms that only *grow* on hover |
| `--t-move` | `0.1s ease` | a transform that answers a press |
| `--t-view` | `240ms` | a route change's arrival settle, and the tab/rail marker's travel |
| `--t-view-out` | `110ms` | the outgoing screen's press-away on a route change |
| `--t-site` | `180ms` | the phone site-marker travel on a site switch |
| `--t-disclose` | `180ms` | native `<details>` height reveal and matching chevron rotation |
| `--e-disclose` | `var(--e-view)` | settle curve for disclosures (same as `--e-view`) |
| `--e-view` | `cubic-bezier(.25, 1, .4, 1)` | the settle curve for arrivals and marker travel — settle-out, not a plain ease |
| `--e-view-out` | `cubic-bezier(.4, 0, 1, 1)` | the ease-in curve for the outgoing press-away |
| `--tap` | `0.92` | press scale for icon buttons (≤36px) |
| `--chip` | `0.96` | press scale for chips, buttons, menu rows, tablets |
| `--card` | `0.98` | press scale for cards, tiles, rows-as-links |
| `--press` | `rgba(0,0,0,.05)` / `rgba(255,255,255,.08)` | hover/press wash on chrome surfaces |
| `--overlay-wash` | `rgba(255,255,255,.14)` | hover wash on coloured chrome (site headers, lightbox) |
| `--overlay-wash-press` | `rgba(255,255,255,.22)` | press wash on the same surfaces |

A control whose hover *and* press move the same `transform` (`.jump-bottom`,
`.voice .go`) takes `--t-move` for both: a held tap has to answer as fast as
every other button, and the hover growth at 0.1s is not perceptibly harder.

## The families

| Family | Hover | Press | Examples |
| --- | --- | --- | --- |
| Content row / interactive card | ink 4–5 % into its base; cards add accent border + `--surface-hover-shadow` | ink 8–10 % into its base | `.hit`, `.vrow`, `.blog-post-row`, `.bp-nav-btn` |
| Menu row | `--bubble` (or `--press` on a sheet card) | ink 8 % + `scale(--card)` | `.msg .menu button`, `.row-ctx button`, `.blog-sort-menu button`, `.bfs-row`, `.notable-month-jump`, `.notable-kind-filter`, `.ms-row` |
| Chip / button | state colour or accent wash | wash deepened + `scale(--chip)` | `.sel-btn`, `.confirm-cancel`, `.mark-all`, `.bfs-apply` |
| Accent CTA | `brightness(1.06)` | `brightness(0.94)` + `scale(--chip)` | `.confirm-ok`, `.sel-btn.primary`, `.bfs-done`, `.dfs-done`, `.ds-save`, `.ms-save` |
| Icon button | `--press` (chrome) or `--overlay-wash` (header/lightbox) | same wash, `--overlay-wash-press` on the overlay | `scale(--tap)` | `.msg .kebab`, `.sel-x`, `.info .close`, `.dfs-close`, `.ms-close`, `.head .ic`, `.lb-top .dl` |
| Tab | accent ink + accent 8 % | accent 14 % + `scale(--chip)` on the face | `.tabs` (3 core phone tabs), `.tabs-row` |
| Card / tile | lift, artwork zoom, muted ink → ink | `scale(--card)` | `.blog-card`, `.cell`, `.mgrid figure`, `.bp-nav-btn`, `.sites a`, `.rail-site-bubble` |
| Text button | ink colour step | ink + `opacity: 0.7` | `.logout`, `.clear`, `.bfs-aux-link`, `.browse` |
| Message media | — (see below) | `scale(--card)` / `scale(--tap)` | `.shot-btn`, `.play` |

Rows are the one place where the percentages differ by base: an ink mix is
relative, so a row on `--surface` takes the card hover tokens (6% light / 12%
dark) plus an accent border and elevated shadow to land on a clear luminance
step against the tinted canvas; flat rows on the canvas keep the 4/8 wash.
Static cards (`.facts-panel`, `.card-panel`, `.digest-panel`,
`.notable-storyline`, `.rail-card`) intentionally have no card hover.

Icon buttons that sit *inside* another control rather than beside it
(`.vol-toggle` in the voice player, `.msg .translate` in a bubble) take the
colour step alone, on hover and on press, plus the scale: a wash there draws
a second button-shaped box on top of the bubble they belong to.

**Touch comfort targets are invisible.** Small controls keep their visual size
and press scale; a transparent `::after` extends the hit area to 44×44px
(pseudo-elements are hit-tested as part of the control, so no extra markup or
wrapper is needed). Insets used here: `.head .ic` and `.lb-top .dl/.x/.zoom`
`-5px`; `.msg .kebab` `-10px -8.5px`; `.msg .translate` `-7px`; compact
`.blog-pager` controls `-7px` (standard 36px circles `-4px`);
`.month-filter-chip button` `-12px`. Touch-only spacing keeps those rings from
overlapping labels/neighbours: the month chip gets `gap: 12px; padding-right:
12px` and the compact pager widens its gap to 10px at `(hover: none), (pointer:
coarse)`. Hover and press still belong to the visible element (pseudo-elements
cannot take a `transform`).

**Nothing on hover retints an image.** Photographs *are* this site's content,
and a hover that brightens or washes one changes what the reader is looking at
rather than what they are pointing at. Brightness stays a property of
accent-filled controls (`.confirm-ok`, `.sel-btn.primary`, `.voice .go`), and
tiles cue with movement — a clipped zoom, a lifting card, a growing overlay
glyph — plus ink on their labels. Greying stays too, but only as a *state*
(`.blog-card.empty`, the filter sheet's hidden chips): that is information
about the member, not a pointer effect.

The one family with **no hover cue at all** is message media. A photo or a
video poster in a thread is the message's content, and the thread is read by
scrolling past it; nudging, zooming or tinting the artwork as the pointer
crosses the conversation made the list feel unstable. So `.shot-btn` and
`.play` answer a press (`--card` on the photo, `--tap` on the play glyph) and
the `zoom-in` cursor, and leave hover alone. Adding a hover treatment back
needs a reason that survives that: the media is not a control slab, it is the
thing the control shows.

### Phone Menu / Profile sheet

- Below `45rem`, each header's top-right `.mobile-menu-btn` is an icon button
  (`--overlay-wash` hover, `aria-expanded` wash, `--tap` press) showing the
  reader's initial; its sheet `MobileMenuSheet` reuses the modal `.sheet` card
  (fade backdrop + fly card, same as InfoSheet) and is mounted outside `.phone`
  for the inert background and dialog focus trap.
- Appearance (Light / Dark / System) is a labelled 3-way segmented group of
  pressed buttons; unpressed picks take an accent wash on hover and `--chip`
  press, pressed state uses the accent fill and is excluded from the hover
  wash (state beats hover). Reading is a 5-up pressed pill group with the same
  feedback and 44px touch targets; Account stays its own section below.
- Resizing into the desktop shell (`≥45rem`) closes the sheet automatically;
  the desktop rail footer keeps **Display Settings** + the profile block.

### Display Settings (desktop rail popover)

- The rail footer's `Display Settings` row (`.rail-prefs-btn`) is a disclosure
  button: `--press` hover, accent-tinted open state (`aria-expanded="true"`),
  `--card` press and a chevron that rotates 180° while open. The live summary
  (`Light · 100%`, `System (Dark) · 150%`) doubles as a status readout.
- Its panel (`.display-settings`) opens upward inside the rail width as a
  non-modal popover with the shared 110ms anchored scale from `bottom left`.
  Theme uses a
  3-column `.ds-seg` pressed group (icons + labels); Reading uses a wrapped
  `.ds-scale` pill grid; Account is a separate `.ds-section` form. Unpressed
  options take the accent wash on hover and `--chip` press; pressed options
  keep the accent fill. Esc/outside press closes the panel and returns focus to
  the trigger.

### Search palette & trigger bars

- Screen search bars are `.search-trigger` buttons styled like the old input:
  hover (gated) steps the hairline to an accent mix and the label to ink, and
  press scales the whole bar `0.995` (`--t-move`). Desktop shows `⌘K` / `/`
  keycap hints on the right; phones hide them. The thread header magnifier is
  the same `--overlay-wash`/`--tap` icon button as the other header icons and
  opens the same palette.
- `SearchPalette` reuses the sheet contract: below `45rem` it is a top sheet
  (`inset: 12px 0 0 0`, rounded top corners, Cancel button) over a dimmed
  scrim; at `45rem+` it becomes a centred fluid modal (width
  `clamp(40rem, 68vw, 64rem)`, height `clamp(28rem, 80dvh, 56rem)` — roughly
  640×640 at 720×800, ~696×640 at 1024×800 and ~979×800 at 1440×1000 — so it
  grows with the window instead of sitting in one fixed small box) with an
  `esc` keycap. The panel is a modal dialog (inert app, focus trap, focus
  returned to the trigger); the results pane is a flex column so empty/loading
  prompts centre in the taller area.
- Scope pills are pressed chips: unpressed take the pill surface with an
  accent wash on hover, pressed uses the accent fill (`aria-pressed`, state
  beats hover), disabled dims to 45%; the visual 34px pill carries a 44px-high
  `::after` hit extension. Clear is the same round muted icon button as other
  header chips (`--press` hover, `--tap` press) with a 44px hit ring; Cancel is
  a quiet accent text action. Active result rows (arrow-key navigation) take
  an accent 9% wash plus a 3px inset accent bar, matching the selected-hit
  language.
- `?q=&scope=` URL updates replace the current history entry in place — no
  route transition, no push per keystroke; closing strips the params back to
  the route's base address.

### Blog member month picker (3.3)

- Below `45rem` the trigger is the header calendar icon (`--overlay-wash` on
  hover/expanded/active filter, `--tap` press, 44px hit area, white count
  badge with the selected month's post count); it opens the shared `.sheet`
  bottom-sheet language: fade backdrop + fly card, bottom padding with
  safe-area inset. Inside the sheet the calendar controls are touch-sized:
  44×44 year step buttons on `--bubble`, a 44px year select, 3-column 50px
  month cells and a 46px `All months` row. Empty months are transparent/dimmed
  (disabled); the active month and `All months` take the accent-tinted fill
  (`aria-pressed`, state beats hover) plus the inset accent ring on cells.
- Above `45rem` the trigger is a labelled pill beside the search field
  (`.month-trigger`: bubble background, accent-ink label/count pill, rotating
  chevron, accent hairline when a month is active, `--chip` press, muted
  hover wash) inside the sticky `.blog-chrome` toolbar. It opens an anchored
  `.month-panel` (17rem, raise surface, hairline, soft shadow; shared 110ms
  anchored scale from `top right`) using the shared 4-column compact calendar;
  clicking outside or Esc closes and Esc
  restores focus to the trigger. Selecting a month closes the picker and
  focuses the trigger; the existing `Month: YYYY.MM` chip × clears the filter
  and keeps the normal history behaviour.
- Both surfaces render `MonthCalendar.svelte` (`.rail-cal-*`), so the post
  rail's preview calendar and the member picker stay visually and semantically
  identical (`Calendar year` select, `Older/Newer year`, `Months in <year>`
  group, month labels with counts, `Latest posts`/`All months`).

### Touch lightbox: chrome toggle, zoom toggle, swipe-down dismiss

- The lightbox stays dark/acrylic on every device. On coarse pointers the
  edge arrows are visible while chrome is up (they sit in their existing
  96×100px click zones and fade out with the header/caption when chrome is
  hidden); a single tap on a picture toggles `chromeVisible`, with a 300ms
  double-tap window so the second tap still zooms instead. A video's picture
  surface toggles the same `chromeVisible` on a single tap (immediately — no
  double-tap zoom). On touch, videos use a lightbox-owned `.lb-vctl` control
  bar (play/pause, scrubber, time, mute, fullscreen) instead of the native
  `<video controls>` UI: mobile browsers auto-hide native controls
  independently of the chrome, and Firefox Android never paints them on open.
  The bar is part of the chrome — hiding chrome hides the bar too, and a tap
  anywhere on the video restores both. Taps and drags on the bar belong to the
  controls and never toggle chrome or close the viewer. Desktop keeps the
  native player controls. Hidden chrome is translucent/inert, not removed from
  the tab order: `:focus-within` reveals the header/caption/bar again for
  keyboard and screen-reader users.
- The lightbox caption is a fixed-height (44px + safe area) one-line strip on
  every item, present even when the item has no caption. Caption length never
  changes the media box between slides. The strip truncates with an ellipsis;
  tapping it (or activating it with Enter/Space) opens the full caption in a
  nested `role="dialog"` sheet above the lightbox, with its own scrollable
  body and custom `Scrollbar`. Esc, the close button, or the scrim closes only
  the caption dialog and returns focus to the strip; arrow-key slide stepping
  is suspended while the dialog is open.
- A new top-bar `.zoom` button (same round overlay chip as download/close)
  toggles fit ↔ 2× fit capped at natural, matching double-tap's geometry; it
  only appears for pictures that can zoom (`shrunk || scale > 1`).
- Swiping down on a fitted picture follows the finger 1:1: `dismissY` drives
  `--lb-dy` (translate all three lightbox rows), `--lb-fade` (scrim alpha and
  backdrop blur dim together) and `--lb-chrome-opacity` (header/caption fade
  as the drag starts). Release past ~100px or a downward flick closes with a
  190ms slide/fade (`closeLightbox({ morph: false })`); otherwise it snaps
  back over 200ms on the `--e-view` settle curve. Reduced motion closes or
  resets instantly. While zoomed, one-finger drag still pans the image; videos
  and the caption/controls keep their own gestures.
- News / Official site rows and Archive info are `.ms-row` menu rows
  (`--press` hover, ink 8 % + `--card` press). External links keep the visible
  ↗ glyph and a hidden "opens in a new tab" cue; Archive info closes the sheet
  and opens InfoSheet, whose dialog returns focus to the Menu trigger via
  `dialog.ts`'s `returnFocus` option.
- The account Save is an accent CTA (`.ms-save`) and Log out is the outlined
  button; errors/status use `role="alert"` / `role="status"`.
- Resizing into the desktop shell (`≥45rem`) closes the sheet automatically;
  the desktop rail takes over with the Display Settings popover and profile
  block (no header theme toggle or BlogPost Aa remains).

### Digest filter controls

- Below `73.75rem`, the Digest header funnel (`.notable-filter-trigger`) is a
  normal header icon: `--overlay-wash` on hover, `aria-expanded` wash while
  open, `--tap` on press, and a `.count-badge` when kinds are hidden. It hides
  at `73.75rem` when the sticky right rail takes over.
- Month rows (`.notable-month-jump`) and kind rows (`.notable-kind-filter`)
  use the menu-row feedback (`--press` hover, `--card` press). The active month
  carries `aria-current` plus the accent left bar/tint; kind rows are
  `aria-pressed` with a drawn check box, so their state is never colour-only.
  Reset is a quiet text button and disables at the default (all kinds visible).
- `NotableFilterSheet` reuses the modal `.sheet`: bottom sheet below `45rem`,
  right-side drawer at `45rem+` using the shared sheet flight. Choosing a month closes the sheet and jumps
  the feed (instant scroll under `prefers-reduced-motion`); Done/backdrop/Esc
  close it and focus returns to the header trigger. The rail and sheet read
  the same `notableView` state, so resizing between widths keeps filters.
- The desktop rail cards are native `<details>` disclosures: each summary is a
  `.panel-toggle` with the shared `.panel-chev` rotation and `.disc` body,
  Kinds ordered above Months. Below the cards the rail renders a muted
  **Digest generated** line from the current site's newest month
  `generated_at` (`fmtFull` local time, `tabular-nums` `<time datetime>`);
  it sits outside the `<details>` cards so collapsing them never hides
  provenance, is omitted until the payload has a valid stamp, and is not
  repeated in the phone/2-pane filter sheet. Digest's custom scrollbar uses
  `Scrollbar`'s `screenEdge` prop so it hugs the scroll-plane edge instead of
  the centred 48rem column; the right rail itself mounts the same custom rail
  when its cards overflow.

### Digest scroll-plane count (6.3)

- The `N happenings · M months` summary moved from the pinned
  `.blog-count.notable-count` bar outside `#main` to the top of the scrolling
  `.notable-col` (`.notable-count`). It renders before the month groups,
  scrolls away with the feed at every width (no permanent mobile chrome),
  aligns with the 48rem column's inner edge, updates with kind filters, and
  uses the 12px muted/600 weight/tabular-numerals summary style.
- `.notable-col > .sb { margin-bottom: -14px }` cancels the zero-height sticky
  scrollbar wrapper's flex gap so the count sits at the column's normal top
  padding.

### Digest citation rows (6.2)

- Key-perspective and related-post citations render as one full-row
  `<a class="notable-cite">` (min-height 48px, full width) shared by
  `Notable.svelte`'s key + related lists. Each row has a 28px circular avatar
  from `archive.blogs.members` (`home` single artwork, then latest post
  `thumb`, else a quiet initial fallback; decorative `aria-hidden`/`alt=""`),
  a two-line body, and a trailing right `forward` chevron.
- Line 1 is the meta row: bold 12px member name, 12px muted angle truncated to
  one line with a `·` separator, and a right-aligned 11px tabular date. Line 2
  is the 13px accent-ink Japanese post title (`lang="ja"`, `overflow-wrap:
  anywhere`).
- Hover is the shared row wash (`--surface-hover-bg`); press deepens the wash
  to ink 10% into the card surface with `scale(var(--card))`; the chevron picks
  up accent ink and nudges 1px on hover. The old title-only underline is gone
  (resolves 6.9). The related `<details>` toggle, disclosure motion and
  `from=notable` return href are unchanged.

### Digest state restoration (6.4)

- `notableView.svelte.ts` keeps the loaded payload plus per-site UI snapshots
  (`visibleKinds`, `activeMonth`, `monthLimit`, `expanded` storyline ids, and
  `scrollTop`) in `notableView.sites`; the active fields mirror the current
  site. `syncNotableViewSite(site)` saves the previous site and restores the
  target snapshot on mount/site switch (same-site re-entry leaves the live
  fields untouched); `leaveNotableView()` clears the transient filter-sheet and
  month-jump state while persisting the current snapshot. Cited-post → Back
  and returning to a visited site never refetch `/api/digests/notable` once
  that site's feed is cached (6.7).
- `Notable.svelte` records the scroll plane offset synchronously in
  `onDigestScroll` (the active-month spy stays rAF-throttled) and ignores clamp
  events fired between `ui.site` changing and the site-sync effect binding the
  new site, so a shorter site cannot overwrite the leaving site's offset.
  Restoration runs after render/payload readiness and re-applies the snapshot's
  scrollTop on the next tick; a teardown-detached `.screen` is never re-read.
- Expanded related posts live in the shared `notableView.expanded` map keyed by
  storyline id; native `<details open>` plus the closed `.disc`'s `inert` state
  are restored together. `monthLimit` restoration keeps the whole `Show older
  months` expansion, and per-site snapshots keep each site's filters/paging/
  scroll independent.

### Digest URL state (6.5)

- The Digest address is `#/digest/<site>` plus optional shareable view state:
  `?kind=` lists the **visible** kinds in canonical order (`NOTABLE_KIND_ORDER`
  first, extras alphabetically; `?kind=live`, `?kind=release,roster`), omitted
  when every present kind is visible; all kinds off is `?kind=none`; `?month=`
  is the active `YYYY-MM`. `notable-params.ts` owns the token grammar;
  `notables.ts` (`notableHash` / `parseNotableHash`) serializes and parses it,
  while the search palette's `q`/`scope` params continue to ride alongside.
- `parseNotableHash` accepts valid `kind`/`month` params without marking the
  route stale; unknown keys, duplicate/invalid values and non-canonical
  spellings set `stale` so App rewrites them in place. `applyNotableRouteState`
  runs from `parseHashNow` for every Digest address (site switch, back/forward,
  deep link or bare link): it binds the active site snapshot, applies the URL's
  `visibleKinds` (null = all, [] = none, array = subset) and `activeMonth`
  (bare clears both to defaults), and queues a jump when the URL names a month
  that wasn't already active. `Notable.svelte`'s jump effect waits for the feed
  payload before revealing `monthLimit` and scrolling; deep links past the
  4-month page therefore land on the target month.
- User changes write the URL through App's hash effect (`currentNotableUrlState`
  feeds `notableHash`): toggling kinds and month jumps/scroll-spy updates
  replace the current history entry (`replaceForNotable`), never pushing a
  Back step. `month=` follows the active-month marker, omitted when the first
  visible month is active; `kind=` is derived from the present site kinds so
  an all-visible subset canonicalizes back to the bare route. Bare Digest tab /
  site links reset kind/month to all-kinds/newest, while 6.4's in-session
  snapshot still restores expanded related rows, monthLimit and scroll.
- Citation links call `notableEntryHref(..., currentNotableUrlState())`;
  `blog-hash.ts` embeds the Digest query on a `from=notable` post URL
  (`post=<id>&from=notable&kind=…&month=…`), parses it into
  `notableKinds`/`notableMonth`, and `postBackHref` reconstructs the filtered
  Digest address, so the back chevron returns to the same view even from a new
  tab or reload. Browser Back also returns to the history entry carrying the
  query. `blogHash` keeps the params through prev/next chains; non-notable post
  forms are unchanged.

### Digest site-scoped feed cache (6.7)

- `notables.ts` `loadNotableFeed(site)` requests
  `/api/digests/notable?site=<site>` (the legacy fetch-only call still serves
  tests); `notableFeedUrl` encodes the site and `notableFeedStamp` derives the
  cache stamp from the payload's `generated.latest_at`. No unscoped
  multi-site Digest payload is fetched by the viewer.
- `notableView.svelte.ts` keeps a module-level `siteFeeds` map of
  `{ payload, stamp }` per site plus an in-flight `loadingSites` map for
  deduplication. `applyNotableRouteState` / `syncNotableViewSite` activate the
  target site's cached payload (or clear `payload`/`error`/`loaded` for an
  uncached site) alongside its UI snapshot. `ensureNotableFeed(site)` starts
  one `?site=` request only when the site has no cache entry, stores the
  payload + stamp, and commits `notableView.payload` / `loaded` / `error` only
  when that site is still active — rapid site switches cannot paint a stale
  group's storylines. A failed request leaves no cache entry and retries on
  re-entry; cached payloads never refetch.
- `Notable.svelte` calls `ensureNotableFeed` on mount and in the site-change
  effect. Switching to a visited group activates its cached feed immediately
  with no loading flash; switching to a new group shows that group's loading /
  empty / error state, while 6.5 deep links (`?kind=`/`?month=`) still fetch
  only the target site and still apply/reveal against that site's payload once
  it lands.

## Adding feedback to a new control

1. Pick the family from the table above — the visual shape of the control,
   not the screen it is on, decides the recipe.
2. Add the transition to the resting rule, not to the `:hover` rule, or the
   state will snap back. List only the properties the states touch.
3. Gate the hover in `@media (hover: hover)`; add the `:active` arm outside
   that block.
4. Check the state guards: `:not(:disabled)`, `:not(.on)`, `:not(.cur)`,
   `:not(.sel)`, `:not([aria-pressed='true'])`.
5. Check the press does not reveal a clipped edge — if the control has an
   `overflow: hidden` parent with a placeholder background, press the parent
   or an inner element instead of the full-bleed anchor.
6. Verify in both themes. If the control sits on the coloured header, the
   lightbox, or the inverted toast, it needs the overlay/page wash rather
   than `--press`.

## View transitions

Hover and press animate a control; a *route* change animates the screen. Those
are two layers, and they do not share a directive: route changes use the
browser's View Transitions API, not Svelte `transition:`.

The reason is the content, not taste. A thread or a blog post can be thousands
of nodes, and a Svelte outro keeps the outgoing screen mounted and animating —
layout and paint for every frame of the fade, on a phone. The View Transitions
API snapshots old and new DOM into images and animates those, so the switch is
one compositor job. It also degrades to exactly the old behaviour: no API, no
transition.

Where it lives: `viewer/src/App.svelte` wraps the hash parse
(`parseHash` → `parseHashNow`), so every navigation that goes through a route
runs under it — tab switch, site pill, member card, blog post, Back/Forward.
`lib/view-transition.svelte.ts` owns the gates:

| Gate | Why |
| --- | --- |
| the address was already parsed (`parsedHash`) | an anchor click fires **both** `hashchange` and `popstate`; the second parse would start a second transition whose *old* snapshot is the screen the first parse already painted — an invisible crossfade, while the real one is aborted. One address, one parse |
| `!routed` | the first parse is the browser's own paint (deep link) — no transition, same rule as the route announcement |
| `key` unchanged | the parse landed on the screen already showing (edited URL, in-place rewrite) — nothing to animate |
| lightbox opened/closed | the viewer is its own slide/fade on its own history entry; the thread behind it must not also crossfade |
| `prefers-reduced-motion` | motion is dropped, not shortened |
| route flag (`data-vt-route`) | CSS keys the press-and-lift and desktop shell layers off it; the media morph has no route flag and keeps the plain crossfade |
| site kind (`data-vt-kind='site'`) | swaps a site change to the control-only site-marker choreography; other routes keep press-and-lift |

How it looks (CSS, `app.css`):

- **Non-site route changes are press-and-lift**, the screen-level counterpart
  of hover lift and press scale. The outgoing screen is pressed away quickly
  (`--t-view-out`, 110ms, scale `0.985` to opacity 0) while the incoming one
  starts low and slightly small (`translateY(10px) scale(0.992)`, opacity 0)
  and settles to rest over `--t-view` on `--e-view`. On desktop the background
  and left rail use a true crossfade (old fades out over a static new layer,
  avoiding the alpha dip of two fading layers over the canvas); the context
  rail is inside the stage layer, so it lifts/fades with the page.
- **Site switches are control-only motion.** A site change is a theme/scope
  swap: the root background/header, desktop rail and stage all swap instantly
  with no content movement, scale, clip or opacity transition. Motion lives
  only in the controls. Below `45rem` the active site pill's accent fill is
  the shared `site-mark` layer that travels from the old pill box to the new
  one over `--t-site` (180ms) on `--e-view` while the labels stay fixed in
  their slots above the fill, crossfading between inactive ink and white as
  the fill passes underneath. At `45rem` and up the rail switcher is circular
  group-logo bubbles: the logos stay fixed and the active ring (`.site-fill`
  on the bubble) appears immediately on the selected bubble with no travel
  animation.
- **The horizontal push survives only where the bottom bar exists.** Below
  `45rem`, Talk sits left of Blog in the bar, so a tab switch still pushes the
  page (`fwd` / `back`: outgoing 24px, incoming 32px, asymmetric on purpose)
  while `tabbar` stays put. Non-tab routes below `45rem` take the root
  press-and-lift with the tab bar pinned. A site switch uses the control-only
  marker choreography at every width instead.
- **Desktop pins the shell.** At `45rem` and up, `<html data-vt-route>` names
  the main plane + context rail (`.app-stage`) `vt-stage`, the left rail
  `vt-rail`, the header `vt-head` and the active rail marker `rail-mark`. The
  stage grid always spans the full area right of the left rail, so adding or
  removing the context rail (a Digest page, a thread, a blog post) keeps one
  stage box: the whole plane press-lifts together instead of squeezing the
  main column while the rail pops in from the root layer. The left rail and
  header are shown in their new state at once (opaque, no animation); the
  stage runs the press-and-lift.
  The active rail marker is one full-pill element inside the current rail
  item, so its nested named layer travels vertically from the old item's box
  to the new one while the active ink snaps — the same rule as the bottom bar.
  On Talk → Blog (`fwd`) the incoming stage lifts from below; Blog → Talk
  (`back`) it comes from above, matching the rail's vertical order. Digest
  tab switches use the same directional stage animation as Talk ↔ Blog (full
  stage width with the Digest right rail included). A site switch keeps the
  stage/head names but swaps both statically; only the site marker animates.
- **The bottom tab bar is a named layer** (`view-transition-name: tabbar`,
  animation disabled). Chrome stays solid while the screen under it changes, and
  it is why the push does not drag the bar along. The active tab's *ink* is a
  state change, so it lands at once — rule 2 applies to the chrome even
  mid-route-change.
- **The active tab marker is the one thing in the bar that travels.** It is a
  single `.tab-mark` element on the current tab's slot (`--i` of `--n`), not a
  pseudo-element of the active tab, because a pseudo-element cannot be a view
  transition layer. As a named layer it slides from the old tab's box to the
  new one (same size, so a pure translate); its two images are identical and
  must not crossfade, so only the group is animated. Nested inside the named
  bar, it is still its own snapshot — a named descendant is not painted into
  its ancestor's capture.
- **The gallery's filter tabs use the same marker without a view transition**
  (`.tabs-mark`, Gallery.svelte). That switch is a filter change, not a route
  change, so there is nothing to snapshot: the marker travels because the
  `--i` it is positioned from carries a plain CSS transition, on `--t-state`
  (a state change, not route motion) rather than `--t-view`. This is also the
  fallback path for `.tab-mark` in a browser without the API.

Two traps in that mechanism, both of which look like "the marker doesn't
animate":

1. A transition on a property that only *depends* on a custom property never
   starts — the dependent value is recomputed in one frame. `--i` is therefore
   registered with `@property` (`syntax: '<number>'`), and the transition is on
   `--i` itself; `left` follows it every frame. `--n` never animates and stays
   unregistered.
2. Do not double the easing: `transition: left var(--t-state) ease` expands to
   `left 0.15s ease ease`, which is invalid and drops the whole declaration.
   The token already carries its easing.

- **Blending is `normal`**, not Chromium's default `plus-lighter` pair: both
  snapshots are opaque, and plus-lighter brightens text at the midpoint of the
  fade.
- **A photo or video travels between its thumbnail and the viewer.** Clicking
  a picture in a thread, a gallery tile or a blog post — or a video's poster in
  a thread — opens the media viewer as a shared-element transition instead of a
  fade: the clicked element (the `<img>`, or the video's poster) is named
  `media` for the old snapshot, the viewer's current media (`.lb-cur` — an
  `<img>` or the `<video>`) takes the name over for the new one, and the
  browser morphs one box into the other. Closing the viewer morphs it back into
  the thumbnail it came from — unless the viewer was stepped away from that
  item, its thumbnail is gone, or the close came from a route change (Back, a
  deep link), which keeps the fade.

  Three things make that work, and each is a failure mode otherwise:

  1. **The name lives in exactly one element per state.** The source drops it
     inside the snapshot callback, before the viewer mounts; a duplicate name
     makes the browser drop the whole transition, and a dangling one (the
     thumbnail keeping it after close) would make the next open ambiguous.
     `lightbox.morph` tells the viewer to skip its own fade while the snapshots
     are the animation, and is cleared when the transition settles. It also
     adds `.lb.morphing`, which hides the desktop video's native controls for
     the duration — controls are part of the element's own rendering, so they
     would otherwise fly with the snapshot. Touch video controls are the
     lightbox-owned `.lb-vctl` bar, so they mount with the viewer and never
     depend on native-control initialisation after the morph.
  2. **The destination must be painted.** The viewer's element is sized by what
     it shows, so it has no box and no pixels at snapshot time until that is
     ready: a picture waits for the full file to decode, a video waits for its
     poster image (a `<video>` paints the poster and takes its size from it
     until metadata arrives) or, with no poster, for the video's metadata.
     Opening does that under a short budget (100 ms): a cached/local file is
     instant, a slow one opens the viewer without the morph rather than making
     the tap wait.
  3. **The morph is protected.** The history pop that follows closing the
     viewer parses the thread address again while the morph is still running.
     A route transition replaces a running one on purpose (the old snapshot is
     the live DOM, so a second click animates where the user just went), but a
     transition marked `protect` is never superseded — the no-op parse lands
     under it instead.

  The media's old/new images animate with our own `vt-media-in`/`-out`
  keyframes rather than the UA fade: Chrome also attaches an
  `-ua-mix-blend-mode-plus-lighter` animation to the pair, and only replacing
  the whole `animation` list removes it.

- **On the way back the media passes under the chrome.** A named element's
  snapshot is painted in the view-transition layer, above the page, so a
  thumbnail that sits under the header (or the tab bar) used to be drawn on
  top of it for the last frame and then pop beneath it when the transition
  ended. Closing sets `<html data-vt-media="close">`, which lifts the header
  into its own layer (`vt-head`), with the two strips that sit right under it:
  the blog post's reading-progress bar (`vt-progress`) and the gallery's
  filter-tab row (`vt-rows`). It orders the chrome groups above the `media`
  group with `z-index`s that work on the view-transition pseudo-elements (the
  tab bar is already `tabbar`). The
  ordering is close-only — on the way out the media stays above the chrome,
  because it is becoming the topmost thing on screen — and the chrome is
  opaque for the whole close, the way the tab bar already behaves, so there is
  no cross-dissolve between the app header and the viewer's top bar.

Hover/press and view transitions must not double up: a link that is both
pressed and navigated shows the press scale (starts on `pointerdown`, i.e.
before the route changes) and then the stage presses away and lifts — no
extra rules needed, but do not add a route-level animation *and* a
`transition:` on the same screen.

Svelte transitions stay for overlays (sheets, the lightbox, menus, the toast),
where the outgoing DOM is small and the animation is a real state change rather
than a page swap. All anchored popovers and context menus — both sort menus,
the member month picker, the message kebab, the feed/member row menu and
Display Settings — open and close with `scale` from their anchor corner via
`popoverScale()` (0.96 → 1 and opacity 0 → 1 over 110ms, the same ease-out
family as `--e-view`). A popover that hangs from a button grows out of it
instead of blinking in; `motionDuration` keeps reduced motion instant, as
everywhere else.

### Modal sheet / drawer transitions (4.1)

- All non-login/confirm `.sheet` cards use the shared `sheetFly()` helper in
  `lib/motion.svelte.ts`: at `≥45rem` right-side drawers (`InfoSheet`,
  `BlogFilterSheet`, `NotableFilterSheet`) fly on `x: '100%'`; below `45rem`
  bottom sheets (`InfoSheet`, `BlogFilterSheet`, `NotableFilterSheet`,
  `MobileMenuSheet`, `BlogMonthSheet`) fly on `y: '100%'`. Both open and close
  are `fly` over 240ms `cubicOut` at `opacity: 1`; the `.sheet` wrapper keeps
  its 120ms backdrop/card fade.
- Only `transform` animates: the card is already at its final width/height
  from the first frame, so charts/tables/chip grids never reflow per frame.
  The breakpoint is read per transition call, so crossing `45rem` between
  opens picks the current axis. Reduced motion collapses the duration to 0.
  `ConfirmSheet`, `Login` and `SearchPalette` keep their own treatments.

### Digest older-month arrival (6.8)

- `Notable.svelte`'s `Show older months` handler (`showOlderMonths`) is the
  only place that fills `arrivingMonths` (month key → 0-based stagger index).
  It reveals the next 4 months, marks them for one shot with `--arrive-i`, and
  clears the map after `220ms + (count - 1) * 28ms + 80ms` (also cleared on
  site switch/unmount). Initial load, month jumps, filter changes and 6.4
  restoration never set the marker.
- `.notable-month.arriving` runs the `notable-month-in` keyframes: opacity
  `0 → 1` and `translateY(6px) → 0`, `220ms var(--e-view)`, delay
  `calc(var(--arrive-i, 0) * 28ms)`, `animation-fill-mode: both`. The global
  reduced-motion rule collapses the keyframes if the OS preference flips
  mid-flight, and JS checks `prefersReducedMotion()` before adding the marker
  so reduced-motion users get no `arriving` class at all.
- After the DOM update (next `tick()`), the first newly revealed month is
  scrolled into view with `block: 'start'` (`behavior: 'smooth'` unless reduced
  motion) and `scroll-margin-top: 12px`, then its `h2.notable-month-head`
  (`tabindex="-1"`) receives `focus({ preventScroll: true })`. A polite
  `aria-live` status announces `Showed N older months, starting <Month Year>`
  so screen-reader/keyboard users continue inside the new content; the inline
  button remains after them while more pages exist. Focus-visible on the
  heading uses the accent outline. Related-post `<details>` keep the shared
  4.2 `.disc` height recipe and chevron timing unchanged.

### Digest typography & sticky month headings (6.11)

- Digest month headings lead the feed hierarchy: `.notable-month-head` is
  18px/1.25 at weight 700 in `--accent-ink`, `.notable-headline` is
  16px/1.35, `.notable-summary` is 13.5px/1.6, citation titles stay 13px, and
  `.notable-month-count`, `.notable-kind`, `.notable-significance`,
  `.notable-date`, `.notable-post-date` and citation meta are 12px;
  `.notable-related-toggle` and `.notable-more` are 12.5px. No colors/pills or
  card structure change (6.12 owns those); tabular numerals stay on dates and
  counts and nothing drops below 5.3's 11px floor.
- The month heading is sticky within its own month (`position: sticky;
  top: 0; z-index: 1`) with `margin: -6px 0; padding: 6px 0` so its layout
  height is unchanged, plus an 88% canvas wash and 10px backdrop blur so cards
  passing underneath stay legible. The next month heading pushes it out; 6.8's
  `scroll-margin-top` landing pad and focus-visible outline are unchanged.

### Native disclosures & anchored popovers (4.2)

- **One disclosure recipe.** Every accordion panel is a native
  `<details class="acc">`, with a `<summary>` trigger and its body wrapped in
  `.disc > .disc-inner` (MemberDigests Career facts / Profile / Monthly digest,
  BlogFilterSheet generations, BlogPostRail's month calendar, Notable related
  posts, and NotableRail Kinds / Months). `.disc` is `display: grid;
  grid-template-rows: 0fr` and transitions to `1fr` when the parent
  `<details>` is open, using `--t-disclose` (180ms) and `--e-disclose`
  (`var(--e-view)`); chevrons share the same timing. `.disc-inner` clips with
  `min-height: 0; overflow: hidden` and delays `visibility: hidden` until the
  close finishes; the closed wrapper is marked `inert` so its links/buttons
  stay out of focus and the accessibility tree. Inside
  `@supports selector(::details-content)`, `details.acc::details-content`
  keeps content rendered (`content-visibility: visible; block-size: auto;
  overflow: visible`) so the closing transition can run in every browser that
  supports the pseudo-element; older engines fall back to the native instant
  hide. Reduced motion collapses the grid/visibility transitions to instant.
- **BlogFilterSheet's two controls per row** keep the native summary as the
  disclosure title and place the tri-state checkbox button beside it (absolute
  in the corner with summary padding to clear it); `Expand all` / `Collapse
  all` and search drive the details `open` state together, and the modal focus
  trap skips `[inert]`/hidden chip controls.
- **One popover recipe.** `popoverScale()` in `lib/motion.svelte.ts` returns
  `{ start: 0.96, opacity: 0, duration: motionDuration(110) }` and is used by
  `#blog-sort-menu`, `#blog-member-sort-menu`, `.month-panel`, `.msg .menu`,
  `.row-ctx` and `.display-settings`. `transform-origin` lives on the panel:
  `top right` for sort menus, the month popover and the message kebab;
  `bottom left` for Display Settings; `top left` at the pointer for `.row-ctx`.
  `openCtx()` records the clamped edge corner in `ctx.origin` (top/bottom ×
  left/right) so a menu near the viewport edge grows from the visible corner
  instead of from off-screen. The message kebab replaces its 90ms fade; the
  member sort menu and row menu gain the same transition they were missing.

### Loading, refresh & failure states (4.3)

- **Cold load** shows four `.blog-post-row.is-skel` cards in the real card box
  (106px thumb, title/lead lines), a `.blog-count-strip.is-placeholder` with
  hidden action pills preserving the strip height, and a `.skel-pager` footer;
  the `MemberDigests` slot shows a matched-height facts/profile/timeline
  skeleton (extra wrapped meta line on phones) with `aria-busy` on the slot.
  Skeleton shimmer fades `--bubble`/`--ink` mixes over 1.35s; everything is
  static under reduced motion. Rows/status swap in place without a container
  fade or slide.
- **Stale-while-revalidate** refreshes keep the previous rows, count strip,
  pager and chrome mounted only when the list identity is unchanged (same
  member, or same site + feed sort); member/site changes show skeletons. Rows
  dim to 55% opacity (`--t-state`, no `pointer-events`/cursor change, still
  clickable) while a 3px `.load-bar` under the sticky chrome sweeps a 38% accent
  segment (1.05s ease; static 35% bar under reduced motion). The count strip
  keeps the loaded page's range and adds a muted `· Updating…` suffix; on
  phones the compact summary drops its read fragment while updating so the
  strip fits 360px. The pager keeps the old current marker during flight and
  on a pager-triggered settle moves focus to the new `.pg-num.cur`
  (`tabindex="-1"`, `preventScroll`) so focus stays in the pagination
  landmark while the list scrolls to the top. Clearing the month chip hands
  focus to `.month-trigger` (desktop) or the header calendar button (phone).
- **Empty and error** are explicit: empty shows `No posts yet.` / `No posts in
  YYYY.MM.` with `aria-busy` cleared; a failed refresh keeps the old rows under
  an inline `.stale-alert[role="alert"]` banner (accepted one-time banner
  height shift) with **Retry** targeting the failed page; a cold failure shows
  the alert alone. Retry replays the failed request and clears the banner on
  success. Empty or failed digest payloads collapse the reserved slot through
  the shared `.disc` grid-row transition (180ms `--e-disclose`) with a
  compensating bottom-margin tween, then unmount it with no persistent line.
- **Announcements:** each screen's polite `role="status"` region speaks
  `Loading posts`, `Refreshing page N` / `Refreshing posts`, then
  `Page N of M, K posts` (or the empty message); `aria-busy` is only on
  `.rows-region` / `.digest-slot`, not on the live region.

### Lightbox slide settle (4.4)

- The slide carousel's `.lb-track.settle` CSS transition (260ms `--e-view`
  transform) is paired with `ontransitionend` on the track instead of a fixed
  JS timer. The handler accepts only `e.target === trackEl` and
  `e.propertyName === 'transform'`, so bubbled zoom `img.zanim` transitions and
  non-transform events cannot commit early.
- Each settle arms one named 400ms fallback (`SETTLE_FALLBACK_MS`, longer than
  the CSS transition) and bumps a settle token. `transitionend` and the
  fallback both call the same token-checked `finishSettle`; the first clears the
  timer, flips the index once, and the loser is a no-op. A new settle clears
  the previous timer.
- While `settling`, `step()` queues each click/keypress in `pendingSteps`; after
  a flip, one queued step starts on `requestAnimationFrame` so Svelte has
  rendered the new neighbours and reset `dragPx = 0` before the next settle.
  Queued steps re-check the list bounds (clamped ends drop out without
  blocking later queued steps).
- Closing or unmounting mid-settle cancels the fallback timer and queued rAF,
  clears the queue, and bumps the token, so no late `stepLightbox` mutation can
  land. Reduced motion keeps the synchronous `dragPx = target; flip()` path
  with no `.settle` class, no transitionend wait and no timers; a preference
  flip mid-flight collapses the transition and commits via transitionend or
  the fallback. Touch drag/flick thresholds, swipe-down dismiss, zoom, keyboard
  arrows and clamped ends are unchanged; the separate dismiss/zoom timers are
  out of scope.

### Card surfaces, canvas & interactive hover (5.1)

- The app canvas uses `--canvas` (`#f9f9fb` light / `#121216` dark; `--page` is
  a legacy alias) across `.screen`/`.col`, `.blog-chrome`, `.blog-count`,
  `.searchbar`, `.sites`, `.tabs-row` and the desktop `.phone` base; the left
  and right rails and `.tabs`/`.sel-bar` use `--bar` (`#f2f3f7` / `#19191f`).
  Popovers, sheets and menus keep `--raise`; search palette panels and the
  month sheet use `--raise`.
- Elevation comes from `--surface` (`#ffffff` / `#1c1c22`), crisp `--line`
  (`#e5e7ed` / `#2e2f38`), `--surface-shadow` (`0 1px 2px…`) and rounded
  surfaces on `.blog-post-row`, `.facts-panel`/`.card-panel`/`.digest-panel`,
  `.notable-storyline`, `.rail-card`, `.bp-nav-btn`, `.blog-pager .pg-btn`/
  `.pg-num`, `.search-trigger`, `.rail-cal-panel`, `.rail-prefs-btn` and the
  mobile Menu groups. `--bubble` stays reserved for `.bubble`/`.bubble-en` and
  subtle pills/chips/buttons (month/timeline chips, `.mark-all`, compact
  triggers, menu hover rows, rail action pills); placeholders use `--ph`.
- Only interactive cards hover: `.blog-post-row` and `.bp-nav-btn` take
  `--surface-hover-bg` (`--ink` mixed 6% light / 12% dark into `--surface`),
  `--surface-hover-border` (accent-ink mixed into `--line`), and
  `--surface-hover-shadow` (light `0 5px 16px…`; dark adds a 1px accent rim and
  `0 8px 22px rgba(0,0,0,.55)`), with no translate. Static digest panels,
  storylines, rail cards and calendar panels have no card hover — inner links
  and buttons keep their own feedback. Selected rows keep the accent
  outline/tint on the card surface; pager circles use `--surface` + border and
  keep the accent fill for the current page; search hits stay flat rows
   on the canvas.

### Typography floor, font stack & tabular numerals (5.3)

- `body` (and the `<noscript>` fallback) uses the Latin-first stack
  `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI Variable',
  'Segoe UI', 'Inter', Roboto, 'Helvetica Neue', Arial, 'Hiragino Sans',
  'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Meiryo', 'Noto Sans JP',
  sans-serif`. Latin labels/digits resolve to the OS UI face; CJK glyphs fall
  through to Hiragino Sans / Yu Gothic UI / Noto Sans JP. No webfont is
  bundled; monospace `kbd` hints (`.kbd-hints kbd`, `.sp-esc`, `.sp-keys kbd`)
  sit at the 11px floor too.
- Every former sub-11px declaration is raised to **11px** for compact caps,
  badges, dates, counts, controls and chart labels, or **12px** for readable
  meta/prose/notes (rail notes/links, Digest meta/stats, notable angles and
  related toggles, Display Settings hints). Highlights: `.rail-cal-n` 8.5→11,
  search `.hit .badge`/`.sim` and Info `.tlabel` 9→11, `.rail-card h3` 10→11,
  `.rail-note`/`.rail-link`/`.rail-btn` 10.5→12/11.5. Existing 11–11.5px
  labels stay put. Interaction rules are unchanged — no hover/press vocabulary
  moved, and keycaps stay keyboard hints.
- `font-variant-numeric: tabular-nums` is applied to dates/timestamps, unread/
  read/count badges, calendar numbers, percentages, rail/Digest/search stats
  and Info chart/table values; prose numbers stay proportional. Pager numbers
  and Digest filter counts already had it.
- Geometry: `.rail-cal-grid button` `min-height: 32 → 38px` (gap 2px, padding
  4px 2px); `.rail-cal-count`/`.rail-nav-count`/`.rail-conv-count`/
  `.head .cal-badge` pills grow 1–2px; InfoSheet chart gutter `38 → 48px`
  (`.tlabel` width 44px, `.grid` left −48px, `.xlabels` height 16px,
  `.ycount` padding 3×6px). The MemberDigests skeleton's phone wrapped-meta
  margin matches the new 12px/1.5 line box so the reserved digest slot keeps
  zero settle shift.

### Icons, sizing & hover/press (5.4)

- Every UI icon is now an inline stroke SVG from `lib/icons.ts` (no Font
  Awesome CSS, webfont or dependency). The 8 new paths (`angles-left/right`,
  `comment-dots`, `images`, `volume-*`) and 3 reused ones (`back`,
  `forward`, `xmark`) inherit `currentColor`; `icon()` adds
  `aria-hidden="true"`. The existing filled `mute` badge on silent Gallery
  videos is intentionally unchanged.
- Sizes replace the old `.fa-solid` font-size overrides: header icons 20px
  via `.head .ic svg`; `.bp-nav-btn svg` 14px; `.blog-pager .pg-btn svg`
  14px (12px compact); `.sel-bar .sel-x svg` 16px; `.vol-toggle svg` 14px.
  Hover/press feedback is unchanged — the post-nav chevron nudge now targets
  `svg`, pager/selection/volume keep their circle/tap scales, and header
  icons keep the site overlay wash/focus ring.
- VoiceMsg volume states remain thirds: speaker + ✕ (muted), 1 wave
  (low), 2 waves (medium), 3 waves (high); `volIcon` now returns icon keys
  consumed by `{@html icon(volIcon)}` rather than FA classes.

### Scrollbars, hit band & coverage (5.5)

- `Scrollbar.svelte` is the only scrollbar on every vertical scroll surface
  at all widths; native scrollbars stay hidden. The 32px inboard `.sb-hit` is
  removed everywhere (DOM + CSS): the 14px `.sb-rail` remains the hover
  track click-jump target on screen rails, and the 5px thumb (7px on
  hover/drag) is the sole drag target on both screen and nested rails. Fade
  timing is unchanged (1.1s desktop idle, 3.2s touch); nested rails stay quiet
  on mount unless `flashOnMount` is passed (desktop right rails and the
  conversation list do).
- Converted native scroll surfaces: desktop right rails (`App.svelte` wraps
  each responsive aside content in `.rail-right-scroll` + nested `Scrollbar`),
  left-rail conversation list (`.rail-conv-wrap`, `padding-right: 8px` for the
  rail), SearchPalette results (`.sp-results-wrap`), NotableFilterSheet
  `.dfs-body` (`.dfs-scrollwrap`), every dialog sheet body via
  `.card.sheet-scrollcard` > `.sheet-scrollwrap` > `.sheet-scroll` (Info,
  Mobile Menu, Login, Confirm, Month) with the sheet padding moved onto the
  inner scroller, and the Lightbox full-caption dialog (`.lb-cap-full-wrap`,
  with light `--sb-thumb` overrides on the dark `.lb` scrim). Horizontal chip strips
  (`sp-scopes`, `digest-timeline-chips`) hide their native bars; native thin
  declarations were removed from the rails.
- `MobileMenuSheet`'s close button sits above the wrapped content
  (`z-index: 3`) so it stays clickable; InfoSheet's close remains pinned in the
  wrapper. `.msg .menu-anchor` / `.msg .translate` z-index 30 and
  `.jump-bottom` 31 are deliberately left in place for now (originally for the
  hit band; harmless after its removal). `screenEdge` remains for Digest's
  main-plane rail.

### Thread message grouping & kebab actions (5.6)

- Consecutive Talk messages group only when they fall in the **same local clock
  minute** (`isSameMinute`; compare minute buckets, not a 60-second gap). Day
  separators, the `New` divider and the start of the visible list break a
  group; grouping is computed over the visible blocks in `Thread.svelte`.
- A group start keeps the 52px avatar and `.who-row` (`Name  timestamp  ★?
  ···`). Follow-ups (`.msg.grouped`) drop the repeated avatar/header, align to
  the bubble column (`padding-left: 74px`) and tighten to a 6px gap
  (`.msg.group-tight`); the last row gets the normal 20px `.msg` margin. A
  deep-linked follow-up keeps the alignment inside the `.linked` band.
- **The kebab menu is unchanged and remains on every message — hidden by
  default** (the direct-copy-button prototype idea was dropped). Group starts
  render `messageMenu` in the header `.who-row`; grouped follow-ups place the
  same snippet in `.msg-overlay-menu`, absolutely positioned at the bubble's
  top-right. All message kebab triggers share the same 30px circular surface
  chip (border + soft shadow, 44×44 hit area via `::after`), in header or
  overlay. Every
  `.msg .menu-anchor` starts hidden (`opacity: 0; pointer-events: none`, so no
  layout shift and no visible buttons at rest). On hover-capable pointers
  (`@media (hover: hover)`) row hover reveals the trigger; keyboard
  `:focus-visible` reveals it via `:has(.kebab:focus-visible)`; touch opens the
  same one-item `copy link` popover on a 500ms long-press (cancelled by >10px
  pointer movement/scroll), suppresses the release click so a long-pressed
  photo/video doesn't also open the lightbox, and blocks the native context
  menu while long-pressed/open; `.menu-open` shows the trigger + menu while
  open. The popover keeps the 110ms `popoverScale()` animation, 900ms
  `copied!` state and Esc focus return.
- Follow-up favourites sit in the empty avatar gutter
  (`.msg-followup-fav`), not in the bubble flow. Bubbles therefore keep the
  group-start width (300px at 390px) with no wrapped action row or
  `.bubble-content` width workaround; pictures/videos/voice group like text and
  keep captions/translation chips in their normal positions.
- Translation blocks stay attached to their own message inside the group:
  `Message.svelte` wraps `.bubble-row` + `.bubble-en` in `.bubble-stack` (so
  the 文A chip still holds the original bubble's bottom-right corner and the
  chip never moves when the translation appears). `.bubble-en` is inset 14px,
  sits only 3px below the original bubble (vs the 6px same-minute group gap),
  uses a `4px 14px 14px 14px` radius with a subtle `--line` outline on a
  slightly lifted `--bubble`/`--surface` mix, and draws an L-shaped accent
  elbow (`::before`) from the original bubble's bottom-left to the
  translation's left edge. Each message keeps its own translation; no new
  animation was added.
- Group starts use the same hide-at-rest / hover-focus / long-press rules on
  their header kebab; media lightboxes and deep-link scrolling are unchanged.

## Verifying

`./deploy.sh` ships what is committed: CI builds the images from the pushed
commit, so an uncommitted CSS tweak is not in the build you are looking at. The
viewer has no visual-regression suite, so the check
is visual: one pass in light and dark, one at the 430px floor, and one with
`prefers-reduced-motion: reduce` (the transitions collapse, the states must
still read). The runbook's CDP recipes cover the headless route — note that
headless Chrome itself reports `reduce`, so emulate `no-preference` there to
see the route transition at all (runbook §5.16).
