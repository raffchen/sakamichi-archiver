<script lang="ts">
  import type { Member, Msg } from '../lib/types'
  import { showLightbox, seen, ui, ensureFullTexts, toggleTheme } from '../lib/store.svelte'
  import { mediaHref, threadHref } from '../lib/back-href'
  import { fmtDur, fmtMediaStamp, fmtMonth } from '../lib/format'
  import { disp } from '../lib/display'
  import { icon } from '../lib/icons'
  import { fitGap, screenFocus } from '../lib/actions'
  import VoicePlayer from './VoicePlayer.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import MobileMenuButton from './MobileMenuButton.svelte'

  let { member }: { member: Member } = $props()

  const jp = $derived(ui.site === 'sakurazaka46' || ui.site === 'hinatazaka46')
  const who = $derived(jp ? member.name : disp(member))
  const whoLabel = $derived(disp(member))
  const tabs = [
    { id: 'all', label: 'All', ic: 'grid' },
    { id: 'picture', label: 'Photos', ic: 'photo' },
    { id: 'video', label: 'Videos', ic: 'film' },
    { id: 'voice', label: 'Voice', ic: 'voice' },
  ] as const

  let filter = $state<'all' | 'picture' | 'video' | 'voice'>('all')
  /* the underline's slot: one marker for the row, moved rather than drawn per
     tab (see .tabs-mark — the bottom bar's .tab-mark does the same) */
  const activeTab = $derived(Math.max(0, tabs.findIndex((t) => t.id === filter)))

  /* stage 4: lightbox captions live in message texts — fetch the full member */
  $effect(() => ensureFullTexts(member))

  /* official media list: oldest at the top, newest at the bottom, so sort
     ascending and let the month sections build themselves in order */
  const sorted = $derived(
    [...member.messages]
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))
      .filter((m) => m.file && (filter === 'all' || m.type === filter)),
  )

  /* C2: each grid cell used to run sorted.findIndex per render — O(N²)
     (millions of iterations for a big member). The month builder walks
     sorted in order anyway, so it carries each item's 1-based position;
     the voice list uses the #each index directly. */
  const months = $derived.by(() => {
    const out: { key: string; label: string; items: { m: Msg; pos: number }[] }[] = []
    let pos = 0
    for (const m of sorted) {
      pos++
      const x = new Date(m.at)
      const key = `${x.getFullYear()}-${x.getMonth()}`
      const last = out.at(-1)
      if (last && last.key === key) last.items.push({ m, pos })
      else out.push({ key, label: fmtMonth(m.at), items: [{ m, pos }] })
    }
    return out
  })

  const open = (m: Msg, at?: number, source?: Element | null) => {
    const i = at ?? sorted.findIndex((x) => x.id === m.id)
    if (i >= 0) showLightbox(sorted, i, member.slug, source)
  }
  /* the tiles are real <a href>s to the item's own #/media/<site>/<slug>?msg=
   address, so middle-/ctrl-click and open-in-new-tab work. A plain click is
   handled here instead of by the router on purpose: the list the viewer steps
   through is the ACTIVE FILTER's (Photos/Videos/Voice — view state the address
   doesn't carry), and the deep-link route resolves to every media item. The
   guard is the row-selection one, reversed: modified clicks keep the browser's
   navigation, a plain one drives the filtered list. */
  const tileClick = (e: MouseEvent, m: Msg, at: number) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
    e.preventDefault()
    /* the tile's own image is the shared element the viewer morphs from */
    open(m, at, (e.currentTarget as Element | null)?.querySelector('img'))
  }

  /* the official voice tab: a flat list (no month headers) with a bottom
     player bar; tapping a row plays it there.
     Leaving the tab resets the player entirely — coming back does not
     resume (or restart) an old selection, and the audio element is torn
     down so nothing keeps playing in the background. */
  let selId = $state<number | null>(null)
  const sel = $derived(sorted.find((m) => m.id === selId) ?? null)
  $effect(() => {
    if (filter !== 'voice') selId = null
  })
  /* the pink dot on the avatar is the official unread marker: rows newer
     than the last-read marker (which the thread page updates) */
  const lastSeen = $derived(seen[member.slug] ?? '')

  /* the official list opens scrolled to the bottom, on the newest media.
     Heights are deterministic (square cells), but fonts can settle after
     mount — scroll now and again shortly after. */
  let screenEl = $state<HTMLElement | null>(null)
  $effect(() => {
    filter
    const el = screenEl
    if (!el) return
    const go = () => (el.scrollTop = el.scrollHeight)
    requestAnimationFrame(go)
    const t = setTimeout(go, 350)
    return () => clearTimeout(t)
  })
</script>

