<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { fade } from 'svelte/transition'
  import type { Archive, Member, Msg } from '../lib/types'
  import { markSeen, openSearchPalette, seenAt, showLightbox, toggleTheme, ui, ensureFullTexts, ensureTranslations, getTranslations } from '../lib/store.svelte'
  import { galleryHref, talkHomeHref } from '../lib/back-href'
  import { dayKey, fmtDayLabel } from '../lib/format'
  import { disp } from '../lib/display'
  import { sentinel, screenFocus } from '../lib/actions'
  import { motionDuration, prefersReducedMotion } from '../lib/motion.svelte'
  import { icon } from '../lib/icons'
  import Message from './Message.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import MobileMenuButton from './MobileMenuButton.svelte'

  let { archive, member }: { archive: Archive; member: Member } = $props()

  const PAGE = 40
  const jp = $derived(ui.site === 'sakurazaka46' || ui.site === 'hinatazaka46')
  const who = $derived(jp ? member.name : disp(member))

  let shown = $state(PAGE)
  let el = $state<HTMLElement | undefined>()
  let boundary = $state('') // "new" divider position, snapshotted before we mark read
  /* deep-link target: the message a shared #/talk/<site>/<slug>?msg=<id> link points at.
     ui.focusId is consumed on mount (and stripped from the URL), so snapshot it
     here — the highlight stays for as long as this thread is open */
  let linked = $state<number | null>(null)

  /* stage 4: the slim index dropped old texts — fetch the full member once */
  $effect(() => ensureFullTexts(member))

  /* per-message translations (search-db.md §7 item 8): fetched once per
     member, alongside the thread. The map is read reactively so a cache
     clear (an index swap added messages) refetches instead of leaving the
     new bubbles without a toggle. */
  const translations = $derived(getTranslations(member.slug))
  $effect(() => {
    if (!translations) ensureTranslations(member)
  })

  const visible = $derived(member.messages.slice(-shown))
  const atStart = $derived(visible.length === member.messages.length)
  const media = $derived(member.messages.filter((m) => m.file))

  /* flat block list: day separators + the "New" marker interleaved */
  const blocks = $derived.by(() => {
    const out: Array<{ k: string; kind: 'sep'; at: string } | { k: string; kind: 'new' } | { k: string; kind: 'msg'; m: Msg }> = []
    let prev: string | null = null
    let newPlaced = false
    for (const m of visible) {
      const dk = dayKey(m.at)
      if (dk !== prev) {
        out.push({ k: `d${m.id}`, kind: 'sep', at: m.at })
        prev = dk
      }
      if (!newPlaced && boundary && m.at > boundary) {
        out.push({ k: 'new', kind: 'new' })
        newPlaced = true
      }
      out.push({ k: `m${m.id}`, kind: 'msg', m })
    }
    return out
  })

  const openMedia = (m: Msg, source?: Element | null) => {
    const i = media.findIndex((x) => x.id === m.id)
    if (i >= 0) showLightbox(media, i, member.slug, source)
  }

  async function loadOlder() {
    if (atStart || !el) return
    const prevH = el.scrollHeight
    const prevTop = el.scrollTop
    shown = Math.min(member.messages.length, shown + PAGE)
    await tick()
    if (el) el.scrollTop = el.scrollHeight - prevH + prevTop
  }

  /* floating jump-to-newest chip (official-app parity): appears once you
     scroll up from the bottom, hides again when you return */
  let showJump = $state(false)
  function onScroll() {
    if (!el) return
    showJump = el.scrollHeight - el.scrollTop - el.clientHeight > 160
  }
  function jumpToBottom() {
    el?.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  onMount(async () => {
    boundary = seenAt(member.slug) ?? ''
    markSeen(member.slug, member.last)

    const focus = ui.focusId
    if (focus != null) {
      const idx = member.messages.findIndex((m) => m.id === focus)
      if (idx >= 0) {
        shown = Math.max(shown, member.messages.length - idx + 5)
        linked = focus // set before the tick so the scroll lands on the styled row
      }
      await tick()
      document.getElementById(`m-${focus}`)?.scrollIntoView({ block: 'center' })
      ui.focusId = null
    } else if (boundary) {
      // returning reader: open at the first unread message (the "New"
      // divider), not the bottom — like the official app's unread jump
      const idx = member.messages.findIndex((m) => m.at > boundary)
      if (idx >= 0) {
        shown = Math.max(shown, member.messages.length - idx + 5)
        await tick()
        document.querySelector('.newsep')?.scrollIntoView({ block: 'start' })
        return
      }
      await tick()
      if (el) el.scrollTop = el.scrollHeight // nothing unseen — newest
    } else {
      await tick()
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight // first visit — newest, like the app
      })
    }
  })
</script>

<header class="head">
  <!-- the three route chevrons/icons are real <a href> anchors: they land on
       an address the router parses back to this state, so middle-/ctrl-click
       and "open in new tab" work natively -->
  <a class="ic back" aria-label="back" href={talkHomeHref(ui)}>
    <i class="fa-solid fa-chevron-left"></i>
  </a>
  <h1 class="title-left" lang={jp ? 'ja' : undefined}>{who}</h1>
  <button
    class="ic"
    type="button"
    title="search this member’s messages"
    aria-label="search this member’s messages"
    onclick={(e) => openSearchPalette('member', e.currentTarget)}
  >
    {@html icon('search')}
  </button>
  <a
    class="ic thread-media-link"
    title="this member’s media"
    aria-label="media gallery"
    href={galleryHref(ui, member.slug)}
  >
    <i class="fa-solid fa-images"></i>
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

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus bind:this={el} onscroll={onScroll}>
  <div class="col">
    <Scrollbar />
    <div class="thread">
      <div class="top-load" use:sentinel={{ onLoad: loadOlder, enabled: !atStart }}>
        {atStart
          ? `— Start of archive (${member.message_count} messages) —`
          : `older messages… ${shown}/${member.message_count}`}
      </div>

      {#each blocks as b (b.k)}
        {#if b.kind === 'sep'}
          <div class="daysep" lang="ja">{fmtDayLabel(b.at)}</div>
        {:else if b.kind === 'new'}
          <div class="newsep">New</div>
        {:else}
          <Message m={b.m} {member} {who} whoLabel={disp(member)} whoLang={jp ? 'ja' : undefined} trans={translations?.[b.m.id] ?? null} onOpenMedia={openMedia} linked={linked === b.m.id} />
        {/if}
      {/each}
    </div>
  </div>

  {#if showJump}
    <button
      class="jump-bottom"
      aria-label="jump to newest message"
      title="jump to newest"
      onclick={jumpToBottom}
      transition:fade={{ duration: motionDuration(120) }}
    >
      <i>{@html icon('chevron-down')}</i>
    </button>
  {/if}
</div>
