<script lang="ts">
  /* Blog tab — directory -> member post list -> post detail (app parity).
     The directory shows EVERY member the app knows, grouped by generation;
     members whose backfill hasn't landed yet are greyed. The ⇅ menu switches
     the directory sort: generation (either direction), flat by name, or the
     official "newest posts" cross-member feed. */
  import type { Archive, BlogMemberInfo } from '../lib/types'
  import {
    BLOG_PER_PAGE,
    activeFiltersFor,
    genSettingKey,
    gradHiddenFor,
    markBlogHashReplace,
    relayHiddenFor,
    resetFiltersFor,
    setGradHiddenFor,
    setRelayHiddenFor,
    toggleGenHidden,
    toggleTheme,
    ui,
    type BlogSort,
  } from '../lib/store.svelte'
  import { fmtBlogStamp } from '../lib/format'
  import { blogHash } from '../lib/blog-hash'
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
  } from '../lib/blogRead.svelte'
  import { createRowSelection } from '../lib/rowSelection.svelte'
  import { icon } from '../lib/icons'
  import { onDestroy } from 'svelte'
  import Scrollbar from './Scrollbar.svelte'
  import BlogMember from './BlogMember.svelte'
  import BlogPager from './BlogPager.svelte'
  import BlogPost from './BlogPost.svelte'
  import SelectionBar from './SelectionBar.svelte'

  let { archive }: { archive: Archive } = $props()

  const siteKeys = $derived(Object.keys(archive.sites))
  /* generation visibility (the ⚙ menu): every gen starts shown; unchecking one
     removes its members from the directory (all sorts) and its posts from the
     newest-posts feed. genByKey maps a directory/feed key -> gen_num so the
     feed — which carries no gen of its own — can filter too. */
  const genHidden = $derived(new Set(ui.blogHiddenGens))
  const genByKey = $derived(
    new Map((archive.blogs?.members ?? []).map((b) => [b.key, b.gen_num])),
  )
  /* the gen rows for the current site's settings menu, oldest first, plus
     その他 when any member has no generation (ポカ). A row with nothing to
     show under the current settings (all its members graduated and the
     graduated filter is on) is disabled — there'd be an empty section. */
  const siteGenRows = $derived.by(() => {
    const hasVisible = new Map<number | null, boolean>()
    for (const b of archive.blogs?.members ?? []) {
      if (b.site !== ui.site) continue
      const gen = b.gen_num == null ? null : b.gen_num
      if (gradHiddenFor(ui.site) && b.graduated) continue
      hasVisible.set(gen, true)
    }
    const nums = new Set<number>()
    let other = false
    for (const b of archive.blogs?.members ?? [])
      if (b.site === ui.site) {
        if (b.gen_num == null) other = true
        else nums.add(b.gen_num)
      }
    const rows = [...nums]
      .sort((a, b) => a - b)
      .map((n) => ({ gen: n as number | null, label: `${n}期生`, enabled: hasVisible.has(n) }))
    if (other) rows.push({ gen: null, label: 'その他', enabled: hasVisible.has(null) })
    return rows
  })
  const siteMembers = $derived(
    (archive.blogs?.members ?? [])
      .filter((b) => b.site === ui.site)
      .filter((b) => !(gradHiddenFor(ui.site) && b.graduated))
      .filter((b) => !(relayHiddenFor(ui.site) && b.relay))
      .filter((b) => !genHidden.has(genSettingKey(ui.site, b.gen_num))),
  )
  /* every member key that's graduated — the newest-posts feed has no flag of
     its own, only the directory key, so it filters against this set */
  const graduatedKeys = $derived(
    new Set((archive.blogs?.members ?? []).filter((b) => b.graduated).map((b) => b.key)),
  )
  /* the same for the relay blogs (期生リレー): the feed only names the member
     key, so the client-side belt-and-braces filter matches against this set */
  const relayKeys = $derived(
    new Set((archive.blogs?.members ?? []).filter((b) => b.relay).map((b) => b.key)),
  )
  /* member keys hidden for THIS site (graduated toggle + gen checkboxes),
     sent to /api/blog as ?exclude= — the feed is capped at 60 posts, and with
     oldest-first the 60 oldest all come from the oldest generations, so
     filtering only on the client would empty the list. Reading this derived
     set in the fetch effect also re-fetches when the settings change. */
  const hiddenFeedKeys = $derived.by(() => {
    const keys = new Set<string>()
    for (const b of archive.blogs?.members ?? []) {
      if (b.site !== ui.site || !b.key) continue
      if (
        (gradHiddenFor(ui.site) && b.graduated) ||
        (relayHiddenFor(ui.site) && b.relay) ||
        genHidden.has(genSettingKey(ui.site, b.gen_num))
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
    for (const b of siteMembers) {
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
    [...siteMembers].sort(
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
  let latestErr = $state('')
  let latestTotal = $state(0) // visible posts across ALL pages (drives the pager)
  /* the directory column's width — picks the pager's numbered-window size,
     same clientWidth binding the member list uses */
  let colW = $state(0)
  let dirScreen = $state<HTMLElement | null>(null)

  /* "Showing x-y of N blogs", pager math shared with the member list */
  const feedPages = $derived(Math.max(1, Math.ceil(latestTotal / BLOG_PER_PAGE)))
  const feedStart = $derived((ui.blogFeedPage - 1) * BLOG_PER_PAGE + 1)
  const feedEnd = $derived(Math.min(ui.blogFeedPage * BLOG_PER_PAGE, latestTotal))

  $effect(() => {
    if (!ui.blogMember && (ui.blogSort === 'latest' || ui.blogSort === 'oldest')) {
      const site = ui.site
      const sort = ui.blogSort
      const page = ui.blogFeedPage
      const exclude = [...hiddenFeedKeys]
      latest = null
      latestErr = ''
      dirScreen?.scrollTo(0, 0) // a page/sort/site change lands at the top
      fetch(
        `/api/blog?site=${encodeURIComponent(site)}&limit=${BLOG_PER_PAGE}` +
          `&offset=${(page - 1) * BLOG_PER_PAGE}` +
          (sort === 'oldest' ? '&order=asc' : '') +
          (exclude.length ? `&exclude=${encodeURIComponent(exclude.join(','))}` : ''),
      )
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d: { posts: LatestPost[]; total: number }) => {
          if (site !== ui.site || ui.blogMember || sort !== ui.blogSort || page !== ui.blogFeedPage)
            return // raced: context switched mid-flight
          if (!d.posts.length && page > 1) {
            /* the visible set shrank past this page (settings toggle) — fall
               back to page 1 instead of a dead empty page */
            ui.blogFeedPage = 1
            return
          }
          latest = d.posts
          latestTotal = d.total
          feedSel.resetAnchor() // a new page is a new range anchor; the old page's hovered row is gone
        })
        .catch((e) => {
          if (site === ui.site && !ui.blogMember && sort === ui.blogSort && page === ui.blogFeedPage)
            latestErr = String(e)
        })
    }
  })

  /* the feed is ALSO filtered client-side: belt-and-braces against a stale
     response landing after a settings toggle (the server excludes hidden
     members too — see hiddenFeedKeys), and it reshapes what's already here
     while the re-fetch is in flight */
  const latestShown = $derived(
    latest
      ? latest.filter((p) => {
          if (gradHiddenFor(ui.site) && graduatedKeys.has(p.key)) return false
          if (relayHiddenFor(ui.site) && relayKeys.has(p.key)) return false
          return !genHidden.has(genSettingKey(ui.site, genByKey.get(p.key) ?? null))
        })
      : latest,
  )

  /* the directory's per-site read progress (the strip under the search bar;
     computed from the index's per-member counts + lib/blogRead — no post
     lists fetched). Computed over siteMembers — the ⚙-filtered set, which
     is EXACTLY the set of members the feed sorts can show — so it doubles
     as the feed strip's progress, and "Mark all read" there iterates this
     same set: filtered-out members keep their read state untouched. */
  const dirStats = $derived(blogReadStats(siteMembers))

  /* ---- feed selection + read actions (shared engine, lib/rowSelection) --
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
      !ui.blogMember && (ui.blogSort === 'latest' || ui.blogSort === 'oldest') && latestShown
        ? latestShown.map((p) => `${p.key}:${p.id}`)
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
    for (const tok of feedSel.sel) {
      const { key, id } = tokParts(tok)
      if (!Number.isFinite(id)) continue
      read ? markBlogRead(key, id) : markBlogUnread(key, id)
    }
    feedSel.clearSel()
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
     the current ⚙ filters leave visible (siteMembers — the same set whose
     posts the feed can show, and whose aggregate dirStats the strip
     displays). Each member marks via its wildcard (markAllBlogRead), so
     thousands of unknown ids read without fetching every page, and
     filtered-out members — graduated-hidden, relay-hidden, gen-hidden —
     are never touched. */
  function markAllFeedRead() {
    const members = siteMembers
    const totalPosts = members.reduce((n, b) => n + (b.count ?? 0), 0)
    if (
      !members.length ||
      !confirm(`Mark all ${totalPosts} posts of ${members.length} members as read?`)
    )
      return
    for (const b of members) markAllBlogRead(b.key)
  }

  /* ---- first-unread jump (feed flavor) ----
     "First unread" walks THIS SITE's feed oldest-first (?order=asc, the
     same ⚙ exclusions the list itself fetches with) until it hits a post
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
      if (!hit || !hit.key) return // everything read since the strip was drawn
      if (hiddenFeedKeys.has(hit.key)) return // filters changed mid-walk — the hit is hidden now
      ui.blogMember = hit.key
      ui.blogPost = Number(hit.id)
      ui.blogPostFrom = 'feed'
    } catch (e) {
      console.error('first-unread walk failed:', e)
    } finally {
      if (token === jumpToken) jumpBusy = false
    }
  }

  let menuOpen = $state(false)
  let settingsOpen = $state(false)
  function pickSort(id: SortId) {
    if (id !== ui.blogSort) {
      ui.blogSort = id
      ui.blogFeedPage = 1 // the page numbers name a different list now
      markBlogHashReplace() // a sort flip is a view adjustment — Back skips it
    }
    menuOpen = false
  }
  function toggleGrad() {
    setGradHiddenFor(ui.site, !gradHiddenFor(ui.site))
  }
  function toggleRelay() {
    setRelayHiddenFor(ui.site, !relayHiddenFor(ui.site))
  }
  /* how many filters the active site has on — the filter button's badge, the
     Reset row's disabled state, and the Reset's own count. Saved defaults
     are invisible once a reload brought them back, which is exactly when a
     count on the icon earns its keep. */
  const hiddenCount = $derived(activeFiltersFor(ui.site))
  function resetFilters() {
    resetFiltersFor(ui.site)
    settingsOpen = false
  }
</script>

<svelte:window
  onkeydown={(e) =>
    e.key === 'Escape' &&
    ((menuOpen = false),
    (settingsOpen = false),
    feedSel.closeCtx(),
    feedSel.clearSel())}
/>

{#if ui.blogPost != null && ui.blogMember}
  <BlogPost {archive} />
{:else if ui.blogMember}
  <BlogMember {archive} />
{:else}
  <header class="head">
    <span class="title-left blog-title">Blogs</span>
    <button class="ic" aria-label="sort" onclick={() => ((menuOpen = !menuOpen), (settingsOpen = false))}>
      {@html icon('sort')}
    </button>
    <button
      class="ic"
      aria-label={hiddenCount
        ? `filters (${hiddenCount} on)`
        : 'filters'}
      onclick={() => ((settingsOpen = !settingsOpen), (menuOpen = false))}
    >
      {@html icon('filter')}
      {#if hiddenCount}
        <span class="count-badge">{hiddenCount}</span>
      {/if}
    </button>
    <!-- dark-mode toggle, rightmost like on the Talk header -->
    <button
      class="ic"
      aria-label={ui.theme === 'dark' ? 'ライトモード / light mode' : 'ダークモード / dark mode'}
      onclick={toggleTheme}
    >
      {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
    </button>
    {#if menuOpen}
      <button class="menu-backdrop" aria-label="close menu" onclick={() => (menuOpen = false)}></button>
      <div class="blog-sort-menu" role="menu">
        {#each sortOptions as o (o.id)}
          <button role="menuitem" class:on={ui.blogSort === o.id} onclick={() => pickSort(o.id)}>
            <span>{o.label}</span>
            {#if ui.blogSort === o.id}{@html icon('check')}{/if}
          </button>
        {/each}
      </div>
    {/if}
    {#if settingsOpen}
      <button
        class="menu-backdrop"
        aria-label="close settings"
        onclick={() => (settingsOpen = false)}
      ></button>
      <div class="blog-sort-menu" role="menu">
        <button
          class="setting-row"
          role="menuitemcheckbox"
          aria-checked={gradHiddenFor(ui.site)}
          class:on={gradHiddenFor(ui.site)}
          class:off={!gradHiddenFor(ui.site)}
          onclick={toggleGrad}
        >
          <span>Hide graduated members</span>
          {@html icon('check')}
        </button>
        <!-- the 期生リレー shared accounts (3期生/4期生/新4期生/5期生/6期生 on
             nogizaka) — same per-site toggle semantics as the graduated row -->
        <button
          class="setting-row"
          role="menuitemcheckbox"
          aria-checked={relayHiddenFor(ui.site)}
          class:on={relayHiddenFor(ui.site)}
          class:off={!relayHiddenFor(ui.site)}
          onclick={toggleRelay}
        >
          <span>Hide relay blogs</span>
          {@html icon('check')}
        </button>
        {#each siteGenRows as r (r.label)}
          {@const key = genSettingKey(ui.site, r.gen)}
          {@const shown = !genHidden.has(key)}
          <button
            class="setting-row"
            role="menuitemcheckbox"
            aria-checked={shown}
            class:on={shown}
            class:off={!shown}
            disabled={!r.enabled}
            title={r.enabled ? '' : 'no members from this generation'}
            onclick={() => toggleGenHidden(key)}
          >
            <span>Show {r.label}</span>
            {@html icon('check')}
          </button>
        {/each}
        <!-- clears this site's filters AND its saved default (Reset means
             "stop filtering this site for me", so a reload stays clean) —
             other sites keep theirs. Disabled when nothing is hidden. -->
        <button
          class="setting-row reset-row"
          role="menuitem"
          disabled={!hiddenCount}
          title={hiddenCount ? '' : 'no filters on for this site'}
          onclick={resetFilters}
        >
          <span>Reset filters{hiddenCount ? ` (${hiddenCount})` : ''}</span>
        </button>
      </div>
    {/if}
  </header>

  <div class="sites">
    {#each siteKeys as k (k)}
      <button
        class:on={k === ui.site}
        onclick={() => ((ui.site = k), (ui.blogFeedPage = 1))}
      >
        {archive.sites[k]?.name ?? k}
      </button>
    {/each}
  </div>

  <div class="searchbar">
    <input
      type="search"
      placeholder="Search blog posts"
      aria-label="search blog posts"
      value={ui.query}
      onfocus={() => {
        ui.searchScope = 'blog'
        ui.view = 'search'
      }}
      onkeydown={(e) => e.key === 'Enter' && ((ui.searchScope = 'blog'), (ui.view = 'search'))}
      oninput={(e) => (ui.query = e.currentTarget.value)}
    />
  </div>

  <!-- directory read progress: shown for the gen/name sorts (the feed sorts
     have their own Showing strip in the same slot instead) -->
  {#if !(ui.blogSort === 'latest' || ui.blogSort === 'oldest') && dirStats.total > 0}
    <div class="blog-count blog-progress-strip">
      {dirStats.read}/{dirStats.total} read
      {#if dirStats.total - dirStats.read > 0}
        · {dirStats.total - dirStats.read} unread
      {/if}
    </div>
  {/if}

  <!-- feed count strip: same DOM position as the member list's (below the
     searchbar, outside the scrolling .screen) so it behaves as chrome in
     both views instead of scrolling away with the feed. Gated on `latest`
     like BlogMember gates on `entries` — stale totals don't outlive the
     loading state of the page they describe. The read side is the site's
     ⚙-filtered aggregate (dirStats = siteMembers = exactly the members the
     feed can show), and the actions match: "Mark all read" marks every
     visible member's posts via their wildcards; filtered-out members are
     never touched. -->
  {#if (ui.blogSort === 'latest' || ui.blogSort === 'oldest') && latest && latestTotal > 0}
    <div class="blog-count blog-count-strip">
      <span>Showing {feedStart}-{feedEnd} of {latestTotal} blogs</span>
      <span class="rd-progress" title="{dirStats.read} of {dirStats.total} read">
        {#if dirStats.total - dirStats.read > 0}{dirStats.total - dirStats.read} unread ·{/if}
        {dirStats.read}/{dirStats.total} read
      </span>
      {#if dirStats.total - dirStats.read > 0}
        <!-- the two actions sit together as ONE flex child: the strip is
             space-between, so two loose buttons would be pinned to opposite
             ends with the whole gap between them -->
        <span class="mark-actions">
          <button class="mark-all" disabled={jumpBusy} onclick={jumpToOldestUnread}>
            {jumpBusy ? 'Looking…' : 'First unread'}
          </button>
          <button class="mark-all" onclick={markAllFeedRead}>Mark all read</button>
        </span>
      {/if}
    </div>
  {/if}

  <div class="screen" bind:this={dirScreen}>
    {#if feedSel.traceEnabled}
      <div
        style="position:fixed;top:8px;left:50%;translate:-50% 0;z-index:999;background:#000c;color:#5f5;font:12px/1.5 monospace;padding:6px 10px;white-space:pre;pointer-events:none;border-radius:4px"
      >
        {feedSel.flingInfo || 'flingtrace on'}
      </div>
    {/if}
    <div class="col blog-directory" class:selmode={feedSel.selMode} bind:clientWidth={colW}>
    <Scrollbar />
    {#snippet card(b: BlogMemberInfo)}
      <!-- an <a href> for archived members so middle-/ctrl-click and the
           context menu's open-in-new-tab work natively; unarchived ones stay
           disabled <button>s (no href = inert anchor, no focus, no menu) -->
      <svelte:element
        this={b.count ? 'a' : 'button'}
        class="blog-card"
        class:empty={!b.count}
        class:grad={b.graduated}
        href={b.count ? `#/blog/${encodeURIComponent(b.key)}` : undefined}
        disabled={b.count ? undefined : true}
        title={b.count ? '' : 'not archived yet'}
      >
        {#if b.thumb}
          <img src={b.thumb} loading="lazy" alt={b.name} />
        {:else}
          <div class="ph"></div>
        {/if}
        <span class="nm">{b.name}{b.graduated ? ' (卒)' : ''}</span>
        {#if b.roman}<span class="sub">{b.roman}</span>{/if}
        <span class="dt">{b.count ? fmtBlogStamp(b.last!) : '—'}</span>
        {#if b.count && blogUnreadCount(b.key, b.count) > 0}
          <!-- unread badge: posts not yet read (in-progress ones included);
               title spells out the exact split -->
          <span
            class="unread-badge"
            title="{blogReadCount(b.key, b.count)}/{b.count} read"
          >
            {blogUnreadCount(b.key, b.count)}
          </span>
        {/if}
      </svelte:element>
    {/snippet}

    {#if !(archive.blogs?.members ?? []).some((b) => b.site === ui.site)}
      <p class="muted-note">
        このサイトはアーカイブされていません<br />
        nothing archived for this site yet
      </p>
    {:else if !siteMembers.length}
      <p class="muted-note">
        表示する期生がありません<br />
        every generation is hidden
      </p>
    {:else if ui.blogSort === 'latest' || ui.blogSort === 'oldest'}
      {#if latestErr}
        <div class="muted-note">読み込み失敗 / {latestErr}</div>
      {:else if !latestShown}
        <div class="muted-note">読み込み中…</div>
      {:else}
        <div class="blog-latest">
          {#each latestShown as p, i (p.key + '/' + p.id)}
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
              <!-- the post URL embeds THE FEED's context (its sort, ⚙ filters
                   and page, plus from=feed) so prev/next walk the feed in
                   order and back lands on the same feed page -->
              <a
                class="row-thumb"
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
                <span class="ttl">{p.title || '(無題)'}</span>
                <span class="lead">{p.lead ?? ''}</span>
              </a>
              <!-- unread badge pinned top-right like the member list's rows
                   (a direct row child — the .blog-post-row > .rd-* rule
                   positions it; the meta line keeps only name + stamp) -->
              {#if !isBlogRead(p.key, Number(p.id))}
                {@const pr = blogProgress(p.key, Number(p.id))}
                {#if pr != null}
                  <span class="rd-chip" title="{Math.round(pr)}% read">{Math.round(pr)}%</span>
                {:else}
                  <span class="rd-dot" aria-label="unread"></span>
                {/if}
              {/if}
              <span class="by">
                <a
                  class="nm"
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
        <BlogPager bind:page={ui.blogFeedPage} pages={feedPages} {colW} label="feed pagination" />
      {/if}
    {:else if ui.blogSort === 'name-asc' || ui.blogSort === 'name-desc'}
      <div class="blog-grid name-grid">
        {#each byName as b (b.uuid)}
          {@render card(b)}
        {/each}
      </div>
    {:else}
      {#each sections as sec (sec.label)}
        <h2 class="blog-gen">{sec.label}</h2>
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
    role="menu"
    style:left="{feedSel.ctx.x}px"
    style:top="{feedSel.ctx.y}px"
  >
    <button role="menuitem" onclick={feedCtxMark}>
      <span>{isBlogRead(pt.key, pt.id) ? 'Mark unread' : 'Mark read'}</span>
    </button>
    <button role="menuitem" onclick={feedCtxSelect}>
      <span>Select</span>
    </button>
  </div>
{/if}
