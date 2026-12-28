<script lang="ts">
  import { onMount } from 'svelte'
  import type { Archive, Member, Msg } from '../lib/types'
  import { toggleTheme, ui } from '../lib/store.svelte'
  import { icon } from '../lib/icons'
  import { searchBackHref } from '../lib/back-href'
  import { requireLogin } from '../lib/auth.svelte'
  import { blogHash } from '../lib/blog-hash'
  import { threadHash } from '../lib/talk-hash'
  import { blogProgress, isBlogRead } from '../lib/blogRead.svelte'
  import { fmtFull } from '../lib/format'
  import { disp } from '../lib/display'
  import { expandReaderName } from '../lib/readerName'
  import { screenFocus } from '../lib/actions'
  import Scrollbar from './Scrollbar.svelte'
  import MobileMenuButton from './MobileMenuButton.svelte'

  let { archive }: { archive: Archive } = $props()

  /* scope: the Talk page's bar searches messages (?type=message); the Blog
     directory's searches all posts (?type=blog); a member-scoped bar adds
     ?member= plus the matching type — the blog member list for their posts,
     the thread's search icon for their messages */
  const blogCorpus = $derived(ui.searchScope === 'blog' || ui.searchScope === 'blog-member')
  const scopedBlogMember = $derived(ui.searchScope === 'blog-member' ? ui.blogMember : null)
  const scopedMsgMember = $derived(ui.searchScope === 'message-member' ? ui.slug : null)
  const scopedMember = $derived(scopedBlogMember ?? scopedMsgMember)
  /* search is site-scoped and the URL names the site, so the copy can say
     which archive is being searched; the count mirrors the server's corpus
     filter (member.site, nogi default) rather than the archive-wide total */
  const siteRoman = $derived(archive.sites[ui.site]?.roman ?? ui.site)
  const siteMessages = $derived(
    archive.members
      .filter((m) => (m.site ?? 'nogizaka46') === ui.site)
      .reduce((n, m) => n + m.message_count, 0),
  )

  let input = $state<HTMLInputElement | undefined>()
  const q = $derived(ui.query.trim())
  const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /* server search (stage 2): exact section from the SQLite FTS index.
     Debounced, abortable; any failure (no DB, endpoint missing, network)
     drops back to the instant client-side scan over index.json messages. */
  type Hit = {
    type: 'blog' | 'message'
    key?: string // blog: directory key under media/blogs/
    slug?: string // message: member slug
    id: string | number
    title?: string | null
    member: string
    at: string | null
    mtype?: string | null
    site?: string | null
    avatar?: string | null
    /* A2: structured snippet — {s, hit} parts rendered as text + <mark>
       below; the server sends no HTML, so indexed text can't inject markup.
       Same shape localParts produces for the client-side scan. */
    parts: { s: string; hit?: boolean }[]
    score?: number   // omitted on reranked EN results — logits have no honest % form
  }
  /* busy: the server's search gate refused the query (concurrency + queue
     full) — a first-class answer, not an outage (docs/perf-audit.md §4) */
  type SearchReply = { available: boolean; exact: Hit[]; related: Hit[]; took_ms: number; busy?: boolean }

  let results = $state<SearchReply | null>(null)
  let searching = $state(false)

  const memberBySlug = $derived.by(() => new Map(archive.members.map((m) => [m.slug, m])))
  const blogByKey = $derived.by(() => new Map((archive.blogs?.members ?? []).map((m) => [m.key, m])))
  const scopedName = $derived(
    scopedBlogMember ? (blogByKey.get(scopedBlogMember)?.name ?? scopedBlogMember.replace(/_/g, ' ')) : null,
  )
  const scopedMsgName = $derived.by(() => {
    if (!scopedMsgMember) return null
    const m = memberBySlug.get(scopedMsgMember)
    if (!m) return scopedMsgMember.replace(/_/g, ' ')
    return ui.site === 'sakurazaka46' || ui.site === 'hinatazaka46' ? m.name : disp(m)
  })

  /* client-side fallback scan (messages only — blog bodies aren't in index.json).
     Only valid while the index still carries full texts (vite dev); once the
     server slims it, old texts aren't on the client and search is server-only. */
  type LocalHit = { m: Member; msg: Msg }
  const localHits = $derived.by(() => {
    if (!q || blogCorpus || scopedMsgMember || results?.available || archive.textsTruncated) return [] as LocalHit[]
    const needle = q.toLowerCase()
    const out: LocalHit[] = []
    for (const mem of archive.members) {
      /* site-scoped search: the server narrows by ?site=; the local fallback
         must match, or a dev/offline scan leaks the other groups' messages */
      if ((mem.site ?? 'nogizaka46') !== ui.site) continue
      for (const msg of mem.messages) {
        if (msg.text && msg.text.toLowerCase().includes(needle)) out.push({ m: mem, msg })
        if (out.length >= 300) return out
      }
    }
    return out
  })

  const localParts = (text: string) =>
    text.split(new RegExp(`(${escRe(q)})`, 'ig')).map((s) => ({ s, hit: q ? s.toLowerCase() === q.toLowerCase() : false }))
  /* only message text carries the %% placeholder; blog snippets stay as-is */
  const hitText = (h: Hit, s: string) => (h.type === 'message' ? expandReaderName(s) : s)

  /* result counts are visual-only; this announces the settled outcome once
     per query (not the debounce/typing churn — `searching` stays silent and
     the results column is aria-busy while it flips) */
  const searchStatus = $derived.by(() => {
    if (!q || searching || !results) return ''
    if (results.available) {
      const exact = results.exact.length
      const related = results.related.length
      if (!exact && !related) return `No matches for “${q}”`
      return `${exact} exact, ${related} related for “${q}”`
    }
    if (localHits.length)
      return `${localHits.length} local matches for “${q}”`
    if (results.busy) return 'Search is busy — try again in a moment'
    return 'Search unavailable'
  })

  let seq = 0
  $effect(() => {
    const query = q
    const scoped = blogCorpus // re-run when the scope flips too
    const member = scopedMember
    seq++
    const mySeq = seq
    if (!query) {
      results = null
      searching = false
      return
    }
    searching = true
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      fetch(
        `/api/search?q=${encodeURIComponent(query)}` +
          `${scoped ? '&type=blog' : '&type=message'}` +
          `${member ? `&member=${encodeURIComponent(member)}` : ''}` +
          `&site=${encodeURIComponent(ui.site)}`,
        { signal: ctrl.signal },
      )
        .then((r) => {
          if (r.status === 401) requireLogin() // message search is gated
          return r.json()
        })
        .then((reply: SearchReply) => {
          if (mySeq === seq) {
            results = reply
            searching = false
          }
        })
        .catch(() => {
          if (mySeq === seq) {
            results = { available: false, exact: [], related: [], took_ms: 0 }
            searching = false
          }
        })
    }, 250)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  })

  /* hits are real <a href> anchors — middle-/ctrl-click opens the hit in a
     new tab, plain clicks navigate through the hash router. The deep links
     carry everything openHit used to set by hand: parseHash's thread/blog
     branches adopt the site from the member/blog lookup, the blog branch
     drops a stale search scope, and a blog hit's post URL names the search
     ROUTE it was opened from (from=blog-search|blog-member-search — back()
     navigates that route; only the query text isn't addressable). */
  const hitHref = (h: Hit) =>
    h.type === 'blog' && h.key
      ? blogHash({
          ...ui,
          blogMember: h.key,
          blogPost: Number(h.id),
          blogPostFrom: ui.searchScope === 'blog-member' ? 'blog-member-search' : 'blog-search',
        })
      : h.slug
        ? threadHash(h.site ?? ui.site, h.slug, Number(h.id))
        : undefined

  onMount(() => input?.focus())
