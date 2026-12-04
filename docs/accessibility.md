# Accessibility & usability tracker

Tracked list of concerns found in a code-level review of the viewer
(`viewer/src`). Not a WCAG conformance claim — a working backlog, ordered by
impact. Each item records where the problem lives, why it matters, and the
shape of the fix.

**How to use:** tick an item in the same commit that fixes it (add the short
commit hash). Keep the wording of unticked items stable so future commits can
reference the IDs. File references are by component/rule name; exact line
numbers drift as items land.

**Baseline:** audited against commit `c07f873` (before the first fix).
**Method:** static review of components, `app.css`, `index.html`,
`lib/actions.ts` and the blog-HTML pipeline, plus targeted headless-Chrome
checks against the built bundle. No automated a11y tooling was in the repo
at baseline — M13 added the Playwright/axe suite.

## Status

| Group | Done | Total |
|---|---|---|
| High impact (H) | 7 | 8 |
| Contrast (C) | 0 | 1 |
| Medium (M) | 12 | 13 |
| Low / polish (L) | 7 | 9 |

Partially addressed so far: **H3** (only the arrow-key scoping landed; the
touch/zoom UI was tried and reverted), **C1** (the fill/ink split landed; the
header gradient and login gate keep their official white text by choice),
**L1** (the kebab now meets the 24px target; the other small targets remain).

**Next up:** L9 — zoom/pan have no path-free pointer alternative. M12 is
parked at your request.

Legend: `[ ]` open · `[~]` partially addressed · `[x]` done.

---

## High impact

### [x] H1 — The main scroll area is not keyboard reachable
- **Where:** `app.css` `.screen` (the scroll plane), `App.svelte` view switch,
  all screen components.
- **Problem:** `.phone` is `overflow:hidden`, so the document never scrolls;
  each view scrolls its own inner `.screen`. Nothing focused it, so after an
  in-app navigation focus fell back to `<body>` and arrows / PageUp /
  PageDown / Space scrolled nothing until the user tabbed into a control.
- **Fixed in `9075353`:** every `.screen` is `role="main" tabindex="0"` and
  `screenFocus` (`lib/actions.ts`) focuses it on mount with `preventScroll`.
  Arming happens after App's initial route flush so page loads don't steal
  focus or paint a ring. `.screen:focus-visible` gets a 2px inset `--ink`
  outline (3:1 on the desk in every site theme).
- **Verified:** fresh load → focus `body`; member click / Back → focus on the
  new screen; plane scrolls while the document does not; thread still opens
  at its newest message; SearchScreen's autofocused input still wins.

### [x] H2 — Lightbox has no dialog semantics or focus management
- **Where:** `components/Lightbox.svelte` (root `.lb` div), `app.css` `.lb`,
  `App.svelte`, `lib/store.svelte.ts`.
- **Problem:** rendered as a bare `<div>` — no `role="dialog"`, no
  `aria-modal`, no initial focus, no focus trap, no focus restore on close.
  Tab walked the thread and tab bar behind the overlay. Closing a deep-linked
  lightbox left focus on `<body>`, so keyboard scrolling stopped again.
- **Done:** the root is `role="dialog" aria-modal="true"` with a label and
  `tabindex="-1"`; it takes focus on mount; `onDialogKey` traps Tab (wraps at
  both ends); slide changes are announced through a polite `role="status"`
  region. App puts `.phone` `inert` while the viewer is open and
  `restoreLightboxFocus` returns focus to the captured opener (or the view's
  scroll plane when the opener is gone) — run from the App effect, so it
  happens at close time rather than when the fade-out eventually ends.
- **Verified:** open → focus on the dialog, background inert; Tab wraps at
  both ends; Esc/✕ close → inert removed, focus back on the media button;
  deep-linked `#/media/...` load → close lands on the thread's `.screen`.

### [~] H3 — Lightbox navigation is swipe-only on touch; arrows are hijacked
- **Where:** `lib/actions.ts` `keynav`, `Lightbox.svelte`, `app.css`.
- **Problem:** on any coarse pointer the only way to step items is a swipe —
  no buttons for users who can't perform the gesture. `keynav` also
  `preventDefault`ed arrows globally, so a focused video/audio control and
  the carousel both reacted; it even swallowed caret movement in text fields
  (Login).
- **Done (keyboard scoping only):** `keynav` leaves arrows to a focused
  form/media control and modifier chords, and only `preventDefault`s when it
  acts. The desktop edge chevrons stay exactly as they were; H2's status
  region announces slide changes.
- **Tried and reverted (`2933e69`):** always-visible 44 px arrow chips on
  every pointer type plus a top-bar zoom toggle. They overlapped the photo
  and hurt the normal viewing experience — both were removed so the image
  stays unobstructed.
- **Remaining:** touch users still navigate by swipe only (no tappable
  stepping), and zoom / pan have no non-gesture alternative (see L9).
- **Verified:** ArrowRight on a focused `<video>` does not step; arrows still
  step at fit; desktop chevrons are unchanged; Tab trap / focus restore from
  H2 still work with them.

### [x] H4 — Voice volume slider is hover-only; mute hidden on touch
- **Where:** `app.css` `.vol-wrap` / `.vol-pop` / `.vol-slider`,
  `VoiceMsg.svelte`.
- **Problem:** the popover only opened on `:hover`, and `visibility:hidden`
  also removed the slider from the tab order — keyboard users could not reach
  a control mouse users got. On coarse pointers the whole `.vol-wrap` was
  `display:none`, mute included.
- **Decision:** no duplicate volume slider on touch — the device's media
  buttons own the level, and play/pause already satisfies WCAG 1.4.2. The
  finding narrows to the keyboard gap plus a mute escape.
