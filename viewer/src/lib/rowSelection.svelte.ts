/* Row selection + gesture engine — shared by the member post list
   (BlogMember.svelte) and the cross-member feed sorts (Blog.svelte).

   One selection state, two entries: LONG-PRESS a row (touch, the app
   pattern) or click a row's hover CHECKBOX (the mail-app pattern) to
   start selecting; taps then toggle rows, shift-check selects a RANGE
   in the list's current order, and a bottom action bar (SelectionBar
   .svelte) marks the whole selection read/unread in one batch. Desktop
   right-click offers the same per-row mark without entering selection
   at all. Selection is session-local: it survives paging (sweep several
   pages) but the owning view resets it when its context changes (member
   / site+sort), and it never touches the URL. Rows keep their unread
   dot / % chip while selected — selection and read state are
   independent signals.

   Rows are identified by opaque STRING tokens so one engine serves both
   views: the member list tokens its rows "String(postId)", the feed
   "memberKey:postId" (a feed page spans members, so a bare id is not
   unique). The engine never parses tokens — mapping a token back to a
   (member, post) for marking is the view's job.

   The pointer half (long-press → brush, edge auto-scroll, the Gecko
   manual pan + fling, click swallowing) is the machinery tuned across
   the fling/Firefox-for-Android commits — port it VERBATIM when touching
   it, and re-verify on the emulator (runbook §8). */
import { prefersReducedMotion } from './motion.svelte'

/* the link a Gecko tap should re-click: the topmost element under the
   finger that lives inside a row, climbed to its own anchor. Exported for
   the unit test — the engine's pointer plumbing needs the live Gecko/APZ
   pipeline (runbook §8), which happy-dom cannot fake. */
export function rowLinkAt(points: Element[]): HTMLAnchorElement | null {
  for (const n of points) {
    if (!(n instanceof HTMLElement) || n.closest('.blog-post-row') == null) continue
    const a = n.closest('a[href]')
    if (a) return a as HTMLAnchorElement
  }
  return null
}

export type RowSelectionOpts = {
  /* the scrolling .screen element (bind:this) — the brush's edge
     auto-scroll and the Gecko manual pan drive its scrollTop */
  screen: () => HTMLElement | null
  /* the current page's row tokens in DISPLAY order — the shift-range
     and brush math indexes into this array via each row's data-i */
  rows: () => string[]
}

