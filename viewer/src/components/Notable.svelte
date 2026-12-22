<script lang="ts">
  /* Global shared notable digest (/notable): weekly groups of notable posts
     from every member, filtered by site, with category badges and links into
     each post (from=notable so the post's back chevron returns here). */
  import { onDestroy } from 'svelte'
  import type { Archive, NotablePayload, NotableWeek } from '../lib/types'
  import { siteUnreadCount, toggleTheme, ui } from '../lib/store.svelte'
  import { icon } from '../lib/icons'
  import { fmtBlogStamp } from '../lib/format'
  import { fitGap, screenFocus } from '../lib/actions'
  import {
    filterNotableWeeks,
    groupNotableEntries,
    loadNotableFeed,
    notableEntryHref,
    notableHash,
    notableKindLabel,
    notableWeekLabel,
  } from '../lib/notables'
  import Scrollbar from './Scrollbar.svelte'

  let { archive }: { archive: Archive } = $props()

  let payload = $state<NotablePayload | null>(null)
  let error = $state('')
  let weekLimit = $state(8)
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
  const filteredWeeks = $derived(payload ? filterNotableWeeks(payload.weeks, ui.site) : [])
  const shownWeeks = $derived(filteredWeeks.slice(0, weekLimit))
  const totalEntries = $derived(filteredWeeks.reduce((n, w) => n + w.entries.length, 0))

  $effect(() => {
    void ui.site
    weekLimit = 8 // a site change starts at the newest groups again
  })

  const siteLabel = (key: string) => archive.sites[key]?.roman ?? archive.sites[key]?.name ?? key
  const entryHref = (e: { member_key: string; post_id: string; site: string | null }) =>
    notableEntryHref(ui, e)
  const entriesOf = (w: NotableWeek) => w.entries
  const groupsOf = (w: NotableWeek) => groupNotableEntries(w.entries)
</script>

<header class="head">
  <h1 class="title-left blog-title">Notable</h1>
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
    >
      {#if k === ui.site}<span class="site-mark" aria-hidden="true"></span>{/if}
      <span lang="ja">{archive.sites[k]?.name ?? k}</span>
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
    <span>{totalEntries} notable {totalEntries === 1 ? 'post' : 'posts'} · {filteredWeeks.length} {filteredWeeks.length === 1 ? 'week' : 'weeks'}</span>
    <span class="notable-shared" title="Shared digest generated from monthly summaries">Shared digest</span>
  </div>
{/if}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus use:fitGap bind:this={screen}>
  <div class="col notable-col">
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {!payload && !error ? 'Loading notable posts' : ''}
    </p>
    <Scrollbar />
    {#if error}
      <div class="muted-note" role="alert">Could not load — {error}</div>
    {:else if !payload}
      <div class="muted-note">Loading…</div>
    {:else if !filteredWeeks.length}
      <div class="muted-note">No notable posts for {siteLabel(ui.site)} yet.</div>
    {:else}
      {#each shownWeeks as week (week.week)}
        <section class="notable-week" aria-labelledby={`notable-week-${week.week}`}>
          <h2 class="notable-week-head" id={`notable-week-${week.week}`}>
            <span>{notableWeekLabel(week)}</span>
            <span class="notable-week-code">{week.week}</span>
          </h2>
          <ul class="notable-list">
            {#each groupsOf(week) as g (g.key)}
              {@const lead = g.entries[0]}
              {#if g.entries.length > 1}
                <li class="notable-group" data-notable-group={g.label}>
                  <div class="notable-group-head">
                    <span class="notable-group-label">{g.label}</span>
                    <span class="notable-group-count">{g.entries.length} related posts</span>
                  </div>
                  <div class="notable-entry notable-entry-lead">
                    <div class="notable-entry-top">
                      <span class="digest-kind" data-kind={lead.kind}>{notableKindLabel(lead.kind)}</span>
                      <a class="notable-title" href={entryHref(lead)}>{lead.title || '(Untitled)'}</a>
                    </div>
                    <p class="notable-blurb">{lead.blurb}</p>
                    <p class="notable-meta">
                      <span class="notable-member">{lead.member_name || lead.member_key.replace(/_/g, ' ')}</span>
                      {#if lead.site}<span class="notable-site">{siteLabel(lead.site)}</span>{/if}
                      <span>{fmtBlogStamp(lead.at)}</span>
                    </p>
                  </div>
                  <ul class="notable-group-list" aria-label={`More posts about ${g.label}`}>
                    {#each g.entries.slice(1) as e (e.member_key + '/' + e.post_id)}
                      <li class="notable-group-item">
                        <span class="digest-kind" data-kind={e.kind}>{notableKindLabel(e.kind)}</span>
                        <a class="notable-title" href={entryHref(e)}>{e.title || '(Untitled)'}</a>
                        <span class="notable-member">{e.member_name || e.member_key.replace(/_/g, ' ')}</span>
                        <span class="notable-group-date">{fmtBlogStamp(e.at)}</span>
                      </li>
                    {/each}
                  </ul>
                </li>
              {:else}
                <li class="notable-entry">
                  <div class="notable-entry-top">
                    <span class="digest-kind" data-kind={lead.kind}>{notableKindLabel(lead.kind)}</span>
                    <a class="notable-title" href={entryHref(lead)}>{lead.title || '(Untitled)'}</a>
                  </div>
                  <p class="notable-blurb">{lead.blurb}</p>
                  <p class="notable-meta">
                    <span class="notable-member">{lead.member_name || lead.member_key.replace(/_/g, ' ')}</span>
                    {#if lead.site}<span class="notable-site">{siteLabel(lead.site)}</span>{/if}
                    <span>{fmtBlogStamp(lead.at)}</span>
                  </p>
                </li>
              {/if}
            {/each}
          </ul>
        </section>
      {/each}
      {#if filteredWeeks.length > shownWeeks.length}
        <button class="notable-more" onclick={() => (weekLimit += 8)}>Show older weeks</button>
      {/if}
    {/if}
  </div>
</div>
