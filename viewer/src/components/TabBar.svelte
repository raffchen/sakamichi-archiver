<script lang="ts">
  import type { Archive } from '../lib/types'
  import { goHome, openBlogTab, info, ui } from '../lib/store.svelte'
  import { auth } from '../lib/auth.svelte'
  import { icon } from '../lib/icons'
  import { fillNewsMonth } from '../lib/news'

  let { archive }: { archive: Archive } = $props()

  const isSaka = $derived(ui.site === 'sakurazaka46')
  const isHinata = $derived(ui.site === 'hinatazaka46')

  const hasBlogs = $derived(!!archive.blogs?.members.some((b) => b.site === ui.site))
  /* the Official tab opens the group's own website (archive.config.json);
     sites without an official URL keep the tab locked */
  const officialUrl = $derived(archive.sites[ui.site]?.official ?? null)
  /* the news list is a real external page (month-scoped, JST); config stores
     the `{dy}` template, the click fills it so an open tab doesn't go stale */
  const newsTpl = $derived(archive.sites[ui.site]?.news ?? null)

  const onTalk = () =>
    ui.view === 'home' ||
    ui.view === 'thread' ||
    ui.view === 'gallery' ||
    (ui.view === 'search' && (ui.searchScope === 'message' || ui.searchScope === 'message-member'))
  const onBlog = () =>
    ui.view === 'blog' ||
    (ui.view === 'search' && (ui.searchScope === 'blog' || ui.searchScope === 'blog-member'))
  /* the info sheet mirrors the side it opens from — the talk stats are
     login-gated, so before logging in the Info tab is only offered from
     blog views (the blog sheet is public) */
  const infoLocked = $derived(auth.required && !auth.authed && !onBlog())

  /* the two external tabs (news / official) open a page outside the archive;
     they render as real <a href target=_blank> links instead of buttons
     calling window.open — the browser's own new-tab behaviour, status-bar
     preview included. Everything else is in-app tab state. */
  type Tab = {
    id: string
    label: string
    ic: string
    locked: boolean
    lockedTitle?: string
    url?: string
  }

  const tabs = $derived<Tab[]>([
    { id: 'talk', label: 'Talk', ic: 'talk', locked: false },
    { id: 'blog', label: 'Blog', ic: 'blog', locked: !hasBlogs, lockedTitle: 'no blog archive for this site' },
    { id: 'news', label: 'News', ic: 'news', locked: !newsTpl, url: newsTpl ? fillNewsMonth(newsTpl) : undefined, lockedTitle: 'no official news link for this site' },
    { id: 'official', label: 'Official', ic: isSaka ? 'official-saka' : isHinata ? 'official-hinata' : 'official', locked: !officialUrl, url: officialUrl ?? undefined, lockedTitle: 'no official site for this group' },
    { id: 'info', label: 'Info', ic: 'info', locked: infoLocked, lockedTitle: 'login to view the talk archive' },
  ])
</script>

{#snippet face(t: Tab)}
  {@html icon(t.ic)}
  <span>{t.label}</span>
{/snippet}

<nav class="tabs" aria-label="Sections">
  {#each tabs as t (t.id)}
    {#if t.url}
      <a href={t.url} target="_blank" rel="noopener">{@render face(t)}</a>
    {:else}
      <button
        class:on={(t.id === 'talk' && onTalk()) || (t.id === 'blog' && onBlog())}
        aria-current={(t.id === 'talk' && onTalk()) || (t.id === 'blog' && onBlog()) ? 'page' : undefined}
        class:locked={t.locked}
        aria-disabled={t.locked || undefined}
        aria-describedby={t.locked ? `tab-locked-${t.id}` : undefined}
        title={t.locked ? (t.lockedTitle ?? 'not part of the archive') : ''}
        onclick={() => {
          if (t.locked) return
          if (t.id === 'talk') goHome()
          else if (t.id === 'blog') openBlogTab()
          else info.open = true
        }}
      >
        {@render face(t)}
      </button>
    {/if}
  {/each}
</nav>
<!-- reasons for the unavailable tabs; referenced by aria-describedby so a
     focusable aria-disabled tab still explains itself without joining its
     accessible name -->
<div class="sr-only">
  {#each tabs.filter((t) => t.locked) as t (t.id)}
    <span id="tab-locked-{t.id}">{t.lockedTitle ?? 'not part of the archive'}</span>
  {/each}
</div>
