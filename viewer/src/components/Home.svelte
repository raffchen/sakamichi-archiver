<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { scale } from 'svelte/transition'
  import type { Archive, Member } from '../lib/types'
  import { toggleTheme, ui, unreadCount } from '../lib/store.svelte'
  import { siteDirectoryHref, threadHref } from '../lib/back-href'
  import { auth, logout } from '../lib/auth.svelte'
  import { icon } from '../lib/icons'
  import { daysAgo, fmtFull } from '../lib/format'
  import { disp } from '../lib/display'
  import { clickOutside, screenFocus } from '../lib/actions'
  import { motionDuration } from '../lib/motion.svelte'
  import { enterOpensSearch, inputOpensSearch } from '../lib/searchField'
  import Scrollbar from './Scrollbar.svelte'

  let {
    archive,
    members,
    siteKeys,
  }: {
    archive: Archive
    members: Member[]
    siteKeys: string[]
  } = $props()

  /* the bar is a search entry point (typing opens the search screen), and
     search is site-scoped — name the group so the placeholder says what the
     query will actually search */
  const siteRoman = $derived(archive.sites[ui.site]?.roman ?? ui.site)

  /* "last checked" is when the syncer last talked to the API (probe or full
     round) — served live from the session-status records via /api/sync/status,
     so it doesn't move on index rebuilds the way generated_at does. Falls
     back to the index timestamp in dev (no API routes on the vite server). */
  let lastChecked = $state<string | null>(null)
  onMount(() => {
    let alive = true
    const load = () =>
      fetch('/api/sync/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (alive && j?.last_checked) lastChecked = j.last_checked
        })
        .catch(() => {}) // dev mode has no API routes — keep the fallback
    load()
    const t = setInterval(load, 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  })

  // UI chrome is English on both sites; member names stay 日本語 + roman
  const jp = $derived(ui.site === 'sakurazaka46')
  const site = $derived(archive.sites[ui.site] ?? { name: ui.site, roman: ui.site })

  /* "Online" is relative to the newest message in the archive, not to the
     wall clock — the archive is a fixed snapshot. */
  const newest = $derived(members.reduce((a, m) => ((m.last ?? '') > a ? m.last! : a), ''))
  const online = $derived(members.filter((m) => m.last && daysAgo(m.last, newest) <= 14))
  const offline = $derived(members.filter((m) => !online.includes(m)))

  // both grids show the Japanese name with the romanized name under it
  const label = (m: Member) => m.name
  const sub = (m: Member) => disp(m)

  // per-group counts for the footer, one segment per site tab
  const siteTotals = (k: string) => {
    const ms = archive.members.filter((m) => m.site === k)
    return {
      messages: ms.reduce((a, m) => a + m.message_count, 0),
      media: ms.reduce((a, m) => a + m.media_count, 0),
    }
  }

  /* unread total per site for the badges on the site pills — one per site,
     not just the selected one, so other groups' new messages stay visible */
  const siteUnread = (k: string) =>
    archive.members
      .filter((m) => (m.site ?? 'nogizaka46') === k)
      .reduce((n, m) => n + unreadCount(m.slug, m.messages), 0)

  let logoutBusy = $state(false)
  let logoutErr = $state('')

  /* self-service preferred name (separate from the immutable username) */
  let preferred = $state(auth.name ?? '')
  let nameBusy = $state(false)
  let nameErr = $state('')
  let nameOk = $state('')
  let settingsOpen = $state(false)
  let settingsBtn = $state<HTMLButtonElement>()
  let nameInput = $state<HTMLInputElement>()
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

  /* typing is the gesture that opens the search screen (focus-nav pulled the
     field out from under Tab); the IME guards live in lib/searchField.ts */
  function openSearch() {
    ui.searchScope = 'message'
    ui.view = 'search'
  }
</script>

