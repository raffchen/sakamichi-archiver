<script lang="ts">
  /* Custom overlay scrollbar that hugs the phone column's right edge.
     The .screen scroll plane spans the whole window, so its native scrollbar
     sits at the screen edge — this component replaces it with a rail anchored
     to the column. The native scroller stays in charge of all scrolling
     (wheel, touch, keyboard, autoscroll); this only mirrors and drives it.
     Rendered inside .col: a sticky wrapper pins the rail to the visible
     screen area while the column scrolls underneath it.

     `nested` scopes the rail to an inner scroll region instead — the blog
     filter sheet's accordion area, which is not a .screen/.col pair. There
     the component renders *beside* the region (a sibling inside a
     position:relative wrapper, taking the region from `scroller`), so the
     rail, its grab band and its thumb can never become part of the region's
     scrollable overflow; an in-region rail did exactly that and handed a
     sheet that fits a phantom pixel or two of scroll. The track is also a
     pass-through indicator there (no click-jump band over the sheet's rows),
     the grab area only has to cover the rail, and there is no arrival flash:
     a modal that opens shouldn't announce a scrollbar. */
  import { onMount } from 'svelte'

  let {
    nested = false,
    scroller = null,
    /* pin the rail to the .screen right edge instead of the .col's own edge
       (Digest's reading column is 48rem, centred in a wider main plane) */
    screenEdge = false,
  }: { nested?: boolean; scroller?: HTMLElement | null; screenEdge?: boolean } = $props()

  let host = $state<HTMLElement | null>(null) // sticky wrapper (inside .col)
  let screen = $state<HTMLElement | null>(null) // the scroll plane

  let has = $state(false) // content overflows
  let visible = $state(false) // thumb currently shown
  let dragging = $state(false)
  let thumbH = $state(0)
  let thumbTop = $state(0)
  let railH = $state(0) // visible screen height, in layout px
  let padR = $state(0) // column's own padding-right, in layout px
  let edgePad = $state(0) // extra gap from the col edge to the screen edge
  let colEl: HTMLElement | null = null
  /* column's padding-top: the sticky wrapper's flow position, i.e. how far
     below the scrollport's top edge the rail would land. Cancelled out below
     so the rail spans exactly the visible screen — a rail hanging even 16px
     past the content end hands a page that fits a phantom scroll of its own
     (the same leak the nested sheet had). */
  let padT = $state(0)

  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let ro: ResizeObserver | undefined
  let hovering = false
  /* The scroller's exact layout height in px, from ResizeObserver's
     fractional contentRect. clientHeight rounds to an integer, and browser
     zoom can make it round UP above the real box: a rail sized from
     it then hangs a fraction of a pixel past the scrollport, which is enough
     for the wheel/arrow keys to nudge a page whose content fits by 1-2 px. */
  let planeH = 0
  /* The rail fades on every device now, but touch gets a longer idle: 1.1s
     hid the thumb before a finger could even aim at it, so the grab landed on
     the content as a pan. 3.2s is a beat of reading before it steps out of
     the way. Faded means not grabbable on every device too (see the
     .sb:not(.on) .sb-thumb rule) — on touch the thumb is therefore only a
     target while it is drawn, i.e. during and just after a flick, which is
     what the longer idle buys.
     D3: matchMedia is guarded like motion.svelte/rowSelection/store do —
     module scope runs in test/SSR environments where it's absent; the
     fallback is the touch value, the safer idle. */
  const coarse =
    typeof matchMedia === 'function' && matchMedia('(hover: none), (pointer: coarse)').matches
  const IDLE = coarse ? 3200 : 1100

  function updateEdgePad() {
    if (!screenEdge || !screen || !colEl) {
      edgePad = 0
      return
    }
    const sr = screen.getBoundingClientRect()
    const cr = colEl.getBoundingClientRect()
    edgePad = Math.max(0, sr.right - cr.right)
  }

  function measure() {
    if (!screen) return
    const ch = screen.clientHeight
    const H = planeH || ch
    const sh = screen.scrollHeight
    railH = H
    /* A couple of pixels of range is not a scrollbar: the thumb would be
       almost rail-height, so dragging it moves the content a few px and
       reads as a jiggle. clientHeight/scrollHeight are also integers while
       the layout is fractional, so a scrollport can report a pixel
       or two of overflow the content doesn't have. Below a thumb-grab's
       worth of travel, leave the rail out — the wheel/touch still moves such
       a region, as any native scroller would. */
    const MIN_OVERFLOW = 16
    has = sh - ch > MIN_OVERFLOW
    if (!has) {
      /* reset the geometry too: a tab/filter that fits after a taller one
         would otherwise keep the old thumb (and its grab band) parked at the
         bottom of the rail, where the band can hang below the scrollport */
      thumbH = 0
      thumbTop = 0
      return
    }
    thumbH = Math.max(48, (H / sh) * H)
    const maxScroll = sh - ch
    thumbTop = maxScroll > 0 ? (screen.scrollTop / maxScroll) * (H - thumbH) : 0
  }

  function flash() {
    visible = true
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      if (!dragging && !hovering) visible = false
    }, IDLE)
  }

  /* hover feedback lives on the wrapper, not the rail: in a nested region
     the rail is a pass-through (pointer-events: none), so only the thumb can
     hold the rail open there — and pointerenter/leave on the wrapper fire
     for either descendant, so the thumb keeps it alive without dropping the
     rail's own hover reveal in the screens */
  function hoverIn() {
    hovering = true
    flash()
  }
  function hoverOut() {
    hovering = false
    flash()
  }

  /* thumb / track interaction */
  let startY = 0
  let startScroll = 0
  let activePointer = -1
  let thumbEl: HTMLElement | null = null
  let dragEl: HTMLElement | null = null

  /* Move/end handling lives on window for the duration of the drag, not on
     the thumb: pointer capture is best-effort, and browsers that don't
     retarget touch pointers to the thumb would otherwise stop delivering
     moves the moment the finger leaves the 5px thumb. */
  function onDragMove(e: PointerEvent) {
    if (!dragging || !screen || e.pointerId !== activePointer) return
    const ch = screen.clientHeight
    const maxScroll = screen.scrollHeight - ch
    const track = (planeH || ch) - thumbH
    if (track <= 0) return
    const d = (e.clientY - startY) * (maxScroll / track)
    screen.scrollTop = Math.min(Math.max(startScroll + d, 0), maxScroll)
  }

  function onDragEnd(e: PointerEvent) {
    if (!dragging || e.pointerId !== activePointer) return
    dragging = false
    activePointer = -1
    window.removeEventListener('pointermove', onDragMove)
    window.removeEventListener('pointerup', onDragEnd)
    window.removeEventListener('pointercancel', onDragEnd)
    try {
      dragEl?.releasePointerCapture(e.pointerId)
    } catch {}
    dragEl = null
    flash()
  }

  /* shared by thumb grab and track click-drag; also fixes the track path
     ending its drag properly (it used to leave `dragging` set forever) */
  function beginDrag(e: PointerEvent, el: HTMLElement) {
    if (!screen || dragging) return // a second pointer must not re-anchor the drag
    e.preventDefault() // no text selection while dragging
    dragging = true
    activePointer = e.pointerId
    dragEl = el
    startY = e.clientY
    startScroll = screen.scrollTop
    try {
      el.setPointerCapture(e.pointerId)
    } catch {}
    window.addEventListener('pointermove', onDragMove)
    window.addEventListener('pointerup', onDragEnd)
    window.addEventListener('pointercancel', onDragEnd)
    flash()
  }

  /* left button only: pointerdown also fires for middle (1) and right (2),
     and a right-drag on the rail should open the context menu, not scroll */
  function thumbDown(e: PointerEvent) {
    if (e.button !== 0) return
    beginDrag(e, e.currentTarget as HTMLElement)
  }

  /* Mobile Firefox: Gecko's APZ resolves touch-action from its own
     compositor-side hit-testing and can claim a drag that starts on the
     thumb (or its hit-area) as a pan — firing pointercancel and killing the
     drag even though touch-action: none is set. Claiming the gesture at the
     touch level too (non-passive preventDefault) guarantees no native pan
     ever starts from the thumb. Pointer events fire before the touch
     events, so the drag is already armed when these run. */
  function onTouchStart(e: TouchEvent) {
    e.preventDefault()
  }
  function onTouchMove(e: TouchEvent) {
    e.preventDefault()
  }

  /* track click → jump so the thumb centers on the click, then keep
     dragging from there (so a click-drag never jumps back) */
  function trackDown(e: PointerEvent) {
    if (!screen || !host) return
    if (e.button !== 0) return // left button only, same as thumbDown
    if ((e.target as HTMLElement).closest('.sb-thumb')) return // thumb handles it
    e.preventDefault()
    const r = host.getBoundingClientRect()
    /* the rail hangs `padT` above the sticky wrapper's own box (see padT), so
       the click's distance from the RAIL's top is the wrapper offset plus
       that lift */
    const y = e.clientY - r.top + padT
    const ch = screen.clientHeight
    const maxScroll = screen.scrollHeight - ch
    const track = (planeH || ch) - thumbH
    if (track <= 0) return
    screen.scrollTop = Math.min(Math.max(((y - thumbH / 2) / track) * maxScroll, 0), maxScroll)
    beginDrag(e, e.currentTarget as HTMLElement)
  }

  onMount(() => {
    /* a nested rail is a sibling of its region, so the plane is passed in (the
       previous sibling is the same element — `bind:this` timing is the only
       reason to keep the fallback); the screens resolve .screen instead */
    screen = (
      scroller ?? (nested ? host?.previousElementSibling : host?.closest('.screen'))
    ) as HTMLElement | null
    if (!screen) return
    /* some screens put the padding on .col itself (blog member/directory);
       the sticky wrapper then spans the content box, so the rail must shift
       out by that padding to reach the column's true edge — and up by the
       top padding so its own box ends at the scrollport's bottom instead of
       padding-top px below it */
    const col = nested ? null : host?.closest('.col')
    if (col) {
      colEl = col as HTMLElement
      const cs = getComputedStyle(col)
      padR = parseFloat(cs.paddingRight) || 0
      padT = parseFloat(cs.paddingTop) || 0
    }
    updateEdgePad()
    screen.addEventListener('scroll', onScroll, { passive: true })
    /* the content's height changes as images load and content streams in —
       follow every child except this wrapper (the .col in a screen, the
       content div in a nested region); the plane's own height changes on
       resize / zoom */
    ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === screen) planeH = entry.contentRect.height
      }
      updateEdgePad()
      measure()
    })
    ro.observe(screen)
    for (const child of Array.from(screen.children)) {
      if (child !== host) ro.observe(child)
    }
    /* the thumb is the drag surface: claim touches at the touch level too
       (see onTouchStart) — these must be non-passive to reach preventDefault */
    thumbEl?.addEventListener('touchstart', onTouchStart, { passive: false })
    thumbEl?.addEventListener('touchmove', onTouchMove, { passive: false })
    measure()
    /* screens announce the rail once on arrival so it is discoverable; a
       modal that opens under the pointer doesn't need that, and the intro
       animation's transient heights would flash a rail for a sheet that ends
       up not scrolling at all */
    if (!nested) flash()
    return () => {
      thumbEl?.removeEventListener('touchstart', onTouchStart)
      thumbEl?.removeEventListener('touchmove', onTouchMove)
      screen!.removeEventListener('scroll', onScroll)
      ro!.disconnect()
      if (hideTimer) clearTimeout(hideTimer)
    }
  })

  function onScroll() {
    measure()
    flash()
  }