- **Done:** `.vol-wrap:focus-within` opens the popover, so Tab from the
  speaker button reaches the slider; both controls have explicit `--ink`
  focus rings. Coarse pointers now hide only the popover — the speaker button
  stays. It always restores sound from a silent state (`muted`, or a zero
  volume persisted from another input mode), using 0.8 when the slider sits
  at 0, with the label/icon following.
- **Verified:** desktop: focus speaker → popover visible → slider focused
  with a 2 px ring → blur hides it; zero-volume click → 0.8, unmuted. Touch
  emulated (`blink-settings`): `.vol-wrap` visible, `.vol-pop` hidden, same
  escape works.

### [x] H5 — Focusable but invisible blog row checkboxes
- **Where:** `app.css` `.blog-post-row .row-check`; `Blog.svelte`,
  `BlogMember.svelte`.
- **Problem:** `opacity:0; pointer-events:none` kept the checkbox focusable:
  the tab stop and its `:focus-visible` ring both painted at opacity 0.
- **Done:** the checkbox reveals itself on `:focus-visible` (opacity 1,
  pointer-events back, 2 px `--ink` ring). It deliberately stays in the tab
  order — these checkboxes are the only keyboard path into selection mode, so
  removing them until hover/selmode would remove keyboard selection — but a
  sighted keyboard user now sees each control as it takes focus.
- **Verified:** real member list (25 rows): rest opacity 0; focus opacity 1,
  solid 2 px `--ink` ring at 24×24; toggling shows the selection bar and
  marks the row.

### [x] H6 — Blog post images only opened the lightbox via pointer
- **Where:** `BlogPost.svelte` (image-tap effect), `app.css` `.blog-post`.
- **Problem:** images only got a click listener; they are not focusable and
  have no control semantics, so keyboard and AT users could not open any post
  image at all.
- **Done:** each standalone image is wrapped in a real `<button type="button">`
  (no role hacks, no layout change — the button hugs the photo, which keeps
  its margins) labelled `画像を開く / open image N of M`. Tab reaches it,
  Enter/Space opens the shared lightbox, and the modal's focus restore lands
  back on the image. The rare upstream image-only link (dead hosts are already
  unwrapped by `normalizeBlogContent`) keeps its `href`: plain click/Enter
  opens the archived viewer, ctrl/meta/shift-click still follows the link.
- **Verified:** real posts (3 images → 3 buttons, labels/count correct; an
  inline `width:844px` image still fits the 394px column); focus ring is a
  2 px `--ink` outline; click opens the viewer at the right index; Esc returns
  focus to the image; on the two official-page image links, a plain click
  opens the viewer and the page does not navigate.

### [x] H7 — Search fields navigated the app on focus
- **Where:** `Home.svelte`, `Blog.svelte`, `BlogMember.svelte` search inputs
  (`onfocus` switched to the search view), `App.svelte` query-clearing effect.
- **Problem:** tabbing to the field teleported the user to another screen and
  unmounted the field under focus — unpredictable Tab order for keyboard/AT
  users, and a trap for anyone just passing through.
- **Done:** the three bars now open the search screen when the user actually
  types (or presses Enter with a non-empty query). Typing is the intent; Tab
  or clicking the field just focuses it, and Tab can move on. The shared
  guards live in `lib/searchField.ts`: input during an IME composition is
  ignored (navigating would kill the composition — the committed event that
  follows opens the screen), and Enter during composition (incl. legacy
  keyCode 229) is the IME's commit key, not a submit.
  The App effect that clears the shared query on scope changes now leaves the
  query alone when a search screen is entered from a non-search bar — that
  query is the gesture that opened it. Leaving search still clears it, and
  scope→scope switches still clear.
- **Verified:** focus (and composing input) keeps the field mounted; a
  committed character opens the screen with the query carried and the search
  input focused; Back clears it; bare Enter does nothing; same for the blog
  directory (`#/blog-search`) and a member's list (`#/blog-member-search/…`,
  scoped placeholder correct).

### [x] H8 — Search inputs triggered iOS page zoom on focus
- **Where:** `app.css` `.searchbar input` (14.5px) — all three screen search
  bars and the search screen's field share the rule.
- **Problem:** iOS Safari zooms the page when a focused text field is under
  16px. The login and filter-sheet inputs were already 16px for this reason;
  the search bars were the odd ones out.
- **Done:** 16px. Keyed to the field's font size rather than a coarse-pointer
  media query: a tablet with a trackpad can report `hover` while still
  zooming on a finger tap, and the login/filter-sheet floor is 16px anyway.
- **Verified:** computed size 16px and height 43px on the home, search and
  member-list bars; placeholders still fit the 430px column (no clipping).

---

## Contrast

### [~] C1 — Sakurazaka/hinata accent + chrome tokens fail AA in the light theme
- **Where:** `app.css` tokens (`--accent`, `--section`, `--tab-ink`,
  `--pill-ink`) and the places that use them as text (`.cell .nm`,
  `.blog-card .nm`, `.bp-title`, `.tabs button.on`, `.tabs-row button.on`,
  unread badges, `rd-chip`), plus white on the header gradients.
- **Measurements (computed from the baseline tokens):**

  | Usage | Ratio | Needs |
  |---|---|---|
  | `--section`/`--accent` text on white — sakurazaka `#de8fa9` | 2.44 | 4.5 |
  | same — hinatazaka `#5bb2e5` | 2.35 | 4.5 |
  | inactive tab bar `--tab-ink #b4b4b9` on `--bar` | 1.95 | 4.5 |
  | inactive tab bar, dark theme | 3.70 | 4.5 |
  | inactive site pill `#7c7c82` on `#f1f1f4` | 3.68 | 4.5 |
  | white on sakura header gradient (`#e8aabc` → `#d37c95`) | 1.93–2.96 | 3.0 (large) |
  | white on hinata header gradient (`#7cc2ee` → `#45a0d8`) | 1.94–2.89 | 3.0 (large) |
  | white on unread badge / `rd-chip` (`--accent`) | 2.35–2.44 | 4.5 |
  | nogizaka accent `#9c2fb5` on white | 6.02 | 4.5 ✓ |

  The baseline's "dark theme passes" was wrong for nogizaka: its accent
  `#9c2fb5` is 2.91:1 as text on `--page` in the dark theme.
