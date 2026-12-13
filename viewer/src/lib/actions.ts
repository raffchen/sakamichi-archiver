import type { Action } from 'svelte/action'

/** Calls onLoad when the element scrolls into view (load older messages). */
export const sentinel: Action<HTMLDivElement, { onLoad?: () => void; enabled?: boolean }> = (node, params) => {
  let opts = params ?? {}
  let io: IntersectionObserver | undefined

  const connect = () => {
    io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && opts.enabled !== false) opts.onLoad?.()
      },
      { rootMargin: '400px 0px' },
    )
    io.observe(node)
  }
  connect()

  return {
    update(next) {
      opts = next ?? {}
    },
    destroy() {
      io?.disconnect()
    },
  }
}

/* armed once App's initial route has parsed and flushed (App.svelte
   onMount): page loads keep the browser's own focus, in-app view changes
   move it into the new screen */
let screenFocusArmed = false

/** Move focus into a view's scroll plane when it mounts. The app's screens
    are inner scroll planes (.screen { overflow-y: auto }) while the document
    itself never scrolls, so after an in-app navigation focus fell back to
    <body> and the arrow / PageUp / PageDown keys scrolled nothing until the
    user tabbed into a control. Focusing the plane makes it the keyboard
    scroll target straight away; preventScroll leaves the view's own
    positioning (thread → newest, list → top) untouched. Screens carry
    role="main" + tabindex="0" in the markup so the stop is announced and
    Tab-reachable even without this action. */
export const screenFocus: Action<HTMLElement> = (node) => {
  if (screenFocusArmed) node.focus({ preventScroll: true })
}

/** Keep a max-height scroll box out of the tab order until it actually
    overflows, then make it a focusable keyboard scroll target (L8). The
    container needs `overflow-y: auto`; content and box changes are observed
    so opening a longer caption or resizing the viewer updates the stop. */
export const scrollFocus: Action<HTMLElement> = (node) => {
  let queued: ReturnType<typeof setTimeout> | undefined
  let resize: ResizeObserver | undefined
  let mutations: MutationObserver | undefined

  const sync = () => {
    const overflows = node.scrollHeight > node.clientHeight + 1
    if (overflows) node.tabIndex = 0
    else node.removeAttribute('tabindex')
  }
  const schedule = () => {
    clearTimeout(queued)
    queued = setTimeout(sync, 0)
  }

  sync()
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(schedule)
    resize.observe(node)
  }
  if (typeof MutationObserver !== 'undefined') {
    mutations = new MutationObserver(schedule)
    mutations.observe(node, { childList: true, characterData: true, subtree: true })
  }
  window.addEventListener('resize', schedule)

  return {
    destroy() {
      clearTimeout(queued)
      resize?.disconnect()
      mutations?.disconnect()
      window.removeEventListener('resize', schedule)
    },
  }
}

/** Keep a screen from scrolling for its own trailing whitespace. A view's
    column can carry a bottom padding (blog post 40px, directory/member 28px)
    so a long page doesn't end flush against the window edge. On a page that
    already FITS, that padding is the only overflow: the plane still takes a
    wheel/flick and the rail draws a thumb, over empty space below content
    that is fully visible. Measure the plane with the padding removed — if
    the content still runs past the fold, the padding is real breathing room
    at the end of a scroll and comes back; if not, it is dropped.

    The padding must sit on the column itself (`.screen > .col`); views whose
    gap lives deeper are left alone. Both metrics are layout px, so a zoomed
    .phone needs no correction. Re-measured whenever the plane or the column
    resizes: images landing, a chained post, a window resize, a text-size
    flip. */
export const fitGap: Action<HTMLElement> = (plane) => {
  const col = plane.querySelector<HTMLElement>(':scope > .col')
  if (!col) return
  /* read before the first write: the gap comes from the view's own class, so
     it can't change while this screen is mounted */
  const gap = parseFloat(getComputedStyle(col).paddingBottom) || 0
  if (!gap) return
  const sync = () => {
    const viewport = plane.clientHeight
    if (!viewport) return // not laid out yet (hidden tab) — the observers retry
    col.style.paddingBottom = '0px' // the same layout without its trailing gap
    /* a pixel of slack: the (zoomed) layout is fractional while these two
       metrics are integers, so a scrollport can report a pixel of overflow
       the content doesn't have */
    const overflows = plane.scrollHeight > viewport + 1
    col.style.paddingBottom = overflows ? `${gap}px` : '0px'
  }
  sync()
  let ro: ResizeObserver | undefined
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(sync)
    ro.observe(plane)
    ro.observe(col)
  }
  return {
    destroy() {
      ro?.disconnect()
    },
  }
}

/** Start moving focus into newly mounted screens (App.svelte onMount). */
export const armScreenFocus = () => {
  screenFocusArmed = true
}

/** Calls onOutside on pointerdown outside the node (message menus). */
export const clickOutside: Action<HTMLElement, () => void> = (node, onOutside) => {
  let cb = onOutside
  const on = (e: PointerEvent) => {
    if (!node.contains(e.target as Node)) cb()
  }
  /* defer registration so the pointerdown that opened the menu doesn't
     immediately fire back and close it */
  const t = setTimeout(() => document.addEventListener('pointerdown', on), 0)
  return {
    update(next) {
      cb = next
    },
    destroy() {
      clearTimeout(t)
      document.removeEventListener('pointerdown', on)
    },
  }
}

/** Arrows that belong to a focused form/media control (video seek bar, range
    input, text caret) — a dialog shortcut must not steal them. */
function ownsArrowKeys(target: EventTarget | null): boolean {
  const el = target as Element | null
  if (!el || typeof el.closest !== 'function') return false
  return !!el.closest(
    'input, textarea, select, video, audio, [contenteditable=""], [contenteditable="true"]',
  )
}

/** Global keyboard shortcuts (lightbox): ← → Esc. */
export const keynav: Action<HTMLElement, { onLeft?: () => void; onRight?: () => void; onEsc?: () => void }> = (
  _node,
  handlers,
) => {
  let h = handlers ?? {}
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (!h.onEsc) return
      h.onEsc()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      /* leave browser/OS chords alone, and let a control that owns the
         arrows keep them (a prevented arrow would break caret movement in
         a text field and seeking in a video) */
      if (e.ctrlKey || e.metaKey || e.altKey || ownsArrowKeys(e.target)) return
      const fn = e.key === 'ArrowLeft' ? h.onLeft : h.onRight
      if (!fn) return
      fn()
    } else return
    e.preventDefault()
  }
  window.addEventListener('keydown', onKey)
  return {
    update(next) {
      h = next ?? {}
    },
    destroy() {
      window.removeEventListener('keydown', onKey)
    },
  }
}

/** Safari announces multi-touch pinches with proprietary gesturestart
    events and will page-zoom unless they're prevented — the lightbox
    handles pinches itself (touch-action: none covers the other engines). */
export const noPageZoom: Action<HTMLElement> = (node) => {
  const onGesture = (e: Event) => e.preventDefault()
  node.addEventListener('gesturestart', onGesture)
  return {
    destroy() {
      node.removeEventListener('gesturestart', onGesture)
    },
  }
}
