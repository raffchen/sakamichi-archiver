<script lang="ts">
  import { onDestroy } from 'svelte'
  import { scale } from 'svelte/transition'
  import type { Member, Msg, MsgTranslation } from '../lib/types'
  import { fmtStamp } from '../lib/format'
  import { clickOutside } from '../lib/actions'
  import { announce } from '../lib/announce.svelte'
  import { popoverScale } from '../lib/motion.svelte'
  import { icon } from '../lib/icons'
  import { threadHash } from '../lib/talk-hash'
  import { expandReaderName } from '../lib/readerName'
  import { translationSourceLabel } from '../lib/translationSource'
  import VoiceMsg from './VoiceMsg.svelte'

  let {
    m,
    member,
    who,
    onOpenMedia,
    linked = false,
    grouped = false,
    groupEnd = true,
    whoLang,
    whoLabel,
    trans = null,
  }: {
    m: Msg
    member: Member
    who: string
    /* romanized name for accessible labels (the visible name can be Japanese) */
    whoLabel?: string
    /* `source` is the element the viewer should morph from (the picture), or
       nothing when the open is not a tap on a thumbnail */
    onOpenMedia: (m: Msg, source?: Element | null) => void
    /* true when this row is the target of a shared #/talk/<site>/<slug>?msg=<id> link */
    linked?: boolean
    /* 5.6: a same-minute follow-up omits the repeated avatar/name header; its
       favourite star sits in the avatar gutter and its kebab menu is a
       hover/focus overlay (long-press on touch) so it never competes with the
       bubble width or the next header */
    grouped?: boolean
    /* false while the next visible message shares this clock minute (tight gap) */
    groupEnd?: boolean
    /* the displayed member name is Japanese (nogi uses the romanized name) */
    whoLang?: 'ja'
    /* English translation of the message (search-db.md §7 item 8) — null
       when the build has none yet, which keeps the toggle off the bubble.
       Carries the source model so the label can name it. */
    trans?: MsgTranslation | null
  } = $props()

  const style = $derived(m.ratio ? `aspect-ratio:${m.ratio};` : '')

  /* the element the viewer morphs from: the picture itself, or a video's
     poster (the play button overlays the poster, it is not a wrapper of it) */
  function mediaSource(e: MouseEvent): Element | null {
    const btn = e.currentTarget as HTMLElement
    return btn.querySelector('img') ?? btn.closest('.video-wrap')?.querySelector('.poster') ?? null
  }
  const body = $derived(expandReaderName(m.text))
  /* translations keep the app's %%% placeholder too — expand with the same
     reader name so both halves of the bubble address the reader */
  const bodyEn = $derived(trans?.en ? expandReaderName(trans.en) : '')
  const transSource = $derived(translationSourceLabel(trans?.src))

  /* per-bubble translation toggle (the chat-app pattern): tap the 文A icon and
     the English text appears under the original, still inside the bubble */
  let showEn = $state(false)

  /* the ··· menu (official-app parity): copy a deep link to this message —
     #/talk/<site>/<member>?msg=<id> scrolls here on load, and media messages
     open straight into the lightbox */
  let menuOpen = $state(false)
  let kebab = $state<HTMLButtonElement>()
  let copied = $state(false)
  const copyLink = async () => {
    const url = `${location.origin}${location.pathname}${threadHash(member.site ?? 'nogizaka46', member.slug, m.id)}`
    try {
      await navigator.clipboard.writeText(url)
      copied = true
      announce('Link copied')
    } catch {
      copied = false // clipboard blocked (permissions/insecure context)
      announce('Could not copy link')
    }
    setTimeout(() => {
      copied = false
      if (menuOpen) {
        menuOpen = false
        kebab?.focus({ preventScroll: true })
      }
    }, 900)
  }

  /* 5.6 follow-up menu: no persistent button in the layout. On hover-capable
     pointers the kebab appears at the bubble's top-right corner on row hover
     or keyboard focus; on touch a long-press (500ms, cancelled by >10px
     movement/scroll) opens the same one-item menu. The release click is
     suppressed so long-pressing a photo/video doesn't also open the viewer.
     A tap on a hidden-but-focusable kebab still works for keyboard/AT. */
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  let pressPointer: number | null = null
  let pressStart = { x: 0, y: 0 }
  let longPressed = false

  function clearPress() {
    if (pressTimer) {
      clearTimeout(pressTimer)
      pressTimer = undefined
    }
    window.removeEventListener('pointermove', onPressMove)
    window.removeEventListener('pointerup', onPressEnd)
    window.removeEventListener('pointercancel', onPressEnd)
    pressPointer = null
  }
  function onPressMove(e: PointerEvent) {
    if (e.pointerId !== pressPointer) return
    if (Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) clearPress()
  }
  function onPressEnd(e: PointerEvent) {
    if (e.pointerId === pressPointer) clearPress()
  }
  function startLongPress(e: PointerEvent) {
    if (e.pointerType === 'mouse' || e.button !== 0) return
    if (e.target instanceof Element && e.target.closest('.menu, .kebab, .translate')) return
    clearPress()
    longPressed = false
    pressPointer = e.pointerId
    pressStart = { x: e.clientX, y: e.clientY }
    window.addEventListener('pointermove', onPressMove)
    window.addEventListener('pointerup', onPressEnd)
    window.addEventListener('pointercancel', onPressEnd)
    pressTimer = setTimeout(() => {
      longPressed = true
      menuOpen = true
      clearPress()
    }, 500)
  }
  function onClickCapture(e: MouseEvent) {
    if (!longPressed) return
    const target = e.target as Element | null
    if (target?.closest('.menu, .kebab')) return
    e.preventDefault()
    e.stopPropagation()
    longPressed = false
  }
  function suppressLongPressClick(node: HTMLElement) {
    node.addEventListener('click', onClickCapture, true)
    return {
      destroy() {
        node.removeEventListener('click', onClickCapture, true)
      },
    }
  }
  function onMessageContextMenu(e: MouseEvent) {
    if (longPressed || menuOpen) e.preventDefault()
  }
  onDestroy(clearPress)
