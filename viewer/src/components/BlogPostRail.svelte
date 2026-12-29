<script lang="ts">
  /* Desktop right rail for a blog post: member identity, links to their blog
     list / Talk thread, reading state, and a member post picker whose month
     chips preview a month here and open the member list filtered to it. */
  import type { Archive, BlogEntry } from '../lib/types'
  import { ui } from '../lib/store.svelte'
  import { blogHash, memberHash } from '../lib/blog-hash'
  import { threadHref } from '../lib/back-href'
  import { fmtMonthKeyLong } from '../lib/format'
  import { clickOutside } from '../lib/actions'
  import { icon } from '../lib/icons'
  import MonthCalendar from './MonthCalendar.svelte'
  import { blogProgress, blogReadCount, isBlogRead } from '../lib/blogRead.svelte'

  let { archive }: { archive: Archive } = $props()

  const key = $derived(ui.blogMember!)
  const postId = $derived(ui.blogPost!)
  const info = $derived(archive.blogs?.members.find((b) => b.key === key) ?? null)
  /* profile card uses the same single artwork as the filter sheet's chips
     (b.home), falling back to the latest post thumb only when it's absent */
  const profilePic = $derived(info?.home ?? info?.thumb ?? null)
  const site = $derived(info?.site ?? ui.site)
  const memberName = $derived(info?.name ?? key.replace(/_/g, ' '))
  const talkMember = $derived.by(() => {
    const name = memberName.replace(/\s+/g, ' ').trim()
    return (
      archive.members.find(
        (m) =>
          (m.site ?? 'nogizaka46') === site &&
          (m.slug === key || m.name.replace(/\s+/g, ' ').trim() === name),
      ) ?? null
    )
  })
  const isRead = $derived(isBlogRead(key, postId))
  const progress = $derived(blogProgress(key, postId))
  const pct = $derived(isRead ? 100 : Math.round(progress ?? 0))
  const memberTotal = $derived(info?.count ?? 0)
  const memberRead = $derived(memberTotal ? blogReadCount(key, memberTotal) : 0)

  type RailPost = Pick<BlogEntry, 'id' | 'title' | 'at' | 'thumb' | 'thumbnail'>
  let latest = $state<RailPost[]>([])
  let months = $state<{ month: string; count: number }[]>([])
  let selectedMonth = $state<string | null>(null)
  let preview = $state<RailPost[]>([])
  let previewTotal = $state(0)
  let loadingMonth = $state(false)
  let monthErr = $state('')
  let monthSeq = 0

  const activePosts = $derived(selectedMonth ? preview : latest)
  const selectedCount = $derived(
    selectedMonth ? (months.find((m) => m.month === selectedMonth)?.count ?? previewTotal) : 0,
  )

  const postCount = (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}`

  let calOpen = $state(false)
  let calYear = $state('')
  let calBtn = $state<HTMLElement>()
  const years = $derived(
    [...new Set(months.map((m) => m.month.slice(0, 4)))].sort((a, b) => b.localeCompare(a)),
  )

  function syncCalendar(e: Event) {
    const open = (e.currentTarget as HTMLDetailsElement).open
    if (open) calYear = selectedMonth?.slice(0, 4) ?? years[0] ?? ''
    calOpen = open
  }
  function closeCalendar(refocus = false) {
    if (!calOpen) return
    calOpen = false
    if (refocus) calBtn?.focus({ preventScroll: true })
  }
  function changeYear(y: string) {
    if (years.includes(y)) calYear = y
  }

  const thumbSrc = (p: RailPost) =>
    p.thumb ??
    (p.thumbnail
      ? site
        ? `/media/${site}/blogs/${encodeURIComponent(key)}/blog/${p.thumbnail}`
        : `/media/blogs/${encodeURIComponent(key)}/blog/${p.thumbnail}`
      : null)

  const shortStamp = (at: string) => {
    const m = /^\d{4}\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/.exec(at)
    return m ? `${m[1]}.${m[2]} ${m[3]}:${m[4]}` : at
  }

  /* one request for the initial latest preview + month counts. Keyed only by
     member: chaining posts within the same member keeps the rail populated. */
  $effect(() => {
    const k = key
    if (!k) return
    let alive = true
    calOpen = false
    selectedMonth = null
    preview = []
    previewTotal = 0
    monthErr = ''
    loadingMonth = false
    monthSeq++
    fetch(`/api/blog/${encodeURIComponent(k)}?limit=4`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entries?: RailPost[]; months?: { month: string; count: number }[] }) => {
        if (!alive) return
        latest = d.entries ?? []
        months = d.months ?? []
      })
      .catch(() => {
        if (!alive) return
        latest = []
        months = []
      })
    return () => {
      alive = false
    }
  })

  function pickMonth(month: string | null) {
    calOpen = false
    calBtn?.focus({ preventScroll: true })
    if (month === selectedMonth) return
    selectedMonth = month
    monthErr = ''
    if (!month) {
      monthSeq++
      preview = []
      previewTotal = 0
      loadingMonth = false
      return
    }
    const k = key
    const seq = ++monthSeq
    loadingMonth = true
    preview = []
    previewTotal = 0
    fetch(`/api/blog/${encodeURIComponent(k)}?month=${encodeURIComponent(month)}&limit=4`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entries?: RailPost[]; total?: number }) => {
        if (seq !== monthSeq || k !== key || selectedMonth !== month) return
        preview = d.entries ?? []
        previewTotal = d.total ?? 0
        loadingMonth = false
      })
      .catch((e) => {
        if (seq !== monthSeq || k !== key) return
        monthErr = String(e)
        loadingMonth = false
      })
  }

  const postHref = (id: string | number) =>
    blogHash({
      ...ui,
      blogMember: key,
      blogPost: Number(id),
      blogPostFrom: null,
      blogMonth: selectedMonth,
    })
  const monthHref = (month: string) =>
    `${memberHash(site, key)}?month=${encodeURIComponent(month)}`
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && calOpen) closeCalendar(true)
  }}
/>

<div class="rail-card">
  <div class="rail-prof">
    {#if profilePic}
      <img class="rail-pic" src={profilePic} alt="" loading="lazy" />
    {:else}
      <span class="rail-pic ph" aria-hidden="true"></span>
    {/if}
    <div>
      <div class="rail-name" lang="ja">{memberName}</div>
      {#if info?.roman}<div class="rail-sub">{info.roman}</div>{/if}
    </div>
  </div>
  <div class="rail-links" class:one={!talkMember}>
    <a class="rail-btn" href={memberHash(site, key)}>Blog list</a>
    {#if talkMember}
      <a class="rail-btn" href={threadHref({ site }, talkMember.slug)}>Talk</a>
    {/if}
  </div>
</div>

<div class="rail-card">
  <h3>Reading</h3>
  <div class="rail-progress-line">
    <span>{isRead ? 'Read' : 'Unread'}</span>
    <span>{pct}%</span>
  </div>
  <div class="rail-progress-track">
    <span style:width={`${pct}%`}></span>
  </div>
  {#if memberTotal}
    <p class="rail-note">{memberRead}/{memberTotal} posts read</p>
  {/if}
</div>

<div class="rail-card">
  <h3>Recent posts</h3>
  {#if months.length > 0}
    <details
      class="rail-cal acc"
      open={calOpen}
      ontoggle={syncCalendar}
      use:clickOutside={() => closeCalendar()}
    >
      <summary
        class="rail-cal-trigger"
        aria-controls="rail-month-calendar"
        aria-label={`Filter recent posts by month: ${
          selectedMonth ? `${fmtMonthKeyLong(selectedMonth)}, ${postCount(selectedCount)}` : 'Latest posts'
        }`}
        bind:this={calBtn}
      >
        <span class="rail-cal-label">
          {selectedMonth ? fmtMonthKeyLong(selectedMonth) : 'Latest posts'}
        </span>
        {#if selectedMonth}
          <span class="rail-cal-count" aria-hidden="true">{selectedCount}</span>
        {/if}
        <span class="rail-cal-chev" aria-hidden="true">{@html icon('chevron')}</span>
      </summary>
      <div class="disc" inert={!calOpen}>
        <div class="disc-inner">
          <div
            class="rail-cal-panel"
            id="rail-month-calendar"
            role="group"
            aria-label="Filter member blog list by month"
          >
            <MonthCalendar
              {months}
              year={calYear}
              selected={selectedMonth}
              onpick={pickMonth}
              onyear={changeYear}
              allLabel="Latest posts"
            />
          </div>
        </div>
      </div>
    </details>
  {/if}
  {#if monthErr}
    <p class="rail-note" role="alert">Could not load — {monthErr}</p>
  {:else if loadingMonth}
    <p class="rail-note">Loading…</p>
  {:else if !activePosts.length}
    <p class="rail-note">{selectedMonth ? 'No posts in this month.' : 'No posts yet.'}</p>
  {:else}
    <div class="rail-mini-list">
      {#each activePosts as p (p.id)}
        <a class="rail-mini-row" href={postHref(p.id)}>
          {#if thumbSrc(p)}
            <img class="rail-mini-th" src={thumbSrc(p)} alt="" loading="lazy" />
          {:else}
            <span class="rail-mini-th ph" aria-hidden="true"></span>
          {/if}
          <span class="rail-mini-text">
            <span class="rail-mini-title" lang="ja">{p.title || '(Untitled)'}</span>
            <span class="rail-mini-date">{shortStamp(p.at)}</span>
          </span>
        </a>
      {/each}
    </div>
  {/if}
  <a class="rail-link" href={selectedMonth ? monthHref(selectedMonth) : memberHash(site, key)}>
    {selectedMonth
      ? `Open all ${postCount(selectedCount)} from ${fmtMonthKeyLong(selectedMonth)} →`
      : 'Open member blog list →'}
  </a>
</div>