<header class="head home-head">
  <span class="sp"></span>
  <h1>Talk</h1>
  <div class="head-tools">
    {#if auth.required && auth.authed && auth.user}
      <div class="head-menu" use:clickOutside={() => (settingsOpen = false)}>
        <button
          class="ic"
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
    <!-- dark-mode toggle: shows the icon you'd switch to (moon in light, sun
         in dark); the 34px slot keeps the centered title balanced -->
    <button
      class="ic"
      aria-label={ui.theme === 'dark' ? 'Light mode' : 'Dark mode'}
      onclick={toggleTheme}
    >
      {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
    </button>
  </div>
</header>

<!-- the site pills are links: the site is part of every route here
     (#/talk/<site>), so switching group is navigation — middle-/ctrl-click
     opens another group's directory in a new tab. aria-current marks the
     group on screen (aria-pressed would claim a toggle, and the pill is not
     switching a scope of this screen, it is opening that site's screen). -->
<nav class="sites" aria-label="sites">
  {#each siteKeys as k (k)}
    <a
      class:on={k === ui.site}
      aria-current={k === ui.site ? 'page' : undefined}
      href={siteDirectoryHref(k)}
    >
      <span lang="ja">{archive.sites[k]?.name ?? k}</span>
      {#if siteUnread(k) > 0}
        <span class="count-badge site-badge badge-{k}">{siteUnread(k)}</span>
      {/if}
    </a>
  {/each}
</nav>

<div class="searchbar">
  <input
    type="search"
    placeholder={`Search ${siteRoman} messages`}
    aria-label="search"
    value={ui.query}
    oninput={(e) => {
      ui.query = e.currentTarget.value
      if (inputOpensSearch(e)) openSearch()
    }}
    onkeydown={(e) => enterOpensSearch(e, e.currentTarget.value) && openSearch()}
  />
</div>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus>
  <div class="col">
    <Scrollbar />
  {#if !members.length}
    <p class="muted-note">
      Nothing archived for this site yet
    </p>
  {/if}

  {#if online.length}
    <h2 class="sec">Online</h2>
    <div class="grid">
      {#each online as m (m.slug)}
        {@render cell(m)}
      {/each}
    </div>
  {/if}

  {#if offline.length}
    <div class="rule"></div>
    <h2 class="sec" class:dark={!jp} lang="ja">{site.name}</h2>
    <div class="grid">
      {#each offline as m (m.slug)}
        {@render cell(m)}
      {/each}
    </div>
  {/if}

  <div class="rule"></div>
  <p class="muted-note">
    <span lang="ja">{site.name}</span>: {siteTotals(ui.site).messages} messages · {siteTotals(ui.site).media} media<br />
    {archive.totals.messages} messages · {archive.totals.media} media total<br />
    sync: {fmtFull(lastChecked ?? archive.generated_at)}
  </p>
  {#if auth.required && auth.authed}
    <div class="session">
      {#if auth.name || auth.user}
        <span class="reader">
          Signed in as <strong>{auth.name ?? auth.user}</strong>{#if auth.name && auth.user && auth.name !== auth.user}<span class="handle"> ({auth.user})</span>{/if}
        </span>
      {/if}
      <button class="logout" disabled={logoutBusy} aria-busy={logoutBusy} onclick={doLogout}>
        Log out
      </button>
      {#if logoutErr}<span class="logout-err" role="alert">{logoutErr}</span>{/if}
    </div>
  {/if}
  </div>
</div>

{#snippet cell(m: Member)}
  <!-- a real <a href> to the member's thread, like the blog directory's
       cards: middle-/ctrl-click opens it in a new tab -->
  <a class="cell" href={threadHref(ui, m.slug)}>
    <img class="ava" src={m.home ?? m.avatar ?? ''} alt="" loading="lazy" />
    {#if unreadCount(m.slug, m.messages) > 0}
      <span class="pill">{unreadCount(m.slug, m.messages)}</span>
    {/if}
    <span class="nm" lang="ja">{label(m)}</span>
    {#if sub(m)}
      <span class="sub">{sub(m)}</span>
    {/if}
  </a>
{/snippet}
