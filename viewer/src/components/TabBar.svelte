<script lang="ts">
  import type { Archive } from '../lib/types'
  import { ui, siteUnreadCount } from '../lib/store.svelte'
  import { icon } from '../lib/icons'
  import { mobileSectionTabs, type SectionTab } from '../lib/sections'

  let { archive }: { archive: Archive } = $props()

  /* current-site unread total rides the Talk tab (mirrors the desktop rail);
     other sites' unread rides the same tab as tiny site-colour dots so it
     stays visible on phone views that have no site pills (thread/gallery/
     search) */
  const talkUnread = $derived(siteUnreadCount(archive, ui.site))
  const siteName = (k: string) => archive.sites[k]?.roman ?? archive.sites[k]?.name ?? k
  const otherUnread = $derived(
    Object.keys(archive.sites)
      .filter((k) => k !== ui.site)
      .map((site) => ({ site, n: siteUnreadCount(archive, site) }))
      .filter((s) => s.n > 0),
  )
  const talkAria = $derived.by(() => {
    const parts: string[] = []
    if (talkUnread > 0) parts.push(`${talkUnread} unread`)
    for (const s of otherUnread) parts.push(`${s.n} unread on ${siteName(s.site)}`)
    return parts.length ? `, ${parts.join(', ')}` : ''
  })
  const otherTitle = $derived(
    otherUnread.map((s) => `${siteName(s.site)}: ${s.n} unread`).join('\n'),
  )

  /* 2.1: the phone bar keeps only the three core in-app destinations, each a
     real <a href> route (Talk's directory, the bare Blog tab home, Digest).
     News / Official Site / Archive info and account settings live in the
     top-right MobileMenuSheet; the desktop NavRail still renders the full
     sectionTabs() list.
     No tab is ever disabled: a site with no blog archive opens the Blog tab
     and says "Nothing archived for this site yet", exactly as the Talk
     directory does. */
  const tabs = $derived(mobileSectionTabs(archive))

  /* the active marker is ONE element placed on the current tab's slot rather
     than a pseudo-element of whichever tab happens to be current. A
     pseudo-element cannot be a view-transition layer, and the marker is the
     one thing in the bar that should travel (it slides between tabs) — see
     the .tab-mark rules and docs/interaction.md. */
  const activeIndex = $derived(Math.max(0, tabs.findIndex((t) => t.on)))
</script>

{#snippet face(t: SectionTab)}
  <span class="face">
    {@html icon(t.ic)}
    <span>{t.label}</span>
    {#if t.id === 'talk' && talkUnread > 0}
      <span class="pill" aria-hidden="true">{talkUnread}</span>
    {/if}
    {#if t.id === 'talk' && otherUnread.length > 0}
      <span class="tab-other-unread" aria-hidden="true" title={otherTitle}>
        {#each otherUnread as s (s.site)}
          <span class="tab-other-dot" data-site={s.site}></span>
        {/each}
      </span>
    {/if}
    {#if t.id === 'talk' && talkAria}
      <span class="sr-only">{talkAria}</span>
    {/if}
  </span>
{/snippet}

<nav class="tabs" aria-label="Sections">
  <span class="tab-mark" aria-hidden="true" style:--i={activeIndex} style:--n={tabs.length}></span>
  {#each tabs as t (t.id)}
    {#if t.href}
      <a href={t.href} class:on={t.on} aria-current={t.on ? 'page' : undefined}>
        {@render face(t)}
      </a>
    {:else if t.url}
      <a href={t.url} target="_blank" rel="noopener">{@render face(t)}</a>
    {/if}
  {/each}
</nav>
