<script lang="ts">
  /* Desktop left rail: site switcher + section navigation. Hidden below the
     two-pane threshold; phone/tablet keep the inline site pills and bottom
     tab bar so every control stays reachable. */
  import { onMount, tick } from 'svelte'
  import { scale } from 'svelte/transition'
  import type { Archive } from '../lib/types'
  import { info, ui, siteUnreadCount, unreadCount } from '../lib/store.svelte'
  import { auth, logout } from '../lib/auth.svelte'
  import { blogSiteHref, siteDirectoryHref, threadHref } from '../lib/back-href'
  import { fmtFull } from '../lib/format'
  import { icon } from '../lib/icons'
  import { clickOutside } from '../lib/actions'
  import { motionDuration } from '../lib/motion.svelte'
  import { sectionTabs } from '../lib/sections'
  import { notableHash } from '../lib/notables'
  import nogizakaLogo from '../assets/site-logos/nogizaka46.svg'
  import sakurazakaLogo from '../assets/site-logos/sakurazaka46.svg'
  import hinatazakaLogo from '../assets/site-logos/hinatazaka46.svg'

  /* normalized 240×300 group marks: equal wordmark height and aligned mark
     bottom-right corner so the three bubbles read as one set */
  const SITE_LOGOS: Record<string, string> = {
    nogizaka46: nogizakaLogo,
    sakurazaka46: sakurazakaLogo,
    hinatazaka46: hinatazakaLogo,
  }

  let { archive, siteKeys }: { archive: Archive; siteKeys: string[] } = $props()

  const tabs = $derived(sectionTabs(archive))
  const onBlog = $derived(
    ui.view === 'blog' ||
      (ui.view === 'search' && (ui.searchScope === 'blog' || ui.searchScope === 'blog-member')),
  )
  /* Switching sites from the rail stays in the current section: Talk lands on
     the target site's directory, Blog keeps its directory/sort state. */
  const onNotable = $derived(ui.view === 'notable')
  const siteHref = (k: string) =>
    onNotable ? notableHash(k) : onBlog ? blogSiteHref(ui, k) : siteDirectoryHref(k)
  /* the unread total rides the Talk nav item (current site), not the active
     site pill; inactive site pills carry their own site's unread count so
     cross-site unread is visible without switching first */
  const talkUnread = $derived(siteUnreadCount(archive, ui.site))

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

  /* reader settings + logout live in the rail profile once signed in */
  let preferred = $state(auth.name ?? '')
  let nameBusy = $state(false)
  let nameErr = $state('')
  let nameOk = $state('')
  let settingsOpen = $state(false)
  let settingsBtn = $state<HTMLButtonElement>()
  let nameInput = $state<HTMLInputElement>()
  let logoutBusy = $state(false)
  let logoutErr = $state('')
  $effect(() => {
    if (auth.name) preferred = auth.name
  })
  $effect(() => {
    if (settingsOpen) void tick().then(() => nameInput?.focus())
  })
  function toggleSettings() {
    settingsOpen = !settingsOpen
    if (settingsOpen) {
      preferred = auth.name ?? ''
      nameErr = ''
      nameOk = ''
    }
  }
  function closeSettings() {
    settingsOpen = false
    settingsBtn?.focus({ preventScroll: true })
  }
  const nameDirty = $derived(preferred.trim() !== (auth.name ?? '').trim())
  async function savePreferredName() {
    const name = preferred.trim()
    if (!name || nameBusy) return
    nameBusy = true
    nameErr = ''
    nameOk = ''
    try {
      const r = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: name }),
      })
      const v = await r.json().catch(() => ({}))
      if (r.ok) {
        const saved = typeof v.display_name === 'string' ? v.display_name : name
        auth.name = saved
        preferred = saved
        nameOk = 'Saved'
      } else {
        nameErr =
          r.status === 401
            ? 'Session expired — log in again'
            : r.status === 400
              ? 'Name must be 1–40 characters'
              : 'Could not save name'
      }
    } catch {
      nameErr = 'Network error'
    } finally {
      nameBusy = false
    }
  }
  async function doLogout() {
    if (logoutBusy) return
    logoutBusy = true
    logoutErr = ''
    if (!(await logout())) {
      logoutErr = 'Could not log out'
      logoutBusy = false
    }
  }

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
      {@const n = k === ui.site ? 0 : siteUnreadCount(archive, k)}
      {@const siteName = archive.sites[k]?.name ?? k}
      <a
        class:on={k === ui.site}
        aria-current={k === ui.site ? 'page' : undefined}
        href={siteHref(k)}
        data-site={k}
        title={siteName}
      >
        <span class="site-fill" aria-hidden="true"></span>
        <span class="rail-site-bubble" aria-hidden="true">
          {#if SITE_LOGOS[k]}
            <img src={SITE_LOGOS[k]} alt="" draggable="false" />
          {:else}
            <span class="rail-site-fallback" lang="ja">{siteName.slice(0, 1)}</span>
          {/if}
        </span>
        <span class="site-label sr-only" lang="ja">{siteName}</span>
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

  <nav class="rail-nav" aria-label="Sections">
    {#each tabs as t (t.id)}
      {#if t.href}
        <a href={t.href} class:on={t.on} aria-current={t.on ? 'page' : undefined}>
          {#if t.on}<span class="rail-mark" aria-hidden="true"></span>{/if}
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
    <div class="rail-profile-main">
      <span class="rail-profile-ava" aria-hidden="true">{initial}</span>
      <span class="rail-profile-text">
        <strong>{displayName ?? 'Guest'}</strong>
        <span>synced {fmtFull(lastChecked ?? archive.generated_at)}</span>
      </span>
      {#if auth.required && auth.authed && auth.user}
        <div class="head-menu rail-profile-menu" use:clickOutside={() => (settingsOpen = false)}>
          <button
            class="rail-profile-btn"
            bind:this={settingsBtn}
            aria-label="reader settings"
            aria-expanded={settingsOpen}
            aria-controls="reader-menu"
            onkeydown={(e) => {
              if (e.key === 'Escape' && settingsOpen) closeSettings()
            }}
            onclick={toggleSettings}
          >
            {@html icon('gear')}
          </button>
          {#if settingsOpen}
            <div
              class="reader-menu"
              id="reader-menu"
              role="group"
              aria-label="reader settings"
              transition:scale={{ start: 0.96, opacity: 0, duration: motionDuration(110) }}
            >
              <form onsubmit={(e) => { e.preventDefault(); void savePreferredName() }}>
                <label for="reader-name">Preferred name</label>
                <div class="reader-name-row">
                  <input
                    id="reader-name"
                    bind:this={nameInput}
                    bind:value={preferred}
                    type="text"
                    maxlength={40}
                    autocomplete="nickname"
                    disabled={nameBusy}
                    aria-describedby={nameErr ? 'reader-name-err' : undefined}
                    onkeydown={(e) => {
                      if (e.key === 'Escape') closeSettings()
                    }}
                  />
                  <button
                    type="submit"
                    disabled={nameBusy || !preferred.trim() || !nameDirty}
                    onkeydown={(e) => {
                      if (e.key === 'Escape') closeSettings()
                    }}
                  >
                    {nameBusy ? '…' : 'Save'}
                  </button>
                </div>
                {#if nameErr}<span class="reader-name-err" id="reader-name-err" role="alert">{nameErr}</span>{/if}
                {#if nameOk}<span class="reader-name-ok" role="status">{nameOk}</span>{/if}
              </form>
            </div>
          {/if}
        </div>
      {/if}
    </div>
    {#if auth.required && auth.authed}
      <button class="logout rail-logout" disabled={logoutBusy} aria-busy={logoutBusy} onclick={doLogout}>
        Log out
      </button>
      {#if logoutErr}<span class="logout-err" role="alert">{logoutErr}</span>{/if}
    {/if}
  </div>
</aside>
