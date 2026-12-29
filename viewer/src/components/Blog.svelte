<script lang="ts">
  /* Blog tab — directory -> member post list -> post detail (app parity).
     The directory shows EVERY member the app knows, grouped by generation;
     members whose backfill hasn't landed yet are greyed. The ⇅ menu switches
     the directory sort: generation (either direction), flat by name, or the
     official "newest posts" cross-member feed. */
  import { scale } from 'svelte/transition'
  import type { Archive, BlogMemberInfo } from '../lib/types'
  import {
    BLOG_PER_PAGE,
    activeFiltersFor,
    genSettingKey,
    markBlogHashReplace,
    memberSettingKey,
    openSearchPalette,
    siteUnreadCount,
    ui,
    type BlogSort,
  } from '../lib/store.svelte'
  import { fmtBlogStamp } from '../lib/format'
  import { blogHash, memberHash } from '../lib/blog-hash'
  import { blogSiteHref } from '../lib/back-href'
  import {
    blogProgress,
    blogReadCount,
    blogReadStats,
    blogUnreadCount,
    findFirstUnread,
    isBlogRead,
    markAllBlogRead,
    markBlogRead,
    markBlogUnread,
    restoreBlogRead,
    snapshotBlogRead,
  } from '../lib/blogRead.svelte'
  import { createRowSelection } from '../lib/rowSelection.svelte'
  import { icon } from '../lib/icons'
  import { popoverScale } from '../lib/motion.svelte'
  import { announce } from '../lib/announce.svelte'
  import { askConfirm } from '../lib/confirm.svelte'
  import { showUndo } from '../lib/undo.svelte'
  import { blogFilter, closeBlogFilterSheet, openBlogFilterSheet, restoreBlogFilterOpener } from '../lib/store.svelte'
  import { fitGap, screenFocus } from '../lib/actions'
  import { onDestroy, tick, untrack } from 'svelte'
  import Scrollbar from './Scrollbar.svelte'
  import BlogMember from './BlogMember.svelte'
  import BlogPager from './BlogPager.svelte'
  import BlogSkeletonRows from './BlogSkeletonRows.svelte'
  import BlogSkeletonPager from './BlogSkeletonPager.svelte'
  import BlogStripPlaceholder from './BlogStripPlaceholder.svelte'
  import BlogPost from './BlogPost.svelte'
  import SelectionBar from './SelectionBar.svelte'
  import MobileMenuButton from './MobileMenuButton.svelte'

  let { archive }: { archive: Archive } = $props()

  const siteKeys = $derived(Object.keys(archive.sites))
  /* the search bar opens the site-scoped search screen — name the group so
     the placeholder matches what will be searched */
  const siteRoman = $derived(archive.sites[ui.site]?.roman ?? ui.site)
  /* generation visibility (the filter sheet): every gen starts shown; unchecking
     one removes its members from the directory (all sorts) and its posts
     from the newest-posts feed. genByKey maps a directory/feed key ->
     gen_num so the feed — which carries no gen of its own — can filter too. */
  const genHidden = $derived(new Set(ui.blogHiddenGens))
  const genByKey = $derived(
    new Map((archive.blogs?.members ?? []).map((b) => [b.key, b.gen_num])),
  )
  /* individually hidden members (the filter sheet), as bare directory keys for
     THIS site — the sheet stores "<site>:<key>" entries */
  const memberHidden = $derived(
    new Set(
      ui.blogHiddenMembers
        .filter((k) => k.startsWith(ui.site + ':'))
        .map((k) => k.slice(ui.site.length + 1)),
    ),
  )
  /* the directory's members under the site's whole filter state: whole-generation
     hides AND individually hidden members (the "Hide graduated members" /
     "Hide relay blogs" buttons bulk-write the same member hides — they have
     no state of their own) — exactly the set every sort can show. */
  const siteMembers = $derived(
    (archive.blogs?.members ?? [])
      .filter((b) => b.site === ui.site)
      .filter((b) => !genHidden.has(genSettingKey(ui.site, b.gen_num)))
      .filter((b) => !memberHidden.has(b.key)),
  )
  /* Empty directory cards (no archived posts) are not listed: they read as
     a blank square rather than a member. The filter sheet keeps the full
     roster, so a missing member can still be found/hidden there. */
  const listedMembers = $derived(siteMembers.filter((b) => (b.count ?? 0) > 0))
  /* member keys hidden for THIS site (gen checkboxes + individually hidden
     members), sent to /api/blog as ?exclude= — the feed is capped at 60
     posts, and with oldest-first the 60 oldest all come from the oldest
     generations, so filtering only on the client would empty the list.
     Reading this derived set in the fetch effect also re-fetches when the
     settings change. */
  const hiddenFeedKeys = $derived.by(() => {
    const keys = new Set<string>()
    for (const b of archive.blogs?.members ?? []) {
      if (b.site !== ui.site || !b.key) continue
      if (
        genHidden.has(genSettingKey(ui.site, b.gen_num)) ||
        memberHidden.has(b.key)
      )
        keys.add(b.key)
    }
    return keys
  })

  type SortId = BlogSort
  const sortOptions: { id: SortId; label: string }[] = [
    { id: 'gen-asc', label: 'Generation (old → new)' },
    { id: 'gen-desc', label: 'Generation (new → old)' },
    { id: 'name-asc', label: 'Name (A → Z)' },
    { id: 'name-desc', label: 'Name (Z → A)' },
    { id: 'latest', label: 'Newest first' },
    { id: 'oldest', label: 'Oldest first' },
  ]

  type Section = { label: string; members: BlogMemberInfo[] }
  const sections = $derived.by(() => {
    const byNum = new Map<number, BlogMemberInfo[]>()
    const other: BlogMemberInfo[] = []
    for (const b of listedMembers) {
      if (b.gen_num == null) {
        other.push(b)
        continue
      }
      const arr = byNum.get(b.gen_num) ?? []
      arr.push(b)
      byNum.set(b.gen_num, arr)
    }
    const out: Section[] = [...byNum.entries()]
      .sort((a, b) => (ui.blogSort === 'gen-desc' ? b[0] - a[0] : a[0] - b[0]))
      .map(([n, members]) => ({ label: `${n}期生`, members }))
    if (other.length) out.push({ label: 'その他', members: other })
    return out
  })

  /* Name (A→Z / Z→A): one flat grid, no generation grouping. Sorts by the
     kana reading — kanji strings give Intl.Collator('ja') fits. Relay
     期生リレー accounts stay pinned ahead of the members in both directions
     (sibling relays in relay-start order, so 新4期生 follows 4期生 here too). */
  const ja = new Intl.Collator('ja')
  const byName = $derived(
    [...listedMembers].sort(
      (a, b) =>
        (b.relay ? 1 : 0) - (a.relay ? 1 : 0) ||
        (a.relay && b.relay
          ? String(a.first ?? '9999').localeCompare(String(b.first ?? '9999'))
          : 0) ||
        ja.compare(a.kana ?? a.name, b.kana ?? b.name) * (ui.blogSort === 'name-desc' ? -1 : 1),
    ),
  )

  /* 新着順: the official "everyone's posts, newest first" feed */
  type LatestPost = {
    key: string
    member: string
    id: string
    title: string | null
    at: string
    thumbnail: string | null
    thumb: string | null // square /thumbs/blog crop — falls back to `thumbnail`
    lead: string | null
  }
  let latest = $state<LatestPost[] | null>(null)
  let latestTotal = $state(0) // visible posts across ALL pages (drives the pager)
  let feedLoadedPage = $state(1)
  let feedError = $state('')
  let feedRequesting = $state(false)
  let feedRefreshing = $state(false)
  let feedStatus = $state('')
  let feedRetryTick = $state(0)
  let feedListIdentity = ''
  let feedSeq = 0
  let pendingFeedPager: number | null = null
  /* the feed fetch excludes hiddenFeedKeys; serialize it so the fetch effect
     tracks the set's CONTENT, not the Set instance. A reindex swaps the
     archive and re-derives hiddenFeedKeys on every sync — depending on the
     fresh Set would blank the list to "Loading…" even though nothing the
     feed asks for changed. */
  const hiddenFeedParam = $derived([...hiddenFeedKeys].sort().join(','))
  /* the directory column's width — picks the pager's numbered-window size,
     same clientWidth binding the member list uses */
  let colW = $state(0)
  let dirScreen = $state<HTMLElement | null>(null)

  /* "Showing x-y of N blogs", pager math shared with the member list */
  const feedPages = $derived(Math.max(1, Math.ceil(latestTotal / BLOG_PER_PAGE)))
  const feedStart = $derived((feedLoadedPage - 1) * BLOG_PER_PAGE + 1)
  const feedEnd = $derived(Math.min(feedLoadedPage * BLOG_PER_PAGE, latestTotal))
  const feedPageAnnouncement = (pg: number, totalN: number, count: number) => {
    const pageCount = Math.max(1, Math.ceil(totalN / BLOG_PER_PAGE))
    return `Page ${pg} of ${pageCount}, ${count} ${count === 1 ? 'post' : 'posts'}`
  }
  /* belt-and-braces client-side filter on a response (the server excludes
     hidden members too — see hiddenFeedKeys). Applied at settle so the
     displayed rows stay mounted and unchanged while a refresh is in flight. */
  function visibleFeedPosts(posts: LatestPost[]): LatestPost[] {
    return posts.filter((p) => {
      if (memberHidden.has(p.key)) return false
      return !genHidden.has(genSettingKey(ui.site, genByKey.get(p.key) ?? null))
    })
  }
  function noteFeedPagerClick(e: MouseEvent) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const a = (e.target as Element | null)?.closest?.('a[data-page]')
    if (!a || !a.closest('.blog-pager')) return
    const n = Number((a as HTMLElement).dataset.page)
    if (Number.isFinite(n)) pendingFeedPager = n
  }
  function focusFeedPagerCurrent() {
    dirScreen
      ?.querySelector<HTMLElement>('.rows-region .pg-num.cur')
      ?.focus({ preventScroll: true })
  }
  function startFeedLoad(
    req: { site: string; sort: BlogSort; page: number; exclude: string },
    id: number,
  ) {
    const identity = `${req.site}:${req.sort}`
    const sameList = identity === feedListIdentity
    const hadStale = sameList && !!latest && latest.length > 0
    if (!sameList) {
      feedListIdentity = identity
      pendingFeedPager = null
    }
    if (!hadStale) {
      latest = null
      latestTotal = 0
      feedLoadedPage = req.page
    }
    if (pendingFeedPager !== null && pendingFeedPager !== req.page) pendingFeedPager = null
    const pageChanged = feedLoadedPage !== req.page
    feedError = ''
    feedRequesting = true
    feedRefreshing = hadStale
    feedStatus = hadStale
      ? pageChanged
        ? `Refreshing page ${req.page}`
        : 'Refreshing posts'
      : 'Loading posts'
    dirScreen?.scrollTo(0, 0) // a page/sort/site change lands at the top
    const exclude = req.exclude ? req.exclude.split(',') : []
    fetch(
      `/api/blog?site=${encodeURIComponent(req.site)}&limit=${BLOG_PER_PAGE}` +
        `&offset=${(req.page - 1) * BLOG_PER_PAGE}` +
        (req.sort === 'oldest' ? '&order=asc' : '') +
        (exclude.length ? `&exclude=${encodeURIComponent(exclude.join(','))}` : ''),
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { posts: LatestPost[]; total: number }) => {
        if (id !== feedSeq) return
        if (!d.posts.length && req.page > 1) {
          /* the visible set shrank past this page (settings toggle) — fall
             back to page 1 instead of a dead empty page */
          ui.blogFeedPage = 1
          return
        }
        feedRequesting = false
        feedRefreshing = false
        feedError = ''
        latest = visibleFeedPosts(d.posts)
        latestTotal = d.total
        feedLoadedPage = req.page
        feedSel.resetAnchor() // a new page is a new range anchor; the old page's hovered row is gone
        if (latest.length) {
          feedStatus = feedPageAnnouncement(req.page, d.total, latest.length)
          if (pendingFeedPager === req.page) {
            void tick().then(() => {
              if (id === feedSeq) focusFeedPagerCurrent()
            })
            pendingFeedPager = null
          }
        } else {
          feedStatus = 'No posts yet'
          if (pendingFeedPager === req.page) pendingFeedPager = null
        }
      })
      .catch((e) => {
        if (id !== feedSeq) return
        feedRequesting = false
        feedRefreshing = false
        feedError = e instanceof Error ? e.message : String(e)
        feedStatus = ''
      })
  }
  $effect(() => {
    if (!ui.blogMember && (ui.blogSort === 'latest' || ui.blogSort === 'oldest')) {
      const req = {
        site: ui.site,
        sort: ui.blogSort as BlogSort,
        page: ui.blogFeedPage,
        exclude: hiddenFeedParam,
      }
      void feedRetryTick
      const id = ++feedSeq
      untrack(() => startFeedLoad(req, id))
      return () => {
        if (feedSeq === id) feedSeq++
      }
    }
  })

  /* the directory's per-site read progress (the strip under the search bar;
     computed from the index's per-member counts + lib/blogRead — no post
     lists fetched). Computed over siteMembers — the filtered set, which
     is EXACTLY the set of members the feed sorts can show — so it doubles
     as the feed strip's
     progress, and "Mark all read" there iterates this same set:
     filtered-out members keep their read state untouched. */
  const dirStats = $derived(blogReadStats(siteMembers))
  /* 2.2: compact phone summaries — the directory lists every member (not
     paginated) so it shows the site total; the feed keeps the page range so a
     multi-page list never looks like the whole archive fits on the page. */
  const dirCompact = $derived(
    `${dirStats.total} ${dirStats.total === 1 ? 'post' : 'posts'} · ${dirStats.read} read`,
  )
  const feedRange = $derived(
    feedPages === 1
      ? `${latestTotal} ${latestTotal === 1 ? 'post' : 'posts'}`
      : `${feedStart}–${feedEnd} of ${latestTotal}`,
  )
  const feedCompact = $derived(`${feedRange} · ${dirStats.read} read`)

  /* feed selection + read actions (shared engine, lib/rowSelection) --
     The feed rows select exactly like the member list's: long-press
     (touch) or the hover checkbox (desktop) starts, taps toggle,
     shift-click/check range-selects, the bottom bar marks read/unread.
     Rows span members, so they're tokened "memberKey:postId" — the engine
     never parses tokens; marking maps back through tokParts(). Selection
     is session-local for THIS feed: paging keeps it (sweep several pages,
     the token carries the member), a site or sort switch names a
     different list and starts clean. */
  const feedSel = createRowSelection({
    screen: () => dirScreen,
    rows: () =>
      !ui.blogMember && (ui.blogSort === 'latest' || ui.blogSort === 'oldest') && latest
        ? latest.map((p) => `${p.key}:${p.id}`)
        : [],
  })
  onDestroy(() => feedSel.destroy())
  $effect(() => {
    void ui.site
    void ui.blogSort
    feedSel.clearSel()
  })
  /* "memberKey:postId" back to its parts — lastIndexOf because ids are
     digits but keys may name whatever the archive directory does */
  function tokParts(tok: string): { key: string; id: number } {
    const c = tok.lastIndexOf(':')
    return { key: tok.slice(0, c), id: Number(tok.slice(c + 1)) }
  }
  function markSel(read: boolean) {
    const keys = new Set<string>()
    for (const tok of feedSel.sel) {
      const { key, id } = tokParts(tok)
      if (Number.isFinite(id)) keys.add(key)
    }
    const snapshot = snapshotBlogRead(keys)
    let n = 0
    for (const tok of feedSel.sel) {
      const { key, id } = tokParts(tok)
      if (!Number.isFinite(id)) continue
      read ? markBlogRead(key, id) : markBlogUnread(key, id)
      n++
    }
    feedSel.clearSel()
    if (n) {
      showUndo(
        read ? `Marked ${n} read.` : `Marked ${n} unread.`,
        () => {
          restoreBlogRead(snapshot)
          announce('Read state restored')
        },
      )
    }
  }
  /* desktop right-click actions on a feed row (the engine holds the menu
     state; marking needs the token -> (member, post) mapping this view owns) */
  function feedCtxMark() {
    const c = feedSel.ctx
    if (!c) return
    const { key, id } = tokParts(c.token)
    if (isBlogRead(key, id)) markBlogUnread(key, id)
    else markBlogRead(key, id)
    feedSel.closeCtx()
  }
  function feedCtxSelect() {
    const c = feedSel.ctx
    if (!c) return
    feedSel.select(c.token)
    feedSel.closeCtx()
  }

  /* "Mark all read" for a mixed-member feed: every post of every member
     the current filters leave visible (siteMembers — the same set whose
     posts the feed can show, and whose aggregate dirStats the strip
     displays). Each member marks via its wildcard (markAllBlogRead), so
     thousands of unknown ids read without fetching every page, and
     filtered-out members — gen-hidden and member-hidden — are never
     touched. */
  async function markAllFeedRead() {
    const members = siteMembers
    const totalPosts = members.reduce((n, b) => n + (b.count ?? 0), 0)
    if (!members.length) return
    const ok = await askConfirm({
      title: `Mark all ${totalPosts} posts read?`,
      body: `Only the ${members.length} member${members.length === 1 ? '' : 's'} your filters leave visible are affected. You can undo this afterwards.`,
      confirmLabel: 'Mark all read',
    })
    if (!ok) return
    const snapshot = snapshotBlogRead(members.map((b) => b.key))
    for (const b of members) markAllBlogRead(b.key)
    showUndo(`Marked all ${totalPosts} posts read.`, () => {
      restoreBlogRead(snapshot)
      announce('Read state restored')
    })
  }

  /* first-unread jump (feed flavor)
     "First unread" walks THIS SITE's feed oldest-first (?order=asc, the
     same filter exclusions the list itself fetches with) until it hits a post
     the user hasn't read — across members, so it's the oldest unread
     anywhere in the visible archive (a half-read post still wins if it's
     the oldest one: progress isn't read). The hit is OPENED directly,
     exactly like tapping its row: the feed context (sort/filters/page)
     rides in the URL via from=feed, so the post's prev/next walk the feed
     and Back returns to wherever the user was reading. The walk is pure
     network reads (read state is local), so it pages through the site's
     whole archive in 200-post batches until the first unread. */
  let jumpBusy = $state(false)
  let jumpToken = 0 // a second click or a context change invalidates the walk

  async function jumpToOldestUnread() {
    if (jumpBusy) return
    const token = ++jumpToken
    jumpBusy = true
    try {
      const hit = await findFirstUnread(
        (p) => !isBlogRead(p.key!, p.id),
        async (offset, limit) => {
          const r = await fetch(
            `/api/blog?site=${encodeURIComponent(ui.site)}&order=asc&limit=${limit}&offset=${offset}` +
              (hiddenFeedKeys.size
                ? `&exclude=${encodeURIComponent([...hiddenFeedKeys].join(','))}`
                : ''),
          )
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return ((await r.json()) as { posts: LatestPost[] }).posts
        },
      )
      if (token !== jumpToken) return // superseded while walking
      if (!hit || !hit.key) {
        // everything read since the strip was drawn
        announce('No unread posts')
        return
      }
      if (hiddenFeedKeys.has(hit.key)) return // filters changed mid-walk — the hit is hidden now
      ui.blogMember = hit.key
      ui.blogPost = Number(hit.id)
      ui.blogPostFrom = 'feed'
    } catch (e) {
      console.error('first-unread walk failed:', e)
      if (token === jumpToken)
        announce('Could not search for unread posts')
    } finally {
      if (token === jumpToken) jumpBusy = false
    }
  }

  let menuOpen = $state(false)
  let sortBtn = $state<HTMLButtonElement>()
  /* D2: the filter sheet mounts from App.svelte OUTSIDE .phone (like every
     other dialog) so the app behind it inert-sets; open/close state lives in
     the store. This effect returns focus to the filter trigger after every close
     path (Done, backdrop, Esc here or in the sheet) — the sheet is modal, so
     the keyboard user would be stranded behind its backdrop otherwise. It
     runs after App's inert effect lifts the .phone inert on the same state
     change, so the trigger is focusable again by then. */
  let filterBtn = $state<HTMLElement>()
  let sheetWasOpen = false
  $effect(() => {
    if (blogFilter.open) {
      sheetWasOpen = true
      return
    }
    if (!sheetWasOpen) return
    sheetWasOpen = false
    /* deferred past the effect flush: App's inert effect lifts .phone's
       inert on this same state change, and the filter trigger is only focusable
       once that has run */
    void tick().then(() => restoreBlogFilterOpener())
  })
  function closeSheet() {
    if (!blogFilter.open) return
    closeBlogFilterSheet()
  }
  function pickSort(id: SortId) {
    if (id !== ui.blogSort) {
      ui.blogSort = id
      ui.blogFeedPage = 1 // the page numbers name a different list now
      markBlogHashReplace() // a sort flip is a view adjustment — Back skips it
    }
    menuOpen = false
    sortBtn?.focus({ preventScroll: true })
  }
  /* 3.2: the search bar opens the palette overlay on the Blogs scope */
  function openSearch(e: MouseEvent) {
    openSearchPalette('blogs', e.currentTarget as Element)
  }
  /* how many filters the active site has on — the filter button's badge, the
     sheet Reset's disabled state and its own count. Saved defaults
     are invisible once a reload brought them back, which is exactly when a
     count on the icon earns its keep. */
  const hiddenCount = $derived(activeFiltersFor(ui.site))
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key !== 'Escape') return
    /* a disclosure menu unmounts its items; hand focus back to the trigger
       before closing so the keyboard user isn't dropped on <body> */
    if (menuOpen) sortBtn?.focus({ preventScroll: true })
    menuOpen = false
    closeSheet()
    feedSel.closeCtx()
    feedSel.clearSel()
  }}