- **Done — the fill/ink split, with every official fill and gradient left
  exactly as-is:**
  - `--accent-ink` is the text/link colour: sakura `#b04a68` (4.69:1 on the
    worst light surface, the bubble), hinata `#0f6ea6` (4.97), nogizaka
    unchanged `#9c2fb5`. The dark theme keeps the bright accents; nogizaka's
    dark ink is a lighter orchid `#c77de0` (6.21:1).
  - `--on-accent` is the foreground for the non-count accent/badge FILLS:
    `#1c1c1e` on the two pastel sites, white on nogizaka (6.1–7.3:1 on the
    fills). Applied to jump-to-newest, `% read` chips, the current pager
    number, primary selection/filter buttons, the voice play icon, the
    selected-row check and the search `SIM` chip. **Count numerals** (site
    selector, home avatar and blog-card unread counts) and the selected site
    pill's label keep the official white by request.
  - Inactive chrome: `--tab-ink` `#6d6d73` light / `#8e8e96` dark,
    `--pill-ink` `#6b6b71` (4.7–5.0:1).
- **Still open (deliberate, brand fidelity):** white title/icons on the
  sakura/hinata header gradients (1.9–3.0:1), white text on the login gate's
  official solid (2.44:1), the selected site pill's white label (2.44:1) and
  the white count numerals on the pale badges (2.3–2.6:1). Dark variants were
  mocked and rejected in favour of the official app look; closing these needs
  dark ink or a scrim. The inactive site labels keep the darker AA ink.
  Nogizaka's header/badge already pass.
- **Verified:** computed colours from the built bundle for all three sites in
  both themes — accent text 4.69–6.02 on white/card/bubble surfaces; dark ink
  non-count foregrounds on the pastel fills 6.1–7.3; inactive tabs 4.84/4.98;
  inactive site pills 4.70 (the selected label and count numerals are the
  white exceptions above); the official fill tokens unchanged. Screenshots in
  both themes.

---

## Medium

### [x] M1 — No state semantics; active tab bar state is colour-only
- **Where:** `TabBar.svelte`, `Home.svelte` + `Blog.svelte` site pills,
  `Gallery.svelte` `.tabs-row`, `BlogFilterSheet.svelte` bulk toggles.
  Only `BlogPager.svelte` used `aria-current`.
- **Problem:** active/locked/selected state was a CSS class; AT couldn't tell
  what was current. The bottom tab bar marked the active tab with colour alone
  (`.tabs-row` at least draws an underline).
- **Done:** the active Talk/Blog tab now carries `aria-current="page"` and a
  26px bar on the tab bar's top edge as a non-colour marker. Site pills on
  Home and Blog expose `aria-pressed` inside a named `role="group"`; the
  gallery media filters, the selected gallery voice row and the filter
  sheet's bulk toggles do the same. `BlogPager` already had `aria-current`.
  The sort popovers stay as-is — their `role="menu"` pattern is M7.
- **Verified:** computed DOM — home `Talk` current with a 3px marker, active
  site pressed; gallery `All` pressed, clicking `Voice` then a row makes only
  that row `aria-pressed="true"`; the filter sheet's `Hide graduates` flips
  `false → true` and hides the targets. No visual regressions in the tab bar.

### [x] M2 — Locked tabs are unexplained and unreachable
- **Where:** `TabBar.svelte` + `app.css` `.tabs button.locked`.
- **Problem:** `disabled` plus `pointer-events:none`: the `title` explanation
  couldn't be hovered and disabled buttons were skipped by keyboard/AT.
  "News" was permanently dead; "Info" only explained "login to view the talk
  archive" via title.
- **Done:** News is real — it opens the group's official news list for the
  current month (`dy=yyyyMM` in **JST**, filled at click time) in a new tab.
  Per-site URL templates live in `archive.config.json` (`news`). The `ima`
  parameter is a cache/version tag the news route ignores: `0000`, `5330` and
  an absent value return the same page and headers (the pages stamp their own
  fixed value on their links), so all three sites use `ima=0000`. The tabs
  that remain locked are focusable buttons with `aria-disabled`, their
  `title` tooltip, and an `aria-describedby` pointing at a visually hidden
  reason ("no blog archive…", "no official news link…", "no official site…",
  "login to view the talk archive"); clicking is a no-op and
  `pointer-events:none` is gone. Config with no `news`/`official` link simply
  leaves that tab locked.
- **Verified:** `lib/news.test.ts` pins the JST month boundary (15:00Z =
  Tokyo midnight) and zero-padding; in the built app all three sites' News
  button opens the right URL with `dy` = the current JST month and is not
  disabled. Locked tabs don't occur in the current config (every site has a
  blog, news and official URL), so the local check covers the focusable
  branch via the markup only.

### [x] M3 — No skip link; landmark and heading semantics are thin
- **Where:** `App.svelte` + all screens. **Partially fixed by H1:** each view's
  scroll plane is now `role="main"` with `id="main"`.
- **Problem:** there was no skip-to-content link; `<nav class="tabs">` was
  unlabeled; deep screens used `<span class="title-left">` instead of `<h1>`
  (Blog directory, Thread, Gallery, Search), so heading navigation skipped
  the screen title.
