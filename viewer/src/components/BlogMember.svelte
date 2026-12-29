<script lang="ts">
  /* one member's blog post list — thumbnail cards like the app: square thumb
     left, pink title, two-line lead, stamp bottom-right. Paginated: 25 posts
     per page, first/prev/numbered/next/last pager at the bottom (server
     slices via ?limit/?offset). The numbered window adapts to the column
     the way the card grids pick their column count: 3 numbers at the
     430px floor, 5 up to tablet-wide, 7 beyond — and below ~560px the row
     also compacts (smaller circles, tighter gaps) so it fits without
     spilling under the scrollbar's grab band. The page is baked into the
     URL as #/blog/<key>?p=<n> (bare = page 1) so links to a specific page
     are shareable. */
  import type { Archive, BlogEntry } from '../lib/types'
  import { BLOG_PER_PAGE, markBlogHashReplace, monthSheet, openMonthSheet, openSearchPalette, ui, type MemberSort } from '../lib/store.svelte'
  import { blogDirectoryHref } from '../lib/back-href'
  import { blogHash, memberHash } from '../lib/blog-hash'
  import {
    blogProgress,
    blogReadCount,
    blogUnreadCount,
    findOldestUnreadBlogPost,
    isBlogRead,
    markAllBlogRead,
    markBlogRead,
    markBlogUnread,
    restoreBlogRead,
    snapshotBlogRead,
  } from '../lib/blogRead.svelte'
  import { createRowSelection } from '../lib/rowSelection.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import BlogPager from './BlogPager.svelte'
  import SelectionBar from './SelectionBar.svelte'
  import MemberDigests from './MemberDigests.svelte'
  import MonthCalendar from './MonthCalendar.svelte'
  import MobileMenuButton from './MobileMenuButton.svelte'
  import { fmtBlogStamp, fmtMonthKey, fmtMonthKeyLong, fmtMonthKeyShort } from '../lib/format'
  import { loadMemberDigests } from '../lib/digests'
  import type { MemberDigests as MemberDigestsData } from '../lib/types'
  import { icon } from '../lib/icons'
  import { announce } from '../lib/announce.svelte'
  import { askConfirm } from '../lib/confirm.svelte'
  import { showUndo } from '../lib/undo.svelte'
  import { clickOutside, fitGap, screenFocus } from '../lib/actions'
  import { scale } from 'svelte/transition'
  import { popoverScale, prefersReducedMotion } from '../lib/motion.svelte'
  import { onDestroy, tick, untrack } from 'svelte'
  import BlogSkeletonRows from './BlogSkeletonRows.svelte'
  import BlogSkeletonPager from './BlogSkeletonPager.svelte'
  import BlogStripPlaceholder from './BlogStripPlaceholder.svelte'
  import MemberDigestsSkeleton from './MemberDigestsSkeleton.svelte'

  let { archive }: { archive: Archive } = $props()

  const PER_PAGE = BLOG_PER_PAGE // shared so back-from-post computes the same page size

  const key = $derived(ui.blogMember!)
  const info = $derived(archive.blogs?.members.find((b) => b.key === key) ?? null)
  const memberName = $derived(info?.name ?? key.replace(/_/g, ' '))

  /* the ⇅ menu: newest-first (the official app's order) or oldest-first */
  const sortOptions: { id: MemberSort; label: string }[] = [
    { id: 'latest', label: 'Newest first' },
    { id: 'oldest', label: 'Oldest first' },
  ]
  let menuOpen = $state(false)
  let sortBtn = $state<HTMLButtonElement>()
  function pickSort(id: MemberSort) {
    if (id !== ui.blogMemberSort) {
      ui.blogMemberSort = id
      ui.blogPage = 1 // the page numbers name a different ordering now
      markBlogHashReplace() // a sort flip is a view adjustment — Back skips it
    }
    menuOpen = false
    sortBtn?.focus({ preventScroll: true })
  }
  /* the row links carry THIS list's context (sort + page) in the post URL,
     so the post's prev/next chain and back target derive from the address */
  const postHref = (id: string | number) =>
    blogHash({ ...ui, blogPost: Number(id), blogPostFrom: null })

  /* 3.2: search bar opens the palette on this member's posts */
  function openSearch(e: MouseEvent) {
    openSearchPalette('member', e.currentTarget as Element)
  }

  let entries = $state<BlogEntry[] | null>(null)
  let total = $state(0)
  let loadedPage = $state(1)
  let error = $state('')
  let loading = $state(false)
  let refreshing = $state(false)
  let status = $state('')
  let retryTick = $state(0)
  let listIdentity = ''
  let loadSeq = 0
  let pendingPagerTarget: number | null = null
  let colW = $state(0) // .col width — picks the numbered-window size
  let months = $state<{ month: string; count: number }[]>([])
  const postCount = (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}`
  const selectedCount = $derived(
    ui.blogMonth ? (months.find((m) => m.month === ui.blogMonth)?.count ?? total) : 0,
  )
  const monthYears = $derived(
    [...new Set(months.map((m) => m.month.slice(0, 4)))].sort((a, b) => b.localeCompare(a)),
  )
  function monthFilterLabel(month: string | null) {
    if (!month) return 'Filter posts by month: All months'
    const count = months.find((m) => m.month === month)?.count ?? selectedCount
    return `Filter posts by month: ${fmtMonthKeyLong(month)}, ${postCount(count)}`
  }

  /* 3.3: desktop anchored calendar popover + phone bottom sheet (App mounts
     the sheet outside .phone for the modal/inert contract). */
  let calOpen = $state(false)
  let calYear = $state('')
  let calBtn = $state<HTMLButtonElement>()
  let headCalBtn = $state<HTMLButtonElement>()
  function toggleCalendar() {
    if (calOpen) {
      calOpen = false
      return
    }
    menuOpen = false
    calYear = ui.blogMonth?.slice(0, 4) ?? monthYears[0] ?? ''
    calOpen = true
  }
  function closeCalendar(refocus = false) {
    if (!calOpen) return
    calOpen = false
    if (refocus) calBtn?.focus({ preventScroll: true })
  }
  function changeCalendarYear(y: string) {
    if (monthYears.includes(y)) calYear = y
  }
  function pickMonth(month: string | null) {
    calOpen = false
    pendingPagerTarget = null
    if (ui.blogMonth !== month) {
      ui.blogMonth = month
      ui.blogPage = 1
    }
    calBtn?.focus({ preventScroll: true })
  }
  function openMobileMonthPicker(e: MouseEvent) {
    openMonthSheet(ui.blogMonth, months, e.currentTarget as Element)
  }

  /* shared monthly digests + card (Phase 2): loaded once per member; the
     timeline chips and month-filter panel react to ui.blogMonth locally.
     Public like the blog archive (the endpoint is open). 4.3: while the
     request is in flight a matched-height skeleton reserves the slot; an
     empty or failed payload collapses the slot smoothly and then removes it,
     so rows above/below land at their final position. */
  let digests = $state<MemberDigestsData | null>(null)
  let digestLoading = $state(false)
  let digestMounted = $state(false)
  let digestOpen = $state(false)
  let digestSeq = 0
  let digestCloseTimer: ReturnType<typeof setTimeout> | undefined
  function hasDigestContent(d: MemberDigestsData | null): d is MemberDigestsData {
    return !!d && Boolean(d.facts || d.card || d.months.length)
  }
  function unmountDigestSlot() {
    if (!digestMounted || digestOpen) return
    digestMounted = false
    if (digestCloseTimer) {
      clearTimeout(digestCloseTimer)
      digestCloseTimer = undefined
    }
  }
  function onDigestDiscEnd(e: TransitionEvent) {
    if (e.propertyName === 'grid-template-rows' && !digestOpen) unmountDigestSlot()
  }
  $effect(() => {
    const k = key
    const site = ui.site
    const seq = ++digestSeq
    untrack(() => {
      if (digestCloseTimer) {
        clearTimeout(digestCloseTimer)
        digestCloseTimer = undefined
      }
      digests = null
      digestLoading = false
      digestOpen = false
      digestMounted = false
      if (!k) return
      digestMounted = true
      digestOpen = true
      digestLoading = true
      loadMemberDigests(k).then((d) => {
        if (seq !== digestSeq || k !== ui.blogMember || site !== ui.site) return
        digestLoading = false
        if (hasDigestContent(d)) {
          digests = d
          digestOpen = true
          return
        }
        digests = null
        digestOpen = false
        if (prefersReducedMotion()) {
          unmountDigestSlot()
        } else {
          digestCloseTimer = setTimeout(() => {
            digestCloseTimer = undefined
            if (seq === digestSeq) unmountDigestSlot()
          }, 220)
        }
      })
    })
    return () => {
      if (digestSeq === seq) digestSeq++
      if (digestCloseTimer) {
        clearTimeout(digestCloseTimer)
        digestCloseTimer = undefined
      }
    }
  })

  /* read/unread: unread dot (or an in-progress % chip) on each row; the
     strip below the search bar carries the member's overall progress and
     the mark-all seed (lib/blogRead.svelte holds the state + rules). A
     month filter narrows `total` to that month, while read progress and
     mark-all stay member-wide (the index count is the member's total). */
  const progressTotal = $derived(ui.blogMonth ? (info?.count ?? total) : total)
  const readCount = $derived(blogReadCount(key, progressTotal))
  const unreadCount = $derived(blogUnreadCount(key, progressTotal))
  function clearMonth() {
    if (!ui.blogMonth) return
    ui.blogMonth = null
    ui.blogPage = 1
    pendingPagerTarget = null
    /* the chip button unmounts with the filter; hand focus to the month
       trigger (desktop pill / phone header calendar) instead of dropping it
       to <body> */
    void tick().then(() => {
      const target =
        typeof matchMedia === 'function' && matchMedia('(min-width: 45rem)').matches
          ? calBtn
          : headCalBtn
      target?.focus({ preventScroll: true })
    })
    /* push, not replace: the filtered list came from a ?month= link (often
       the rail calendar), so clearing must keep that page in history — Back
       restores the filtered month, Forward returns here */
  }
  async function markAll() {
    const count = progressTotal
    const ok = await askConfirm({
      title: `Mark all ${count} posts read?`,
      body: `This only affects ${memberName}'s posts. You can undo it afterwards.`,
      confirmLabel: 'Mark all read',
    })
    if (!ok) return
    const snapshot = snapshotBlogRead([key])
    markAllBlogRead(key)
    showUndo(`Marked all ${count} posts read.`, () => {
      restoreBlogRead(snapshot)
      announce('Read state restored')
    })
  }

  /* first-unread jump
     "First unread" walks the member's list oldest-first until it hits a
     post the user hasn't read — the OLDEST unread, wherever it sits: read
     streaks, mark-all wildcards, and in-progress chips on newer posts don't
     move the target (in-progress posts aren't in the read set, so a
     half-read post still wins if it's the oldest one). The hit is then
     OPENED directly — ui.blogPost, exactly like tapping its row: the list
     itself doesn't move (no sort flip, no page jump), so Back returns to
     wherever the user was reading. */
  let jumpBusy = $state(false)
  let jumpToken = 0 // a second click or a member leave invalidates the walk

  async function jumpToOldestUnread() {
    if (jumpBusy || !total) return
    const token = ++jumpToken
    jumpBusy = true
    try {
      const hit = await findOldestUnreadBlogPost(key, (offset, limit) =>
        fetch(
          `/api/blog/${encodeURIComponent(key)}?order=asc&limit=${limit}&offset=${offset}`,
        ).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return r.json() as Promise<{ entries: BlogEntry[] }>
        }).then((d) => d.entries),
      )
      if (token !== jumpToken) return // superseded while walking
      if (!hit) {
        // everything read since the strip was drawn
        announce('No unread posts')
        return
      }
      ui.blogPost = Number(hit.id) // open the post, like tapping its row
    } catch (e) {
      console.error('first-unread walk failed:', e)
      if (token === jumpToken)
        announce('Could not search for unread posts')
    } finally {
      if (token === jumpToken) jumpBusy = false
    }
  }

  /* selection mode (shared engine, lib/rowSelection.svelte)
     LONG-PRESS a row (touch, the app pattern) or click its hover CHECKBOX
     (the mail-app pattern) to start selecting; taps then toggle rows,
     shift-check selects a RANGE in the list's current order, and the
     bottom action bar (SelectionBar.svelte) marks the whole selection
     read/unread in one batch. Desktop right-click offers the same
     per-row mark without entering selection at all. Rows are tokened
     "String(id)" — the engine never parses tokens; marking maps back
     with Number(). Selection is session-local for THIS member: it
     survives paging (sweep several pages) but never leaves the member,
     and it never touches the URL. Rows keep their unread dot / % chip
     while selected — selection and read state are independent signals. */
  const selState = createRowSelection({
    screen: () => screen,
    rows: () => (entries ?? []).map((e) => String(e.id)),
  })
  onDestroy(() => selState.destroy())

  /* a fresh member starts with no selection — the effect tracks ONLY the
     member key, so paging and sorting keep the selection alive */
  $effect(() => {
    void key
    selState.clearSel()
  })

  function markSel(read: boolean) {
    const snapshot = snapshotBlogRead([key])
    let n = 0
    for (const token of selState.sel) {
      const id = Number(token)
      if (!Number.isFinite(id)) continue
      read ? markBlogRead(key, id) : markBlogUnread(key, id)
      n++
    }
    selState.clearSel()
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

  /* desktop right-click actions — the engine holds the menu state and its
     dismissal wiring; marking needs the token -> post id mapping this
     view owns */
  function ctxMark() {
    const c = selState.ctx
    if (!c) return
    const id = Number(c.token)
    if (isBlogRead(key, id)) markBlogUnread(key, id)
    else markBlogRead(key, id)
    selState.closeCtx()
  }
  function ctxSelect() {
    const c = selState.ctx
    if (!c) return
    selState.select(c.token)
    selState.closeCtx()
  }

  const pageAnnouncement = (pg: number, totalN: number, count: number) => {
    const pageCount = Math.max(1, Math.ceil(totalN / PER_PAGE))
    return `Page ${pg} of ${pageCount}, ${count} ${count === 1 ? 'post' : 'posts'}`
  }
  const emptyAnnouncement = (month: string | null) =>
    month ? `No posts in ${fmtMonthKey(month)}` : 'No posts yet'
  const pages = $derived(Math.max(1, Math.ceil(total / PER_PAGE)))
  /* "Showing 1-25 of N blogs" strip under the search bar — uses the page
     whose rows are actually on screen (the old page while refreshing) */
  const countStart = $derived((loadedPage - 1) * PER_PAGE + 1)
  const countEnd = $derived(Math.min(loadedPage * PER_PAGE, total))
  /* 2.2: compact phone count summary — single page shows the total, a
     multi-page list keeps its current range; read progress stays member-wide
     and names the denominator when a month filter narrows `total`. During a
     stale refresh the read part yields to the muted Updating… suffix so the
     strip never overflows a 360px phone. */
  const compactRange = $derived(
    pages === 1
      ? `${total} ${total === 1 ? 'post' : 'posts'}`
      : `${countStart}–${countEnd} of ${total}`,
  )
  const compactRead = $derived(
    progressTotal === total ? `${readCount} read` : `${readCount}/${progressTotal} read`,
  )
  const compactCount = $derived(`${compactRange} · ${compactRead}`)

  let screen = $state<HTMLElement | null>(null)
  function notePagerClick(e: MouseEvent) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const a = (e.target as Element | null)?.closest?.('a[data-page]')
    if (!a || !a.closest('.blog-pager')) return
    const n = Number((a as HTMLElement).dataset.page)
    if (Number.isFinite(n)) pendingPagerTarget = n
  }
  function focusPagerCurrent() {
    screen?.querySelector<HTMLElement>('.rows-region .pg-num.cur')?.focus({ preventScroll: true })
  }
  function startLoad(
    req: { k: string; site: string; pg: number; order: MemberSort; month: string | null },
    id: number,
  ) {
    const identity = `${req.site}:${req.k}`
    const sameList = identity === listIdentity
    const hadStale = sameList && !!entries && entries.length > 0
    if (!sameList) {
      listIdentity = identity
      pendingPagerTarget = null
      months = []
      calOpen = false
    }
    if (!hadStale) {
      entries = null
      total = 0
      loadedPage = req.pg
    }
    if (pendingPagerTarget !== null && pendingPagerTarget !== req.pg) pendingPagerTarget = null
    const pageChanged = loadedPage !== req.pg
    error = ''
    loading = true
    refreshing = hadStale
    status = hadStale
      ? pageChanged
        ? `Refreshing page ${req.pg}`
        : 'Refreshing posts'
      : 'Loading posts'
    screen?.scrollTo(0, 0) // a page change lands at the top, like a fresh tap
    fetch(
      `/api/blog/${encodeURIComponent(req.k)}?limit=${PER_PAGE}&offset=${(req.pg - 1) * PER_PAGE}` +
        (req.order === 'oldest' ? '&order=asc' : '') +
        (req.month ? `&month=${encodeURIComponent(req.month)}` : ''),
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entries: BlogEntry[]; total: number; months?: { month: string; count: number }[] }) => {
        if (id !== loadSeq) return
        loading = false
        refreshing = false
        error = ''
        entries = d.entries
        total = d.total
        loadedPage = req.pg
        if (d.months) months = d.months
        selState.resetAnchor() // a new page is a new range anchor; the old page's hovered row is gone
        if (d.entries.length) {
          status = pageAnnouncement(req.pg, d.total, d.entries.length)
          if (pendingPagerTarget === req.pg) {
            void tick().then(() => {
              if (id === loadSeq) focusPagerCurrent()
            })
            pendingPagerTarget = null
          }
        } else {
          status = emptyAnnouncement(req.month)
          if (pendingPagerTarget === req.pg) pendingPagerTarget = null
        }
      })
      .catch((e) => {
        if (id !== loadSeq) return
        loading = false
        refreshing = false
        error = e instanceof Error ? e.message : String(e)
        status = ''
      })
  }
  $effect(() => {
    const req = {
      k: key,
      site: ui.site,
      pg: ui.blogPage,
      order: ui.blogMemberSort,
      month: ui.blogMonth,
    }
    void retryTick
    const id = ++loadSeq
    untrack(() => startLoad(req, id))
    return () => {
      if (loadSeq === id) loadSeq++
    }
  })

  /* post rows are real <a href> anchors — middle-/ctrl-click opens the post
     in a new tab; a plain click is just the hash navigation */</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key !== 'Escape') return
    if (calOpen) {
      closeCalendar(true)
      return
    }
    if (menuOpen) sortBtn?.focus({ preventScroll: true })
    menuOpen = false
    selState.closeCtx()
    selState.clearSel() // Esc leaves selection mode, like every mail app
  }}
