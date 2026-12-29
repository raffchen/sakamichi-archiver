<script lang="ts">
  /* Desktop left rail: site switcher + section navigation. Hidden below the
     two-pane threshold; phone/tablet keep the inline site pills and bottom
     tab bar so every control stays reachable. */
  import { onMount } from 'svelte'
  import { scale } from 'svelte/transition'
  import type { Archive } from '../lib/types'
  import {
    POST_SCALES,
    effectiveTheme,
    info,
    postScaleLabel,
    setPostScale,
    setTheme,
    siteUnreadCount,
    themeLabel,
    ui,
    unreadCount,
  } from '../lib/store.svelte'
  import { auth, logout } from '../lib/auth.svelte'
  import { blogSiteHref, siteDirectoryHref, threadHref } from '../lib/back-href'
  import { fmtFull } from '../lib/format'
  import { icon } from '../lib/icons'
  import { clickOutside } from '../lib/actions'
  import { popoverScale } from '../lib/motion.svelte'
  import { sectionTabs } from '../lib/sections'
  import { notableHash } from '../lib/notables'
  import Scrollbar from './Scrollbar.svelte'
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
  let convListEl = $state<HTMLElement | null>(null)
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

  /* Display Settings is the shell's one theme/reading home (3.5). The panel
     is a disclosure anchored upward above the footer row — available to every
     reader (Theme + Reading), with the account form in its own section only
     when signed in; logout stays in the profile block below. */
  let preferred = $state(auth.name ?? '')
  let nameBusy = $state(false)
  let nameErr = $state('')
  let nameOk = $state('')
  let displayOpen = $state(false)
  let displayBtn = $state<HTMLButtonElement>()
  let logoutBusy = $state(false)
  let logoutErr = $state('')
  $effect(() => {
    if (auth.name) preferred = auth.name
  })
  function toggleDisplay() {
    displayOpen = !displayOpen
    if (displayOpen) {
      preferred = auth.name ?? ''
      nameErr = ''
      nameOk = ''
    }
  }
  function closeDisplay(focus = true) {
    if (!displayOpen) return
    displayOpen = false
    if (focus) displayBtn?.focus({ preventScroll: true })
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

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && displayOpen) closeDisplay()
  }}
/>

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
      <div class="rail-conv-wrap">
        <nav class="rail-conv-list" aria-label="Conversations" bind:this={convListEl}>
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
        <Scrollbar nested scroller={convListEl} flashOnMount />
      </div>
    </div>
  {/if}

  <div class="rail-prefs" use:clickOutside={() => closeDisplay(false)}>
    <button
      class="rail-prefs-btn"
      type="button"
      bind:this={displayBtn}
      aria-expanded={displayOpen}
      aria-controls="display-settings-panel"
      onkeydown={(e) => {
        if (e.key === 'Escape' && displayOpen) closeDisplay()
      }}
      onclick={toggleDisplay}
    >
      <span class="rail-prefs-ic" aria-hidden="true">{@html icon('sliders')}</span>
      <span class="rail-prefs-txt">
        <strong>Display Settings</strong>
        <span>{themeLabel()} · {postScaleLabel(ui.postScale)}</span>
      </span>
      <span class="rail-prefs-chev" aria-hidden="true">{@html icon('chevron')}</span>
    </button>
    {#if displayOpen}
      <div
        class="display-settings"
        id="display-settings-panel"
        role="group"
        aria-label="Display Settings"
        transition:scale={popoverScale()}
      >
        <div class="ds-section">
          <h3 class="ds-h" id="display-theme-title">Theme</h3>
          <div class="ds-seg" role="group" aria-labelledby="display-theme-title">
            <button
              type="button"
              aria-pressed={ui.theme === 'light'}
              onclick={() => setTheme('light')}
            >
              {@html icon('sun')}
              <span>Light</span>
            </button>
            <button
              type="button"
              aria-pressed={ui.theme === 'dark'}
              onclick={() => setTheme('dark')}
            >
              {@html icon('moon')}
              <span>Dark</span>
            </button>
            <button
              type="button"
              aria-pressed={ui.theme === 'system'}
              onclick={() => setTheme('system')}
            >
              {@html icon('system')}
              <span>System</span>
            </button>
          </div>
          {#if ui.theme === 'system'}
            <p class="ds-hint">
              Follows device · currently {effectiveTheme() === 'dark' ? 'Dark' : 'Light'}
            </p>
          {/if}
        </div>

        <div class="ds-section">
          <h3 class="ds-h" id="display-reading-title">Reading</h3>
          <div class="ds-scale" role="group" aria-labelledby="display-reading-title">
            {#each POST_SCALES as s (s)}
              <button
                type="button"
                aria-pressed={ui.postScale === s}
                onclick={() => setPostScale(s)}
              >{postScaleLabel(s)}</button>
            {/each}
          </div>
          <p class="ds-note">Applies to blog posts · reading column stays 48rem.</p>
        </div>

        {#if auth.required && auth.authed && auth.user}
          <div class="ds-section">
            <h3 class="ds-h" id="display-account-title">Account</h3>
            <form onsubmit={(e) => { e.preventDefault(); void savePreferredName() }}>
              <label for="display-preferred-name">Preferred name</label>
              <div class="ds-name-row">
                <input
                  id="display-preferred-name"
                  bind:value={preferred}
                  type="text"
                  maxlength="40"
                  autocomplete="nickname"
                  disabled={nameBusy}
                  aria-describedby={nameErr ? 'display-preferred-name-err' : undefined}
                />
                <button
                  type="submit"
                  class="ds-save"
                  disabled={nameBusy || !preferred.trim() || !nameDirty}
                >
                  {nameBusy ? '…' : 'Save'}
                </button>
              </div>
              {#if nameErr}<span class="ds-err" id="display-preferred-name-err" role="alert">{nameErr}</span>{/if}
              {#if nameOk}<span class="ds-ok" role="status">{nameOk}</span>{/if}
            </form>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <div class="rail-profile">
    <div class="rail-profile-main">
      <span class="rail-profile-ava" aria-hidden="true">{initial}</span>
      <span class="rail-profile-text">
        <strong>{displayName ?? 'Guest'}</strong>
        <span>synced {fmtFull(lastChecked ?? archive.generated_at)}</span>
      </span>
    </div>
    {#if auth.required && auth.authed}
      <button class="logout rail-logout" disabled={logoutBusy} aria-busy={logoutBusy} onclick={doLogout}>
        Log out
      </button>
      {#if logoutErr}<span class="logout-err" role="alert">{logoutErr}</span>{/if}
    {/if}
  </div>
</aside>
