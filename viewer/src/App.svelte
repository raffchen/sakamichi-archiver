<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    blogFilter,
    closeBlogFilterSheet,
    closeLightbox,
    closeMonthSheet,
    closeSearchPalette,
    consumeBlogHashReplace,
    effectiveTheme,
    genSettingKey,
    getArchive,
    getMember,
    info,
    initSystemTheme,
    lightbox,
    mobileMenu,
    monthSheet,
    memberSettingKey,
    markBlogHashReplace,
    restoreLightboxFocus,
    searchBarContext,
    searchPalette,
    openSearchPalette,
    showLightbox,
    ui,
    adoptGuestSeen,
  } from './lib/store.svelte'
  import { blogHash, parseBlogHash } from './lib/blog-hash'
  import { parseTalkHash, talkHash } from './lib/talk-hash'
  import { parseSearchHash, searchHash } from './lib/search-hash'
  import {
    readPaletteParams,
    resolvePaletteScope,
    stripPaletteParams,
    withPaletteParams,
  } from './lib/searchPalette'
  import { notableHash, parseNotableHash } from './lib/notables'
  import {
    applyNotableRouteState,
    closeNotableFilterSheet,
    currentNotableUrlState,
    notableView,
  } from './lib/notableView.svelte'
  import { SITE_CHROME } from './lib/site-colors'
  import Gallery from './components/Gallery.svelte'
  import Blog from './components/Blog.svelte'
  import Notable from './components/Notable.svelte'
  import NotableRail from './components/NotableRail.svelte'
  import NotableFilterSheet from './components/NotableFilterSheet.svelte'
  import BlogFilterSheet from './components/BlogFilterSheet.svelte'
  import Home from './components/Home.svelte'
  import InfoSheet from './components/InfoSheet.svelte'
  import MobileMenuSheet from './components/MobileMenuSheet.svelte'
  import BlogMonthSheet from './components/BlogMonthSheet.svelte'
  import Lightbox from './components/Lightbox.svelte'
  import SearchScreen from './components/SearchScreen.svelte'
  import SearchPalette from './components/SearchPalette.svelte'
  import TabBar from './components/TabBar.svelte'
  import NavRail from './components/NavRail.svelte'
  import BlogPostRail from './components/BlogPostRail.svelte'
  import ThreadRail from './components/ThreadRail.svelte'
  import Scrollbar from './components/Scrollbar.svelte'
  import Thread from './components/Thread.svelte'
  import Login from './components/Login.svelte'
  import ConfirmSheet from './components/ConfirmSheet.svelte'
  import UndoToast from './components/UndoToast.svelte'
  import NoticeToast from './components/NoticeToast.svelte'
  import { auth, checkAuth } from './lib/auth.svelte'
  import { confirmState } from './lib/confirm.svelte'
  import { dismissNotice, showNotice } from './lib/notice.svelte'
  import { announce, announcement } from './lib/announce.svelte'
  import { initReadSync } from './lib/readSync.svelte'
  import { adoptGuestBlogRead } from './lib/blogRead.svelte'
  import { clearPendingAdoption, hasGuestReaderState, hasPendingAdoption } from './lib/readerScope'
  import { armScreenFocus, screenFocus } from './lib/actions'
  import { runViewTransition } from './lib/view-transition.svelte'
  import { disp } from './lib/display'

  /* the archive lives in the store so an in-place swap (no page reload) can
     replace it under the running app — set before mount, hence the assert */
  const archive = $derived(getArchive()!)

  const siteKeys = $derived(Object.keys(archive.sites))
  const members = $derived(archive.members.filter((m) => (m.site ?? 'nogizaka46') === ui.site))
  /* stage 4: the thread/gallery member upgrades to the full-text fetch once it lands */
  const current = $derived(getMember(archive, ui.slug))
  /* Desktop context rail: blog posts and Talk threads carry the two
     context-heavy views; CSS hides the rail below the three-pane breakpoint. */
  const showRail = $derived(
    (ui.view === 'blog' && ui.blogPost != null && ui.blogMember) ||
      (ui.view === 'thread' && !!current) ||
      ui.view === 'notable',
  )
  const digestSheetOpen = $derived(ui.view === 'notable' && notableView.sheetOpen)

  /* a Digest filter sheet only belongs to the Digest screen */
  $effect(() => {
    if (ui.view !== 'notable' && notableView.sheetOpen) notableView.sheetOpen = false
  })

  /* the phone Menu / Profile sheet is a below-45rem surface: crossing into
     the desktop shell closes it (the desktop rail has the same destinations) */
  $effect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia('(min-width: 45rem)')
    if (mq.matches) {
      mobileMenu.open = false
      closeMonthSheet()
    }
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        mobileMenu.open = false
        closeMonthSheet()
      }
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  })

  /* a route change underneath the open menu closes it */
  let lastMenuRoute = ''
  $effect(() => {
    const key = screenKey()
    if (key === lastMenuRoute) return
    lastMenuRoute = key
    mobileMenu.open = false
    closeMonthSheet()
  })

  let routed = $state(false)
  /* the CURRENT history entry is a retired-path-form blog URL
     (#/blog/<site>/<old-sort>, #/blog/<key>/<old-sort>/<post>, … — see
     lib/blog-hash.ts): parseHash parsed it into state and the hash effect
     rewrites it to the query form in place (replaceState — no redirect entry
     left in history, so Back walks past it). Set by parseHash, consumed by
     the effect. */
  let blogLegacy = $state(false)
  /* the CURRENT history entry is not the canonical address for this state: an
     unknown route (the home fallback), a stale tail on a recognized one, or a
     member/site disagreement the archive resolved. parseHash sets it and the
     effect rewrites the address in place — pushing would leave the dead link
     in history, and Back would land on it and re-push forever. Consumed by the
     effect up front (so the media branch can't leak it into a push). */
  let hashStale = $state(false)

  /* the login gate covers every talk view; blog views (both blog searches,
     directory-wide and per-member) are public. A message lightbox is gated. */
  const publicBlogSearch = $derived(
    ui.view === 'search' && (ui.searchScope === 'blog' || ui.searchScope === 'blog-member'),
  )
  const talkView = $derived(!(ui.view === 'blog' || ui.view === 'notable' || publicBlogSearch))
  const loginOpen = $derived(
    auth.open || (auth.checked && auth.required && !auth.authed && talkView),
  )
  const confirmOpen = $derived(!!confirmState())

  /* Clear the shared search query when the visible search context changes, so
     a search in one scope doesn't linger in another (blog tab → talk tab, a
     member's blog search → the blog list, …). Screens without a bar report
     null and are ignored, so an open-and-return through a result keeps the
     search. Runs before paint, so the destination bar never flashes stale.
     Entering a search screen from a non-search bar is the exception: typing
     into the bar is now the gesture that opens it (H7), so the freshly typed
     query is the point of the transition, not stale state to wipe. */
  let lastBarCtx: string | null = null
  $effect(() => {
    const ctx = searchBarContext()
    if (ctx === null || ctx === lastBarCtx) return
    const prev = lastBarCtx
    lastBarCtx = ctx
    const enteringSearchFromBar =
      prev !== null && !prev.startsWith('search:') && ctx.startsWith('search:')
    if (enteringSearchFromBar) return
    ui.query = ''
  })

  /* the topmost screen's name — the thread/gallery member, blog member (or
     the Blogs directory), "Messages" on the talk side. ui.slug intentionally
     lingers when a blog is open, so the blog view must be checked first. */
  const viewWho = $derived.by(() => {
    if (ui.view === 'notable') return 'Digest'
    if (ui.view === 'blog' || publicBlogSearch) {
      const b = archive.blogs?.members.find((m) => m.key === ui.blogMember)
      return ui.blogMember ? (b?.roman ?? b?.name ?? ui.blogMember.replace(/_/g, ' ')) : 'Blogs'
    }
    if (current) return disp(current)
    return 'Messages'
  })

  /* the active site drives the whole theme (purple / pale pink); the theme
     attribute mirrors the store (index.html set it pre-paint) */
  $effect(() => {
    document.documentElement.dataset.site = ui.site
    /* 3.5: ui.theme may be 'system' — write the resolved light/dark side,
       and read systemTheme's reactive value so live OS flips re-run this */
    document.documentElement.dataset.theme = effectiveTheme()
    /* the blog reader's text size — a :root custom property so the post CSS
       and the calc() wrappers cleanStyle puts around archived inline sizes
       all recompute from one value (again, index.html pre-paints it) */
    document.documentElement.style.setProperty('--post-scale', String(ui.postScale))
    /* the browser chrome bar follows the site — identical in both themes since
       the headers don't change. index.html pre-paints the same color from the
       URL's site segment (SITE_CHROME mirrors it, unit-tested). */
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', SITE_CHROME[ui.site] ?? SITE_CHROME.nogizaka46)
    document.title = `${viewWho} — Sakamichi Message Archive`
  })

  /* SPA route changes announce themselves: focus lands on the new screen's
     role=main plane, but "main" alone doesn't name the view. The lightbox is
     excluded — it has its own slide status region. The first route (page
     load/deep link) is not announced; the browser's document title covers it
     and a live-region dump on load is noise. */
  const routeLabel = $derived.by(() => {
    if (lightbox.open) return ''
    const siteRec = archive.sites[ui.site]
    const site = siteRec?.roman ?? siteRec?.name ?? ui.site
    if (ui.view === 'home') return `Home — ${site}`
    if (ui.view === 'thread')
      return current ? `${disp(current)} — Messages` : 'Messages'
    if (ui.view === 'gallery')
      return current ? `${disp(current)} — Media` : 'Media'
    if (ui.view === 'search') {
      if (ui.searchScope === 'blog' || ui.searchScope === 'blog-member') {
        const b = archive.blogs?.members.find((m) => m.key === ui.blogMember)
        const who = ui.blogMember ? (b?.roman ?? b?.name ?? ui.blogMember.replace(/_/g, ' ')) : null
        return who ? `Blog search — ${who}` : `Blog search — ${site}`
      }
      if (ui.searchScope === 'message-member') {
        const m = archive.members.find((x) => x.slug === ui.slug)
        return m ? `Search messages — ${disp(m)}` : `Message search — ${site}`
      }
      return `Message search — ${site}`
    }
    if (ui.view === 'blog') {
      if (ui.blogPost != null) return `${viewWho} — Blog post`
      if (ui.blogMember) return `${viewWho} — Blog`
      return `Blogs — ${site}`
    }
    if (ui.view === 'notable') return 'Digest — monthly happenings'
    return 'Member not found'
  })

  /* the screen's identity for announcements and for "did this parse land
     somewhere new?" — ui.site is part of it, so a site switch counts */
  const screenKey = () =>
    [ui.view, ui.slug, ui.site, ui.blogMember, ui.blogPost, ui.searchScope].join('|')

  let lastRouteKey = ''
  let routeAnnounced = false
  /* why a dead address moved (set by parseHash's deadAddress): spoken with —
     not separately from — the route announcement, because both share the one
     polite region and a second write in the same flush would overwrite the
     first before it is read. */
  let pendingNotice = $state<string | null>(null)
  $effect(() => {
    const key = screenKey()
    const label = routeLabel
    const notice = pendingNotice
    if (notice) pendingNotice = null
    if (!routed) return
    if (key === lastRouteKey) {
      /* the dead address landed on the screen already showing — still explain */
      if (notice) announce(notice)
      return
    }
    lastRouteKey = key
    if (notice) {
      /* the note is self-contained ("… Showing Talk.") and is the useful part
         of this transition, so it replaces the route label */
      announce(notice)
      routeAnnounced = true
      return
    }
    if (!routeAnnounced) {
      routeAnnounced = true // page load / deep link — not a user navigation
      return
    }
    if (label) announce(label)
  })

  /* every overlay dialog (media viewer, info sheet, mobile menu sheet, login
     gate, blog filter sheet) makes the app behind it inert — nothing can be
     clicked, tabbed to or read behind it. The dialogs themselves live OUTSIDE
     .phone — D2 moved the blog filter sheet out there too, so the tab bar and
     site switcher can't be reached by a screen reader's virtual cursor while
     role="dialog" aria-modal="true" is up. */
  $effect(() => {
    const behind = document.querySelector<HTMLElement>('.phone')
    if (!behind) return
    /* the skip link sits outside .phone (first in the document) — inert it
       too, or a screen reader could jump into the background while a dialog
       is up */
    const skip = document.querySelector<HTMLElement>('.skip-link')
    if (
      lightbox.open ||
      info.open ||
      mobileMenu.open ||
      monthSheet.open ||
      searchPalette.open ||
      loginOpen ||
      confirmOpen ||
      blogFilter.open ||
      digestSheetOpen
    ) {
      behind.setAttribute('inert', '')
      skip?.setAttribute('inert', '')
    } else {
      behind.removeAttribute('inert')
      skip?.removeAttribute('inert')
    }
  })

  /* the media viewer's own focus restore stays separate: it runs at close
     time, not when the fade-out ends. Living here, not in Lightbox, keeps the
     cleanup off the component's outro. */
  $effect(() => {
    if (!lightbox.open) return
    return () => restoreLightboxFocus()
  })

  /* hash <-> state: Back, reload and deep links all work. The URL names the
     topmost screen: an open message lightbox owns the address (#/media/…)
     whether it was opened from a thread or the gallery; without it the
     thread/gallery addresses carry the scroll focus. The talk-side shapes
     live in lib/talk-hash.ts (unit-tested against the parser); blog and
     search keep their own serializers. */
  function talkUrl() {
    const cur = lightbox.open && lightbox.kind === 'message' ? lightbox.items[lightbox.i] : null
    return talkHash({
      site: ui.site,
      view: ui.view === 'thread' || ui.view === 'gallery' ? ui.view : 'home',
      slug: ui.slug,
      focus: ui.focusId,
      media: cur ? { slug: lightbox.memberSlug, id: cur.id } : null,
    })
  }

  /* whether the CURRENT history entry is a #/media route the app itself
     pushed by opening the lightbox (vs one the browser loaded directly —
     a paste/refresh). Closing pops the former (history.back) and rewrites
     the latter (replaceState): replaceState alone can never remove the
     pushed entry, which is what used to stack one history entry per
     open/close cycle. parseHash runs on every Back/Forward/hash edit, so
     it re-derives this from scratch — only the push branch (below) can
     set it true. */
  let mediaWasPushed = false

  /* 5.5: the desktop right rail is a custom-scroll region like the screens;
     each branch keeps its own bound scroller so the Scrollbar remounts with
     the aside that appeared. */
  let blogRailEl = $state<HTMLElement | null>(null)
  let threadRailEl = $state<HTMLElement | null>(null)
  let digestRailEl = $state<HTMLElement | null>(null)

  /* reconcile one site's filter entries (URL content state) with the
     params a parsed route carried — the directory carries them directly,
     feed-context post URLs via their member's site. Only ever called for a
     route that NAMED its filters (route.filtersNamed): a route that named
     none seeds from the saved default instead and must not clear state.
     Other sites keep their in-session values — the hash effect writes
     addresses from this state, so a site switch must not leak one site's
     filters onto another site's URL. Never writes storage: the URL side is
     a mirror, and opening someone's ?hide=3 link must not rewrite this
     user's saved defaults (only the filter sheet's apply actions/Reset do that). Skipped when
     nothing changed: a fresh array on every parseHash would retrigger the
     feed fetch even when the filter didn't move. */
  function reconcileFilters(
    site: string,
    hiddenGens: (number | null)[],
    hiddenMembers: string[],
  ) {
    const genKeys = [
      ...ui.blogHiddenGens.filter((k) => !k.startsWith(site + ':')),
      ...hiddenGens.map((g) => genSettingKey(site, g)),
    ]
    const memberKeys = [
      ...ui.blogHiddenMembers.filter((k) => !k.startsWith(site + ':')),
      ...hiddenMembers.map((k) => memberSettingKey(site, k)),
    ]
    if (genKeys.join() !== ui.blogHiddenGens.join()) ui.blogHiddenGens = genKeys
    if (memberKeys.join() !== ui.blogHiddenMembers.join()) ui.blogHiddenMembers = memberKeys
  }

  /* the address the current state was derived from. An anchor click fires
     BOTH hashchange and popstate for one navigation, and parsing twice is not
     harmless: the second parse starts a second view transition whose "old"
     snapshot is the screen the first parse already painted — an invisible
     crossfade — while aborting the real one. One address, one parse. */
  let parsedHash: string | null = null

  /* the tab sides, in tab-bar order — the slide direction for a switch between
     them. Blog searches belong to the blog side (they are public, like the
     blog itself), everything else to Talk. */
  function tabSide(): 'talk' | 'blog' | 'notable' {
    if (ui.view === 'notable') return 'notable'
    return ui.view === 'blog' || publicBlogSearch ? 'blog' : 'talk'
  }
  const TAB_ORDER: Record<'talk' | 'blog' | 'notable', number> = { talk: 0, blog: 1, notable: 2 }

  /* every route change animates: the parse swaps the screen under a View
     Transition crossfade (lib/view-transition.svelte.ts). The first parse —
     page load / deep link — is the browser's own paint, so it stays instant,
     the same rule as the route announcement. A lightbox opening or closing is
     its own slide/fade on its own history entry, so that parse is skipped:
     the thread behind it must not crossfade while the viewer fades in. */
  /* opening InfoSheet from the phone Menu sheet: the row that opened it
     unmounts with the sheet, so remember the header Menu trigger as the
     dialog's return target (dialog.ts focuses it after InfoSheet closes) */
  let infoReturnFocus = $state<HTMLElement | null>(null)
  function openInfoFromMobileMenu() {
    infoReturnFocus =
      document.querySelector<HTMLElement>('.phone .mobile-menu-btn') ?? null
    mobileMenu.open = false
    info.open = true
  }

  function parseHash() {
    if (location.hash === parsedHash) return
    parsedHash = location.hash
    if (!routed) return parseHashNow()
    const lightboxBefore = lightbox.open
    const from = tabSide()
    const fromSite = ui.site
    const path = location.hash.split('?')[0].replace(/^#\/?/, '').split('/')
    const targetSite = path[1] ? decodeURIComponent(path[1]) : null
    const siteSwitch =
      !!targetSite && targetSite !== fromSite && !!archive.sites[targetSite]
    runViewTransition(parseHashNow, {
      key: screenKey,
      skip: () => lightbox.open !== lightboxBefore,
      /* site switches use the horizontal clip-path wipe instead of the stage
         press-and-lift; the direction follows the site pill order */
      kind: siteSwitch ? 'site' : undefined,
      /* only a tab switch travels horizontally: Talk ↔ Blog pushes in the
         tab's direction (Blog is right of Talk) while the bottom bar exists;
         on desktop the rail is vertical and both sides take the stage's
         press-and-lift. Site switches travel in site-pill order (§site wipe).
         Member, post and site changes lift without a travel direction —
         those are drill-downs and scope changes, not movement along a bar. */
      direction: () => {
        if (siteSwitch) {
          const a = siteKeys.indexOf(fromSite)
          const b = siteKeys.indexOf(ui.site)
          return b < a ? 'back' : 'fwd'
        }
        const to = tabSide()
        if (to === from) return null
        return TAB_ORDER[to] > TAB_ORDER[from] ? 'fwd' : 'back'
      },
      route: true,
    })
  }

  function parseHashNow() {
    mediaWasPushed = false
    blogLegacy = false
    hashStale = false
    const screenBefore = screenKey()
    let noticed = false
    const paletteUrl = readPaletteParams(location.hash)
    const parts = location.hash.split('?')[0].replace(/^#\/?/, '').split('/')
    const section = parts[0] || 'talk'
    /* the talk-side shapes (site directory, thread, gallery, media overlay)
       are parsed as a unit; null means this section belongs to the blog/search
       dispatchers below */
    const talk = parseTalkHash(location.hash)
    /* the search screens: every route names its site, so the URL is the theme
       source too (no member lookup needed below) */
    const search = parseSearchHash(location.hash)
    /* Back/Forward or an edited URL: leaving the media route closes the
       lightbox — its state is part of the address, not independent of it.
       Blog-image lightboxes don't write the URL, so ANY hash change means the
       user navigated — close them too */
    if (lightbox.open && (lightbox.kind !== 'message' || section !== 'media'))
      closeLightbox({ morph: false })

    const siteName = (key: string) =>
      archive.sites[key]?.roman ?? archive.sites[key]?.name ?? key

    /* A dead address lands on the index of the SECTION it named — never on a
       guessed member. The pair (site, member) is the identity: a key that
       doesn't exist in that site is simply absent, so #/talk/nogizaka46/<a
       sakurazaka member> is "no such member", not a redirect into Sakurazaka46.
       `note` explains the move; the route-announcement effect speaks it. The
       state change makes the hash effect rewrite the address in place, so no
       dead entry is left in history. */
    const deadAddress = (
      where: 'talk' | 'blog' | 'notable' | 'message-search' | 'blog-search',
      site: string,
      note?: string,
    ) => {
      if (note) {
        pendingNotice = note
        showNotice(note)
        noticed = true
      }
      hashStale = true
      ui.site = site
      ui.slug = null
      ui.focusId = null
      ui.blogMember = null
      ui.blogPost = null
      ui.blogMonth = null
      if (where === 'talk') {
        ui.view = 'home'
      } else if (where === 'blog') {
        ui.view = 'blog'
        ui.searchScope = 'message'
        ui.blogPage = 1
      } else if (where === 'notable') {
        ui.view = 'notable'
        ui.searchScope = 'message'
      } else {
        ui.view = 'search'
        ui.searchScope = where === 'blog-search' ? 'blog' : 'message'
      }
    }

    if (section === 'digest' || section === 'notable') {
      /* site-scoped shared Digest: #/digest/<site> (legacy #/notable is
         parsed and canonically rewritten); bare /digest adopts the current
         site and is rewritten in place */
      const route_ = parseNotableHash(location.hash)
      if (route_?.site && !archive.sites[route_.site]) {
        deadAddress('notable', ui.site, 'Unknown site. Showing Digest.')
        applyNotableRouteState(ui.site, { visibleKinds: null, month: null })
      } else {
        if (!route_?.site) hashStale = true
        else ui.site = route_.site
        if (route_?.stale) hashStale = true
        ui.view = 'notable'
        ui.searchScope = 'message'
        ui.slug = null
        ui.focusId = null
        ui.blogMember = null
        ui.blogPost = null
        ui.blogMonth = null
        applyNotableRouteState(ui.site, {
          visibleKinds: route_?.visibleKinds ?? null,
          month: route_?.month ?? null,
        })
      }
      closeLightbox({ morph: false })
    } else if (talk) {
      if (!talk.site) {
        /* bare #/ or #/talk: the current site's directory, quietly */
        deadAddress('talk', ui.site)
      } else if (!archive.sites[talk.site]) {
        deadAddress('talk', ui.site, 'Unknown site. Showing Talk.')
      } else {
        const site = talk.site
        if (talk.stale) hashStale = true
        const member = 'member' in talk ? talk.member : null
        /* the member must belong to the site the address names */
        const hit = member
          ? archive.members.find(
              (m) => m.slug === member && (m.site ?? 'nogizaka46') === site,
            )
          : null
        if (talk.kind === 'home') {
          ui.site = site
          ui.view = 'home'
          ui.slug = null
          ui.focusId = null
        } else if (hit && member) {
          ui.site = site
          if (talk.kind === 'gallery') {
            ui.view = 'gallery'
            ui.slug = member
            ui.focusId = null // the lightbox is its own route
          } else {
            ui.view = 'thread'
            ui.slug = member
            ui.focusId = talk.focus
            if (talk.kind === 'media') {
              /* pasted/refreshed link: the thread mounts behind the viewer,
                 scrolled to the message; a stale id degrades to that scroll */
              const msg =
                talk.focus != null ? hit.messages.find((m) => m.id === talk.focus) : null
              if (msg?.file) {
                const media = hit.messages.filter((m) => m.file)
                showLightbox(media, media.findIndex((x) => x.id === talk.focus), member)
              } else {
                closeLightbox({ morph: false })
              }
            }
          }
        } else {
          deadAddress('talk', site, `No such member in ${siteName(site)}. Showing Talk.`)
        }
      }
    } else if (section === 'blog') {
      ui.view = 'blog'
      /* parity with openBlog(): a hash navigation into the blog tab (these
         routes are real <a href> links now) must drop a stale search scope
         the same way the programmatic open did */
      ui.searchScope = 'message'
      /* #/blog/<site>?sort=&p= = site directory (sorts + cross-member feed),
         #/blog/<site>/<key>?sort=&p= = member list,
         #/blog/<site>/<key>?…&post=<id> = single post — see lib/blog-hash.ts
         for the shapes. The URL owns the site; a bare #/blog (no site
         segment) adopts the current one and is rewritten in place. An
         unknown site, or a member key that resolves to nothing, is a dead
         address. Bare URLs are the defaults; the sort/page are set
         EXPLICITLY either way, so a bare URL arriving via hashchange
         (edited URL / same-document link) resets a non-default sort and
         page — and the state change is what drives the hash effect. A
         retired path segment parses as the nearest screen and is rewritten
         in place (route_.legacy). */
      const route_ = parseBlogHash(location.hash)
      blogLegacy = route_.legacy
      if (!route_.site) {
        hashStale = true // bare #/blog: keep the current site, fix the address
      } else if (!archive.sites[route_.site]) {
        deadAddress('blog', ui.site, 'Unknown site. Showing the blog directory.')
        return
      } else {
        ui.site = route_.site
      }
      /* the blog member must belong to the site the address names; a key
         that exists under another site is a different member's name, not
         this site's, so it is a not-found rather than a redirect */
      const bm =
        route_.kind === 'directory'
          ? null
          : (archive.blogs?.members.find(
              (b) => b.key === route_.member && b.site === ui.site,
            ) ?? null)
      if (route_.kind !== 'directory' && !bm) {
        deadAddress(
          'blog',
          ui.site,
          `No such member in ${siteName(ui.site)}. Showing the blog directory.`,
        )
        return
      }
      if (route_.kind === 'directory') {
        ui.blogMember = null
        ui.blogPost = null
        ui.blogMonth = null
        ui.blogPage = 1
        ui.blogSort = route_.sort
        ui.blogFeedPage = route_.page
        if (route_.filtersNamed)
          reconcileFilters(ui.site, route_.hiddenGens, route_.hiddenMembers)
        /* the URL named no filters: that's this user's SAVED DEFAULT for the
           site, already loaded into the store by store.svelte.ts — so leave
           the state alone rather than clearing it, and let the address catch
           up with the state instead. The replace-mark makes the hash effect
           rewrite #/blog/<site> into #/blog/<site>?hide=…&hide_m=… in place: no
           bare entry left in history to re-seed and re-push on every Back,
           and whatever is on screen is spelled out in the URL. */
        else markBlogHashReplace()
      } else {
        /* member list or post detail — the post URL embeds the listing it was
           opened FROM (from=feed | from=blog-search | from=blog-member-search
           | absent = the member's list), so its prev/next and the in-app back
           target derive from the address alone. No origin snapshot needed:
           the URL carries everything. */
        ui.blogMemberSort = route_.sort
        ui.blogMember = route_.member
        if (route_.kind === 'post') {
          ui.blogPost = route_.post
          ui.blogMonth = route_.from ? null : (route_.month ?? null)
          if (route_.from === 'feed') {
            /* the feed's context rides the URL: its direction and page —
               blogSort must be the feed's sort for Back to reopen it as-is */
            ui.blogSort = route_.sort
            ui.blogFeedPage = route_.page
            ui.blogPage = 1
          } else {
            /* the member list's page rides the URL the same way (bare = 1);
               the feed page is whatever the session last had — the URL
               doesn't name it in this form */
            ui.blogPage = route_.page
          }
          /* mirror the URL's from= (the return route back() navigates to).
             Guarded: an anchor click fires BOTH hashchange and popstate,
             and an unconditional assignment would retrigger BlogPost's
             fetch effect on the second, no-op parse. */
          if (ui.blogPostFrom !== route_.from) ui.blogPostFrom = route_.from
          if (route_.from === 'notable') {
            const nk = route_.notableKinds ?? null
            const cur = ui.blogNotableKinds ?? null
            const sameKinds =
              nk === null
                ? cur === null
                : cur !== null && cur.length === nk.length && cur.every((v, i) => v === nk[i])
            if (!sameKinds) ui.blogNotableKinds = nk ? [...nk] : null
            const nm = route_.notableMonth ?? null
            if (ui.blogNotableMonth !== nm) ui.blogNotableMonth = nm
          } else {
            if (ui.blogNotableKinds !== null) ui.blogNotableKinds = null
            if (ui.blogNotableMonth !== null) ui.blogNotableMonth = null
          }
          if (route_.from === 'feed') {
            /* same rule as the directory: name it and it's the truth,
               silent and it inherits the site's saved/in-session defaults
               (replace-marked so the post's address gains the params
               without pushing a second entry for the same screen) */
            if (route_.filtersNamed)
              reconcileFilters(ui.site, route_.hiddenGens, route_.hiddenMembers)
            else markBlogHashReplace()
          }
        } else {
          /* no p param = page 1 — set it explicitly so Back from
             #/blog/<site>/<key>?p=2 to the bare list restores page 1 */
          ui.blogPost = null
          ui.blogMonth = route_.month ?? null
          ui.blogPage = route_.page
          if (ui.blogPostFrom !== null) ui.blogPostFrom = null
          if (ui.blogNotableKinds !== null) ui.blogNotableKinds = null
          if (ui.blogNotableMonth !== null) ui.blogNotableMonth = null
        }
      }
    } else if (search) {
      const where: 'message-search' | 'blog-search' =
        search.kind === 'blog' || search.kind === 'blog-member' ? 'blog-search' : 'message-search'
      const label = where === 'blog-search' ? 'blog' : 'message'
      /* a site-less address is the retired form — canonicalize quietly to the
         current site; an unknown one is a dead address */
      const searchSite = search.site ?? ui.site
      if (!search.site) hashStale = true
      if (search.site && !archive.sites[search.site]) {
        deadAddress(where, ui.site, `Unknown site. Showing the ${label} search.`)
      } else {
        const scoped = search.kind === 'message-member' || search.kind === 'blog-member'
        /* a member must belong to the site the address names — the same rule
           as the talk and blog routes */
        const exists =
          !scoped ||
          (search.kind === 'message-member'
            ? archive.members.some(
                (m) => m.slug === search.member && (m.site ?? 'nogizaka46') === searchSite,
              )
            : (archive.blogs?.members ?? []).some(
                (b) => b.key === search.member && b.site === searchSite,
              ))
        if (scoped && !search.member) {
          /* a member scope with no member is the unscoped screen */
          deadAddress(where, searchSite)
        } else if (!exists) {
          deadAddress(
            where,
            searchSite,
            `No such member in ${siteName(searchSite)}. Showing the ${label} search.`,
          )
        } else {
          /* #/blog-search/<site> searches all of that site's posts;
             #/blog-member-search/<site>/<key> one member's (back → their
             list); #/member-search/<site>/<slug> one member's messages from
             the thread header (back → the thread). */
          ui.site = searchSite
          ui.view = 'search'
          ui.focusId = null
          ui.blogPost = null
          if (search.kind === 'message-member') {
            ui.searchScope = 'message-member'
            ui.slug = search.member
            ui.blogMember = null
          } else if (search.kind === 'blog-member') {
            ui.searchScope = 'blog-member'
            ui.blogMember = search.member
            ui.slug = null
          } else {
            ui.searchScope = search.kind === 'blog' ? 'blog' : 'message'
            ui.slug = null
            ui.blogMember = null
          }
        }
      }
    } else {
      /* not a route we know */
      deadAddress('talk', ui.site)
    }

    /* a dead-address explanation belongs to the screen it was shown on: a
       parse that lands somewhere else (an edited hash, Back) drops it. The
       parse must not drop a note it just showed — one hash edit can parse
       twice (popstate + hashchange), which is also why parseHash itself
       doesn't clear it unconditionally. */
    /* palette overlay: its q/scope query params ride the current route, so a
       shared/reloaded link reopens the palette over the same screen; leaving
       through a hit navigation clears them and closes the overlay. */
    if (ui.view === 'search' || lightbox.open) {
      if (searchPalette.open) closeSearchPalette()
    } else if (paletteUrl.open) {
      searchPalette.open = true
      searchPalette.query = paletteUrl.query
      searchPalette.scope = resolvePaletteScope(paletteUrl.scope, ui)
    } else if (searchPalette.open) {
      closeSearchPalette()
    }

    if (!noticed && screenKey() !== screenBefore) dismissNotice()
  }

  function editableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    return !!el?.closest?.(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"]',
    )
  }

  /* ⌘K / Ctrl+K opens the command palette anywhere outside another dialog;
     `/` opens it from a non-editable target (and never interrupts IME). While
     the palette is already open both focus its single input instead of
     resetting the query. */
  function onGlobalKey(e: KeyboardEvent) {
    if (e.isComposing) return
    const mod = e.metaKey || e.ctrlKey
    const key = e.key.toLowerCase()
    const otherDialog =
      lightbox.open ||
      info.open ||
      mobileMenu.open ||
      loginOpen ||
      confirmOpen ||
      blogFilter.open ||
      digestSheetOpen
    if (mod && !e.altKey && !e.shiftKey && key === 'k') {
      if (otherDialog || ui.view === 'search') return
      e.preventDefault()
      if (searchPalette.open) document.querySelector<HTMLInputElement>('.sp-input')?.focus()
      else openSearchPalette(undefined, document.activeElement)
      return
    }
    if (e.key === '/' && !mod && !e.altKey && !e.shiftKey) {
      if (otherDialog || ui.view === 'search') return
      if (searchPalette.open) {
        if (!editableTarget(e.target)) {
          e.preventDefault()
          document.querySelector<HTMLInputElement>('.sp-input')?.focus()
        }
        return
      }
      if (editableTarget(e.target)) return
      e.preventDefault()
      openSearchPalette(undefined, document.activeElement)
    }
  }

  onMount(() => {
    /* keep a stored 'system' theme live when the OS preference flips */
    const stopSystemTheme = initSystemTheme()
    parseHash()
    /* arm view-focus only after the initial route's remount has flushed:
       a deep-linked thread/blog post mounts on load, and focusing it there
       would paint the focus ring before the user touched anything. From
       then on every in-app view change moves focus into the new screen's
       scroll plane (lib/actions.ts screenFocus). */
    void tick().then(armScreenFocus)
    /* ask once whether the login gate is on, start the reader-state sync for
       authed sessions, then adopt any guest progress once. The adoption must
       run after initReadSync so its ops have a live queue. */
    checkAuth().then(async () => {
      await initReadSync()
      if (auth.user && (hasPendingAdoption(auth.user) || hasGuestReaderState())) {
        adoptGuestBlogRead()
        adoptGuestSeen()
        clearPendingAdoption(auth.user)
      }
    })
    routed = true
    // popstate = browser Back/Forward; hashchange = an edited/pasted #url
    window.addEventListener('popstate', parseHash)
    window.addEventListener('hashchange', parseHash)
    window.addEventListener('keydown', onGlobalKey)
    return () => {
      stopSystemTheme()
      window.removeEventListener('popstate', parseHash)
      window.removeEventListener('hashchange', parseHash)
      window.removeEventListener('keydown', onGlobalKey)
    }
  })

  function searchUrl() {
    return searchHash({
      site: ui.site,
      scope: ui.searchScope,
      slug: ui.slug,
      blogMember: ui.blogMember,
    })
  }

  $effect(() => {
    if (!routed) return
    const baseWant =
      ui.view === 'blog'
        ? blogHash(ui)
        : ui.view === 'search'
          ? searchUrl()
          : ui.view === 'notable'
            ? notableHash(ui.site, currentNotableUrlState(ui.site))
            : talkUrl()
    /* 3.2: the palette's q/scope ride the current route as query params. They
       are not route state — the base address stays identical — so palette
       open/type/scope/close updates replace the current history entry in
       place instead of pushing entries per keystroke. */
    const want = withPaletteParams(baseWant, {
      open: searchPalette.open && ui.view !== 'search',
      query: searchPalette.query,
      scope: searchPalette.scope,
    })
    /* consume the one-shot replace marks up front — whatever branch runs,
       they must not leak into a later push. The stale mark matters here
       because the media branch below can return before the rewrite branch
       reads it. */
    const replaceNext = consumeBlogHashReplace()
    const stale = hashStale
    hashStale = false
    const currentNotableRoute =
      ui.view === 'notable' ? parseNotableHash(location.hash) : null
    /* Digest kind/month are view adjustments on the same screen (and URL
       canonicalization of a pasted digest address), so their writes replace
       the current entry rather than pushing a Back step per toggle/jump. */
    const replaceForNotable =
      ui.view === 'notable' &&
      !!currentNotableRoute &&
      (currentNotableRoute.site === null || currentNotableRoute.site === ui.site)
    if (location.hash === want) return
    /* the palette-only state change: same route base, just updated q/scope */
    if (stripPaletteParams(location.hash) === baseWant) {
      history.replaceState(null, '', want)
      parsedHash = want
      return
    }
    /* push vs replace: navigation (open post, change page, switch
       member/site — the pager's bind:page included) PUSHES, so browser Back
       retraces the user's actual steps. A view adjustment (sort flip,
       filter toggle) REPLACES, so Back skips the adjustment and lands on
       the previous SCREEN instead of replaying it. (Uniform push was the
       pre-URL-state rule; uniform replace was rejected long before that —
       the same toggle resets the page, and Back then jumped past pages the
       user had actually visited. The split is the lightbox's discipline.) */
    /* on the media route: stepping (next/prev) edits the same history
       entry; closing POPS the entry the app pushed on open (Back returns
       to exactly where you were — one press, nothing left behind), and a
       directly-loaded media URL (paste/refresh, nothing behind it to pop)
       is rewritten into its screen address. Elsewhere a consumed focus
       segment cleans up in place. Blog post URLs also end in digits —
       those push normally (each screen is its own history entry, like the
       app) */
    if (/^#\/media\//.test(location.hash)) {
      if (!lightbox.open && mediaWasPushed) {
        mediaWasPushed = false
        history.back() // pop the open-push; popstate → parseHash restores the screen
        return
      }
      history.replaceState(null, '', want)
      parsedHash = want
      return
    }
    /* in-place rewrites: a dead address, a stale tail on a recognized one, a
       member/site disagreement, a retired-path blog URL, or a sort/filter view
       adjustment. A redirect, not a push: pushing would leave the old link in
       history, and Back would land on it forever. */
    if (replaceNext || blogLegacy || stale || replaceForNotable) {
      blogLegacy = false
      history.replaceState(null, '', want)
      parsedHash = want
      return
    }
    /* the one-shot ?msg= scroll target: Thread consumed ui.focusId, so the
       canonical address no longer carries msg — strip it in place instead of
       pushing a duplicate entry for the same screen. (The media overlay's
       ?msg= is its identity, handled by the branch above.) */
    if (!lightbox.open && /[?&]msg=/.test(location.hash) && !/[?&]msg=/.test(want)) {
      history.replaceState(null, '', want)
      parsedHash = want
      return
    }
    /* a real navigation (push) clears a previous dead-address explanation —
       not parseHash: one hash edit can parse twice (popstate + hashchange),
       and the second parse would wipe the notice the first just showed. The
       fallback's own rewrite is a replace, so it keeps it. */
    dismissNotice()
    history.pushState(null, '', want)
    /* the address now matches the state we just wrote: keep parsedHash in
       sync so a later navigation back to an earlier hash isn't mistaken for
       a no-op (opening a hit pushes its screen; a later Back returns to the
       #/talk/… or #/blog/… palette URL parseHash last saw) */
    parsedHash = want
    if (/^#\/media\//.test(want)) mediaWasPushed = true // opening the viewer — remember so close can pop
  })

  /* blogHash lives in lib/blog-hash.ts — it serializes exactly the fields
     of ui that name the blog screen (site/member/post/sort/page), so it's
     unit-testable against parseBlogHash; ui passes structurally. */

  /* M3: first tab stop jumps straight to the view's scroll plane. The plane
     is already role=main tabindex=0 (H1); focusing it also lets arrows/Page
     keys scroll immediately. */
  function skipToContent() {
    document.getElementById('main')?.focus()
  }
</script>

<a
  class="skip-link"
  href="#main"
  onclick={(e) => {
    e.preventDefault()
    skipToContent()
  }}
>Skip to content</a>

<!-- route + action announcements (M9); the screens keep their own live
     status regions next to the content they describe -->
<p id="app-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement()}</p>

<div
  class="phone {ui.site === 'sakurazaka46'
    ? 'sakura-line'
    : ui.site === 'hinatazaka46'
    ? 'hinata-line'
    : 'nogizaka-line'}"
>
  <div class="app-shell" class:has-rail-right={showRail}>
    <NavRail {archive} {siteKeys} />
    <!-- the main plane + context rail move as one stage: view-transition-name
         vt-stage lives here so adding/removing the right rail never changes the
         stage box width or leaves the rail behind as a static root layer -->
    <div class="app-stage">
      <div class="app-main">
        {#if ui.view === 'home'}
          <Home {archive} {members} {siteKeys} />
        {:else if ui.view === 'search'}
          <SearchScreen {archive} />
        {:else if ui.view === 'thread' && current}
          {#key current.slug}
            <Thread {archive} member={current} />
          {/key}
        {:else if ui.view === 'gallery' && current}
          {#key current.slug}
            <Gallery member={current} />
          {/key}
        {:else if ui.view === 'blog'}
          <Blog {archive} />
        {:else if ui.view === 'notable'}
          <Notable {archive} />
        {:else}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div id="main" class="screen" role="main" tabindex="0" use:screenFocus>
            <div class="col">
              <div class="muted-note">Member not found</div>
            </div>
          </div>
        {/if}
      </div>
      {#if ui.view === 'blog' && ui.blogPost != null && ui.blogMember}
        <aside class="rail-right" aria-label="Post context">
          <div class="rail-right-scroll" bind:this={blogRailEl}>
            <BlogPostRail {archive} />
          </div>
          <Scrollbar nested scroller={blogRailEl} flashOnMount />
        </aside>
      {:else if ui.view === 'thread' && current}
        <aside class="rail-right" aria-label="Member context">
          <div class="rail-right-scroll" bind:this={threadRailEl}>
            <ThreadRail {archive} member={current} />
          </div>
          <Scrollbar nested scroller={threadRailEl} flashOnMount />
        </aside>
      {:else if ui.view === 'notable'}
        <aside class="rail-right" aria-label="Digest filters">
          <div class="rail-right-scroll" bind:this={digestRailEl}>
            <NotableRail />
          </div>
          <Scrollbar nested scroller={digestRailEl} flashOnMount />
        </aside>
      {/if}
    </div>
  </div>

  <TabBar {archive} />
</div>

{#if lightbox.open}
  <Lightbox />
{/if}
{#if blogFilter.open}
  <!-- the blog filter sheet: modal over the whole app (D2) — open state
       and focus return to the filter trigger live in the store / Blog.svelte -->
  <BlogFilterSheet {archive} onclose={closeBlogFilterSheet} />
{/if}
{#if digestSheetOpen}
  <!-- Digest filters below the three-pane breakpoint: bottom sheet on
       phones, right-side drawer on 2-pane desktop; the desktop rail renders
       the same controls at ≥ 73.75rem -->
  <NotableFilterSheet onclose={closeNotableFilterSheet} />
{/if}
{#if mobileMenu.open}
  <MobileMenuSheet
    {archive}
    onclose={() => (mobileMenu.open = false)}
    oninfo={openInfoFromMobileMenu}
  />
{/if}
{#if searchPalette.open}
  <SearchPalette {archive} />
{/if}
{#if monthSheet.open}
  <BlogMonthSheet />
{/if}
{#if info.open}
  <!-- the sheet mirrors the side it was opened from: blog views get the
     blog-archive stats, every talk view the message one -->
  <InfoSheet
    {archive}
    blog={!talkView}
    talkView
    returnFocus={infoReturnFocus}
    onclose={() => (info.open = false)}
    onclosed={() => (infoReturnFocus = null)}
  />
{/if}
{#if loginOpen}
  <!-- login gate: modal; the public blog is reachable from the card's visible
       exit button. Any talk view asks for the password (a 401 from a gated
       fetch opens it explicitly too). -->
  <Login />
{/if}
{#if !confirmOpen && !loginOpen && !info.open && !mobileMenu.open && !monthSheet.open && !searchPalette.open && !lightbox.open && !blogFilter.open && !digestSheetOpen}
  <UndoToast />
  <NoticeToast />
{/if}
{#if confirmOpen}
  <ConfirmSheet />
{/if}
