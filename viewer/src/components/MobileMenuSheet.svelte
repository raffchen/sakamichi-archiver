<script lang="ts">
  /* Phone-only Menu / Profile sheet (2.1 + 3.5): profile summary, unified
     Display Settings (Appearance Light/Dark/System + Reading text size),
     current-site external links, Archive info and reader account controls.
     Mounted from App outside .phone so the modal focus trap and inert
     background cover the whole app. */
  import { fade, fly } from 'svelte/transition'
  import type { Archive } from '../lib/types'
  import { auth, logout } from '../lib/auth.svelte'
  import { dialog } from '../lib/dialog'
  import { icon } from '../lib/icons'
  import { motionDuration, sheetFly } from '../lib/motion.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import { sectionTabs } from '../lib/sections'
  import {
    POST_SCALES,
    effectiveTheme,
    postScaleLabel,
    setPostScale,
    setTheme,
    ui,
  } from '../lib/store.svelte'

  let {
    archive,
    onclose,
    oninfo,
  }: { archive: Archive; onclose: () => void; oninfo: () => void } = $props()
  let scrollEl = $state<HTMLElement | null>(null)

  const tabs = $derived(sectionTabs(archive))
  const newsTab = $derived(tabs.find((t) => t.id === 'news'))
  const officialTab = $derived(tabs.find((t) => t.id === 'official'))
  const siteName = $derived(archive.sites[ui.site]?.name ?? ui.site)
  const hasLinks = $derived(!!newsTab?.url || !!officialTab?.url)

  const displayName = $derived(auth.name ?? auth.user)
  const initial = $derived((displayName?.trim()[0] ?? 'G').toUpperCase())
  const who = $derived(displayName ?? 'Guest reader')
  const hasAccount = $derived(auth.required && auth.authed)

  let preferred = $state(auth.name ?? '')
  let nameBusy = $state(false)
  let nameErr = $state('')
  let nameOk = $state('')
  let logoutBusy = $state(false)
  let logoutErr = $state('')
  $effect(() => {
    if (auth.name) preferred = auth.name
  })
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
</script>

<!-- the backdrop closes on click; Esc and focus trapping come from use:dialog -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="sheet mobile-menu-sheet"
  role="presentation"
  transition:fade={{ duration: motionDuration(120) }}
  onclick={onclose}
