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
  import { BLOG_PER_PAGE, back, markBlogHashReplace, toggleTheme, ui, type MemberSort } from '../lib/store.svelte'
  import { blogHash } from '../lib/blog-hash'
  import { blogProgress, blogReadCount, blogUnreadCount, isBlogRead, markAllBlogRead } from '../lib/blogRead.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import BlogPager from './BlogPager.svelte'
  import { fmtBlogStamp } from '../lib/format'
  import { icon } from '../lib/icons'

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
  function pickSort(id: MemberSort) {
    if (id !== ui.blogMemberSort) {
      ui.blogMemberSort = id
      ui.blogPage = 1 // the page numbers name a different ordering now
      markBlogHashReplace() // a sort flip is a view adjustment — Back skips it
    }
    menuOpen = false
  }
  /* the row links carry THIS list's context (sort + page) in the post URL,
     so the post's prev/next chain and back target derive from the address */
  const postHref = (id: string | number) =>
    blogHash({ ...ui, blogPost: Number(id), blogPostFrom: null })

  let entries = $state<BlogEntry[] | null>(null)
  let total = $state(0)
  let error = $state('')
  let colW = $state(0) // .col width — picks the numbered-window size

  /* read/unread: unread dot (or an in-progress % chip) on each row; the
     strip below the search bar carries the member's overall progress and
     the mark-all seed (lib/blogRead.svelte holds the state + rules) */
  const readCount = $derived(blogReadCount(key, total))
  const unreadCount = $derived(blogUnreadCount(key, total))
  function markAll() {
    if (confirm(`Mark all ${total} of ${memberName}'s posts as read?`)) markAllBlogRead(key)
  }

  const pages = $derived(Math.max(1, Math.ceil(total / PER_PAGE)))
  /* "Showing 1-25 of N blogs" strip under the search bar */
  const countStart = $derived((ui.blogPage - 1) * PER_PAGE + 1)
  const countEnd = $derived(Math.min(ui.blogPage * PER_PAGE, total))

  let screen = $state<HTMLElement | null>(null)
  $effect(() => {
    const k = key
    const pg = ui.blogPage
    const order = ui.blogMemberSort
    screen?.scrollTo(0, 0) // a page change lands at the top, like a fresh tap
    entries = null
    error = ''
    fetch(
      `/api/blog/${encodeURIComponent(k)}?limit=${PER_PAGE}&offset=${(pg - 1) * PER_PAGE}` +
        (order === 'oldest' ? '&order=asc' : ''),
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entries: BlogEntry[]; total: number }) => {
        if (k !== ui.blogMember || order !== ui.blogMemberSort) return // raced
        entries = d.entries
        total = d.total
      })
      .catch((e) => {
        if (k === ui.blogMember && order === ui.blogMemberSort) error = String(e)
      })
  })

  /* post rows are real <a href> anchors — middle-/ctrl-click opens the post
     in a new tab; a plain click is just the hash navigation */</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (menuOpen = false)} />

<header class="head">
  <button class="ic back" aria-label="back" onclick={() => back(null)}>
    <i class="fa-solid fa-chevron-left"></i>
  </button>
  <!-- the name links the list's first page (jump home from a deep page);
       real anchor, so middle-/ctrl-click opens the list in a new tab too -->
  <h1>
    <a class="head-name" href={`#/blog/${encodeURIComponent(key)}`}>{memberName}</a>
  </h1>
  <button class="ic" aria-label="sort" onclick={() => (menuOpen = !menuOpen)}>
    {@html icon('sort')}
  </button>
  {#if menuOpen}
    <button class="menu-backdrop" aria-label="close menu" onclick={() => (menuOpen = false)}></button>
    <div class="blog-sort-menu" role="menu">
      {#each sortOptions as o (o.id)}
        <button role="menuitem" class:on={ui.blogMemberSort === o.id} onclick={() => pickSort(o.id)}>
          <span>{o.label}</span>
          {#if ui.blogMemberSort === o.id}{@html icon('check')}{/if}
        </button>
      {/each}
    </div>
  {/if}
  <!-- dark-mode toggle in the trailing slot — keeps the title centered, and
       the theme is reachable on every blog screen -->
  <button
    class="ic"
    aria-label={ui.theme === 'dark' ? 'ライトモード / light mode' : 'ダークモード / dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
</header>

<div class="searchbar">
  <input
    type="search"
    placeholder={`Search ${memberName}'s blog posts`}
    aria-label={`Search ${memberName}'s blog posts`}
    value={ui.query}
    onfocus={() => {
      ui.blogMember = key
      ui.searchScope = 'blog-member'
      ui.view = 'search'
    }}
    onkeydown={(e) =>
      e.key === 'Enter' && ((ui.blogMember = key), (ui.searchScope = 'blog-member'), (ui.view = 'search'))}
    oninput={(e) => (ui.query = e.currentTarget.value)}
  />
</div>

{#if entries && total > 0}
  <div class="blog-count blog-count-strip">
    <span>Showing {countStart}-{countEnd} of {total} blogs</span>
    <span class="rd-progress" title="{readCount} of {total} read">
      {#if unreadCount > 0}{unreadCount} unread ·{/if} {readCount}/{total} read
    </span>
    {#if unreadCount > 0}
      <button class="mark-all" onclick={markAll}>Mark all read</button>
    {/if}
  </div>
{/if}

<div class="screen" bind:this={screen}>
  <div class="col blog-member" bind:clientWidth={colW}>
    <Scrollbar />
  {#if error}
    <div class="muted-note">読み込み失敗 / {error}</div>
  {:else if !entries}
    <div class="muted-note">読み込み中…</div>
  {:else}
    {#each entries as e (e.id)}
      <a class="blog-post-row" href={postHref(e.id)} class:unread={!isBlogRead(key, e.id)}>
        {#if !isBlogRead(key, e.id)}
          {@const pr = blogProgress(key, e.id)}
          {#if pr != null}
            <span class="rd-chip" title="{Math.round(pr)}% read">{Math.round(pr)}%</span>
          {:else}
            <span class="rd-dot" aria-label="unread"></span>
          {/if}
        {/if}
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
          />
        {:else}
          <div class="ph"></div>
        {/if}
        <span class="tx">
          <span class="ttl">{e.title || '(無題)'}</span>
          <span class="lead">{e.lead ?? ''}</span>
          <span class="dt">{fmtBlogStamp(e.at)}</span>
        </span>
      </a>
    {/each}
    <BlogPager bind:page={ui.blogPage} {pages} {colW} />
  {/if}
  </div>
</div>