- **Done:** a first-tab-stop skip link (bilingual, off-screen until focused)
  focuses the active scroll plane, so arrows/Page keys work immediately. The
  bottom nav is labelled "Sections". The four span titles are now `h1`s; Home,
  BlogMember and BlogPost already had one, giving exactly one `h1` per view.
  Search's "exact matches / related" group labels are `h2`s under it. CSS:
  `.head .title-left` gained `margin-left: 0`, since `.head h1`'s
  `margin: 0 auto` would otherwise centre the left-aligned titles.
- **Verified:** first Tab lands on the skip link (top -66px → 8px on focus);
  Enter focuses `#main`; every view has one `h1` with the expected text
  (Talk / Blogs / member name / Search / "member — Media"); `#main` appears
  exactly once; nav label is "Sections". Headers render unchanged: the
  Thread and Blog titles stay left, Home stays centred.

### [x] M4 — Vague or duplicated accessible names
- **Where:** `Gallery.svelte` tiles ("開く / open", "play voice message"),
  `Message.svelte` ("open photo", "play video"), blog card images
  (`alt={b.name}` duplicates the adjacent visible name), `Lightbox.svelte`
  (all media `alt=""`).
- **Problem:** gallery tiles were indistinguishable by name; duplicate alt
  text repeated the name; media content had no textual fallback.
- **Done:** gallery tiles name the action, their position in the filtered
  list, the member and the stamp (`open photo 3 / 58 — … — 9/26/2026 2:44`);
  the voice rows add duration. Message photo/video buttons include the member
  and message stamp, and the voice bubble's play/pause includes its stamp.
  Avatars whose name is already adjacent text are `alt=""` (home cells, blog
  cards, filter-sheet chips). The lightbox's current picture gets a type
  fallback (`写真 / photo`, or `ブログ画像 / blog image` for blog images),
  the `<video>`/`<audio>` get names, and neighbour stills stay decorative —
  the live region announces the current item.
- **Verified:** gallery 58/58 buttons labelled, 58 unique; voice rows name
  position/stamp/duration; thread photo/video and voice buttons carry the
  member+stamp; blog cards and home cells expose no duplicate image alt; the
  lightbox's current image reads `写真 / photo` while neighbours are `alt=""`
  and the status region still announces `1 / 49 · picture · date`.

### [x] M5 — `aria-label` on role-less elements is ignored
- **Where:** `<span class="rd-dot" aria-label="unread">` in `Blog.svelte`,
  `BlogMember.svelte`, `SearchScreen.svelte`; `<div class="chart"
  aria-label="posts per year">` in `InfoSheet.svelte`.
- **Problem:** a generic element has no role for the label to name, so AT
  dropped it. (The `.sr-only` utility that H2 added did not exist when this
  item was filed.)
- **Done:** each unread dot now contains real hidden text (`未読 / unread`),
  which joins the row/link name; the `aria-label`s are gone. The chart is a
  named `role="group"` with a visually hidden list holding the actual data
  (`2016: 3 posts · 乃木坂46 3`, …); its painted grid, year columns and x-axis
  labels are `aria-hidden`.
- **Verified:** chart renders as `role=group`, `aria-label="posts per year"`,
  with one list item per year including the per-site split; `.grid`, `.years`
  and `.xlabels` are all hidden from AT. The dot markup is shared by the
  three listings and now exposes the text instead of an ignored label.

### [x] M6 — Non-keyboard interactive elements in the info sheet
- **Where:** `InfoSheet.svelte` — chart-filter `<tr onclick>`, and the
  filter-sheet bulk toggles (`aria-label="Hide graduated members"` vs visible
  "Hide graduates", no `aria-pressed`).
- **Problem:** the chart site filter was click-only; the bulk toggles exposed
  no pressed state, and the accessible name didn't contain the visible label
  (voice control mismatch).
- **Done:** each site name in the chart table is a native `<button>`
  (`aria-pressed`, label "<site> — show posts per year") — Enter/Space filter
  the chart; a click anywhere else on the row remains a pointer convenience.
  The bulk toggles dropped their competing `aria-label`s, so their name is the
  visible "Hide graduates N" / "Hide relay N"; `aria-pressed` was already
  added in M1.
- **Verified:** three row-filter buttons (no tabindex needed), pressing Enter
  selects the site and Space clears it; clicking a non-button cell still
  toggles; the filter-sheet buttons have no aria-label, read "Hide graduates
  1" / "Hide relay 5", and keep `aria-pressed`.

### [x] M7 — Sort/menu popovers use `role="menu"` without menu behaviour
- **Where:** `Blog.svelte`, `BlogMember.svelte` sort menus; `Message.svelte`
  kebab menu.
- **Problem:** `role="menu"`/`menuitem` promised arrow-key navigation, a
  roving tabindex and focus placement — none existed. The sort triggers also
  lacked `aria-haspopup`/`aria-expanded` (the kebab had `aria-expanded`).
- **Done (plain button groups, the simpler branch):** the sort popovers and
  the feed/member right-click menus dropped `menu`/`menuitem` for named
  `role="group"`s. The sort triggers expose `aria-expanded`/`aria-controls`,
  the full-screen backdrop leaves the tab order (`tabindex="-1"`), and Esc or
  picking an item returns focus to the trigger. The message kebab gains
  `aria-controls`, a named group and Esc/focus return (it never had a menu
  role). The context menus are pointer-only; the selection bar remains the
  keyboard path to the same actions.
- **Verified:** Blog sort: closed→open exposes the group, Esc and item-pick
  both land focus back on the sort button; BlogMember does the same and its
  backdrop is `tabindex="-1"`; the message popover is
  `role="group" aria-label="message actions"` with `aria-controls`; a grep
  finds no `role="menu"`/`menuitem` left.

