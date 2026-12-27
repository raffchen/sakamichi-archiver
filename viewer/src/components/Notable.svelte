<script lang="ts">
  /* Global shared Digest (/digest): month-grouped happenings (storylines)
     from every member, filtered by site, with domain badges, why-chosen
     significance tags, key perspectives, collapsed related posts, and links
     into each post (from=notable so the post's back chevron returns here). */
  import { onDestroy } from 'svelte'
  import type { Archive, NotablePayload, NotableStoryline } from '../lib/types'
  import { siteUnreadCount, toggleTheme, ui } from '../lib/store.svelte'
  import { icon } from '../lib/icons'
  import { fitGap, screenFocus } from '../lib/actions'
  import {
    filterNotableMonths,
    loadNotableFeed,
    notableDateLabel,
    notableDateSpanLabel,
    notableEntryHref,
    notableHash,
    notableKindLabel,
    notableMonthLabel,
    notableTitleText,
    relatedNotablePosts,
  } from '../lib/notables'
  import Scrollbar from './Scrollbar.svelte'

  let { archive }: { archive: Archive } = $props()

  let payload = $state<NotablePayload | null>(null)
  let error = $state('')
  let monthLimit = $state(4)
  let alive = true
  let screen = $state<HTMLElement | null>(null)

  loadNotableFeed()
    .then((d) => {
      if (alive) payload = d
    })
    .catch((e) => {
      if (alive) error = String(e?.message ?? e)
    })
  onDestroy(() => {
    alive = false
  })

  const siteKeys = $derived(Object.keys(archive.sites))
  const filteredMonths = $derived(payload ? filterNotableMonths(payload.months, ui.site) : [])
  const shownMonths = $derived(filteredMonths.slice(0, monthLimit))
  const totalStorylines = $derived(
    filteredMonths.reduce((n, m) => n + m.storylines.length, 0),
  )

  $effect(() => {
    void ui.site
    monthLimit = 4 // a site change starts at the newest months again
  })

  const siteLabel = (key: string) => archive.sites[key]?.roman ?? archive.sites[key]?.name ?? key
  const entryHref = (p: { member_key: string; post_id: string; site: string | null }) =>
    notableEntryHref(ui, p)
  const relatedOf = (story: NotableStoryline) => relatedNotablePosts(story)
</script>

<header class="head">
  <h1 class="title-left blog-title">Digest</h1>
  <span class="sp"></span>
  <button
    class="ic"
    aria-label={ui.theme === 'dark' ? 'Light mode' : 'Dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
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

{#if payload}
  <div class="blog-count notable-count">
    <span>{totalStorylines} {totalStorylines === 1 ? 'happening' : 'happenings'} · {filteredMonths.length} {filteredMonths.length === 1 ? 'month' : 'months'}</span>
    <span class="notable-shared" title="Group digest built from monthly member summaries">Shared digest</span>
  </div>
{/if}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus use:fitGap bind:this={screen}>
  <div class="col notable-col">
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {!payload && !error ? 'Loading happenings' : ''}
    </p>
    <Scrollbar />
    {#if error}
      <div class="muted-note" role="alert">Could not load — {error}</div>
    {:else if !payload}
      <div class="muted-note">Loading…</div>
    {:else if !filteredMonths.length}
      <div class="muted-note">No happenings for {siteLabel(ui.site)} yet.</div>
    {:else}
      {#each shownMonths as month (month.month)}
        <section class="notable-month" aria-labelledby={`notable-month-${month.month}`}>
          <h2 class="notable-month-head" id={`notable-month-${month.month}`}>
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
                      <li class="notable-key-post">
                        <span class="notable-member">{kp.member_name}</span>
                        {#if kp.angle}
                          <span class="notable-angle">{kp.angle}</span>
                        {/if}
                        <a class="notable-post-link" href={entryHref(kp)}>{notableTitleText(kp.title)}</a>
                        {#if kp.at}
                          <span class="notable-post-date">{notableDateLabel(kp.at)}</span>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if related.length}
                  <details class="notable-related">
                    <summary class="notable-related-toggle">
                      <span>+ {related.length} related {related.length === 1 ? 'post' : 'posts'}</span>
                      <span class="notable-related-chevron" aria-hidden="true">{@html icon('chevron')}</span>
                    </summary>
                    <ul class="notable-related-list">
                      {#each related as p (p.post_id)}
                        <li class="notable-related-item">
                          <span class="notable-member">{p.member_name}</span>
                          {#if p.angle}
                            <span class="notable-angle">{p.angle}</span>
                          {/if}
                          <a class="notable-post-link" href={entryHref(p)}>{notableTitleText(p.title)}</a>
                          {#if p.at}
                            <span class="notable-post-date">{notableDateLabel(p.at)}</span>
                          {/if}
                        </li>
                      {/each}
                    </ul>
                  </details>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/each}
      {#if filteredMonths.length > shownMonths.length}
        <button class="notable-more" onclick={() => (monthLimit += 4)}>Show older months</button>
      {/if}
    {/if}
  </div>
</div>