export function createRowSelection(opts: RowSelectionOpts) {
  const rows = opts.rows
  const screenEl = opts.screen

  let sel = $state<Set<string>>(new Set())
  let lastSelIdx = $state<number | null>(null) // shift-range anchor (per page's order)
  const selMode = $derived(sel.size > 0)
  /* a drag (or its listeners) must not outlive the component — leaving the
     view mid-brush tears the gesture down with it */
  /* hover feedback in selection mode: the hovered row gets a faint wash, and
     while SHIFT is held every row between the anchor and the hovered one
     shows the range a shift-click would select (a pure preview — nothing is
     selected until the click; already-selected rows keep their own style). */
  let hoverIdx = $state<number | null>(null)
  let shiftHeld = $state(false)
  $effect(() => {
    const dn = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftHeld = true
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Shift') shiftHeld = false
    }
    window.addEventListener('keydown', dn)
    window.addEventListener('keyup', up)
    /* a blur can eat the keyup (alt-tab mid-shift) — reset so the preview
       can't stick on after focus returns */
    const blur = () => (shiftHeld = false)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', dn)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  })
  const rangePreview = $derived.by(() => {
    if (!selMode || !shiftHeld || hoverIdx == null) return null
    return [Math.min(lastSelIdx ?? 0, hoverIdx), Math.max(lastSelIdx ?? 0, hoverIdx)]
  })
  const inPreview = (i: number) =>
    rangePreview != null && i >= rangePreview[0] && i <= rangePreview[1]
  function clearSel() {
    sel = new Set()
    lastSelIdx = null
  }
  function toggleSel(token: string) {
    const next = new Set(sel)
    if (!next.delete(token)) next.add(token)
    sel = next
  }
  /* add one row without entering the toggle path (the context menu's
     Select; the long-press fire uses the same add-only rule) */
  function select(token: string) {
    if (!sel.has(token)) sel = new Set([...sel, token])
  }
  /* a fresh page/context resets the range anchor and the hover preview —
     the view calls this when its context changes (new member, new page) */
  function resetAnchor() {
    lastSelIdx = null
    hoverIdx = null
  }

  /* checkbox click = toggle; +shift = the whole range between the anchor
     row and this one, set to the clicked checkbox's new state */
  function checkClick(e: MouseEvent, token: string, idx: number) {
    const checked = (e.currentTarget as HTMLInputElement).checked
    if (e.shiftKey && lastSelIdx != null) {
      const list = rows()
      const lo = Math.min(lastSelIdx, idx)
      const hi = Math.max(lastSelIdx, idx)
      const next = new Set(sel)
      for (let i2 = lo; i2 <= hi; i2++) {
        const tok = list[i2]
        if (tok == null) continue
        if (checked) next.add(tok)
        else next.delete(tok)
      }
      sel = next
    } else {
      sel = checked ? new Set([...sel, token]) : new Set([...sel].filter((x) => x !== token))
    }
    lastSelIdx = idx
  }

  /* row taps toggle while selecting (ctrl/cmd-click still opens a new tab).
     SHIFT-click on a row never opens the post — it range-selects like a
     shift-check: from the anchor row (the last selection click; the top of
     the page when there is none) through this row, ADDING to the selection
     (no anchored removal — that's the checkbox's job), entering selection
     mode when needed. */
  function rowClick(e: MouseEvent, token: string, idx: number) {
    if (e.ctrlKey || e.metaKey || e.button !== 0) return
    if (e.shiftKey) {
      e.preventDefault()
      const list = rows()
      const lo = Math.min(lastSelIdx ?? 0, idx)
      const hi = Math.max(lastSelIdx ?? 0, idx)
      const next = new Set(sel)
      for (let i2 = lo; i2 <= hi; i2++) {
        const tok = list[i2]
        if (tok != null) next.add(tok)
      }
      sel = next
      lastSelIdx = idx
      return
    }
    if (!selMode) return
    e.preventDefault()
    toggleSel(token)
  }

  /* long-press: 500ms hold without moving 12px+ enters selection with the
     pressed row added (never deselects — an accidental hold must not undo).
     The click that follows a fired long-press is swallowed, so the anchors
     under the finger don't navigate. pointercancel (the browser taking the
     gesture for a scroll) and pointerup both disarm the timer.

     After the long-press fires, the finger becomes a selection BRUSH: every
     row it crosses is added (fast flicks select the rows in between), page
     scrolling is blocked for the rest of the gesture, and an rAF loop
     auto-scrolls the list when the finger rides within ~72px of the
     screen's top/bottom edge (once the finger has dragged past the
     long-press tolerance — a stationary finger parked at an edge must not
     scroll on its own) — rows passing under the stationary finger
     keep getting picked up, so a whole year can be swept in one hold.
     The entire gesture is owned at document level from pointerdown on
     (one listener set covers the pending and brushing phases); brushing
     is add-only, like the row shift-click. */
  let pressTimer: ReturnType<typeof setTimeout> | null = null
  let pressX = 0
  let pressY = 0
  let pressId = -1
  let gestureArmed = false
  let suppressClick = false
  let dragSel = false
  let lastDragIdx: number | null = null
  let dragX = 0
  let dragY = 0
  let brushDist = 0 // finger travel since the long-press fired
  let dragRaf = 0
  /* manual pan (Gecko only — see the scroll branch of gestureMove): the
     prevented touchstart means the native pan never latches, so the app
     scrolls the screen from pointermove deltas, with a fling on release.
     The fling velocity is the classic windowed estimate — the span between
     now and the sample ~90ms back — an EMA lags the finger and starts the
     fling weaker than the flick was. */
  let panY: number | null = null
  let panT = 0
  let panRefY = 0
  let panRefT = 0
  /* one windowed-velocity sample per move — the release reads the PEAK
     over only the last PAN_WINDOW_MS of these (see gestureMove) */
  let panSamples: { t: number; v: number }[] = []
  let flingV = 0
  let flingT = 0
  let flingRaf = 0
  /* ?flingtrace: dev overlay for tuning — records the fling and prints v0 /
     distance / duration / implied deceleration on screen (the Firefox console
     is unreachable on-device) — compare against tools/measure-fling.mjs,
     which reads Chrome's native fling the same way */
  const TRACE =
    import.meta.env.DEV &&
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).has('flingtrace')
  let traceSc = 0
  let traceSc0 = 0
  let traceV0 = 0
  let flingT0 = 0
  let flingInfo = $state('')
  /* velocity-growing time constant: a fixed τ cannot satisfy both ends —
     Chrome's gentle releases fling ~190px while a hard flick must carry the
     full first page (~3100px: 25 loaded rows + header). With τ(v) =
     FLING_TAU0 + FLING_TAU_V·v the closed-form distance is
     FLING_TAU0·v + (FLING_TAU_V/2)·v²: 190px at v0=0.5, ~3500px at v0=6 —
     one hard flick reaches the bottom — and durations stay under ~2.8s.
     Calibrated against Chrome native via tools/measure-fling.mjs + the
     ?flingtrace overlay (runbook §8.5). */
  const FLING_TAU0 = 360 // ms — τ at rest
  const FLING_TAU_V = 75 // ms per px/ms — τ grows with velocity
  const FLING_MAX_V = 8 // px/ms — cap for the release read
  const PAN_WINDOW_MS = 150 // ms — the release velocity's look-back window
  function flingStep(t: number) {
    flingRaf = 0
    const dt = flingT ? Math.min(64, t - flingT) : 16
    flingT = t
    const screen = screenEl()
    if (!screen || flingV === 0) return
    const before = screen.scrollTop
    screen.scrollTop += flingV * dt
    if (screen.scrollTop === before) {
      flingV = 0 // hit the top or bottom — stop dead
      if (TRACE && screen) traceFling()
      return
    }
    flingV *= Math.exp(-dt / (FLING_TAU0 + FLING_TAU_V * Math.abs(flingV)))
    if (Math.abs(flingV) < 0.02) {
      flingV = 0
      if (TRACE && screen) traceFling()
      return
    }
    flingRaf = requestAnimationFrame(flingStep)
  }
  function traceFling() {
    const screen = screenEl()
    if (!screen) return
    const dist = Math.abs(screen.scrollTop - traceSc)
    const dur = performance.now() - flingT0
    flingInfo =
      `fling v0 ${traceV0.toFixed(2)} px/ms\n` +
      `fling ${Math.round(dist)}px  dur ${Math.round(dur)}ms\n` +
      `total ${Math.round(Math.abs(screen.scrollTop - traceSc0))}px (drag+fling)`
  }
  /* Any touch STARTING on the list (rows, gaps, header chrome) arms the
     guard; only touches starting on a row also start the long-press timer.
     This closes the gap-start hole: a pull-down beginning between rows used
     to be fully native and free to fire pull-to-refresh. */
  function areaPress(e: PointerEvent) {
    if (gestureArmed) return // one gesture at a time — a second finger is ignored
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if ((e.target as HTMLElement).closest('input, button')) return
    pressX = e.clientX
    pressY = e.clientY
    pressId = e.pointerId
    armGesture() // no timer: a gap press can never enter selection mode
  }
  function pressStart(e: PointerEvent, token: string) {
    if (gestureArmed) return // one gesture at a time — ignore a second finger
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if ((e.target as HTMLElement).closest('input, button')) return
    pressX = e.clientX
    pressY = e.clientY
    pressId = e.pointerId
    if (pressTimer) clearTimeout(pressTimer)
    armGesture()
    pressTimer = setTimeout(() => {
      pressTimer = null
      suppressClick = true
      dragSel = true
      lastDragIdx = null
      dragX = pressX // the brush starts at the finger, not at (0,0)
      dragY = pressY
      brushDist = 0 // a fired long-press does not auto-scroll — only a drag does
      if (!sel.has(token)) sel = new Set([...sel, token])
      haptic()
      dragRaf = requestAnimationFrame(dragStep)
    }, 500)
  }
  /* The whole gesture is owned at DOCUMENT level from pointerdown on: the
     finger can cross non-row elements (the pager, the scrollbar band) and
     must keep brushing, its release must always be seen even if it lifted
     off the pressed row, and no native pan may latch before the fire. */
  function armGesture() {
    if (gestureArmed) return
    gestureArmed = true
    /* a new gesture starts with a clean click-slate: the long-press's own
       swallow happens after this (the fire sets suppressClick itself), but
       on Gecko a prevented touchstart means NO click ever follows a fired
       long-press — the flag would dangle and swallow the synthesized click
       of the NEXT tap (the "two taps to unselect" bug) */
    suppressClick = false
    if (flingRaf) {
      cancelAnimationFrame(flingRaf) // a new touch kills an in-flight fling
      flingRaf = 0
    }
    flingV = 0
    document.addEventListener('pointermove', gestureMove)
    document.addEventListener('pointerup', gestureUp)
    document.addEventListener('pointercancel', gestureUp)
    /* a non-passive touchmove blocker is what actually stops the page from
       scrolling mid-gesture (pointer capture alone doesn't do that); armed
       for the PENDING phase too, so the wobble before the long-press fires
       can never latch a native pan — that latch is what lets Firefox's
       pull-to-refresh continue once selection mode is active */
    document.addEventListener('touchmove', touchBlock, { passive: false })
  }
  function disarmGesture() {
    if (!gestureArmed) return
    gestureArmed = false
    pressId = -1
    panY = null
    document.removeEventListener('pointermove', gestureMove)
    document.removeEventListener('pointerup', gestureUp)
    document.removeEventListener('pointercancel', gestureUp)
    document.removeEventListener('touchmove', touchBlock)
    if (pressTimer) {
      clearTimeout(pressTimer)
      pressTimer = null
    }
  }
  function gestureMove(e: PointerEvent) {
    if (!gestureArmed || e.pointerId !== pressId) return
    if (dragSel) {
      /* finger travel since the fire: once it passes the long-press
         tolerance this is a drag, which is what may engage auto-scroll —
         a stationary finger parked near an edge must not scroll by itself */
      brushDist += Math.hypot(e.clientX - dragX, e.clientY - dragY)
      dragX = e.clientX
      dragY = e.clientY
      pickAt(dragX, dragY)
      return
    }
    /* pending phase: the moment the finger travels past the long-press
       tolerance, decide who owns the rest of the gesture. Pulling DOWN
       while the list is at the top edge has nothing to scroll — its only
       native effect is pull-to-refresh — so the touch stays consumed until
       the finger lifts. Anything else (dragging up to scroll, any drag
       once scrolled) releases the gesture wholesale so normal panning
       resumes from the next unconsumed move. */
    if (Math.hypot(e.clientX - pressX, e.clientY - pressY) <= 12) return
    const dy = e.clientY - pressY
    /* pan mode first: once the gesture became a manual pan, every move
       scrolls the screen and nothing else runs */
    if (panY != null) {
      const screen = screenEl()
      if (screen) {
        /* coalesced events: Firefox batches pointermoves under main-thread
           load — applying only the last one loses samples and stutters */
        const moves =
          typeof e.getCoalescedEvents === 'function' && e.getCoalescedEvents().length
            ? e.getCoalescedEvents()
            : [e]
        for (const m of moves) {
          screen.scrollTop -= m.clientY - panY
          panY = m.clientY
        }
      }
      /* windowed velocity: age out the reference sample every ~90ms, so the
         release reads the finger's speed right up to the lift (native
         flings estimate over ~100ms) — and a paused finger releases at 0 */
      if (e.timeStamp - panRefT > 90) {
        panRefY = e.clientY
        panRefT = e.timeStamp
      }
      /* the fling rides the PEAK velocity over the RECENT window, not the
         last span and not the gesture's all-time max: Chrome's tracker
         reads the stream's peak (~1.7x our tail read on eased injections —
         measured via measure-fling), so tail-read velocities made Firefox
         need a visibly harder flick for the same carry — but an all-time
         peak also rides a drag that EASES INTO a stop (moves keep
         flowing, so no gap ever resets it) or hesitates for a moment,
         and both throw the list on a gentle release. A flick's peak sits
         inside the window, so the carry is unaffected. Samples older
         than the window are pruned on each move; the lift applies the
         same age-out in gestureUp (a finger that pauses and lifts sends
         no move, so nothing would prune for it there). */
      const vInst = -(e.clientY - panRefY) / Math.max(1, e.timeStamp - panRefT)
      panSamples.push({ t: e.timeStamp, v: vInst })
      while (panSamples.length > 1 && e.timeStamp - panSamples[0].t > PAN_WINDOW_MS)
        panSamples.shift()
      return
    }
    if (dy > 0 && (screenEl()?.scrollTop ?? 0) <= 0) {
      if (pressTimer) {
        clearTimeout(pressTimer)
        pressTimer = null
      }
    } else if (isGecko) {
      /* scroll intent — but on Gecko the prevented touchstart (see
         touchStartBlock) means the native pan never latches: disarming and
         hoping the browser takes over would leave the swipe dead. The app
         pans the screen itself; Chrome disarms and keeps native panning. */
      const screen = screenEl()
      if (pressTimer) {
        clearTimeout(pressTimer)
        pressTimer = null
      }
      panY = e.clientY
      panT = e.timeStamp
      panRefY = e.clientY
      panRefT = e.timeStamp
      panSamples = []
      if (TRACE && screen) traceSc0 = screen.scrollTop
    } else {
      disarmGesture()
    }
  }
  function gestureUp(e: PointerEvent) {
    if (!gestureArmed || e.pointerId !== pressId) return
    if (dragSel) {
      endDrag()
    } else {
      const wasPan = panY != null
      /* release velocity: the peak windowed read over the last
         PAN_WINDOW_MS of the gesture (see gestureMove) — a finger that
         paused, hesitated or eased into a stop has only slow samples in
         that window, so it releases at ~0 (the "slow scroll, hold,
         release throws the list" bug); only a genuine flick keeps its
         carry. The window is applied against the lift's OWN timestamp
         because a finger that pauses and lifts sends no further move —
         the move-side pruning alone would leave stale fast samples in
         the buffer. */
      const v = wasPan ? releaseV(e.timeStamp) : 0
      disarmGesture()
      /* release a pan with the finger's velocity — the fling keeps the
         manual pan feeling native */
      if (isGecko && wasPan) {
        /* reduced motion keeps the direct pan but drops the inertial fling */
        if (!prefersReducedMotion() && Math.abs(v) > 0.08) {
          flingV = Math.max(-FLING_MAX_V, Math.min(FLING_MAX_V, v))
          flingT = 0
          const screen = screenEl()
          if (TRACE && screen) {
            traceSc = screen.scrollTop
            traceV0 = flingV
            flingT0 = performance.now()
          }
          flingRaf = requestAnimationFrame(flingStep)
        }
        return
      }
      /* a prevented touchstart never gets its synthesized click (that's the
         deal GeckoView drives — see touchStartBlock) — so a tap that never
         left the long-press tolerance clicks the anchor under the finger
         here, exactly what the suppressed native click would have done.
         pointercancel is the browser taking the gesture, not a tap.

         ANY link inside a row qualifies, not just the post links: the feed
         row's member name (.nm) is its own anchor to the member's list, and
         a hard-coded a.row-thumb/a.row-text lookup left that one dead on
         Fenix (Chrome's native click survives, so it worked there). The row
         scope keeps a gap tap from reaching the pager or the header, and
         climbing from the topmost hit means the tap lands on whichever link
         the native click would have. */
      if (
        isGecko &&
        e.type === 'pointerup' &&
        Math.hypot(e.clientX - pressX, e.clientY - pressY) <= 12
      ) {
        rowLinkAt(document.elementsFromPoint(pressX, pressY))?.click()
      }
    }
  }
  /* the release read: max |v| among samples within PAN_WINDOW_MS of the
     lift — samples arrive in time order, so scan back and stop at the
     first one outside the window */
  function releaseV(liftT: number): number {
    let v = 0
    for (let i = panSamples.length - 1; i >= 0; i--) {
      const s = panSamples[i]
      if (liftT - s.t > PAN_WINDOW_MS) break
      if (Math.abs(s.v) > Math.abs(v)) v = s.v
    }
    return v
  }
  function touchBlock(ev: TouchEvent) {
    /* Gecko-gated: preventing touchmove marks the touch as page-consumed —
       when Chrome's pending phase disarms and native pan latches late, a
       consumed touch releases WITHOUT a fling (measured via CDP sampler on
       the emulator — the drag scrolled natively, the release did nothing).
       Gecko keeps the blocker: touchstart prevention alone stops the native
       pan from latching, this is belt-and-braces for the PTR wobble. */
    if (gestureArmed && isGecko) ev.preventDefault()
  }
  /* GeckoView (Firefox for Android) claims a held touch for its native
     long-press right around the time the app's own 500ms timer fires: it
     fires contextmenu, then the ENTIRE touch stream goes silent — no
     pointermove, no touchmove, not even pointercancel — so the brush never
     sees a move, and whatever drag remains is native: a downward pull at
     the top edge fires pull-to-refresh and the reload wipes the selection.
     preventDefault() on touchstart is the one lever that keeps the gesture
     page-owned: no native long-press, no PTR, and every pointermove keeps
     flowing (verified on Firefox 160 Android). The price is the synthesized
     click, so gestureUp re-clicks the anchor for taps. Gated to Gecko —
     Chrome/WebView never steal the stream this way (they send
     pointercancel instead, which the gesture already handles), so their
     native clicks stay untouched. Both list views share the .blog-post-row
     class, so one selector serves whichever is mounted. */
  const isGecko = typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent)
  function touchStartBlock(ev: TouchEvent) {
    if (!isGecko) return
    const t = ev.target as HTMLElement
    if (!t.closest?.('.blog-post-row')) return // gaps, pager, header stay native
    if (t.closest('input, button')) return // the checkbox keeps its own click
    /* every row link loses its synthesized click here — gestureUp re-clicks
       whichever one the tap hit (all of them, not just the post links) */
    ev.preventDefault()
  }
  document.addEventListener('touchstart', touchStartBlock, { passive: false })
  /* 20ms reads as a tick everywhere (10 was borderline inaudible); Firefox
     for Android has been seen to drop a timer-context vibration that Chrome
     honors, so a failed call retries once shortly after */
  function haptic() {
    try {
      if (navigator.vibrate(20)) return
      setTimeout(() => {
        try {
          navigator.vibrate(20)
        } catch {}
      }, 50)
    } catch {}
  }
  /* the row under the finger, then every row between it and the previous
     pick — a fast flick must not skip rows */
  function pickAt(x: number, y: number) {
    /* elementsFromPoint (plural): the selection bar overlays the list's
       bottom edge, so the finger's topmost element is often the BAR itself —
       take the first stacked element that belongs to a row instead */
    const el = document
      .elementsFromPoint(x, y)
      .find((n) => n instanceof HTMLElement && n.closest('.blog-post-row')) as HTMLElement | null
    const row = el?.closest('.blog-post-row') as HTMLElement | null
    if (!row) return
    const i = Number(row.dataset.i)
    if (!Number.isFinite(i)) return
    const list = rows()
    const prev = lastDragIdx ?? i
    const lo = Math.min(prev, i)
    const hi = Math.max(prev, i)
    const next = new Set(sel)
    let changed = false
    for (let k = lo; k <= hi; k++) {
      const tok = list[k]
      if (tok != null && !next.has(tok)) {
        next.add(tok)
        changed = true
      }
    }
    if (changed) sel = next
    lastDragIdx = i
  }
  function dragStep() {
    if (!dragSel) return
    dragRaf = requestAnimationFrame(dragStep) // scheduled first — a throw below can't kill the loop
    /* pick against the SETTLED layout of the previous frame: hit-testing in
       the same task as a programmatic scroll races it (null/stale rows) */
    pickAt(dragX, dragY)
    const screen = screenEl()
    if (screen && brushDist > 12) {
      /* auto-scroll only after a real drag (> the long-press tolerance): a
         long-press fired near the top/bottom edge used to scroll on its own
         while the finger sat still */
      const r = screen.getBoundingClientRect()
      const EDGE = 72
      let dy = 0
      if (dragY < r.top + EDGE) dy = -Math.min(14, Math.ceil((r.top + EDGE - dragY) / 5))
      else if (dragY > r.bottom - EDGE) dy = Math.min(14, Math.ceil((dragY - (r.bottom - EDGE)) / 5))
      if (dy) screen.scrollTop += dy // rows slide under the finger; next frame picks them
    }
  }
  function endDrag() {
    dragSel = false
    lastDragIdx = null
    disarmGesture()
    if (dragRaf) {
      cancelAnimationFrame(dragRaf)
      dragRaf = 0
    }
  }
  function clickCapture(e: MouseEvent) {
    if (!suppressClick) return
    suppressClick = false
    e.preventDefault()
    e.stopPropagation()
  }

  /* desktop right-click: per-row mark without entering selection mode.
     Coarse pointers are excluded — their long-press fires contextmenu too,
     and selection already owns that gesture. The view renders the menu
     itself (marking needs the token -> (member, post) mapping it owns);
     this holds the state and the dismissal wiring. */
  let ctx = $state<{ x: number; y: number; token: string; origin: string } | null>(null)
  /* Firefox for Android matches neither (pointer: coarse) nor (pointer:
     fine) — it reports the touch device as neither, which made rowCtx open
     the DESKTOP menu on a touch long-press (Chrome reports coarse=true).
     A device whose primary pointer is not fine but has touch is coarse. */
  const coarsePointer =
    typeof matchMedia === 'function' &&
    (matchMedia('(pointer: coarse)').matches ||
      (!matchMedia('(pointer: fine)').matches && navigator.maxTouchPoints > 0))
  function openCtx(e: MouseEvent, token: string) {
    e.preventDefault() // touch long-press: selection owns it; desktop: our menu
    if (coarsePointer) return
    const x = Math.min(e.clientX, window.innerWidth - 190)
    const y = Math.min(e.clientY, window.innerHeight - 130)
    /* grow from the pointer corner; flip to the clamped edge corner when the
       menu would spill past the right/bottom viewport edge */
    const origin = `${y < e.clientY ? 'bottom' : 'top'} ${x < e.clientX ? 'right' : 'left'}`
    ctx = { x, y, token, origin }
  }
  function closeCtx() {
    ctx = null
  }
  $effect(() => {
    if (!ctx) return
    const close = () => (ctx = null)
    window.addEventListener('click', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  })

  const pageAllSelected = $derived(!!rows().length && rows().every((t) => sel.has(t)))
  function togglePageSel() {
    const list = rows()
    if (!list.length) return
    sel = pageAllSelected ? new Set([...sel].filter((x) => !list.includes(x))) : new Set([...sel, ...list])
    lastSelIdx = null
  }

  /* teardown: the document-level touchstart blocker lives for the
     component's whole life, so the view calls destroy() from onDestroy */
  function destroy() {
    document.removeEventListener('touchstart', touchStartBlock)
    endDrag()
    if (flingRaf) {
      cancelAnimationFrame(flingRaf)
      flingRaf = 0
    }
  }

  return {
    /* reactive state — read via getters so templates track the $state */
    get sel() {
      return sel
    },
    get selMode() {
      return selMode
    },
    get pageAllSelected() {
      return pageAllSelected
    },
    get ctx() {
      return ctx
    },
    get flingInfo() {
      return flingInfo
    },
    get traceEnabled() {
      return TRACE
    },
    inPreview,
    setHover: (i: number) => (hoverIdx = i),
    clearHover: (i: number) => hoverIdx === i && (hoverIdx = null),
    rowClick,
    checkClick,
    pressStart,
    areaPress,
    clickCapture,
    select,
    clearSel,
    resetAnchor,
    togglePageSel,
    openCtx,
    closeCtx,
    destroy,
  }
}