</script>

{#snippet translateToggle()}
  {#if bodyEn}
    <button
      class="translate"
      aria-label="Show English translation"
      aria-pressed={showEn}
      title={showEn ? 'Hide English translation' : 'Show English translation'}
      onclick={() => (showEn = !showEn)}
    >
      {@html icon('translate')}
    </button>
  {/if}
{/snippet}

{#snippet translatedBody()}
  {#if showEn && bodyEn}
    <div class="bubble-en" lang="en">
      <span class="bubble-en-label">
        Machine translation{#if transSource}{' · '}<span class="bubble-en-src">{transSource}</span>{/if}
      </span>
      <span class="bubble-en-text">{bodyEn}</span>
    </div>
  {/if}
{/snippet}

{#snippet messageMenu()}
  <div class="menu-anchor" use:clickOutside={() => (menuOpen = false)}>
    <button
      class="kebab"
      aria-label="message menu"
      aria-expanded={menuOpen}
      aria-controls="msg-menu-{m.id}"
      bind:this={kebab}
      onkeydown={(e) => {
        if (e.key === 'Escape' && menuOpen) menuOpen = false
      }}
      onclick={() => (menuOpen = !menuOpen)}
    >
      <i>{@html icon('kebab')}</i>
    </button>
    {#if menuOpen}
      <div class="menu" id="msg-menu-{m.id}" role="group" aria-label="message actions" transition:scale={popoverScale()}>
        <button
          onclick={copyLink}
          onkeydown={(e) => {
            if (e.key === 'Escape') {
              menuOpen = false
              kebab?.focus({ preventScroll: true })
            }
          }}
        >
          <i>{@html icon(copied ? 'check' : 'link')}</i>
          {copied ? 'copied!' : 'copy link'}
        </button>
      </div>
    {/if}
  </div>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="msg {m.type}{linked ? ' linked' : ''}"
  class:grouped
  class:group-tight={!groupEnd}
  class:menu-open={menuOpen}
  id="m-{m.id}"
  use:suppressLongPressClick
  onpointerdown={startLongPress}
  oncontextmenu={onMessageContextMenu}
>
  {#if !grouped}
    <img class="ava" src={member.avatar ?? member.home ?? ''} alt="" loading="lazy" />
  {:else if m.fav}
    <span class="fav msg-followup-fav" title="favorite"><span class="sr-only">favorite</span><span aria-hidden="true">★</span></span>
  {/if}
  <div class="col">
    {#if !grouped}
      <div class="who-row">
        <span class="who" lang={whoLang}>{who}</span>
        <span class="when">{fmtStamp(m.at)}</span>
        {#if m.fav}<span class="fav" title="favorite"><span class="sr-only">favorite</span><span aria-hidden="true">★</span></span>{/if}
        {@render messageMenu()}
      </div>
    {/if}

    {#if m.type === 'text'}
      {#if body}
        <div class="bubble-stack">
          <div class="bubble-row">
            <div class="bubble" lang="ja">{body}</div>
            {@render translateToggle()}
          </div>
          {@render translatedBody()}
        </div>
      {:else}
        <div class="missing">Empty message</div>
      {/if}
    {:else if m.type === 'picture'}
      <div class="bubble-stack">
        <div class="bubble-row">
          <div class="bubble media">
            {#if m.file}
              <button
                class="shot-btn"
                onclick={(e) => onOpenMedia(m, mediaSource(e))}
                aria-label={`Open photo — ${whoLabel ?? who} — ${fmtStamp(m.at)}`}
              >
                <img class="shot" style={style} src={m.thumb ?? m.file} alt="" loading="lazy" />
              </button>
            {:else}
              <div class="missing">📷 Image not archived</div>
            {/if}
            {#if body}<div class="cap" lang="ja">{body}</div>{/if}
          </div>
          {@render translateToggle()}
        </div>
        {@render translatedBody()}
      </div>
    {:else if m.type === 'video'}
      <div class="bubble-stack">
        <div class="bubble-row">
          <div class="bubble media">
            {#if m.file}
              <div class="video-wrap">
                {#if m.poster}
                  <img class="poster" style={style} src={m.poster} alt="" loading="lazy" />
                {:else}
                  <video class="poster" src={m.file} preload="metadata" muted playsinline></video>
                {/if}
                <button
                  class="play"
                  onclick={(e) => onOpenMedia(m, mediaSource(e))}
                  aria-label={`Play video — ${whoLabel ?? who} — ${fmtStamp(m.at)}`}
                >
                  <i>{@html icon('play')}</i>
                </button>
                {#if m.silent}<span class="no-audio">🔇 This video has no audio</span>{/if}
              </div>
            {:else}
              <div class="missing">🎬 Video not archived</div>
            {/if}
            {#if body}<div class="cap" lang="ja">{body}</div>{/if}
          </div>
          {@render translateToggle()}
        </div>
        {@render translatedBody()}
      </div>
    {:else if m.type === 'voice'}
      <VoiceMsg {m} />
    {:else}
      <div class="missing">Unsupported message type: {m.type}</div>
    {/if}
  </div>
  {#if grouped}
    <div class="msg-overlay-menu">{@render messageMenu()}</div>
  {/if}
</div>
