<script lang="ts">
  /* Desktop left rail: site switcher + section navigation. Hidden below the
     two-pane threshold; phone/tablet keep the inline site pills and bottom
     tab bar so every control stays reachable. */
  import { onMount } from 'svelte'
  import type { Archive } from '../lib/types'
  import { info, ui, unreadCount } from '../lib/store.svelte'
  import { auth } from '../lib/auth.svelte'
  import { blogSiteHref, siteDirectoryHref, threadHref } from '../lib/back-href'
  import { fmtFull } from '../lib/format'
  import { icon } from '../lib/icons'
  import { sectionTabs } from '../lib/sections'

  let { archive, siteKeys }: { archive: Archive; siteKeys: string[] } = $props()

  const tabs = $derived(sectionTabs(archive))
  const onBlog = $derived(
    ui.view === 'blog' ||
      (ui.view === 'search' && (ui.searchScope === 'blog' || ui.searchScope === 'blog-member')),
  )
  /* Switching sites from the rail stays in the current section: Talk lands on
     the target site's directory, Blog keeps its directory/sort state. */
  const siteHref = (k: string) => (onBlog ? blogSiteHref(ui, k) : siteDirectoryHref(k))
  /* the unread total rides the Talk nav item (current site), not the site pill */
  const talkUnread = $derived(
    archive.members
      .filter((m) => (m.site ?? 'nogizaka46') === ui.site)
      .reduce((n, m) => n + unreadCount(m.slug, m.messages), 0),
  )

  /* bottom-left profile block: the signed-in reader (or Guest) + last sync,
     same /api/sync/status source the Talk home session row uses */
  const displayName = $derived(auth.name ?? auth.user)
  const initial = $derived((displayName?.trim()[0] ?? 'G').toUpperCase())
  let lastChecked = $state<string | null>(null)
  onMount(() => {
    let alive = true
    const load = () =>
      fetch('/api/sync/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (alive && j?.last_checked) lastChecked = j.last_checked
        })
        .catch(() => {}) // dev/static preview has no API routes — keep the fallback
    load()
    const t = setInterval(load, 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  })

  /* Talk thread view: the rail doubles as the conversation list (members of
     the current site, most recently active first). */
  const conversations = $derived.by(() => {
    if (ui.view !== 'thread') return []
    return archive.members
      .filter((m) => (m.site ?? 'nogizaka46') === ui.site)
      .slice()
      .sort((a, b) => (b.last ?? '').localeCompare(a.last ?? ''))
  })
</script>

<aside class="rail-left" aria-label="Sidebar">
  <nav class="rail-sites" aria-label="sites">
    {#each siteKeys as k (k)}
      <a
        class:on={k === ui.site}
        aria-current={k === ui.site ? 'page' : undefined}
        href={siteHref(k)}
      >
        <span lang="ja">{archive.sites[k]?.name ?? k}</span>
      </a>
    {/each}
  </nav>

  <nav class="rail-nav" aria-label="Sections">
    {#each tabs as t (t.id)}
      {#if t.href}
        <a href={t.href} class:on={t.on} aria-current={t.on ? 'page' : undefined}>
          {@html icon(t.ic)}
          <span>{t.label}</span>
          {#if t.id === 'talk' && talkUnread > 0}
            <span class="rail-nav-count" aria-hidden="true">{talkUnread}</span>
            <span class="sr-only">, {talkUnread} unread</span>
          {/if}
        </a>
      {:else if t.url}
        <a href={t.url} target="_blank" rel="noopener">
          {@html icon(t.ic)}
          <span>{t.label}</span>
        </a>
      {:else}
        <button onclick={() => (info.open = true)}>
          {@html icon(t.ic)}
          <span>{t.label}</span>
        </button>
      {/if}
    {/each}
  </nav>

  {#if ui.view === 'thread'}
    <div class="rail-conversations">
      <p class="rail-heading">Conversations</p>
      <nav class="rail-conv-list" aria-label="Conversations">
        {#each conversations as m (m.slug)}
          {@const n = unreadCount(m.slug, m.messages)}
          <a
            class="rail-conv"
            class:on={m.slug === ui.slug}
            aria-current={m.slug === ui.slug ? 'page' : undefined}
            href={threadHref({ site: ui.site }, m.slug)}
          >
            <img class="rail-conv-ava" src={m.avatar ?? m.home ?? ''} alt="" loading="lazy" />
            <span class="rail-conv-name" lang="ja">{m.name}</span>
            {#if n > 0}<span class="rail-conv-count">{n}</span>{/if}
          </a>
        {/each}
      </nav>
    </div>
  {/if}

  <div class="rail-profile">
    <span class="rail-profile-ava" aria-hidden="true">{initial}</span>
    <span class="rail-profile-text">
      <strong>{displayName ?? 'Guest'}</strong>
      <span>synced {fmtFull(lastChecked ?? archive.generated_at)}</span>
    </span>
  </div>
</aside>