</script>

  <!-- decorative: the native scroller remains the accessible surface -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="sb"
    class:on={has && visible}
    class:drag={dragging}
    class:nested
    bind:this={host}
    aria-hidden="true"
    style:top={`${padT}px`}
    onpointerenter={hoverIn}
    onpointerleave={hoverOut}
  >
    <div class="sb-rail" style="height: {railH}px; right: -{padR + edgePad}px; top: -{padT}px" onpointerdown={trackDown}>
      <div
        class="sb-thumb"
        style="height: {thumbH}px; transform: translateY({thumbTop}px)"
        onpointerdown={thumbDown}
        bind:this={thumbEl}
      >
        <div class="sb-hit"></div>
      </div>
    </div>
  </div>

<style>
  /* sticky wrapper: height 0, pins the rail to the scrollport's top edge
     while the column scrolls; the rail (screen-height tall) hangs below it */
  .sb {
    position: sticky;
    top: 0;
    height: 0;
    z-index: 20; /* over content, under menus/popovers (30/31) and fixed overlays */
    user-select: none;
    -webkit-user-select: none;
  }
  .sb-rail {
    position: absolute;
    top: 0;
    right: 0;
    width: 14px;
    /* height set inline from the screen's fractional ResizeObserver height */
    opacity: 0;
    transition: opacity 0.25s;
    /* touch: the track stays a pass-through indicator — only the thumb
       (below) is grabbable, so flicks near the edge still scroll normally */
    pointer-events: none;
    touch-action: none;
  }
  @media (hover: hover) {
    .sb-rail {
      pointer-events: auto;
    }
  }
  .sb.on .sb-rail {
    opacity: 1;
  }
  .sb-thumb {
    position: absolute;
    top: 0;
    right: 3px;
    width: 5px;
    border-radius: 4px;
    background: var(--sb-thumb);
    transition: width var(--t-state), right var(--t-state), background var(--t-state);
    /* touch: the thumb is the drag surface. touch-action:none keeps the
       browser from turning the gesture into a scroll, so pointermove keeps
       firing and the drag drives scrollTop (pointer capture already routes
       moves outside the thumb back to it) */
    pointer-events: auto;
    touch-action: none;
  }
  /* a faded thumb is not a target on any device: a flick at its last position
     should scroll the page, not drag a rail the user can no longer see */
  .sb:not(.on) .sb-thumb {
    pointer-events: none;
  }
  /* nested region (blog filter sheet): the rail sits beside the scroll
     region, not inside it, so its box, grab band and thumb stay out of the
     region's scrollable overflow (an in-region rail that reached past the
     scrollport — or its grab band hanging below a bottomed-out thumb — used
     to add a phantom scroll range). pointer-events: none on the root keeps
     its 14px strip a pass-through except for the thumb (which opts back in),
     and the track stays an indicator: a click-jump band there would eat the
     right edge of every generation row's checkbox. */
  .sb.nested {
    position: absolute;
    top: 0;
    right: 0;
    width: 14px;
    height: 100%;
    pointer-events: none;
  }
  .sb.nested .sb-rail {
    pointer-events: none;
  }
  /* invisible hit-area extension: fingers need ~40px targets and the thumb
     is 5px wide. On touch phones the thumb hugs the screen edge, inside the
     system back-gesture zone — touches that START there are eaten by the
     OS (emulated: a 1px-from-edge drag navigated back instead of scrolling)
     — so the grabbable band must reach ~30px INBOARD, letting users start
     the drag beside the thumb instead of on it. A real element (not
     ::before) so every browser's hit-testing and touch-action resolution
     treat it identically.

     No extension below the thumb: a bottomed-out thumb sits at the rail's
     bottom edge, and an 8px overhang there landed below the scrollport as
     scrollable overflow — a fitting screen could still take a wheel/arrow
     nudge, and a real scroll gained 8px of phantom range at the end. */
  .sb-hit {
    position: absolute;
    inset: -8px -10px 0 -32px;
    touch-action: none;
  }
  /* nested regions shrink the grab area to the rail plus a small cushion: the
     ~30px inboard reach exists for touch's screen-edge back gesture, which a
     rail drawn inside the sheet doesn't face — and the band sits over the
     rows' own controls there */
  .sb.nested .sb-hit {
    inset: -8px -2px -8px -10px;
  }
  .sb-rail:hover .sb-thumb,
  .sb-thumb:hover,
  .sb.drag .sb-thumb {
    width: 7px;
    right: 2px;
    background: var(--sb-thumb-strong);
  }
</style>
