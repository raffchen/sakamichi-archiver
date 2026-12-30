<script lang="ts">
  /* Global shared Digest (/digest): month-grouped happenings (storylines)
     from every member, filtered by site, with domain badges, why-chosen
     significance tags, key perspectives, collapsed related posts, and links
     into each post (from=notable so the post's back chevron returns here). */
  import { onDestroy, tick, untrack } from 'svelte'
  import type { Archive, NotableKeyPost, NotablePost, NotableStoryline } from '../lib/types'
  import { siteUnreadCount, ui } from '../lib/store.svelte'
  import { icon } from '../lib/icons'
  import { fitGap, screenFocus } from '../lib/actions'
  import { prefersReducedMotion } from '../lib/motion.svelte'
  import {
    notableDateLabel,
    notableDateSpanLabel,
    notableEntryHref,
    notableHash,
    notableKindLabel,
    notableMonthLabel,
    notableTitleText,
    relatedNotablePosts,
  } from '../lib/notables'
  import {
    activeNotableKindFilters,
    currentNotableUrlState,
    ensureNotableFeed,
    leaveNotableView,
    notableView,
    openNotableFilterSheet,
    rememberNotableScroll,
    resetNotableKinds,
    siteNotableMonths,
    syncNotableViewSite,
    visibleNotableMonths,
  } from '../lib/notableView.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import MobileMenuButton from './MobileMenuButton.svelte'

  let { archive }: { archive: Archive } = $props()

  ensureNotableFeed(ui.site)
  let screen = $state<HTMLElement | null>(null)
  let spyRaf = 0
  /* 6.8: months appended by the Show older months button get a one-shot
     arrival animation; only that handler fills this map (initial load, month
     jumps, filter resets and 6.4 restore land instantly). */
  let arrivingMonths = $state<Record<string, number>>({})
  let arrivalTimer: ReturnType<typeof setTimeout> | undefined
  let olderStatus = $state('')
  const ARRIVAL_MS = 220
  const ARRIVAL_STAGGER_MS = 28

  const siteKeys = $derived(Object.keys(archive.sites))
  const siteMonths = $derived(siteNotableMonths(ui.site))
  const visibleMonths = $derived(visibleNotableMonths(siteMonths))
  const shownMonths = $derived(visibleMonths.slice(0, notableView.monthLimit))
  const totalStorylines = $derived(
    visibleMonths.reduce((n, m) => n + m.storylines.length, 0),
  )
  const activeFilterCount = $derived(activeNotableKindFilters())

  /* 6.4: opening a cited post unmounts this screen; keep per-site paging,
     filters, expanded related lists and scroll in notableView so Back
     restores the exact position without refetching the payload. */
  let boundSite = ''
  let restoredSite = ''
  onDestroy(() => {
    if (spyRaf) cancelAnimationFrame(spyRaf)
    if (arrivalTimer) clearTimeout(arrivalTimer)
    /* don't re-read screen.scrollTop here: teardown detaches the scroll plane
       and resets it to 0; onDigestScroll already saved every real scroll */
    leaveNotableView()
  })

  $effect(() => {
    const site = ui.site
    if (site === boundSite) return
    boundSite = site
    if (arrivalTimer) {
      clearTimeout(arrivalTimer)
      arrivalTimer = undefined
    }
    arrivingMonths = {}
    olderStatus = ''
    untrack(() => syncNotableViewSite(site))
    ensureNotableFeed(site)
  })

  $effect(() => {
    const site = ui.site
    if (!screen || !notableView.payload || restoredSite === site) return
    /* wait for the site-switch effect to bind the active fields first */
    if (notableView.site !== site) return
    restoredSite = site
    const top = untrack(() => notableView.scrollTop)
    if (top <= 0) return
    void tick().then(() => {
      if (!screen || ui.site !== site || restoredSite !== site) return
      screen.scrollTop = top
    })
  })

  /* month-jump requests arrive from the desktop rail or the filter sheet
     (both live outside this component). Reveal the target if it is past the
     current paging limit, then scroll the fed column to it. */
  let handledJump = 0
  $effect(() => {
    const nonce = notableView.jumpNonce
    if (!nonce || nonce === handledJump) return
    /* deep links arrive before the feed payload; wait rather than consume
       the jump against an empty month list */
    if (!notableView.payload) return
    handledJump = nonce
    const month = untrack(() => notableView.jumpMonth)
    untrack(() => {
      const idx = visibleMonths.findIndex((m) => m.month === month)
      if (idx < 0) return
      if (idx >= notableView.monthLimit) notableView.monthLimit = idx + 1
      void tick().then(() => {
        document.getElementById(`notable-month-${month}`)?.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'start',
        })
        if (notableView.activeMonth !== month) notableView.activeMonth = month
      })
    })
  })

  /* keep the active-month marker on a month that is still visible after a
     kind filter change, falling back to the first visible month */
  $effect(() => {
    const months = visibleMonths.map((m) => m.month)
    const cur = notableView.activeMonth
    if (!months.length) {
      if (cur !== null) notableView.activeMonth = null
    } else if (!cur || !months.includes(cur)) {
      notableView.activeMonth = months[0]
    } else {
      const idx = months.indexOf(cur)
      if (idx >= notableView.monthLimit) notableView.monthLimit = idx + 1
    }
  })

  /* 6.8: reveal the next slice with an arrival motion, then anchor the first
     new month at the top of the scroll plane and hand focus to its heading so
     keyboard/screen-reader reading order continues in the newly added months.
     Reduced motion skips the animation and scrolls instantly. */
  function showOlderMonths() {
    const next = visibleMonths.slice(shownMonths.length, shownMonths.length + 4)
    if (!next.length) return
    const reduced = prefersReducedMotion()
    if (arrivalTimer) {
      clearTimeout(arrivalTimer)
      arrivalTimer = undefined
    }
    if (reduced) {
      arrivingMonths = {}
    } else {
      const marks: Record<string, number> = {}
      next.forEach((m, i) => (marks[m.month] = i))
      arrivingMonths = marks
      const total = ARRIVAL_MS + (next.length - 1) * ARRIVAL_STAGGER_MS
      arrivalTimer = setTimeout(() => {
        arrivingMonths = {}
        arrivalTimer = undefined
      }, total + 80)
    }
    notableView.monthLimit += 4
    const firstMonth = next[0].month
    const firstLabel = notableMonthLabel(firstMonth)
    olderStatus = `Showed ${next.length} older ${next.length === 1 ? 'month' : 'months'}, starting ${firstLabel}`
    void tick().then(() => {
      if (ui.site !== notableView.site) return
      const el = document.getElementById(`notable-month-${firstMonth}`)
      if (!el) return
      el.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      })
      el.querySelector<HTMLElement>('.notable-month-head')?.focus({ preventScroll: true })
    })
  }

  function onDigestScroll() {
    /* record synchronously so a click that lands before the spy rAF still
       saves the exact offset before the screen unmounts; ignore clamp events
       fired between ui.site changing and the site-sync effect binding the
       new site's state */
    if (screen && ui.site === notableView.site) rememberNotableScroll(screen.scrollTop)
    if (spyRaf) return
    spyRaf = requestAnimationFrame(() => {
      spyRaf = 0
      if (!screen) return
      const top = screen.getBoundingClientRect().top
      const els = Array.from(screen.querySelectorAll<HTMLElement>('.notable-month'))
      let current: string | null = null
      for (const el of els) {
        if (el.getBoundingClientRect().top - top <= 90) current = el.dataset.month ?? null
        else break
      }
      if (!current && els.length) current = els[0].dataset.month ?? null
      /* at the very bottom the last months can't reach the top of the plane;
         let the last one win once the plane is actually scrollable */
      const atBottom =
        screen.scrollHeight > screen.clientHeight + 2 &&
        screen.scrollTop + screen.clientHeight >= screen.scrollHeight - 2
      if (atBottom && els.length) current = els[els.length - 1].dataset.month ?? current
      if (current && current !== notableView.activeMonth) notableView.activeMonth = current
    })
  }

  const siteLabel = (key: string) => archive.sites[key]?.roman ?? archive.sites[key]?.name ?? key
  /* 6.5: carry the canonical Digest kind/month query on each citation link so
     the post's back chevron returns to the same filtered address */
  const digestReturn = $derived(currentNotableUrlState(ui.site))
  const entryHref = (p: { member_key: string; post_id: string; site: string | null }) =>
    notableEntryHref(ui, p, digestReturn)
  const relatedOf = (story: NotableStoryline) => relatedNotablePosts(story)

  /* 6.2: citation avatars use the member's single artwork (`home`, mirrored
     from blogs/<key>/single) first, then the latest blog post thumb as the
     last-resort fallback, else an initial. */
  const blogByKey = $derived.by(
    () => new Map((archive.blogs?.members ?? []).map((m) => [m.key, m])),
  )
  const citeAvatar = (memberKey: string) => {
    const info = blogByKey.get(memberKey)
    return info?.home || info?.thumb || null
  }
  const citeInitial = (name: string) => [...name.trim()][0] ?? '?'

  /* Native <details> owns each storyline's related list; mirror open state
     into the shared per-site map (6.4) only to toggle the closed .disc's
     inert attribute and restore expanded lists after Back. */
  function syncRelated(e: Event, id: string) {
    const open = (e.currentTarget as HTMLDetailsElement).open
    if (open) notableView.expanded[id] = true
    else delete notableView.expanded[id]
  }
