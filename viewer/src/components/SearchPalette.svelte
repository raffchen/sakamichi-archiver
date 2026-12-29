<script lang="ts">
  /* Search palette / command palette (3.2): a modal overlay on the current
     screen on desktop (≥45rem) and a top sheet on phones. The underlying
     route stays mounted; query and scope are mirrored into the current hash
     as ?q=&scope= so a result link can be shared/reloaded. */
  import { onMount } from 'svelte'
  import { fade, fly } from 'svelte/transition'
  import type { Archive, Member, Msg } from '../lib/types'
  import {
    closeSearchPalette,
    paletteReturnFocus,
    searchPalette,
    setSearchPaletteScope,
    ui,
  } from '../lib/store.svelte'
  import {
    paletteMemberContext,
    paletteMemberLabel,
    type PaletteScope,
  } from '../lib/searchPalette'
  import { requireLogin } from '../lib/auth.svelte'
  import { blogHash } from '../lib/blog-hash'
  import { threadHash } from '../lib/talk-hash'
  import { blogProgress, isBlogRead } from '../lib/blogRead.svelte'
  import { fmtFull } from '../lib/format'
  import { disp } from '../lib/display'
  import { expandReaderName } from '../lib/readerName'
  import { icon } from '../lib/icons'
  import { dialog } from '../lib/dialog'
  import { motionDuration } from '../lib/motion.svelte'
  import Scrollbar from './Scrollbar.svelte'

  let { archive }: { archive: Archive } = $props()

  const siteRoman = $derived(archive.sites[ui.site]?.roman ?? ui.site)
  const memberCtx = $derived(paletteMemberContext(ui))
  const memberLabel = $derived(memberCtx?.label ?? paletteMemberLabel(ui))
  const scope = $derived(searchPalette.scope)
  const memberPostScope = $derived(scope === 'member' && memberCtx?.kind === 'posts')
  const memberMsgScope = $derived(scope === 'member' && memberCtx?.kind === 'messages')
  const blogCorpus = $derived(scope === 'blogs' || memberPostScope)
  const q = $derived(searchPalette.query.trim())

  const memberBySlug = $derived.by(() => new Map(archive.members.map((m) => [m.slug, m])))
  const blogByKey = $derived.by(() => new Map((archive.blogs?.members ?? []).map((m) => [m.key, m])))
  const scopedBlogName = $derived(
    memberPostScope && memberCtx
      ? (blogByKey.get(memberCtx.member)?.name ?? memberCtx.member.replace(/_/g, ' '))
      : null,
  )
  const scopedMsgName = $derived.by(() => {
    if (!memberMsgScope || !memberCtx) return null
    const m = memberBySlug.get(memberCtx.member)
    if (!m) return memberCtx.member.replace(/_/g, ' ')
    return ui.site === 'sakurazaka46' || ui.site === 'hinatazaka46' ? m.name : disp(m)
  })
  const siteMessages = $derived(
    archive.members
      .filter((m) => (m.site ?? 'nogizaka46') === ui.site)
      .reduce((n, m) => n + m.message_count, 0),
  )

  const placeholder = $derived(
    memberPostScope
      ? scopedBlogName
        ? `Search ${scopedBlogName}'s blog posts`
        : 'Search this member’s blog posts'
      : memberMsgScope
        ? scopedMsgName
          ? `Search ${scopedMsgName}'s messages`
          : 'Search this member’s messages'
        : blogCorpus
          ? `Search ${siteRoman} blog posts`
          : `Search ${siteRoman} messages`,
  )
  const prompt = $derived(
    memberPostScope
      ? scopedBlogName
        ? `Search ${scopedBlogName}'s blog posts`
        : 'Search this member’s blog posts'
      : memberMsgScope
        ? scopedMsgName
          ? `Search ${scopedMsgName}'s messages`
          : 'Search this member’s messages'
        : blogCorpus
          ? `Search ${siteRoman} blog posts`
          : `Search ${siteMessages} ${siteRoman} messages`,
  )

  let inputEl = $state<HTMLInputElement>()
  let resultsEl = $state<HTMLElement>()
  let activeHit = $state(0)

  const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /* server search (same endpoint/shape as SearchScreen): exact + related,
     debounced and abortable; any failure falls back to the local client scan
     over index.json messages when full texts are available. */
  type Hit = {
    type: 'blog' | 'message'
    key?: string
    slug?: string
    id: string | number
    title?: string | null
    member: string
    at: string | null
    mtype?: string | null
    site?: string | null
    avatar?: string | null
    parts: { s: string; hit?: boolean }[]
    score?: number
  }
  type SearchReply = {
    available: boolean
    exact: Hit[]
    related: Hit[]
    took_ms: number
    busy?: boolean
  }
  let results = $state<SearchReply | null>(null)
  let searching = $state(false)

  type LocalHit = { m: Member; msg: Msg }
  const localHits = $derived.by(() => {
    if (!q || blogCorpus || memberMsgScope || results?.available || archive.textsTruncated)
      return [] as LocalHit[]
    const needle = q.toLowerCase()
    const out: LocalHit[] = []
    for (const mem of archive.members) {
      if ((mem.site ?? 'nogizaka46') !== ui.site) continue
      for (const msg of mem.messages) {
        if (msg.text && msg.text.toLowerCase().includes(needle)) out.push({ m: mem, msg })
        if (out.length >= 300) return out
      }
    }
    return out
  })

  const localParts = (text: string) =>
    text
      .split(new RegExp(`(${escRe(q)})`, 'ig'))
      .map((s) => ({ s, hit: q ? s.toLowerCase() === q.toLowerCase() : false }))
  const hitText = (h: Hit, s: string) => (h.type === 'message' ? expandReaderName(s) : s)

  const searchStatus = $derived.by(() => {
    if (!q || searching || !results) return ''
    if (results.available) {
      const exact = results.exact.length
      const related = results.related.length
      if (!exact && !related) return `No matches for “${q}”`
      return `${exact} exact, ${related} related for “${q}”`
    }
    if (localHits.length) return `${localHits.length} local matches for “${q}”`
    if (results.busy) return 'Search is busy — try again in a moment'
    return 'Search unavailable'
  })
  const footerText = $derived.by(() => {
    if (!q) return 'Type to search'
    if (searching) return 'Searching…'
    if (results?.available) {
      const n = results.exact.length + results.related.length
      if (!n) return 'No matches'
      return `${n} result${n === 1 ? '' : 's'} · ${results.took_ms}ms`
    }
    if (results?.busy) return 'Search busy'
    if (localHits.length) return `${localHits.length} results`
    return 'No matches'
  })

  let seq = 0
  $effect(() => {
    const query = q
    const scopedBlog = blogCorpus
    const scopedMsg = memberMsgScope
    const member = scope === 'member' && memberCtx ? memberCtx.member : null
    const site = ui.site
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
          `${scopedBlog ? '&type=blog' : '&type=message'}` +
          `${member ? `&member=${encodeURIComponent(member)}` : ''}` +
          `&site=${encodeURIComponent(site)}`,
        { signal: ctrl.signal },
      )
        .then((r) => {
          if (r.status === 401) requireLogin()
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

  const hitHref = (h: Hit) =>
    h.type === 'blog' && h.key
      ? blogHash({
          ...ui,
          site: h.site ?? ui.site,
          blogMember: h.key,
          blogPost: Number(h.id),
          blogPostFrom: null,
          blogMonth: null,
          blogPage: 1,
          blogMemberSort: 'latest',
        })
      : h.slug
        ? threadHash(h.site ?? ui.site, h.slug, Number(h.id))
        : undefined

  const fallbackFocus = document.querySelector<HTMLElement>('.screen')
  const returnFocus = paletteReturnFocus() ?? fallbackFocus

  onMount(() => {
    inputEl?.focus({ preventScroll: true })
  })

  $effect(() => {
    void q
    void scope
    activeHit = 0
  })

  function pickScope(next: PaletteScope, e: MouseEvent) {
    setSearchPaletteScope(next)
    /* pointer taps keep the keyboard up / focus in the one persistent input;
       keyboard activation leaves focus on the pill it was moved to */
    if (e.detail > 0) inputEl?.focus({ preventScroll: true })
  }
  function clearQuery() {
    searchPalette.query = ''
    inputEl?.focus({ preventScroll: true })
  }
  function hitEls(): HTMLAnchorElement[] {
    return [...(resultsEl?.querySelectorAll<HTMLAnchorElement>('a.hit') ?? [])]
  }
  function onPanelKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = hitEls()
      if (!items.length) return
      e.preventDefault()
      activeHit = (activeHit + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[activeHit]?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && e.target === inputEl) {
      const items = hitEls()
      if (!items.length) return
      e.preventDefault()
      items[activeHit]?.click()
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="sp-layer"
  role="presentation"
  in:fade={{ duration: motionDuration(140) }}
  onclick={closeSearchPalette}
>
  <div
    class="sp-panel"
    role="dialog"
    aria-modal="true"
    aria-label={`Search ${siteRoman}`}
    tabindex="-1"
    in:fly={{ y: -12, duration: motionDuration(180) }}
    use:dialog={{ onClose: closeSearchPalette, focus: 'first', returnFocus }}
    onclick={(e) => e.stopPropagation()}
    onkeydown={onPanelKey}
  >
    <div class="sp-top">
      <span class="sp-mag" aria-hidden="true">{@html icon('search')}</span>
      <input
        bind:this={inputEl}
        class="sp-input"
        type="search"
        bind:value={searchPalette.query}
        placeholder={placeholder}
        aria-label="Search query"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
      />
      {#if searchPalette.query}
        <button class="sp-clear" type="button" aria-label="Clear query" onclick={clearQuery}>
          {@html icon('xmark')}
        </button>
      {/if}
      <kbd class="sp-esc">esc</kbd>
      <button class="sp-cancel" type="button" onclick={closeSearchPalette}>Cancel</button>
    </div>

    <div class="sp-scopes" role="group" aria-label="Search scope">
      <button
        class="sp-pill"
        type="button"
        aria-pressed={scope === 'messages'}
        onclick={(e) => pickScope('messages', e)}
      >Messages</button>
      <button
        class="sp-pill"
        type="button"
        aria-pressed={scope === 'blogs'}
        onclick={(e) => pickScope('blogs', e)}
      >Blogs</button>
      <button
        class="sp-pill"
        type="button"
        aria-pressed={scope === 'member'}
        disabled={!memberCtx}
        title={!memberCtx ? 'Open a member to search within one' : undefined}
        onclick={(e) => pickScope('member', e)}
      >{memberLabel}</button>
    </div>

    <div class="sp-results-wrap">
    <div class="sp-results" id="search-palette-results" bind:this={resultsEl} aria-busy={searching}>
      <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{searchStatus}</p>
      {#if !q}
        <div class="sp-empty">
          <p class="sp-empty-title">{prompt}</p>
          <p class="sp-empty-sub">
            Type a word or phrase; switch scope above with Messages, Blogs{memberCtx
              ? ` and ${memberLabel}`
              : ''}.
          </p>
        </div>
      {:else if results?.available}
        {#if !results.exact.length && !results.related.length}
          <div class="sp-empty">
            <p class="sp-empty-title">No matches for “{q}”</p>
            <p class="sp-empty-sub">Try a different word, or switch scope above.</p>
          </div>
        {:else}
          <p class="sp-meta">
            {results.exact.length + results.related.length} result{results.exact.length +
            results.related.length ===
            1
              ? ''
              : 's'} · {results.took_ms}ms
            {#if searching}<span class="spin">⋯</span>{/if}
          </p>
          {#if results.exact.length}
            <h2 class="section-label">Exact matches</h2>
            {#each results.exact as h, i (`${h.type}-${h.key ?? h.slug}-${h.id}`)}
              {@render hitCard(h, false, i)}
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
              {#each relBlog as h, i (`${h.type}-${h.key ?? h.slug}-${h.id}`)}
                {@render hitCard(h, true, results.exact.length + i)}
              {/each}
            {/if}
            {#if relMsg.length}
              <p class="sub-label">Messages</p>
              {#each relMsg as h, i (`${h.type}-${h.key ?? h.slug}-${h.id}`)}
                {@render hitCard(h, true, results.exact.length + relBlog.length + i)}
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
        {#each localHits as h, i (`${h.m.slug}-${h.msg.id}`)}
          <a
            class="hit"
            class:active={i === activeHit}
            href={threadHash(h.m.site ?? ui.site, h.m.slug, h.msg.id)}
          >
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
        <div class="sp-empty">
          <p class="sp-empty-title">No matches for “{q}”</p>
          <p class="sp-empty-sub">Try a different word, or switch scope above.</p>
        </div>
      {/if}
    </div>
    <Scrollbar nested scroller={resultsEl} />
    </div>

    <div class="sp-foot">
      <span class="sp-count">{footerText}</span>
      <span class="sp-keys" aria-hidden="true">
        <kbd>↑↓</kbd> navigate <kbd>↵</kbd> open <kbd>esc</kbd> close
      </span>
    </div>
  </div>
</div>

{#snippet hitCard(h: Hit, related = false, idx = 0)}
  <a class="hit" class:active={idx === activeHit} href={hitHref(h)}>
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
  .sp-layer {
    position: fixed;
    inset: 0;
    z-index: 58;
    background: rgba(8, 8, 12, 0.42);
  }
  .sp-panel {
    position: absolute;
    inset: 12px 0 0 0;
    background: var(--raise);
    border-radius: 18px 18px 0 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow: 0 -10px 34px rgba(0, 0, 0, 0.26);
  }
  .sp-top {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--line);
  }
  .sp-mag {
    display: grid;
    place-items: center;
    flex: none;
    color: var(--muted);
  }
  .sp-mag :global(svg) {
    width: 20px;
    height: 20px;
  }
  .sp-input {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    border: 0;
    background: transparent;
    font: inherit;
    font-size: 16px;
    color: var(--ink);
    padding: 0;
  }
  .sp-input::placeholder {
    color: var(--muted);
  }
  /* one drawn clear button; suppress WebKit's native search-field cancel chip */
  .sp-input::-webkit-search-decoration,
  .sp-input::-webkit-search-cancel-button,
  .sp-input::-webkit-search-results-button,
  .sp-input::-webkit-search-results-decoration {
    display: none;
    -webkit-appearance: none;
    appearance: none;
  }
  .sp-input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 6px;
  }
  .sp-clear {
    position: relative;
    width: 30px;
    height: 30px;
    flex: none;
    border-radius: 50%;
    display: grid;
    place-items: center;
    color: var(--muted);
    transition: background-color var(--t-state), color var(--t-state), transform var(--t-move);
  }
  .sp-clear::after {
    content: '';
    position: absolute;
    inset: -7px;
    border-radius: 50%;
  }
  .sp-clear :global(svg) {
    width: 15px;
    height: 15px;
  }
  @media (hover: hover) {
    .sp-clear:hover {
      background: var(--press);
      color: var(--ink);
    }
  }
  .sp-clear:active {
    background: var(--press);
    color: var(--ink);
    transform: scale(var(--tap));
  }
  .sp-esc {
    display: none;
    flex: none;
    font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace;
    padding: 2px 5px;
    border-radius: 4px;
    border: 1px solid var(--line);
    background: var(--bubble);
    color: var(--muted);
  }
  .sp-cancel {
    flex: none;
    min-height: 44px;
    padding: 0 6px;
    color: var(--accent-ink);
    font-size: 14px;
    font-weight: 700;
    border-radius: 8px;
  }
  .sp-cancel:active {
    opacity: 0.7;
  }
  .sp-scopes {
    flex: none;
    display: flex;
    gap: 6px;
    padding: 9px 12px;
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sp-scopes::-webkit-scrollbar {
    display: none;
  }
  .sp-pill {
    position: relative;
    flex: none;
    display: inline-flex;
    align-items: center;
    min-height: 34px;
    padding: 6px 11px;
    border-radius: 999px;
    background: var(--pill-bg);
    color: var(--pill-ink);
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    transition:
      background-color var(--t-state),
      color var(--t-state),
      transform var(--t-move);
  }
  /* 34px visual pill → 44px high touch target */
  .sp-pill::after {
    content: '';
    position: absolute;
    inset: -5px 0;
  }
  .sp-pill[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent);
  }
  .sp-pill:disabled {
    opacity: 0.45;
    cursor: default;
  }
  @media (hover: hover) {
    .sp-pill:not([aria-pressed='true']):not(:disabled):hover {
      color: var(--ink);
      background: color-mix(in srgb, var(--accent) 10%, var(--pill-bg));
    }
  }
  .sp-pill:not(:disabled):active {
    transform: scale(var(--chip));
  }
  .sp-results-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .sp-results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: 12px;
    display: flex;
    flex-direction: column;
    scrollbar-width: none;
  }
  .sp-results::-webkit-scrollbar {
    display: none;
  }
  .sp-results :global(.muted-note) {
    margin: 14px 16px;
  }
  .sp-meta {
    margin: 10px 14px 0;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .sp-results :global(.section-label) {
    margin: 10px 14px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .sp-results :global(.sub-label) {
    margin: 8px 14px 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  @media (hover: hover) {
    .sp-results :global(.hit:hover) {
      background: color-mix(in srgb, var(--ink) 4%, var(--raise));
    }
  }
  .sp-results :global(.hit:active) {
    background: color-mix(in srgb, var(--ink) 8%, var(--raise));
  }
  .sp-results :global(.hit.active) {
    background: color-mix(in srgb, var(--accent) 9%, var(--raise));
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .sp-results :global(.hit .badge) {
    display: inline-block;
    padding: 1px 6px;
    margin-right: 4px;
    border-radius: 4px;
    background: var(--bubble);
    color: var(--accent-ink);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.03em;
    line-height: 1.4;
    vertical-align: 1px;
  }
  .sp-results :global(.hit .badge.blog) {
    background: color-mix(in srgb, var(--accent) 15%, var(--raise));
  }
  .sp-results :global(.hit .sim) {
    display: inline-block;
    margin-top: 2px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 11px;
    font-weight: 700;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
  }
  .sp-results :global(.hit mark) {
    background: var(--mark-bg);
    color: inherit;
    border-radius: 2px;
    padding: 0 1px;
  }
  .sp-results :global(.hit .rd-dot) {
    margin-right: 4px;
  }
  .sp-results :global(.hit .rd-chip) {
    margin-right: 4px;
  }
  .sp-results :global(.hit .m) {
    display: block;
  }
  .sp-empty {
    flex: 1;
    padding: 26px 20px 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    text-align: center;
  }
  .sp-empty-title {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    color: var(--ink);
  }
  .sp-empty-sub {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.5;
    max-width: 36ch;
  }
  .spin {
    opacity: 0.5;
  }
  .sp-foot {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 14px calc(8px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--line);
    background: var(--raise);
    font-size: 11.5px;
    color: var(--muted);
  }
  .sp-count {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .sp-keys {
    display: none;
    align-items: center;
    gap: 5px;
  }
  .sp-keys kbd {
    background: var(--bubble);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 0 4px;
    font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  @media (min-width: 45rem) {
    .sp-layer {
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: clamp(4rem, 10vh, 7rem) 24px 24px;
    }
    .sp-panel {
      position: relative;
      inset: auto;
      /* grows with the window instead of sitting at a fixed 40rem/560px box:
         68vw is ~640px at 720, ~696px at 1024, ~979px at 1440 (capped 64rem);
         80dvh grows from ~640px at 800 tall to ~800px at 1000 tall (cap 56rem) */
      width: clamp(40rem, 68vw, 64rem);
      height: clamp(28rem, 80dvh, 56rem);
      max-height: calc(100dvh - 4.5rem);
      border-radius: 16px;
      border: 1px solid var(--line);
      background: var(--raise);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.35);
    }
    .sp-top {
      padding: 13px 16px;
    }
    .sp-scopes {
      padding: 9px 16px;
    }
    .sp-meta {
      margin: 11px 16px 0;
    }
    .sp-results :global(.section-label),
    .sp-results :global(.sub-label) {
      margin-inline: 16px;
    }
    .sp-results :global(.hit) {
      padding: 11px 16px;
    }
    .sp-esc {
      display: inline-block;
    }
    .sp-cancel {
      display: none;
    }
    .sp-foot {
      padding: 9px 16px;
    }
    .sp-keys {
      display: inline-flex;
    }
  }
</style>