>
  <div
    id="mobile-menu-sheet"
    class="card sheet-scrollcard"
    role="dialog"
    aria-modal="true"
    aria-label="Menu"
    tabindex="0"
    transition:fly={sheetFly()}
    onclick={(e) => e.stopPropagation()}
    use:dialog={{ onClose: onclose }}
  >
    <button class="ms-close" type="button" aria-label="Close menu" onclick={onclose}>
      {@html icon('xmark')}
    </button>

    <div class="sheet-scrollwrap">
    <div class="sheet-scroll" bind:this={scrollEl}>
    <div class="ms-head">
      <span class="ms-ava" aria-hidden="true">{initial}</span>
      <div class="ms-who">
        <strong>{who}</strong>
        <span>{hasAccount ? 'Signed in' : 'Reader'}</span>
      </div>
    </div>

    <section class="ms-section" aria-labelledby="menu-appearance-title">
      <h3 id="menu-appearance-title" class="ms-h">Appearance</h3>
      <div class="ms-seg" role="group" aria-labelledby="menu-appearance-title">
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
        <p class="ms-hint">Follows device · currently {effectiveTheme() === 'dark' ? 'Dark' : 'Light'}</p>
      {/if}
    </section>

    <section class="ms-section" aria-labelledby="menu-reading-title">
      <h3 id="menu-reading-title" class="ms-h">Reading</h3>
      <div class="ms-scale" role="group" aria-labelledby="menu-reading-title">
        {#each POST_SCALES as s (s)}
          <button
            type="button"
            aria-pressed={ui.postScale === s}
            onclick={() => setPostScale(s)}
          >{postScaleLabel(s)}</button>
        {/each}
      </div>
      <p class="ms-note">Applies to blog posts · reading column stays 48rem.</p>
    </section>

    <section class="ms-section" aria-labelledby="menu-links-title">
      <h3 id="menu-links-title" class="ms-h"><span lang="ja">{siteName}</span> links</h3>
      <div class="ms-group">
        {#if newsTab?.url}
          <a class="ms-row" href={newsTab.url} target="_blank" rel="noopener">
            <span class="ms-ic" aria-hidden="true">{@html icon('news')}</span>
            <span class="ms-txt">
              <strong>News</strong>
              <span>Latest from the group site</span>
            </span>
            <span class="ms-trail">
              <span class="ms-ext-glyph" aria-hidden="true">↗</span>
              <span class="sr-only"> (opens in a new tab)</span>
            </span>
          </a>
        {/if}
        {#if officialTab?.url}
          <a class="ms-row" href={officialTab.url} target="_blank" rel="noopener">
            <span class="ms-ic" aria-hidden="true">{@html icon(officialTab.ic)}</span>
            <span class="ms-txt">
              <strong>Official site</strong>
              <span>Group official website</span>
            </span>
            <span class="ms-trail">
              <span class="ms-ext-glyph" aria-hidden="true">↗</span>
              <span class="sr-only"> (opens in a new tab)</span>
            </span>
          </a>
        {/if}
        <button class="ms-row" type="button" onclick={oninfo}>
          <span class="ms-ic" aria-hidden="true">{@html icon('info')}</span>
          <span class="ms-txt">
            <strong>Archive info</strong>
            <span>stats, sync &amp; storage</span>
          </span>
          <span class="ms-trail" aria-hidden="true">{@html icon('forward')}</span>
        </button>
      </div>
      {#if hasLinks}
        <p class="ms-note">
          {newsTab?.url && officialTab?.url
            ? 'News and Official site open in a new tab.'
            : 'This link opens in a new tab.'}
        </p>
      {/if}
    </section>

    {#if hasAccount}
      <section class="ms-section" aria-labelledby="menu-account-title">
        <h3 id="menu-account-title" class="ms-h">Account</h3>
        {#if auth.user}
          <form class="ms-form" onsubmit={(e) => { e.preventDefault(); void savePreferredName() }}>
            <label for="mobile-reader-name">Preferred name</label>
            <div class="ms-name-row">
              <input
                id="mobile-reader-name"
                bind:value={preferred}
                type="text"
                maxlength="40"
                autocomplete="nickname"
                disabled={nameBusy}
                aria-describedby={nameErr ? 'mobile-reader-name-err' : undefined}
              />
              <button
                class="ms-save"
                type="submit"
                disabled={nameBusy || !preferred.trim() || !nameDirty}
              >
                {nameBusy ? '…' : 'Save'}
              </button>
            </div>
            {#if nameErr}
              <span class="ms-err" id="mobile-reader-name-err" role="alert">{nameErr}</span>
            {/if}
            {#if nameOk}<span class="ms-ok" role="status">{nameOk}</span>{/if}
          </form>
        {/if}
        <button
          class="ms-logout"
          type="button"
          disabled={logoutBusy}
          aria-busy={logoutBusy}
          onclick={doLogout}
        >Log out</button>
        {#if logoutErr}<span class="ms-err" role="alert">{logoutErr}</span>{/if}
      </section>
    {/if}
    </div>
    <Scrollbar nested scroller={scrollEl} />
    </div>
  </div>
</div>

<style>
  .card {
    position: relative;
  }
  .sheet-scroll {
    padding: 16px 16px calc(20px + env(safe-area-inset-bottom));
  }
  .ms-close {
    position: absolute;
    top: 12px;
    right: 12px;
    z-index: 3;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    color: var(--muted);
    transition: background-color var(--t-state), color var(--t-state), transform var(--t-move);
  }
  .ms-close :global(svg) {
    width: 19px;
    height: 19px;
  }
  @media (hover: hover) {
    .ms-close:hover {
      background: var(--press);
      color: var(--ink);
    }
  }
  .ms-close:active {
    background: var(--press);
    color: var(--ink);
    transform: scale(var(--tap));
  }
  .ms-head {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 2px 38px 14px 2px;
  }
  .ms-ava {
    display: grid;
    place-items: center;
    flex: none;
    width: 46px;
    height: 46px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--accent) 18%, var(--raise));
    border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--line));
    color: var(--accent-ink);
    font-size: 17px;
    font-weight: 800;
  }
  .ms-who {
    min-width: 0;
  }
  .ms-who strong {
    display: block;
    font-size: 16px;
    line-height: 1.25;
  }
  .ms-who span {
    display: block;
    margin-top: 1px;
    color: var(--muted);
    font-size: 11.5px;
  }
  .ms-section {
    margin-top: 14px;
  }
  .ms-h {
    margin: 0 0 7px 2px;
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .ms-seg {
    display: flex;
    width: 100%;
    padding: 3px;
    gap: 3px;
    border-radius: 11px;
    background: var(--pill-bg);
  }
  .ms-seg button {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 6px;
    border-radius: 8px;
    color: var(--filter-ink, var(--muted));
    font-size: 12.5px;
    font-weight: 700;
    transition: background-color var(--t-state), color var(--t-state), transform var(--t-move);
  }
  .ms-seg button :global(svg) {
    width: 16px;
    height: 16px;
  }
  @media (hover: hover) {
    .ms-seg button:not([aria-pressed='true']):hover {
      background: color-mix(in srgb, var(--accent) 9%, var(--pill-bg));
      color: var(--ink);
    }
  }
  .ms-seg button:active {
    transform: scale(var(--chip));
  }
  .ms-seg button[aria-pressed='true'] {
    background: var(--accent);
    color: var(--on-accent, #fff);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }
  .ms-hint {
    margin: 6px 2px 0;
    color: var(--muted);
    font-size: 11px;
  }
  .ms-scale {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 5px;
  }
  .ms-scale button {
    min-height: 44px;
    padding: 0 2px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--raise);
    color: var(--filter-ink, var(--muted));
    font-size: 11.5px;
    font-weight: 700;
    transition: background-color var(--t-state), color var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    .ms-scale button:not([aria-pressed='true']):hover {
      background: color-mix(in srgb, var(--accent) 6%, var(--raise));
      border-color: var(--accent);
    }
  }
  .ms-scale button:active {
    transform: scale(var(--chip));
  }
  .ms-scale button[aria-pressed='true'] {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent, #fff);
  }
  .ms-group {
    border: 1px solid var(--line);
    border-radius: 12px;
    overflow: hidden;
    background: var(--surface);
  }
  .ms-row {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    min-height: 48px;
    padding: 9px 12px;
    border: 0;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: 13.5px;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    transition: background-color var(--t-state), transform var(--t-move);
  }
  .ms-row + .ms-row {
    border-top: 1px solid var(--line);
  }
  .ms-row:focus-visible {
    outline-offset: -2px;
  }
  @media (hover: hover) {
    .ms-row:hover {
      background: var(--press);
    }
  }
  .ms-row:active {
    background: color-mix(in srgb, var(--ink) 8%, var(--raise));
    transform: scale(var(--card));
  }
  .ms-ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: var(--pill-bg);
    color: var(--accent-ink);
  }
  .ms-ic :global(svg) {
    width: 17px;
    height: 17px;
  }
  .ms-txt {
    flex: 1;
    min-width: 0;
  }
  .ms-txt strong {
    display: block;
    font-size: 13.5px;
    font-weight: 600;
    line-height: 1.3;
  }
  .ms-txt span {
    display: block;
    margin-top: 1px;
    color: var(--muted);
    font-size: 11px;
  }
  .ms-trail {
    display: inline-flex;
    align-items: center;
    flex: none;
    color: var(--muted);
  }
  .ms-trail :global(svg) {
    width: 17px;
    height: 17px;
  }
  .ms-ext-glyph {
    font-size: 15px;
    font-weight: 700;
    line-height: 1;
  }
  .ms-note {
    margin: 6px 2px 0;
    color: var(--muted);
    font-size: 11px;
  }
  .ms-form {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .ms-form label {
    color: var(--muted);
    font-size: 12px;
  }
  .ms-name-row {
    display: flex;
    gap: 6px;
  }
  .ms-name-row input {
    flex: 1;
    min-width: 0;
    min-height: 38px;
    padding: 6px 10px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--input-bg);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
  }
  .ms-save {
    min-height: 38px;
    padding: 0 14px;
    border-radius: 9px;
    background: var(--accent);
    color: var(--on-accent, #fff);
    font-size: 13px;
    font-weight: 700;
    transition: filter var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    .ms-save:not(:disabled):hover {
      filter: brightness(1.06);
    }
  }
  .ms-save:not(:disabled):active {
    filter: brightness(0.94);
    transform: scale(var(--chip));
  }
  .ms-save:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .ms-logout {
    width: 100%;
    min-height: 44px;
    margin-top: 10px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: var(--accent-ink);
    font-size: 13.5px;
    font-weight: 600;
    transition: background-color var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    .ms-logout:hover {
      background: var(--press);
    }
  }
  .ms-logout:active {
    background: var(--press);
    transform: scale(var(--chip));
  }
  .ms-logout:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .ms-err,
  .ms-ok {
    display: block;
    margin-top: 4px;
    font-size: 12px;
  }
  .ms-err {
    color: var(--accent-ink);
  }
  .ms-ok {
    color: var(--muted);
  }
</style>
