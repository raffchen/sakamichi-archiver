<script lang="ts">
  import type { Archive } from '../lib/types'
  import { info, ui } from '../lib/store.svelte'
  import { blogTabHref, talkHomeHref } from '../lib/back-href'
  import { icon } from '../lib/icons'
  import { fillNewsMonth } from '../lib/news'

  let { archive }: { archive: Archive } = $props()

  const isSaka = $derived(ui.site === 'sakurazaka46')
  const isHinata = $derived(ui.site === 'hinatazaka46')

  /* the Official tab opens the group's own website (archive.config.json);
     the news list is a real external page too (month-scoped, JST) — the
     config stores the `{dy}` template, filled at build so an open tab doesn't
     go stale. A site configured with neither simply doesn't offer the tab:
     there is no page to go to, and a disabled control is just a dead end. */
  const officialUrl = $derived(archive.sites[ui.site]?.official ?? null)
  const newsTpl = $derived(archive.sites[ui.site]?.news ?? null)

  const onTalk = () =>
    ui.view === 'home' ||
    ui.view === 'thread' ||
    ui.view === 'gallery' ||
    (ui.view === 'search' && (ui.searchScope === 'message' || ui.searchScope === 'message-member'))
  const onBlog = () =>
    ui.view === 'blog' ||
    (ui.view === 'search' && (ui.searchScope === 'blog' || ui.searchScope === 'blog-member'))

  /* Every tab but Info is navigation and carries an address, so it renders as
     a real <a href>: the in-app ones are the same URLs the router parses back
     (Talk's directory, the Blog tab's home — bare #/blog/<site>, the default
     sort and feed page 1), the other two open the group's own site in a new
     tab. Info opens a sheet, so it stays a button.
     No tab is ever disabled: a site with no blog archive opens the Blog tab
     and says "Nothing archived for this site yet", exactly as the Talk
     directory does, and a site with no news/official page doesn't offer those
     tabs at all. */
  type Tab = {
    id: string
    label: string
    ic: string
    href?: string // in-app route
    url?: string // external page
    on?: boolean // the current section
  }

  const tabs = $derived.by<Tab[]>(() => {
    const out: Tab[] = [
      { id: 'talk', label: 'Talk', ic: 'talk', href: talkHomeHref(ui), on: onTalk() },
      { id: 'blog', label: 'Blog', ic: 'blog', href: blogTabHref(ui), on: onBlog() },
    ]
    if (newsTpl) out.push({ id: 'news', label: 'News', ic: 'news', url: fillNewsMonth(newsTpl) })
    if (officialUrl)
      out.push({
        id: 'official',
        label: 'Official',
        ic: isSaka ? 'official-saka' : isHinata ? 'official-hinata' : 'official',
        url: officialUrl,
      })
    out.push({ id: 'info', label: 'Info', ic: 'info' })
    return out
  })

  /* the active marker is ONE element placed on the current tab's slot rather
     than a pseudo-element of whichever tab happens to be current. A
     pseudo-element cannot be a view-transition layer, and the marker is the
     one thing in the bar that should travel (it slides between tabs) — see
     the .tab-mark rules and docs/interaction.md. */
  const activeIndex = $derived(Math.max(0, tabs.findIndex((t) => t.on)))
</script>

{#snippet face(t: Tab)}
  <span class="face">
    {@html icon(t.ic)}
    <span>{t.label}</span>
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
    {:else}
      <button onclick={() => (info.open = true)}>{@render face(t)}</button>
    {/if}
  {/each}
</nav>