/>

<header class="head">
  <!-- the chevron is a real <a href> back to the directory (the member's own
       address is the h1 link below) — middle-/ctrl-click opens the list in a
       new tab -->
  <a class="ic back" aria-label="back" href={blogDirectoryHref(ui)}>
    <i class="fa-solid fa-chevron-left"></i>
  </a>
  <!-- the name links the list's first page (jump home from a deep page);
       real anchor, so middle-/ctrl-click opens the list in a new tab too -->
  <h1>
    <a class="head-name" lang="ja" href={memberHash(ui.site, key)}>{memberName}</a>
  </h1>
  {#if months.length > 0}
    <button
      class="ic head-cal"
      class:has-filter={!!ui.blogMonth}
      type="button"
      aria-label={monthFilterLabel(ui.blogMonth)}
      aria-haspopup="dialog"
      aria-expanded={monthSheet.open}
      aria-controls="blog-month-sheet"
      bind:this={headCalBtn}
      onclick={openMobileMonthPicker}
    >
      {@html icon('calendar')}
      {#if ui.blogMonth}
        <span class="cal-badge" aria-hidden="true">{selectedCount}</span>
      {/if}
    </button>
  {/if}
  <button
    class="ic"
    aria-label="sort"
    aria-expanded={menuOpen}
    aria-controls="blog-member-sort-menu"
    bind:this={sortBtn}
    onclick={() => {
      if (calOpen) closeCalendar()
      menuOpen = !menuOpen
    }}
  >
    {@html icon('sort')}
  </button>
  {#if menuOpen}
    <button
      class="menu-backdrop"
      aria-label="close menu"
      tabindex="-1"
      onclick={() => (menuOpen = false)}
    ></button>
    <div
      class="blog-sort-menu"
      id="blog-member-sort-menu"
      role="group"
      aria-label="sort posts"
      transition:scale={popoverScale()}
    >
      {#each sortOptions as o (o.id)}
        <button class:on={ui.blogMemberSort === o.id} onclick={() => pickSort(o.id)}>
          <span>{o.label}</span>
          {#if ui.blogMemberSort === o.id}{@html icon('check')}{/if}
        </button>
      {/each}
    </div>
  {/if}
  <MobileMenuButton />
</header>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus use:fitGap bind:this={screen}>
  {#if selState.traceEnabled}
    <div
      style="position:fixed;top:8px;left:50%;translate:-50% 0;z-index:999;background:#000c;color:#5f5;font:12px/1.5 monospace;padding:6px 10px;white-space:pre;pointer-events:none;border-radius:4px"
    >
      {selState.flingInfo || 'flingtrace on'}
    </div>
  {/if}
  <div class="col blog-member" class:selmode={selState.selMode} bind:clientWidth={colW}>
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{status}</p>
    <Scrollbar />
    <!-- 2.2: search + month chip + count strip live inside the scroll plane
         so they scroll away on phones; CSS pins this block sticky at ≥45rem. -->
    <div class="blog-chrome">
      <div class="member-toolbar">
        <div class="searchbar">
          <button
            class="search-trigger"
            type="button"
            onclick={openSearch}
          >
            <span class="st-ic" aria-hidden="true">{@html icon('search')}</span>
            <span class="st-label">Search {memberName}'s blog posts</span>
            <span class="kbd-hints" aria-hidden="true"><kbd>⌘K</kbd><kbd>/</kbd></span>
          </button>
        </div>
        {#if months.length > 0}
          <div class="month-picker" use:clickOutside={() => closeCalendar()}>
            <button
              type="button"
              class="month-trigger"
              class:open={calOpen}
              class:active={!!ui.blogMonth}
              aria-haspopup="dialog"
              aria-expanded={calOpen}
              aria-controls="member-month-picker"
              aria-label={monthFilterLabel(ui.blogMonth)}
              bind:this={calBtn}
              onclick={toggleCalendar}
            >
              {@html icon('calendar')}
              <span class="mt-label">
                {ui.blogMonth ? fmtMonthKeyShort(ui.blogMonth) : 'All months'}
              </span>
              {#if ui.blogMonth}
                <span class="mt-count" aria-hidden="true">{selectedCount}</span>
              {/if}
              <span class="mt-chev" aria-hidden="true">{@html icon('chevron')}</span>
            </button>
            {#if calOpen}
              <div
                class="month-panel"
                id="member-month-picker"
                role="dialog"
                aria-label="Filter posts by month"
                transition:scale={popoverScale()}
              >
                <MonthCalendar
                  {months}
                  year={calYear}
                  selected={ui.blogMonth}
                  onpick={pickMonth}
                  onyear={changeCalendarYear}
                  allLabel="All months"
                />
              </div>
            {/if}
          </div>
        {/if}
      </div>

      {#if ui.blogMonth}
        <div class="blog-count blog-month-strip">
          <span class="month-filter-chip">
            <span>Month: <strong>{fmtMonthKey(ui.blogMonth)}</strong></span>
            <button type="button" aria-label="Clear month filter" onclick={clearMonth}>{@html icon('xmark')}</button>
          </span>
        </div>
      {/if}

      {#if entries && total > 0}
        <div class="blog-count blog-count-strip">
          <span class="strip-wide">
            Showing {countStart}-{countEnd} of {total} blogs{#if refreshing}<span class="loading-suffix">{' · Updating…'}</span>{/if}
          </span>
          <span class="strip-compact">
            <span class="compact-range">{compactRange}</span>{#if !refreshing}<span class="compact-read">{' · '}{compactRead}</span>{/if}{#if refreshing}<span class="loading-suffix">{' · Updating…'}</span>{/if}
          </span>
          <span class="rd-progress" title="{readCount} of {progressTotal} read">
            {readCount}/{progressTotal} read
          </span>
          {#if unreadCount > 0}
            <!-- the two actions sit together as ONE flex child: the strip is
                 space-between, so two loose buttons would be pinned to opposite
                 ends with the whole gap between them -->
            <span class="mark-actions">
              <button class="mark-all" disabled={jumpBusy} aria-busy={jumpBusy} onclick={jumpToOldestUnread}>
                {jumpBusy ? 'Looking…' : 'First unread'}
              </button>
              <button class="mark-all" onclick={markAll}>Mark all read</button>
            </span>
          {/if}
        </div>
      {:else if loading && !entries && !error}
        <BlogStripPlaceholder />
      {/if}
      <div class="load-bar" class:on={refreshing && !error} aria-hidden="true"><i></i></div>
    </div>
  {#if digestMounted}
    <div
      class="digest-slot"
      class:closing={!digestOpen}
      aria-busy={digestLoading ? 'true' : undefined}
    >
      <div class="disc" class:open={digestOpen} ontransitionend={onDigestDiscEnd}>
        <div class="disc-inner">
          {#if digests && digestOpen}
            <MemberDigests digest={digests} />
          {:else}
            <MemberDigestsSkeleton />
          {/if}
        </div>
      </div>
    </div>
  {/if}
  <div
    class="rows-region"
    class:is-stale={refreshing}
    aria-busy={loading ? 'true' : undefined}
    onclickcapture={notePagerClick}
  >
  {#if error}
    <div class="stale-alert" role="alert">
      <span>
        Could not load — {error}{#if entries && entries.length}. Showing page {loadedPage}.{/if}
      </span>
      <button type="button" class="retry-btn" onclick={() => (retryTick += 1)}>Retry</button>
    </div>
  {/if}
  {#if loading && !entries}
    <BlogSkeletonRows />
    <BlogSkeletonPager compact={colW > 0 && colW < 32 * 16} />
  {:else if entries}
    {#if !entries.length}
      <div class="muted-note">
        {ui.blogMonth ? `No posts in ${fmtMonthKey(ui.blogMonth)}.` : 'No posts yet.'}
      </div>
    {:else}
    {#each entries as e, i (e.id)}
      <!-- split-anchor row (same layout the feed uses) so the checkbox can
           live OUTSIDE the links: a plain click opens the post, a checkbox
           click selects, a row tap toggles while selecting, long-press
           enters selection, right-click offers a per-row mark -->
      <div
        class="blog-post-row"
        role="presentation"
        data-i={i}
        class:sel={selState.sel.has(String(e.id))}
        class:range={selState.inPreview(i)}
        class:unread={!isBlogRead(key, e.id)}
        onpointerenter={() => selState.setHover(i)}
        onpointerleave={() => selState.clearHover(i)}
        onpointerdown={(ev) => selState.pressStart(ev, String(e.id))}
        onclickcapture={selState.clickCapture}
        oncontextmenu={(ev) => selState.openCtx(ev, String(e.id))}
      >
        <input
          type="checkbox"
          class="row-check"
          checked={selState.sel.has(String(e.id))}
          aria-label="Select this post"
          onclick={(ev) => selState.checkClick(ev, String(e.id), i)}
        />
        {#if !isBlogRead(key, e.id)}
          {@const pr = blogProgress(key, e.id)}
          {#if pr != null}
            <span class="rd-chip" title="{Math.round(pr)}% read">
              <span class="sr-only">{Math.round(pr)}% read</span>
              <span aria-hidden="true">{Math.round(pr)}%</span>
            </span>
          {:else}
            <span class="rd-dot"><span class="sr-only">Unread</span></span>
          {/if}
        {/if}
        <a class="row-thumb" aria-label={`Open post: ${e.title || '(Untitled)'}`} href={postHref(e.id)} onclick={(ev) => selState.rowClick(ev, String(e.id), i)}>
          {#if e.thumbnail}
            <!-- thumb = server-generated square crop; the full file is the
                 fallback (e.g. --no-thumbs builds) and stays the lightbox src -->
            <img
              src={e.thumb ??
                (info?.site
                  ? `/media/${info.site}/blogs/${encodeURIComponent(key)}/blog/${e.thumbnail}`
                  : `/media/blogs/${encodeURIComponent(key)}/blog/${e.thumbnail}`)}
              loading="lazy"
              alt=""
              draggable="false"
            />
          {:else}
            <div class="ph"></div>
          {/if}
        </a>
        <a class="row-text" href={postHref(e.id)} onclick={(ev) => selState.rowClick(ev, String(e.id), i)}>
          <span class="tx">
            <span class="ttl" lang="ja">{e.title || '(Untitled)'}</span>
            <span class="lead" lang="ja">{e.lead ?? ''}</span>
            <span class="dt">{fmtBlogStamp(e.at)}</span>
          </span>
        </a>
      </div>
    {/each}
    <BlogPager
      page={loadedPage}
      {pages}
      {colW}
      hrefFor={(p) => blogHash({ ...ui, blogPage: p, blogPost: null })}
    />
    {/if}
  {/if}
  </div>
  </div>
</div>

{#if selState.sel.size > 0}
  <SelectionBar
    count={selState.sel.size}
    pageAllSelected={selState.pageAllSelected}
    onTogglePage={selState.togglePageSel}
    onMark={markSel}
    onClear={selState.clearSel}
  />
{/if}

{#if selState.ctx}
  <!-- desktop right-click menu: flip one post without entering selection -->
  <div
    class="row-ctx"
    role="group"
    aria-label="post actions"
    style:left={`${selState.ctx.x}px`}
    style:top={`${selState.ctx.y}px`}
    style:transform-origin={selState.ctx.origin}
    transition:scale={popoverScale()}
  >
    <button onclick={ctxMark}>
      <span>{isBlogRead(key, Number(selState.ctx.token)) ? 'Mark unread' : 'Mark read'}</span>
    </button>
    <button onclick={ctxSelect}>
      <span>Select</span>
    </button>
  </div>
{/if}