<script lang="ts">
  /* Desktop right rail for a blog post: member identity, links to their blog
     list / Talk thread, reading state, and a member post picker whose month
     chips preview a month here and open the member list filtered to it. */
  import type { Archive, BlogEntry } from '../lib/types'
  import { ui } from '../lib/store.svelte'
  import { blogHash, memberHash } from '../lib/blog-hash'
  import { threadHref } from '../lib/back-href'
  import { fmtMonthKey, fmtMonthKeyLong } from '../lib/format'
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
  <h3>{selectedMonth ? fmtMonthKeyLong(selectedMonth) : 'Recent posts'}</h3>
  <div class="rail-month-chips" role="group" aria-label="Filter member blog list by month">
    <button
      type="button"
      class:on={!selectedMonth}
      aria-pressed={!selectedMonth}
      onclick={() => pickMonth(null)}
    >Latest</button>
    {#each months as m (m.month)}
      <button
        type="button"
        class:on={selectedMonth === m.month}
        aria-pressed={selectedMonth === m.month}
        title={`Filter the member's blog list to ${fmtMonthKeyLong(m.month)}`}
        onclick={() => pickMonth(m.month)}
      >{fmtMonthKey(m.month)} · {m.count}</button>
    {/each}
  </div>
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
      ? `Open all ${selectedCount} posts from ${fmtMonthKeyLong(selectedMonth)} →`
      : 'Open member blog list →'}
  </a>
</div>