### [x] M8 — Dialog behaviour is inconsistent; login has no exit path
- **Where:** `InfoSheet.svelte`, `Login.svelte`, `BlogFilterSheet.svelte`.
- **Problem:** `InfoSheet` and `Login` declared `aria-modal="true"` but didn't
  trap focus (`BlogFilterSheet` did). `Login` deliberately left the tab bar
  clickable behind the modal — contradictory. The login password field was
  labelled by placeholder only, the error was a plain `<p>` (not announced),
  there was no visible dismiss control, and there was no logout anywhere.
- **Done:** `lib/dialog.ts` is the shared action (initial focus, Tab wrap,
  Esc → onClose, opener focus restored on unmount). InfoSheet and Login use
  it; BlogFilterSheet keeps its equivalent trap because it lives inside
  `.phone` (the inert target). App marks `.phone` (and the outside skip link)
  inert for the lightbox, info sheet and login gate, and the old CSS that
  lifted the tab bar above the login sheet is gone. Login gained an
  `aria-labelledby` title, a real (visually hidden) password label,
  `role="alert"` + `aria-describedby` + `aria-invalid` on its error, and a
  visible **"ブログを見る / browse the blog"** exit (Esc does the same) — the
  modal's only escape is the public side. Logout uses the existing
  `POST /api/logout` (Secure flag now matches login when on TLS) through a
  `logout()` helper; the **Talk home footer** shows a busy-aware
  `ログアウト / log out` button only when the gate is on and passed, with an
  alert on failure. The "tap a member to open the thread" hint is gone.
- **Verified (local server, `VIEWER_PASSWORD=test`):** the login gate makes
  `.phone` inert, traps Tab between the input and the blog exit, focuses the
  password field, and shows the wrong-password error with `role=alert`,
  `aria-describedby` and `aria-invalid`. Correct login lands on Home with the
  footer logout button (no tap hint); logout clears the cookie and the gate
  returns with `/api/auth` `authed:false`. The info sheet is inert/trapped and
  restores focus on close.

### [x] M9 — Status changes are silent
- **Where:** loading notes (`読み込み中…`), "copied!", search result counts,
  "Mark all read" progress, SPA view changes.
- **Problem:** only the filter sheet used `aria-live`; `document.title`
  updates don't announce a view change, and the visible loading/result text
  was silent to a screen reader.
- **Done:** `lib/announce.svelte.ts` provides one polite `role="status"`
  region (mounted by App, outside `.phone`); repeated messages alternate a
  trailing zero-width space so an identical status still mutates the region.
  It carries:
  - SPA route announcements (Home + site, member messages/media, blog
    directory/member/post, both search scopes). The first route (page load or
    deep link) is skipped, and the lightbox is excluded because it has its own
    slide status.
  - "Mark all read" / selection results in both blog views, first-unread
    outcomes, and copy-link success/failure from the message menu.
  The screens keep local, persistent hidden status regions next to the
  content they describe: Blog/BlogMember/BlogPost announce their loading
  state (not just the visual note) and use `role="alert"` for load failures;
  SearchScreen announces the settled exact/related counts (or no matches /
  unavailable) once per query — not the debounce churn — while the results
  column is `aria-busy` during the fetch. "First unread" buttons expose
  `aria-busy` while walking.
- **Verified (local server, headless CDP):** initial load leaves the announcer
  empty; entering the blog directory/member and both search scopes updates it;
  a query settles to the no-match status in the results region; a mocked
  25-post member list announces `Marked all 25 posts read` after Mark all
  read; the lightbox keeps its own slide status; 273
  tests pass and svelte-check is clean.

### [x] M10 — Language tagging doesn't match the UI
- **Where:** `index.html` (`lang="ja"`), mixed English chrome.
- **Problem:** most navigation/chrome strings were English ("Talk", "Online",
  "Mark all read", "copy link", "Showing 1-25 of 812"), so AT pronounced them
  with a Japanese voice.
- **Done:** the document is `lang="en"` and the UI copy is English end to end:
  title, boot error, skip link, route announcements, Home, Thread/messages,
  Gallery, Search, Blog (directory/member/post/filter sheet), Info, Login,
  Lightbox and the loading/error/announcement strings. Per request, the
  **generation labels (`N期生`, `その他`), `(卒)` and the Japanese date format
  stay**; group and member names also stay. Those are tagged `lang="ja"`,
  along with Japanese message/blog/search content (bubbles, captions, post
  titles/bodies, lead text, nav titles, snippets). Media aria-labels and the
  chart's hidden text use romanized names where one exists so those generated
  strings stay English.
- **Verified (static build + local server):** `<html lang="en">`; Home group
  pills/member names `lang="ja"`; a Sakura thread's header, day separator,
  message author and bubble all `lang="ja"` (the Japanese date is unchanged);
  Blog generation labels and names tagged; Login/Info/filter copy English;
  Search section labels English with Japanese snippets tagged. Tests and
  svelte-check pass.

### [x] M11 — No reduced-motion or colour-scheme preferences
- **Where:** `app.css`, `lib/store.svelte.ts` theme load, `index.html`.
- **Problem:** there was no `prefers-reduced-motion` handling (slide/fade
  transitions, the Lightbox carousel settle/zoom, the Gecko fling,
  `scrollTo({behavior:'smooth'})`), and the theme defaulted to light
  regardless of the OS setting.
- **Done:** a `prefers-reduced-motion: reduce` block collapses CSS
  transitions/keyframes and smooth scrolling. `lib/motion.svelte.ts` exposes
  the live preference to Svelte: every `fade`/`slide` duration goes through
  `motionDuration()`, the Lightbox settles and zooms instantly, the thread's
  jump-to-newest uses `auto`, and the Gecko inertial fling is skipped (direct
  panning stays).
  Theme precedence is now saved choice → OS preference → light. `setTheme()`
  persists both sides, so an explicit light choice under a dark OS survives a
  reload; the `index.html` pre-paint script applies the same rule.