<header class="head">
  <!-- both header controls land on the thread's own address (real anchors:
       middle-/ctrl-click opens it in a new tab) -->
  <a class="ic back" aria-label="back" href={threadHref(ui, member.slug)}>
    <i class="fa-solid fa-chevron-left"></i>
  </a>
  <h1 class="title-left"><span lang={jp ? 'ja' : undefined}>{who}</span> — Media</h1>
  <span class="gal-count">{sorted.length} items</span>
  <a class="ic" aria-label="open thread" title="thread" href={threadHref(ui, member.slug)}>
    <i class="fa-solid fa-comment-dots"></i>
  </a>
  <!-- dark-mode toggle (desktop); on phones the Menu sheet owns theme -->
  <button
    class="ic theme-toggle"
    title={ui.theme === 'dark' ? 'Light mode' : 'Dark mode'}
    aria-label={ui.theme === 'dark' ? 'Light mode' : 'Dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
  <MobileMenuButton />
</header>

<div class="tabs-row">
  <span class="tabs-mark" aria-hidden="true" style:--i={activeTab} style:--n={tabs.length}></span>
  {#each tabs as t (t.id)}
    <button
      class:on={filter === t.id}
      aria-pressed={filter === t.id}
      onclick={() => (filter = t.id)}
      aria-label={t.label}
      title={t.label}
    >
      <i>{@html icon(t.ic)}</i>
    </button>
  {/each}
</div>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus use:fitGap bind:this={screenEl}>
  <div class="col">
    <Scrollbar />
  {#if !sorted.length}
    <p class="muted-note">No media{member.missing ? ` — ${member.missing} not archived` : ''}</p>
  {:else if filter === 'voice'}
    <div class="vlist">
      {#each sorted as m, vi (m.id)}
        {@const pos = vi + 1}
        <button
          class="vrow"
          class:on={selId === m.id}
          aria-pressed={selId === m.id}
          aria-label={`Voice message ${pos} / ${sorted.length} — ${whoLabel} — ${fmtMediaStamp(m.at)} — ${fmtDur(m.dur)}`}
          onclick={() => (selId = m.id)}
        >
          <span class="vava">
            <img src={member.avatar ?? member.home ?? ''} alt="" loading="lazy" />
            {#if m.at > lastSeen}<span class="vdot"></span>{/if}
          </span>
          <span class="vname">
            <span lang={jp ? 'ja' : undefined}>{who}</span>
            {#if selId === m.id}<i class="vwave">{@html icon('voice')}</i>{/if}
          </span>
          <span class="vmeta">
            <span class="vdate">{fmtMediaStamp(m.at)}</span>
            <span class="vdur">{fmtDur(m.dur)}</span>
          </span>
        </button>
      {/each}
    </div>
  {:else}
    {#each months as mo (mo.key)}
      <h2 class="month">{mo.label}</h2>
      <div class="mgrid">
        {#each mo.items as it (it.m.id)}
          {@const m = it.m}
          {@const pos = it.pos}
          <figure>
            {#if m.type === 'voice'}
              <a
                class="vthumb"
                href={mediaHref(ui, member.slug, m.id)}
                onclick={(e) => tileClick(e, m, pos - 1)}
                aria-label={`Play voice message ${pos} / ${sorted.length} — ${whoLabel} — ${fmtMediaStamp(m.at)}`}
              >
                <i>{@html icon('voice')}</i>
              </a>
            {:else if m.type === 'video'}
              <a
                class="gbtn"
                href={mediaHref(ui, member.slug, m.id)}
                onclick={(e) => tileClick(e, m, pos - 1)}
                aria-label={`Play video ${pos} / ${sorted.length} — ${whoLabel} — ${fmtMediaStamp(m.at)}`}
              >
                <img src={m.thumb ?? m.file ?? ''} alt="" loading="lazy" />
                <span class="vplay" aria-hidden="true"><i>{@html icon('play')}</i></span>
              </a>
            {:else}
              <a
                class="gbtn"
                href={mediaHref(ui, member.slug, m.id)}
                onclick={(e) => tileClick(e, m, pos - 1)}
                aria-label={`Open photo ${pos} / ${sorted.length} — ${whoLabel} — ${fmtMediaStamp(m.at)}`}
              >
                <img src={m.thumb ?? m.file ?? ''} alt="" loading="lazy" />
              </a>
            {/if}
            {#if m.type === 'video' && m.silent}
              <span class="mut">{@html icon('mute')}</span>
            {/if}
            {#if m.dur}
              <span class="dur">{fmtDur(m.dur)}</span>
            {/if}
          </figure>
        {/each}
      </div>
    {/each}
  {/if}
  </div>
</div>

{#if filter === 'voice' && sel}
  <VoicePlayer m={sel} {member} {who} whoLang={jp ? 'ja' : undefined} />
{/if}

<style>
  .gbtn {
    display: block;
    width: 100%;
    height: 100%;
    background: none;
  }

  /* The gallery's own trailing gap lives on the column so fitGap can drop it
     when the current tab fits: the last .mgrid / .vlist already ends the
     content, and their old bottom padding was the only thing a fitting tab
     could scroll for. */
  .col {
    padding-bottom: 8px;
  }

  /* voice tab: official list design */
  .vrow {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 13px 14px;
    border-bottom: 1px solid var(--line);
    text-align: left;
    transition: background-color var(--t-state);
  }
  @media (hover: hover) {
    .vrow:hover {
      background: color-mix(in srgb, var(--ink) 4%, var(--page));
    }
  }
  .vrow:active {
    background: color-mix(in srgb, var(--ink) 8%, var(--page));
  }
  .vava {
    position: relative;
    flex: none;
    width: 46px;
    height: 46px;
  }
  .vava img {
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
  }
  .vdot {
    position: absolute;
    top: 0;
    right: 0;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--accent);
  }
  .vname {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    font-size: 17px;
    font-weight: 600;
    color: var(--ink);
  }
  .vrow.on .vname {
    color: var(--accent-ink);
  }
  .vname :global(svg) {
    width: 19px;
    height: 19px;
    stroke: currentColor;
    fill: none;
    flex: none;
  }
  .vmeta {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 3px;
    flex: none;
  }
  .vdate {
    color: var(--muted);
    font-size: 14.5px;
  }
  .vdur {
    color: var(--muted);
    font-size: 15px;
  }
</style>