/>

{#if ui.blogPost != null && ui.blogMember}
  <BlogPost {archive} />
{:else if ui.blogMember}
  <BlogMember {archive} />
{:else}
  <header class="head">
    <h1 class="title-left blog-title">Blogs</h1>
    <button
      class="ic"
      aria-label="sort"
      aria-expanded={menuOpen}
      aria-controls="blog-sort-menu"
      bind:this={sortBtn}
      onclick={() => (menuOpen = !menuOpen)}
    >
      {@html icon('sort')}
    </button>
    <!-- the funnel opens the filter sheet (per-generation accordions of member
         chips; the graduated/relay apply buttons bulk-write member hides) -->
    <button
      class="ic"
      aria-label={hiddenCount ? `filters (${hiddenCount} on)` : 'filters'}
      bind:this={filterBtn}
      onclick={() => openBlogFilterSheet()}
    >
      {@html icon('filter')}
      {#if hiddenCount}
        <span class="count-badge">{hiddenCount}</span>
      {/if}
    </button>
    <MobileMenuButton />
    {#if menuOpen}
      <button
        class="menu-backdrop"
        aria-label="close menu"
        tabindex="-1"
        onclick={() => (menuOpen = false)}
      ></button>
      <div
        class="blog-sort-menu"
        id="blog-sort-menu"
        role="group"
        aria-label="sort posts"
        transition:scale={popoverScale()}
      >
        {#each sortOptions as o (o.id)}
          <button class:on={ui.blogSort === o.id} onclick={() => pickSort(o.id)}>
            <span>{o.label}</span>
            {#if ui.blogSort === o.id}{@html icon('check')}{/if}
          </button>
        {/each}
      </div>
    {/if}
  </header>


  <!-- site pills = navigation (the site is in the blog route too); the
       address carries the current sort and the TARGET site's filters, and
       resets the feed page, which is what the pill's click used to set -->
  <nav class="sites" aria-label="sites">
    {#each siteKeys as k (k)}
      {@const n = k === ui.site ? 0 : siteUnreadCount(archive, k)}
      <a
        class:on={k === ui.site}
        aria-current={k === ui.site ? 'page' : undefined}
        href={blogSiteHref(ui, k)}
        data-site={k}
      >
        <span class="site-fill" aria-hidden="true"></span>
        <span class="site-label" lang="ja">{archive.sites[k]?.name ?? k}</span>
        {#if n > 0}
          <span
            class="site-unread"
            style:--unread-bg={`var(--badge-${k}, var(--badge))`}
            aria-hidden="true"
            title={`${n} unread`}
          >{n > 99 ? '99+' : n}</span>
          <span class="sr-only">, {n} unread</span>
        {/if}
      </a>
    {/each}
  </nav>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div id="main" class="screen" role="main" tabindex="0" use:screenFocus use:fitGap bind:this={dirScreen}>
    {#if feedSel.traceEnabled}
      <div
        style="position:fixed;top:8px;left:50%;translate:-50% 0;z-index:999;background:#000c;color:#5f5;font:12px/1.5 monospace;padding:6px 10px;white-space:pre;pointer-events:none;border-radius:4px"
      >
        {feedSel.flingInfo || 'flingtrace on'}
      </div>
    {/if}
    <div class="col blog-directory" class:selmode={feedSel.selMode} bind:clientWidth={colW}>
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{feedStatus}</p>
    <Scrollbar />
    <!-- 2.2: search + progress/count strips live inside the scroll plane so
         they scroll away on phones; at ≥45rem CSS pins this block sticky at
         the top of the plane, preserving the desktop chrome. -->
    <div class="blog-chrome">
      <div class="searchbar">
        <button
          class="search-trigger"
          type="button"
          onclick={openSearch}
        >
          <span class="st-ic" aria-hidden="true">{@html icon('search')}</span>
          <span class="st-label">Search {siteRoman} blog posts</span>
          <span class="kbd-hints" aria-hidden="true"><kbd>⌘K</kbd><kbd>/</kbd></span>
        </button>
      </div>

      <!-- directory read progress: shown for the gen/name sorts (the feed
           sorts have their own Showing strip in the same slot instead) -->
      {#if !(ui.blogSort === 'latest' || ui.blogSort === 'oldest') && dirStats.total > 0}
        <div class="blog-count blog-progress-strip">
          <span class="strip-wide">{dirStats.read}/{dirStats.total} read</span>
          <span class="strip-compact">{dirCompact}</span>
        </div>
      {/if}

      <!-- feed count strip: gated on `latest` like BlogMember gates on
           `entries` — stale totals don't outlive the loading state of the
           page they describe. The read side is the site's filtered aggregate
           (dirStats = siteMembers = exactly the members the feed can show),
           and the actions match: "Mark all read" marks every visible member's
           posts via their wildcards; filtered-out members are never touched. -->
      {#if (ui.blogSort === 'latest' || ui.blogSort === 'oldest') && latest && latestTotal > 0}
        <div class="blog-count blog-count-strip">
          <span class="strip-wide">
            Showing {feedStart}-{feedEnd} of {latestTotal} blogs{#if feedRefreshing}<span class="loading-suffix">{' · Updating…'}</span>{/if}
          </span>
          <span class="strip-compact">
            <span class="compact-range">{feedRange}</span>{#if !feedRefreshing}<span class="compact-read">{' · '}{dirStats.read} read</span>{/if}{#if feedRefreshing}<span class="loading-suffix">{' · Updating…'}</span>{/if}
          </span>
          <span class="rd-progress" title="{dirStats.read} of {dirStats.total} read">
            {dirStats.read}/{dirStats.total} read
          </span>
          {#if dirStats.total - dirStats.read > 0}
            <!-- the two actions sit together as ONE flex child: the strip is
                 space-between, so two loose buttons would be pinned to opposite
                 ends with the whole gap between them -->
            <span class="mark-actions">
              <button class="mark-all" disabled={jumpBusy} aria-busy={jumpBusy} onclick={jumpToOldestUnread}>
                {jumpBusy ? 'Looking…' : 'First unread'}
              </button>
              <button class="mark-all" onclick={markAllFeedRead}>Mark all read</button>
            </span>
          {/if}
        </div>
      {:else if (ui.blogSort === 'latest' || ui.blogSort === 'oldest') && feedRequesting && !latest && !feedError}
        <BlogStripPlaceholder />
      {/if}
      <div class="load-bar" class:on={feedRefreshing && !feedError} aria-hidden="true"><i></i></div>
    </div>
    {#snippet card(b: BlogMemberInfo)}
      <!-- an <a href> for archived members so middle-/ctrl-click and the
           context menu's open-in-new-tab work natively; unarchived ones stay
           disabled <button>s (no href = inert anchor, no focus, no menu) -->
      <svelte:element
        this={b.count ? 'a' : 'button'}
        class="blog-card"
        class:empty={!b.count}
        class:grad={b.graduated}
        href={b.count && b.key ? memberHash(ui.site, b.key) : undefined}
        disabled={b.count ? undefined : true}
        title={b.count ? '' : 'not archived yet'}
      >
        {#if b.thumb}
          <img src={b.thumb} loading="lazy" alt="" />
        {:else}
          <div class="ph"></div>
        {/if}
        <span class="nm" lang="ja">{b.name}{b.graduated ? ' (卒)' : ''}</span>
        {#if b.roman}<span class="sub">{b.roman}</span>{/if}
        <span class="dt">{b.count ? fmtBlogStamp(b.last!) : '—'}</span>
        {#if !b.count}<span class="sr-only">not archived yet</span>{/if}
        {#if b.count && blogUnreadCount(b.key, b.count) > 0}
          <!-- unread badge: posts not yet read (in-progress ones included);
               the hidden text carries the exact split, the visible number
               stays for the compact card -->
          <span
            class="unread-badge"
            title="{blogReadCount(b.key, b.count)}/{b.count} read"
          >
            <span class="sr-only">{blogUnreadCount(b.key, b.count)} unread · {blogReadCount(b.key, b.count)} of {b.count} read</span>
            <span aria-hidden="true">{blogUnreadCount(b.key, b.count)}</span>
          </span>
        {/if}
      </svelte:element>
    {/snippet}

    {#if !(archive.blogs?.members ?? []).some((b) => b.site === ui.site)}
      <p class="muted-note">
        Nothing archived for this site yet
      </p>
    {:else if !siteMembers.length}
      <p class="muted-note">
        Every generation is hidden
      </p>
    {:else if !listedMembers.length}
      <p class="muted-note">
        No archived blogs to show
      </p>
    {:else if ui.blogSort === 'latest' || ui.blogSort === 'oldest'}
      <div
        class="rows-region"
        class:is-stale={feedRefreshing}
        aria-busy={feedRequesting ? 'true' : undefined}
        onclickcapture={noteFeedPagerClick}
      >
      {#if feedError}
        <div class="stale-alert" role="alert">
          <span>
            Could not load — {feedError}{#if latest && latest.length}. Showing page {feedLoadedPage}.{/if}
          </span>
          <button type="button" class="retry-btn" onclick={() => (feedRetryTick += 1)}>Retry</button>
        </div>
      {/if}
      {#if feedRequesting && !latest}
        <div class="blog-latest"><BlogSkeletonRows /></div>
        <BlogSkeletonPager compact={colW > 0 && colW < 32 * 16} />
      {:else if latest}
        {#if latest.length}
        <div class="blog-latest">
          {#each latest as p, i (p.key + '/' + p.id)}
            {@const tok = `${p.key}:${p.id}`}
            <!-- the feed row is a split-anchor row like the member list's
                 (SelectionBar/brush parity): the checkbox lives OUTSIDE the
                 links, a plain click opens the post, a checkbox click
                 selects, a row tap toggles while selecting, long-press
                 enters selection, right-click offers a per-row mark.
                 Svelte 5 forbids an <a> inside an <a> (node_invalid_placement),
                 so the post link is split over its thumb and text and the
                 member name is its own third link to the member's blog list
                 (page 1, the member list's own default sort). All stay real
                 anchors — middle-/ctrl-click works on each. -->
            <div
              class="blog-post-row"
              role="presentation"
              data-i={i}
              class:sel={feedSel.sel.has(tok)}
              class:range={feedSel.inPreview(i)}
              class:unread={!isBlogRead(p.key, Number(p.id))}
              onpointerenter={() => feedSel.setHover(i)}
              onpointerleave={() => feedSel.clearHover(i)}
              onpointerdown={(ev) => feedSel.pressStart(ev, tok)}
              onclickcapture={feedSel.clickCapture}
              oncontextmenu={(ev) => feedSel.openCtx(ev, tok)}
            >
              <input
                type="checkbox"
                class="row-check"
                checked={feedSel.sel.has(tok)}
                aria-label="Select this post"
                onclick={(ev) => feedSel.checkClick(ev, tok, i)}
              />
              <!-- the post URL embeds THE FEED's context (its sort, filters
                   and page, plus from=feed) so prev/next walk the feed in
                   order and back lands on the same feed page -->
              <a
                class="row-thumb"
                aria-label={`Open post: ${p.title || '(Untitled)'}`}
                href={blogHash({
                  ...ui,
                  blogMember: p.key,
                  blogPost: Number(p.id),
                  blogPostFrom: 'feed',
                })}
                onclick={(ev) => feedSel.rowClick(ev, tok, i)}
              >
                {#if p.thumbnail}
                  <img src={p.thumb ?? p.thumbnail} loading="lazy" alt="" />
                {:else}
                  <div class="ph"></div>
                {/if}
              </a>
              <a
                class="row-text"
                href={blogHash({
                  ...ui,
                  blogMember: p.key,
                  blogPost: Number(p.id),
                  blogPostFrom: 'feed',
                })}
                onclick={(ev) => feedSel.rowClick(ev, tok, i)}
              >
                <span class="ttl" lang="ja">{p.title || '(Untitled)'}</span>
                <span class="lead" lang="ja">{p.lead ?? ''}</span>
              </a>
              <!-- unread badge pinned top-right like the member list's rows
                   (a direct row child — the .blog-post-row > .rd-* rule
                   positions it; the meta line keeps only name + stamp) -->
              {#if !isBlogRead(p.key, Number(p.id))}
                {@const pr = blogProgress(p.key, Number(p.id))}
                {#if pr != null}
                  <span class="rd-chip" title="{Math.round(pr)}% read">
                    <span class="sr-only">{Math.round(pr)}% read</span>
                    <span aria-hidden="true">{Math.round(pr)}%</span>
                  </span>
                {:else}
                  <span class="rd-dot"><span class="sr-only">Unread</span></span>
                {/if}
              {/if}
              <span class="by">
                <a
                  class="nm"
                  lang="ja"
                  href={blogHash({
                    ...ui,
                    blogMember: p.key,
                    blogPost: null,
                    blogPostFrom: null,
                    blogPage: 1,
                  })}
                >{p.member}</a>
                <span class="dt">{fmtBlogStamp(p.at)}</span>
              </span>
            </div>
          {/each}
        </div>
        <BlogPager
          page={feedLoadedPage}
          pages={feedPages}
          {colW}
          label="feed pagination"
          hrefFor={(p) => blogHash({ ...ui, blogMember: null, blogPost: null, blogFeedPage: p })}
        />
        {:else}
          <div class="muted-note">No posts yet.</div>
        {/if}
      {/if}
      </div>
    {:else if ui.blogSort === 'name-asc' || ui.blogSort === 'name-desc'}
      <div class="blog-grid name-grid">
        {#each byName as b (b.uuid)}
          {@render card(b)}
        {/each}
      </div>
    {:else}
      {#each sections as sec (sec.label)}
        <h2 class="blog-gen" lang="ja">{sec.label}</h2>
        <div class="blog-grid">
          {#each sec.members as b (b.uuid)}
            {@render card(b)}
          {/each}
        </div>
      {/each}
    {/if}
    </div>
  </div>
{/if}

{#if feedSel.sel.size > 0 && !ui.blogMember && (ui.blogSort === 'latest' || ui.blogSort === 'oldest')}
  <!-- the feed's selection action bar (shared SelectionBar); gated on the
       feed actually being the view — Blog.svelte stays mounted while the
       member list is open, and a stale selection must not float a bar
       under the wrong list -->
  <SelectionBar
    count={feedSel.sel.size}
    pageAllSelected={feedSel.pageAllSelected}
    onTogglePage={feedSel.togglePageSel}
    onMark={markSel}
    onClear={feedSel.clearSel}
  />
{/if}

{#if feedSel.ctx && !ui.blogMember && (ui.blogSort === 'latest' || ui.blogSort === 'oldest')}
  <!-- desktop right-click menu on a feed row: flip one post without
       entering selection (same gate as the bar above) -->
  {@const pt = tokParts(feedSel.ctx.token)}
  <div
    class="row-ctx"
    role="group"
    aria-label="post actions"
    style:left={`${feedSel.ctx.x}px`}
    style:top={`${feedSel.ctx.y}px`}
    style:transform-origin={feedSel.ctx.origin}
    transition:scale={popoverScale()}
  >
    <button onclick={feedCtxMark}>
      <span>{isBlogRead(pt.key, pt.id) ? 'Mark unread' : 'Mark read'}</span>
    </button>
    <button onclick={feedCtxSelect}>
      <span>Select</span>
    </button>
  </div>
{/if}