- **Verified (headless Chrome, emulated dark + reduced motion):** a fresh
  profile opens dark; Scrollbar transition computes to ~0s; toggling to light
  stores `light` and a reload under the dark OS stays light. Unit tests cover
  the motion media query/listener and OS/saved theme precedence; 286 tests
  pass and svelte-check is clean.

### [ ] M12 — Custom scrollbar replaces the native one and is pointer-only
- **Where:** `Scrollbar.svelte`, `app.css` `.screen` (`scrollbar-width:none`,
  `::-webkit-scrollbar`).
- **Problem:** the rail is decorative (`aria-hidden`, correct) but only shows
  on hover/scroll and only drags; users lose a persistent position cue and
  can't click a track; the touch affordance is a 5px thumb.
- **Fix:** consider keeping a thin native scrollbar on hover-capable devices,
  or make the custom rail discoverable (visible while scrolling, track click,
  larger thumb) — and document the trade-off.

### [x] M13 — No automated accessibility checks
- **Where:** `viewer/package.json` scripts, test setup.
- **Problem:** `svelte-check` catches some template warnings, but nothing ran
  axe/Lighthouse and there were no component-level a11y tests.
- **Done (local gate, no hosted CI by choice):** `@playwright/test` +
  `@axe-core/playwright` run a fixture-backed browser suite
  (`viewer/test/a11y`). It mocks `/api/*`, serves a tracked fixture (no
  `media/` or ignored `index.json` needed) and scans: Talk home, thread,
  gallery, search, blog directory/member/post, filter sheet, info sheet,
  login gate and media lightbox. A second suite covers keyboard/focus paths:
  skip link, typing-opens-search, login trap + Esc exit, info trap/restore,
  lightbox trap/restore/inert, row-checkbox focusability and a focus-ring
  visibility check across chrome, the login gate and the lightbox.
  Contrast scans exclude only the documented C1 brand-chrome exceptions
  (`.head`, login card, count badges/pills, selected site pill). The run
  found and fixed three real issues: the search section/sub-label opacity
  contrast, the placeholder-only blog row thumbnail link name, and the
  filter sheet's generation checkbox name.
  The root `Taskfile.yml` exposes `task test`, `task check`, `task test:a11y`
  and `task verify`; `test:a11y` installs Chromium on first use and builds a
  static bundle without `build-index.mjs`.
- **Verified:** 22 Playwright browser tests pass (11 axe scans, 7
  keyboard/focus regressions and the L4/L6/L7/L8 interaction flows), 286 Vitest tests pass, `svelte-check` is 0/0, and
  `vite build` succeeds.

---

## Low / polish

### [~] L1 — Small pointer targets
- **Where:** `app.css` — kebab (`.msg .kebab`), `.vol-toggle` 26px (now also
  the touch mute escape), header `.ic` 34px, volume slider track 4px, gallery
  filter buttons.
- **Done:** the kebab is now 27×24px (min-height 24px, icon vertically
  centered), clearing the WCAG 2.5.8 AA 24px minimum.
- **Remaining:** the other targets are ≥24px but none reach the 44px comfort
  target; the volume track is 4px. Consider 44px for primary header actions
  on touch.

### [x] L2 — Focus styling relies on UA defaults
- **Where:** `app.css` — `.screen`, the row checkbox and the voice
  slider/toggle had designed rings; everything else got the browser ring,
  which was low-contrast over the gradient headers and the lightbox.
- **Done:** `:root` now defines `--focus-ring`, `--focus-ring-offset` and the
  overlay pair (`--focus-ring-overlay` + `--focus-ring-overlay-shadow`). One
  low-specificity `:focus-visible` rule covers links, buttons, inputs,
  selects, textareas, summaries and tab stops; the screen plane keeps its
  inset ring. Coloured headers, the login gate and the lightbox use the
  white-plus-dark overlay ring so it survives both pale pink and deep
  purple/blue backgrounds. Existing bespoke rings were switched to the
  tokens, the filter search no longer suppresses its outline, and the login
  input got an explicit overlay ring. The lightbox dialog root keeps
  `outline: none` because it is a full-screen context, not a control.
- **Verified:** a Playwright test focuses the skip link, header control,
  login input and a lightbox control and asserts a non-none outline of at
  least 2px (plus the overlay shadow); all 18 browser tests pass, along with
  286 Vitest tests and svelte-check 0/0.

### [x] L3 — Information carried only by `title`
- **Where:** locked tabs, unread badge counts, `rd-progress`, "no graduated
  members here", volume/play titles.
- **Problem:** tooltips don't exist on touch and are inconsistently announced.
- **Done:** titles are now supplemental only:
  - unread badges carry hidden text with the unread/read split;
  - `rd-chip` percentages say `N% read` to AT, with the visible percent
    `aria-hidden`;
  - `not archived yet` is real hidden text on directory cards and filter
    chips;
  - disabled *Hide graduates* / *Hide relay* / *Reset filters* buttons point
    `aria-describedby` at hidden explanations, and the partial-generation
    checkbox describes its mixed state;
  - the favorite star has hidden text;
  - locked tab reasons were already `aria-describedby` (M2), `rd-progress`
    already shows its split visibly, and play/volume/download titles already
    duplicate an `aria-label`.
  Titles remain as pointer hover extras, never as the only carrier.
- **Verified:** `svelte-check` 0/0, 286 Vitest tests and 22 Playwright
  browser tests pass (axe scans still clean).