</script>

<header class="head">
  <h1 class="title-left blog-title">Digest</h1>
  <button
    class="ic notable-filter-trigger"
    type="button"
    aria-label={activeFilterCount ? `Filter Digest (${activeFilterCount} active)` : 'Filter Digest'}
    aria-haspopup="dialog"
    aria-expanded={notableView.sheetOpen}
    aria-controls="digest-filter-sheet"
    onclick={openNotableFilterSheet}
  >
    {@html icon('filter')}
    {#if activeFilterCount > 0}
      <span class="count-badge">{activeFilterCount}</span>
    {/if}
  </button>
  <MobileMenuButton />
</header>

<nav class="sites" aria-label="sites">
  {#each siteKeys as k (k)}
    {@const n = k === ui.site ? 0 : siteUnreadCount(archive, k)}
    <a
      class:on={k === ui.site}
      aria-current={k === ui.site ? 'page' : undefined}
      href={notableHash(k)}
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
<div
  id="main"
  class="screen"
  role="main"
  tabindex="0"
  use:screenFocus
  use:fitGap
  bind:this={screen}
  onscroll={onDigestScroll}
>
  <div class="col notable-col">
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {!notableView.payload && !notableView.error ? 'Loading happenings' : ''}
    </p>
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{olderStatus}</p>
    <Scrollbar screenEdge />
    {#if notableView.payload}
      <div class="notable-count">
        <span>{totalStorylines} {totalStorylines === 1 ? 'happening' : 'happenings'} · {visibleMonths.length} {visibleMonths.length === 1 ? 'month' : 'months'}</span>
      </div>
    {/if}
    {#if notableView.error}
      <div class="muted-note" role="alert">Could not load — {notableView.error}</div>
    {:else if !notableView.payload}
      <div class="muted-note">Loading…</div>
    {:else if !siteMonths.length}
      <div class="muted-note">No happenings for {siteLabel(ui.site)} yet.</div>
    {:else if !visibleMonths.length}
      <div class="muted-note notable-filter-empty">
        <p>No happenings match these filters.</p>
        <button class="notable-more" type="button" onclick={resetNotableKinds}>Reset filters</button>
      </div>
    {:else}
      {#each shownMonths as month (month.month)}
        <section
          class="notable-month"
          class:arriving={month.month in arrivingMonths}
          style={month.month in arrivingMonths
            ? `--arrive-i:${arrivingMonths[month.month]}`
            : undefined}
          id={`notable-month-${month.month}`}
          data-month={month.month}
          aria-labelledby={`notable-month-head-${month.month}`}
        >
          <h2 class="notable-month-head" id={`notable-month-head-${month.month}`} tabindex="-1">
            <span>{notableMonthLabel(month.month)}</span>
            <span class="notable-month-count">
              {month.storylines.length} {month.storylines.length === 1 ? 'happening' : 'happenings'}
            </span>
          </h2>
          <ul class="notable-list">
            {#each month.storylines as story (story.id)}
              {@const related = relatedOf(story)}
              <li class="notable-storyline" data-kind={story.kind} data-significance={story.significance}>
                <div class="notable-storyline-head">
                  <span class="notable-kind" data-kind={story.kind}>{notableKindLabel(story.kind)}</span>
                  {#if story.significance}
                    <span class="notable-significance" title="Why this was chosen">{story.significance}</span>
                  {/if}
                  <span class="notable-date">{notableDateSpanLabel(story.first_at, story.last_at)}</span>
                </div>
                <h3 class="notable-headline">{story.title}</h3>
                {#if story.summary}
                  <p class="notable-summary">{story.summary}</p>
                {/if}
                {#if story.key_posts.length}
                  <ul class="notable-key-list" aria-label={`Key posts about ${story.title}`}>
                    {#each story.key_posts as kp (kp.post_id)}
                      <li class="notable-key-post">{@render citeRow(kp)}</li>
                    {/each}
                  </ul>
                {/if}
                {#if related.length}
                  <details
                    class="notable-related acc"
                    open={!!notableView.expanded[story.id]}
                    ontoggle={(e) => syncRelated(e, story.id)}
                  >
                    <summary class="notable-related-toggle">
                      <span>+ {related.length} related {related.length === 1 ? 'post' : 'posts'}</span>
                      <span class="notable-related-chevron" aria-hidden="true">{@html icon('chevron')}</span>
                    </summary>
                    <div class="disc" inert={!notableView.expanded[story.id]}>
                      <div class="disc-inner">
                        <ul class="notable-related-list">
                          {#each related as p (p.post_id)}
                            <li class="notable-related-item">{@render citeRow(p)}</li>
                          {/each}
                        </ul>
                      </div>
                    </div>
                  </details>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/each}
      {#if visibleMonths.length > shownMonths.length}
        <button class="notable-more" type="button" onclick={showOlderMonths}
        >Show older months</button>
      {/if}
    {/if}
  </div>
</div>


{#snippet citeRow(p: NotableKeyPost | NotablePost)}
  <a class="notable-cite" href={entryHref(p)}>
    <span class="notable-cite-ava" aria-hidden="true">
      {#if citeAvatar(p.member_key)}
        <img src={citeAvatar(p.member_key)} alt="" loading="lazy" />
      {:else}
        <span class="notable-cite-initial" aria-hidden="true">{citeInitial(p.member_name)}</span>
      {/if}
    </span>
    <span class="notable-cite-body">
      <span class="notable-cite-meta">
        <span class="notable-member">{p.member_name}</span>
        {#if p.angle}
          <span class="notable-angle">{p.angle}</span>
        {/if}
        {#if p.at}
          <time class="notable-post-date">{notableDateLabel(p.at)}</time>
        {/if}
      </span>
      <span class="notable-cite-title" lang="ja">{notableTitleText(p.title)}</span>
    </span>
    <span class="notable-cite-chev" aria-hidden="true">{@html icon('forward')}</span>
  </a>
{/snippet}