</script>

<header class="head">
  <!-- the chevron is a real <a href> to the screen that opened the search
       (member thread / member list / directory) — see lib/back-href.ts -->
  <a class="ic back" aria-label="back" href={searchBackHref(ui)}>
    <i class="fa-solid fa-chevron-left"></i>
  </a>
  <h1 class="title-left">{blogCorpus ? 'Blog search' : 'Search'}</h1>
  <button
    class="ic theme-toggle"
    aria-label={ui.theme === 'dark' ? 'Light mode' : 'Dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
  <MobileMenuButton />
</header>

<div class="searchbar search-page">
  <input
    type="search"
    bind:this={input}
    bind:value={ui.query}
    placeholder={scopedName
      ? `Search ${scopedName}'s blog posts`
      : scopedMsgName
        ? `Search ${scopedMsgName}'s messages`
        : blogCorpus
          ? `Search ${siteRoman} blog posts`
          : `Search ${siteRoman} messages`}
    aria-label="search"
  />
</div>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus>
  <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{searchStatus}</p>
  <div class="col search-col" aria-busy={searching}>
    <Scrollbar />
  {#if !q}
    <p class="muted-note">
      {#if blogCorpus}
        {scopedName ? `Searching ${scopedName}'s blog posts` : `Searching ${siteRoman} blog posts`}
      {:else if scopedMsgName}
        Searching {scopedMsgName}'s messages
      {:else}
        Searching {siteMessages} {siteRoman} messages
      {/if}
    </p>
  {:else if results?.available}
    {#if !results.exact.length && !results.related.length}
      <p class="muted-note">No matches for “{q}”</p>
    {:else}
      <p class="muted-note">
        {results.exact.length} results · {results.took_ms}ms
        {#if searching}<span class="spin">⋯</span>{/if}
      </p>

      {#if results.exact.length}
        <h2 class="section-label">Exact matches</h2>
        {#each results.exact as h (`${h.type}-${h.key ?? h.slug}-${h.id}`)}
          {@render hitCard(h)}
        {/each}
      {:else if results.related.length}
        <p class="muted-note">No exact matches — showing related</p>
      {/if}

      {#if results.related.length}
        {@const relBlog = results.related.filter((h) => h.type === 'blog')}
        {@const relMsg = results.related.filter((h) => h.type === 'message')}
        <h2 class="section-label">Related</h2>
        {#if relBlog.length}
          <p class="sub-label">Blog posts</p>
          {#each relBlog as h (`${h.type}-${h.key ?? h.slug}-${h.id}`)}
            {@render hitCard(h, true)}
          {/each}
        {/if}
        {#if relMsg.length}
          <p class="sub-label">Messages</p>
          {#each relMsg as h (`${h.type}-${h.slug}-${h.id}`)}
            {@render hitCard(h, true)}
          {/each}
        {/if}
      {/if}
    {/if}
  {:else if results?.busy}
    <p class="muted-note">Search is busy right now — try again in a moment.</p>
  {:else if searching && (blogCorpus || archive.textsTruncated)}
    <p class="muted-note">Searching…</p>
  {:else if blogCorpus}
    <p class="muted-note">Blog search needs the archive server</p>
  {:else if archive.textsTruncated}
    <p class="muted-note">Search needs the archive server</p>
  {:else if localHits.length}
    <p class="muted-note">{localHits.length}{localHits.length >= 300 ? '+' : ''} results</p>
    {#each localHits as h (`${h.m.slug}-${h.msg.id}`)}
      <a class="hit" href={threadHash(h.m.site ?? ui.site, h.m.slug, h.msg.id)}>
        <img class="ava" src={h.m.avatar ?? h.m.home ?? ''} alt="" loading="lazy" />
        <span>
          <span class="m"><span lang={h.m.roman ? undefined : 'ja'}>{h.m.roman ?? h.m.name}</span> · {fmtFull(h.msg.at)} · {h.msg.type}</span>
          <span class="t" lang="ja">
            {#each localParts(expandReaderName(h.msg.text ?? '')) as p}
              {#if p.hit}<mark>{p.s}</mark>{:else}{p.s}{/if}
            {/each}
          </span>
        </span>
      </a>
    {/each}
  {:else}
    <p class="muted-note">No matches for “{q}”</p>
  {/if}
  </div>
</div>

{#snippet hitCard(h: Hit, related = false)}
  <a class="hit" href={hitHref(h)}>
    <img
      class="ava"
      src={
        h.type === 'blog'
          ? (blogByKey.get(h.key ?? '')?.thumb ?? '')
          : (memberBySlug.get(h.slug ?? '')?.avatar ?? h.avatar ?? '')
      }
      alt=""
      loading="lazy"
    />
    <span>
      <span class="m">
        <span class="badge" class:blog={h.type === 'blog'}>{h.type === 'blog' ? 'Blog' : 'Message'}</span>
        {#if h.type === 'blog' && h.key && !isBlogRead(h.key, Number(h.id))}
          {@const pr = blogProgress(h.key, Number(h.id))}
          {#if pr != null}
            <span class="rd-chip">
              <span class="sr-only">{Math.round(pr)}% read</span>
              <span aria-hidden="true">{Math.round(pr)}%</span>
            </span>
          {:else}
            <span class="rd-dot"><span class="sr-only">Unread</span></span>
          {/if}
        {/if}
        <span lang="ja">{(h.type === 'blog' ? blogByKey.get(h.key ?? '')?.name : memberBySlug.get(h.slug ?? '')?.name) ?? h.member}</span>
        · {h.type === 'blog' ? (h.at ?? '').slice(0, 10) : h.at ? fmtFull(h.at) : ''}{#if h.type === 'message'} · {h.mtype}{/if}
      </span>
      {#if h.type === 'blog' && h.title}
        <span class="ttl" lang="ja">{h.title}</span>
      {/if}
      <span class="t" lang="ja">
        {#each h.parts as p}{#if p.hit}<mark>{hitText(h, p.s)}</mark>{:else}{hitText(h, p.s)}{/if}{/each}
      </span>
      {#if related && h.score != null}
        <span class="sim">{Math.round(Math.max(0, Math.min(1, h.score)) * 100)}%</span>
      {/if}
    </span>
  </a>
{/snippet}

<style>
  .section-label {
    margin: 10px 14px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .sub-label {
    margin: 8px 14px 2px;
    font-size: 10px;
    font-weight: 600;
    color: var(--muted);
  }
  .badge {
    display: inline-block;
    padding: 0 5px;
    margin-right: 4px;
    border-radius: 4px;
    background: var(--bubble);
    color: var(--accent-ink);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.04em;
    vertical-align: 1px;
  }
  .sim {
    display: inline-block;
    margin-top: 2px;
    padding: 0 5px;
    border-radius: 4px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 9px;
    font-weight: 700;
  }
  .spin {
    opacity: 0.5;
  }
  .t :global(mark) {
    background: color-mix(in srgb, var(--accent) 25%, transparent);
    color: inherit;
    border-radius: 2px;
    padding: 0 1px;
  }
</style>
