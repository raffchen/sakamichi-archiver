<script lang="ts">
  /* Desktop left rail: site switcher + section navigation. Hidden below the
     two-pane threshold; phone/tablet keep the inline site pills and bottom
     tab bar so every control stays reachable. */
  import type { Archive } from '../lib/types'
  import { info, ui, unreadCount } from '../lib/store.svelte'
  import { blogSiteHref, siteDirectoryHref } from '../lib/back-href'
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
  const siteUnread = (k: string) =>
    archive.members
      .filter((m) => (m.site ?? 'nogizaka46') === k)
      .reduce((n, m) => n + unreadCount(m.slug, m.messages), 0)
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
        {#if siteUnread(k) > 0}
          <span class="count-badge site-badge badge-{k}">{siteUnread(k)}</span>
        {/if}
      </a>
    {/each}
  </nav>

  <nav class="rail-nav" aria-label="Sections">
    {#each tabs as t (t.id)}
      {#if t.href}
        <a href={t.href} class:on={t.on} aria-current={t.on ? 'page' : undefined}>
          {@html icon(t.ic)}
          <span>{t.label}</span>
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
</aside>