### [x] L4 — Blocking `confirm()` for "Mark all read"
- **Where:** `BlogMember.svelte` (`confirm(...)`); the feed's mark-all has no
  confirmation.
- **Done:** an app-level `ConfirmSheet` (alertdialog, shared dialog action,
  inert app, focus restore) now asks before both member and feed mark-all,
  with scope-aware copy. After applying, a 12-second undo toast restores the
  exact prior read shape — wildcard, unread exceptions, read set and progress
  — not just a blanket unread. Selection read/unread actions get the same
  undo without a confirmation. `lib/blogRead` snapshots/restores the state;
  `readSync` and `server.mjs` carry a `restore` op so the undo also reaches
  other signed-in devices.
- **Verified:** the Playwright L4 test opens the sheet, cancels, confirms,
  sees the undo toast, and verifies the progress strip returns from `2/2` to
  `0/2`; all 22 browser tests pass.

### [x] L5 — Debug overlay ships in production
- **Where:** `Blog.svelte`, `BlogMember.svelte` (`?flingtrace` trace box).
- **Done:** `rowSelection`'s `TRACE` flag is now `import.meta.env.DEV &&
  ?flingtrace`; the trace overlay is unreachable in a production build. The
  dev-only tuning overlay remains available with `?flingtrace` during
  `npm run dev`.
- **Verified:** `svelte-check` 0/0 and the **286 Vitest / 22 Playwright**
  tests still pass.

### [x] L6 — Raw upstream blog HTML, unnormalised links, autoplaying audio
- **Where:** `BlogPost.svelte` (`{@html normalizeBlogContent(...)}`),
  `blog-html.ts`, `Message.svelte`/`Lightbox.svelte` media `autoplay`.
- **Done:** `BlogPost` now renders
  `sanitizeBlogContent(normalizeBlogContent(...))`. A DOMPurify allowlist
  keeps the blog's formatting tags and safe inline styles but drops scripts,
  style elements, iframes/objects/embeds, forms and form controls, SVG/MathML,
  event handlers, `data-*`, `position`/`inset`/`z-index`/URL-bearing CSS and
  unsafe URL schemes. External links are rewritten to `target="_blank"` with
  `rel="noopener noreferrer"` and `referrerpolicy="no-referrer"`; internal
  links lose any upstream target/rel.
- **Autoplay:** deliberately unchanged, as requested — opening a voice/video
  item is already an explicit navigation/gesture, so the existing app media
  autoplay stays. This is an accepted product exception to the original
  WCAG 1.4.2 note.
- **Verified:** 7 sanitizer tests (event handlers, script/style, forms,
  URL schemes, style pruning, link normalisation, idempotence), now **286
  Vitest** tests; the 22 Playwright tests and `svelte-check` 0/0 pass.

### [x] L7 — No `<noscript>`
- **Where:** `viewer/index.html`.
- **Done:** added a styled `<noscript>` fallback in the static shell: an
  English heading, “This viewer needs JavaScript to display the archive.” and
  an instruction to enable JavaScript and reload. It has a self-contained
  inline style (light/dark via `prefers-color-scheme`) so it works even when
  the app bundle never loads, and a real `<h1>` for no-JS screen readers.
- **Verified:** a Playwright test runs a context with JavaScript disabled and
  checks the fallback; all 22 browser tests and 286 Vitest tests pass.

### [x] L8 — Lightbox caption is another non-focusable scroll container
- **Where:** `app.css` `.lb-cap` (`max-height:32dvh; overflow-y:auto`).
- **Done:** the caption uses `use:scrollFocus` (lib/actions.ts). The action
  only adds `tabindex="0"` when the caption actually overflows, removes it
  when the content gets shorter, and re-checks on content/resize changes.
  The existing global `[tabindex]` focus rule supplies the two-tone lightbox
  ring. Short captions therefore stay out of the tab order; long ones become
  a real keyboard scroll stop (PageDown/arrow keys).
- **Verified:** the new Playwright test opens a deliberately huge caption,
  tabs to it from the lightbox, checks the ring and that PageDown advances
  `scrollTop`; the short-caption lightbox test also asserts there is no
  unnecessary `tabindex`. All 22 browser tests and 286 Vitest tests pass.

### [ ] L9 — Zoom/pan have no path-free pointer alternative
- **Where:** `Lightbox.svelte` (`zoomDown`/`zoomMove` drag + click,
  `onTouchMove` `pan`/`pinch`, `noteTap` double-tap).
- **Problem:** zooming (double-tap / pinch / click) and panning (drag) are all
  gesture-only now that the H3 zoom button was dropped. Strict WCAG 2.5.1
  wants single-pointer, path-free access to every gesture-operated function.
- **Fix:** a zoom control that does not cover the photo (e.g. a top-bar
  action, or a control outside the image box) plus tap-to-recenter panning.

---

## Known good — don't regress

- List rows and back targets are real `<a href>` / button elements, so
  ctrl/middle-click and context menus work.
- `BlogFilterSheet` keeps its own dialog trap/backdrop (it lives inside
  `.phone`): `aria-modal`, initial focus, Tab trap, `aria-live` counts,
  `aria-checked` tri-state chips.
- `Lightbox` is now a proper modal too: `role="dialog"` + label, focus in,
  Tab trap, inert background, focus restored to the opener, live slide status.
- `keynav` leaves arrows to focused form/media controls and only
  `preventDefault`s keys it handles (keep it that way when reusing it).
- Voice volume: the popover opens on focus as well as hover, and touch keeps
  only the speaker/mute escape (the level itself is the OS's job).
- Row checkboxes stay keyboard focusable and reveal themselves on focus —
  that tab stop is the keyboard path into selection, don't hide it.
- The message kebab is at least 24px tall (L1); keep that target when
  restyling the who-row.
- Focus styling goes through the `--focus-ring*` tokens (L2). Use the global
  `:focus-visible` rule for ordinary controls; headers, the login gate and
  the lightbox need the two-tone overlay ring. Don't reintroduce
  `outline: none` without a visible replacement.
- Overflowing lightbox captions go through `scrollFocus` (L8): only add the
  tab stop when `scrollHeight > clientHeight`; short captions must stay out
  of the tab order, and content/resize changes must re-evaluate it.
- `title` is only a pointer hover extra (L3). Any state or count it explains
  needs visible text or hidden text/`aria-describedby` too; don't add new
  title-only meaning.
- `?flingtrace` is a dev-only tuning overlay (L5): its `TRACE` flag must stay
  behind `import.meta.env.DEV`, or the debug box returns to production.
- Keep the static-shell `<noscript>` fallback (L7) self-contained and in
  English; it must work before any app JS loads.
- Every raw archived blog body goes through `sanitizeBlogContent` (L6);
  never feed `normalizeBlogContent` or upstream content straight into
  `{@html}`. The allowlist intentionally excludes active embeds/forms and
  prunes positioning/URL CSS; autoplay in the app's own media viewer is the
  documented exception.
- Bulk read actions use `lib/confirm` + `ConfirmSheet` and `lib/undo` (L4),
  never native `confirm()`. Undo restores a `BlogReadSnapshot` exactly and
  emits the `restore` sync op; keep both halves in sync when changing the
  read-state model.
- Post images are wrapper buttons with position labels; keep them focusable
  (and keep the image-only-link interception, which prevents dead-host navs).
- Search bars open on typing, not focus (H7). Keep the IME guards and the
  App exception that preserves the typed query on entry — both are load-bearing.
- Search inputs are 16px (H8). That is the iOS zoom floor and the size of the
  login/filter-sheet fields; don't shrink them back for looks.
- The site accent FILLS are the official app colours — don't darken
  `--site-*`/`--accent`/`--badge` for contrast. Darken text via
  `--accent-ink` and switch foregrounds via `--on-accent` (C1).
- Count numerals and the selected site pill's label are deliberately white
  on the official fills (brand exception); don't "fix" them to dark without
  asking — non-count foregrounds use `--on-accent`.
- Dialog behaviour is shared (M8): `lib/dialog.ts` handles focus-in, Tab
  wrap, Esc and focus restore; the app background is inert while a dialog is
  up. The login gate is modal — its only exit is the visible public-blog
  button. Logout lives in the Talk home footer, not the info sheet, and only
  shows while the gate is on and passed.
- The UI language is English (`lang="en"`), with Japanese only for names,
  generation labels (`N期生`, `その他`), `(卒)`, the Japanese date format and
  Japanese content. Keep those tagged `lang="ja"` — don't drop the tags when
  moving text around.
- Reduced motion is handled in both places (M11): CSS collapses transitions/
  keyframes, and JS-driven Svelte/lightbox motion goes through
  `lib/motion.svelte.ts` (`motionDuration()`/`prefersReducedMotion()`). Don't
  add a new timed transition without the helper.
- Theme precedence is saved choice → OS `prefers-color-scheme` → light;
  `setTheme()` persists both values and the `index.html` pre-paint script
  mirrors the rule, so an explicit light choice survives a dark OS. Keep them
  in sync if the storage format changes.
- Status announcements are split (M9): `lib/announce.svelte.ts` is the one
  global polite region for routes and actions; screens keep their own
  loading/search status next to the content. Keep route announcements off the
  initial load and out of the lightbox, and keep search announcements to the
  settled result, not every keystroke.
- Automated a11y checks live in `viewer/test/a11y` (Playwright + axe) and run
  via `task test:a11y` / `task verify`. The fixture/mocked API keeps them
  independent of `media/`; don't turn off colour-contrast globally — extend
  the small, documented C1 exception list only if a real brand exception
  changes.
- Sort and context popovers are plain named button groups, not menus (M7);
  triggers expose `aria-expanded`/`aria-controls` and Esc/pick restores
  trigger focus. The backdrop is pointer-only (`tabindex="-1"`).
- The info-sheet chart filter is a native button in the site cell (M6); the
  row click is only a pointer convenience. Bulk toggles use their visible
  label as the accessible name.
- Unread dots carry real hidden text, not `aria-label` on a span (M5); the
  info chart's data is a hidden list and the painted chart is `aria-hidden`.
- Media buttons name the action and the item (M4): gallery tiles carry
  type/position/member/stamp; avatars next to their visible name are
  `alt=""`. Keep the lightbox's current-media fallback while neighbour
  stills stay decorative (the live region names the slide).
- News is a real external link (M2): `news` config holds a `{dy}` template
  filled in JST at click time — don't hard-code a month. Locked tabs stay
  focusable with `aria-disabled` plus a described reason.
- Every view has one `h1` in its header (M3), and the first Tab stop is the
  skip link. The left-aligned header titles depend on `.head .title-left`'s
  `margin-left:0` — `.head h1` centres with `margin: 0 auto`.
- `BlogPager` exposes `aria-current="page"` and disabled bounds; the bottom
  tabs (M1) do the same plus a shape marker, and site/filter/media toggles
  expose `aria-pressed` — keep state out of colour-only styling.
- Decorative visuals are hidden correctly: `.sb` scrollbar,
  `.bp-progress`, play/mute glyphs, `::before` accents.
- Every overlay has an Esc path (`keynav`), and the lightbox/pager/headers
  ship bilingual labels for icon-only controls.
- `svelte-check` is a zero-warning gate today; keep it there when adding
  deliberate `tabindex`/click scaffolding (use `svelte-ignore` with a reason
  in the surrounding comment).
