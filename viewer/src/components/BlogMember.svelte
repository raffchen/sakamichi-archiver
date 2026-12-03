<script lang="ts">
  /* one member's blog post list — thumbnail cards like the app: square thumb
     left, pink title, two-line lead, stamp bottom-right. Paginated: 25 posts
     per page, first/prev/numbered/next/last pager at the bottom (server
     slices via ?limit/?offset). The numbered window adapts to the column
     the way the card grids pick their column count: 3 numbers at the
     430px floor, 5 up to tablet-wide, 7 beyond — and below ~560px the row
     also compacts (smaller circles, tighter gaps) so it fits without
     spilling under the scrollbar's grab band. The page is baked into the
     URL as #/blog/<key>?p=<n> (bare = page 1) so links to a specific page
     are shareable. */
  import type { Archive, BlogEntry } from '../lib/types'
  import { BLOG_PER_PAGE, back, markBlogHashReplace, toggleTheme, ui, type MemberSort } from '../lib/store.svelte'
  import { blogHash } from '../lib/blog-hash'
  import {
    blogProgress,
    blogReadCount,
    blogUnreadCount,
    findOldestUnreadBlogPost,
    isBlogRead,
    markAllBlogRead,
    markBlogRead,
    markBlogUnread,
  } from '../lib/blogRead.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import BlogPager from './BlogPager.svelte'
  import { fmtBlogStamp } from '../lib/format'
  import { icon } from '../lib/icons'
  import { onDestroy } from 'svelte'

  let { archive }: { archive: Archive } = $props()

  const PER_PAGE = BLOG_PER_PAGE // shared so back-from-post computes the same page size

  const key = $derived(ui.blogMember!)
  const info = $derived(archive.blogs?.members.find((b) => b.key === key) ?? null)
  const memberName = $derived(info?.name ?? key.replace(/_/g, ' '))

  /* the ⇅ menu: newest-first (the official app's order) or oldest-first */
  const sortOptions: { id: MemberSort; label: string }[] = [
    { id: 'latest', label: 'Newest first' },
    { id: 'oldest', label: 'Oldest first' },
  ]
  let menuOpen = $state(false)
  function pickSort(id: MemberSort) {
    if (id !== ui.blogMemberSort) {
      ui.blogMemberSort = id
      ui.blogPage = 1 // the page numbers name a different ordering now
      markBlogHashReplace() // a sort flip is a view adjustment — Back skips it
    }
    menuOpen = false
  }
  /* the row links carry THIS list's context (sort + page) in the post URL,
     so the post's prev/next chain and back target derive from the address */
  const postHref = (id: string | number) =>
    blogHash({ ...ui, blogPost: Number(id), blogPostFrom: null })

  let entries = $state<BlogEntry[] | null>(null)
  let total = $state(0)
  let error = $state('')
  let colW = $state(0) // .col width — picks the numbered-window size

  /* read/unread: unread dot (or an in-progress % chip) on each row; the
     strip below the search bar carries the member's overall progress and
     the mark-all seed (lib/blogRead.svelte holds the state + rules) */
  const readCount = $derived(blogReadCount(key, total))
  const unreadCount = $derived(blogUnreadCount(key, total))
  function markAll() {
    if (confirm(`Mark all ${total} of ${memberName}'s posts as read?`)) markAllBlogRead(key)
  }

  /* ---- first-unread jump ----
     "First unread" walks the member's list oldest-first until it hits a
     post the user hasn't read — the OLDEST unread, wherever it sits: read
     streaks, mark-all wildcards, and in-progress chips on newer posts don't
     move the target (in-progress posts aren't in the read set, so a
     half-read post still wins if it's the oldest one). The hit's position
     is in ASCENDING order, so the jump flips the list's sort to
     oldest-first — a view adjustment Back skips, like the ⇅ toggle — and
     lands on the page holding the post; the fetch effect then loads that
     page and the row is scrolled into view and flashed (jumpFlash below). */
  let jumpBusy = $state(false)
  let jumpToken = 0 // a second click or a member leave invalidates the walk
  let jumpTarget = $state<number | null>(null) // post id to scroll to + flash
  let jumpFlash = $state<number | null>(null)

  async function jumpToOldestUnread() {
    if (jumpBusy || !total) return
    const token = ++jumpToken
    jumpBusy = true
    try {
      const hit = await findOldestUnreadBlogPost(key, (offset, limit) =>
        fetch(
          `/api/blog/${encodeURIComponent(key)}?order=asc&limit=${limit}&offset=${offset}`,
        ).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return r.json() as Promise<{ entries: BlogEntry[] }>
        }).then((d) => d.entries),
      )
      if (token !== jumpToken) return // superseded while walking
      if (!hit) return // everything read since the strip was drawn
      if (ui.blogMemberSort !== 'oldest') markBlogHashReplace()
      ui.blogMemberSort = 'oldest'
      ui.blogPage = Math.floor(hit.index / PER_PAGE) + 1
      jumpTarget = Number(hit.id)
      /* if the target never lands on screen (post deleted server-side,
         fetch failure on the jumped-to page), stop holding a scroll target */
      setTimeout(() => {
        if (jumpTarget === Number(hit.id)) jumpTarget = null
      }, 10_000)
    } catch (e) {
      console.error('first-unread walk failed:', e)
    } finally {
      if (token === jumpToken) jumpBusy = false
    }
  }

  /* when the target's page is on screen, scroll the row into view and flash
     it — watching `entries` covers both the already-loaded page and the
     fetch the sort/page change just triggered */
  $effect(() => {
    const t = jumpTarget
    if (t == null || !entries || !entries.some((e) => Number(e.id) === t)) return
    jumpTarget = null
    requestAnimationFrame(() =>
      screen?.querySelector(`[data-id="${t}"]`)?.scrollIntoView({ block: 'center' }),
    )
    jumpFlash = t
    setTimeout(() => {
      if (jumpFlash === t) jumpFlash = null
    }, 2000)
  })

  /* ---- selection mode (mobile long-press ⇄ desktop checkbox) ----------
     One selection state, two entries: LONG-PRESS a row (touch, the app
     pattern) or click a row's hover CHECKBOX (the mail-app pattern) to
     start selecting; taps then toggle rows, shift-check selects a RANGE in
     the list's current order, and a bottom action bar marks the whole
     selection read/unread in one batch (each mark is an op — readSync
     coalesces them into a single POST). Desktop right-click offers the
     same per-row mark without entering selection at all. Selection is
     session-local for THIS member: it survives paging (sweep several
     pages) but never leaves the member, and it never touches the URL.
     Rows keep their unread dot / % chip while selected — selection and
     read state are independent signals. */
  let sel = $state<Set<number>>(new Set())
  let lastSelIdx = $state<number | null>(null) // shift-range anchor (per page's order)
  const selMode = $derived(sel.size > 0)
  /* a drag (or its listeners) must not outlive the component — leaving the
     member mid-brush tears the gesture down with it */
  $effect(() => () => endDrag())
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
  function toggleSel(id: number) {
    const next = new Set(sel)
    if (!next.delete(id)) next.add(id)
    sel = next
  }
  /* a fresh member starts with no selection — the effect tracks ONLY the
     member key, so paging and sorting keep the selection alive */
  $effect(() => {
    void key
    sel = new Set()
    lastSelIdx = null
  })

  /* checkbox click = toggle; +shift = the whole range between the anchor
     row and this one, set to the clicked checkbox's new state */
  function checkClick(e: MouseEvent, id: number, idx: number) {
    const checked = (e.currentTarget as HTMLInputElement).checked
    if (e.shiftKey && lastSelIdx != null && entries) {
      const lo = Math.min(lastSelIdx, idx)
      const hi = Math.max(lastSelIdx, idx)
      const next = new Set(sel)
      for (let i2 = lo; i2 <= hi; i2++) {
        const eid = Number(entries[i2].id)
        if (checked) next.add(eid)
        else next.delete(eid)
      }
      sel = next
    } else {
      sel = checked ? new Set([...sel, id]) : new Set([...sel].filter((x) => x !== id))
    }
    lastSelIdx = idx
  }

  /* row taps toggle while selecting (ctrl/cmd-click still opens a new tab).
     SHIFT-click on a row never opens the post — it range-selects like a
     shift-check: from the anchor row (the last selection click; the top of
     the page when there is none) through this row, ADDING to the selection
     (no anchored removal — that's the checkbox's job), entering selection
     mode when needed. */
  function rowClick(e: MouseEvent, id: number, idx: number) {
    if (e.ctrlKey || e.metaKey || e.button !== 0) return
    if (e.shiftKey) {
      e.preventDefault()
      const lo = Math.min(lastSelIdx ?? 0, idx)
      const hi = Math.max(lastSelIdx ?? 0, idx)
      const next = new Set(sel)
      if (entries) for (let i2 = lo; i2 <= hi; i2++) next.add(Number(entries[i2].id))
      sel = next
      lastSelIdx = idx
      return
    }
    if (!selMode) return
    e.preventDefault()
    toggleSel(id)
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
  let panPeakV = 0
  let panLastT = 0
  let flingV = 0
  let flingT = 0
  let flingRaf = 0
  /* ?flingtrace: dev overlay for tuning — records the fling and prints v0 /
     distance / duration / implied deceleration on screen (the Firefox console
     is unreachable on-device) — compare against tools/measure-fling.mjs,
     which reads Chrome's native fling the same way */
  const TRACE =
    typeof location !== 'undefined' && new URLSearchParams(location.search).has('flingtrace')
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
  function flingStep(t: number) {
    flingRaf = 0
    const dt = flingT ? Math.min(64, t - flingT) : 16
    flingT = t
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
  function pressStart(e: PointerEvent, id: number) {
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
      if (!sel.has(id)) sel = new Set([...sel, id])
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
      /* the fling rides the PEAK windowed velocity, not the last span:
         Chrome's tracker reads the stream's peak (~1.7x our tail read on
         eased injections — measured via measure-fling), so tail-read
         velocities made Firefox need a visibly harder flick for the same
         carry. A pause > 250ms resets the peak — a stopped finger still
         releases at zero. */
      if (e.timeStamp - panLastT > 250) panPeakV = 0
      const vInst = -(e.clientY - panRefY) / Math.max(1, e.timeStamp - panRefT)
      if (Math.abs(vInst) > Math.abs(panPeakV)) panPeakV = vInst
      panLastT = e.timeStamp
      return
    }
    if (dy > 0 && (screen?.scrollTop ?? 0) <= 0) {
      if (pressTimer) {
        clearTimeout(pressTimer)
        pressTimer = null
      }
    } else if (isGecko) {
      /* scroll intent — but on Gecko the prevented touchstart (see
         touchStartBlock) means the native pan never latches: disarming and
         hoping the browser takes over would leave the swipe dead. The app
         pans the screen itself; Chrome disarms and keeps native panning. */
      if (pressTimer) {
        clearTimeout(pressTimer)
        pressTimer = null
      }
      panY = e.clientY
      panT = e.timeStamp
      panRefY = e.clientY
      panRefT = e.timeStamp
      panPeakV = 0
      panLastT = e.timeStamp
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
      /* release velocity: the gesture's peak windowed read (see
         gestureMove) — a finger that paused releases at ~0 */
      const v = wasPan ? panPeakV : 0
      disarmGesture()
      /* release a pan with the finger's velocity — the fling keeps the
         manual pan feeling native */
      if (isGecko && wasPan) {
        if (Math.abs(v) > 0.08) {
          flingV = Math.max(-FLING_MAX_V, Math.min(FLING_MAX_V, v))
          flingT = 0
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
         pointercancel is the browser taking the gesture, not a tap. */
      if (
        isGecko &&
        e.type === 'pointerup' &&
        Math.hypot(e.clientX - pressX, e.clientY - pressY) <= 12
      ) {
        const el = document
          .elementsFromPoint(pressX, pressY)
          .find(
            (n) => n instanceof HTMLElement && n.closest('a.row-thumb, a.row-text'),
          ) as HTMLAnchorElement | null
        el?.click()
      }
    }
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
     native clicks stay untouched. */
  const isGecko = typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent)
  function touchStartBlock(ev: TouchEvent) {
    if (!isGecko) return
    const t = ev.target as HTMLElement
    if (!t.closest?.('.blog-post-row')) return // gaps, pager, header stay native
    if (t.closest('input, button')) return // the checkbox keeps its own click
    ev.preventDefault()
  }
  document.addEventListener('touchstart', touchStartBlock, { passive: false })
  onDestroy(() => {
    document.removeEventListener('touchstart', touchStartBlock)
    if (flingRaf) cancelAnimationFrame(flingRaf)
  })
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
    if (!row || !entries) return
    const i = Number(row.dataset.i)
    if (!Number.isFinite(i)) return
    const prev = lastDragIdx ?? i
    const lo = Math.min(prev, i)
    const hi = Math.max(prev, i)
    const next = new Set(sel)
    let changed = false
    for (let k = lo; k <= hi; k++) {
      const eid = Number(entries[k]?.id)
      if (Number.isFinite(eid) && !next.has(eid)) {
        next.add(eid)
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
    const el = screen
    if (el && brushDist > 12) {
      /* auto-scroll only after a real drag (> the long-press tolerance): a
         long-press fired near the top/bottom edge used to scroll on its own
         while the finger sat still */
      const r = el.getBoundingClientRect()
      const EDGE = 72
      let dy = 0
      if (dragY < r.top + EDGE) dy = -Math.min(14, Math.ceil((r.top + EDGE - dragY) / 5))
      else if (dragY > r.bottom - EDGE) dy = Math.min(14, Math.ceil((dragY - (r.bottom - EDGE)) / 5))
      if (dy) el.scrollTop += dy // rows slide under the finger; next frame picks them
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
     and selection already owns that gesture. */
  let ctx = $state<{ x: number; y: number; id: number } | null>(null)
  /* Firefox for Android matches neither (pointer: coarse) nor (pointer:
     fine) — it reports the touch device as neither, which made rowCtx open
     the DESKTOP menu on a touch long-press (Chrome reports coarse=true).
     A device whose primary pointer is not fine but has touch is coarse. */
  const coarsePointer =
    typeof matchMedia === 'function' &&
    (matchMedia('(pointer: coarse)').matches ||
      (!matchMedia('(pointer: fine)').matches && navigator.maxTouchPoints > 0))
  function rowCtx(e: MouseEvent, id: number) {
    e.preventDefault() // touch long-press: selection owns it; desktop: our menu
    if (coarsePointer) return
    ctx = {
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 130),
      id,
    }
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
  function ctxMark() {
    if (!ctx) return
    if (isBlogRead(key, ctx.id)) markBlogUnread(key, ctx.id)
    else markBlogRead(key, ctx.id)
    ctx = null
  }
  function ctxSelect() {
    if (!ctx) return
    sel = new Set([...sel, ctx.id])
    ctx = null
  }

  const pageAllSelected = $derived(
    !!entries?.length && entries.every((e) => sel.has(Number(e.id))),
  )
  function togglePageSel() {
    if (!entries?.length) return
    const ids = entries.map((e) => Number(e.id))
    sel = pageAllSelected
      ? new Set([...sel].filter((x) => !ids.includes(x)))
      : new Set([...sel, ...ids])
    lastSelIdx = null
  }
  function markSel(read: boolean) {
    for (const id of sel) read ? markBlogRead(key, id) : markBlogUnread(key, id)
    clearSel()
  }

  const pages = $derived(Math.max(1, Math.ceil(total / PER_PAGE)))
  /* "Showing 1-25 of N blogs" strip under the search bar */
  const countStart = $derived((ui.blogPage - 1) * PER_PAGE + 1)
  const countEnd = $derived(Math.min(ui.blogPage * PER_PAGE, total))

  let screen = $state<HTMLElement | null>(null)
  $effect(() => {
    const k = key
    const pg = ui.blogPage
    const order = ui.blogMemberSort
    screen?.scrollTo(0, 0) // a page change lands at the top, like a fresh tap
    entries = null
    error = ''
    fetch(
      `/api/blog/${encodeURIComponent(k)}?limit=${PER_PAGE}&offset=${(pg - 1) * PER_PAGE}` +
        (order === 'oldest' ? '&order=asc' : ''),
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entries: BlogEntry[]; total: number }) => {
        if (k !== ui.blogMember || order !== ui.blogMemberSort) return // raced
        entries = d.entries
        total = d.total
        lastSelIdx = null // a new page is a new range anchor
        hoverIdx = null // and the old page's hovered row is gone
      })
      .catch((e) => {
        if (k === ui.blogMember && order === ui.blogMemberSort) error = String(e)
      })
  })

  /* post rows are real <a href> anchors — middle-/ctrl-click opens the post
     in a new tab; a plain click is just the hash navigation */</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key !== 'Escape') return
    menuOpen = false
    ctx = null
    clearSel() // Esc leaves selection mode, like every mail app
  }}
/>

<header class="head">
  <button class="ic back" aria-label="back" onclick={() => back(null)}>
    <i class="fa-solid fa-chevron-left"></i>
  </button>
  <!-- the name links the list's first page (jump home from a deep page);
       real anchor, so middle-/ctrl-click opens the list in a new tab too -->
  <h1>
    <a class="head-name" href={`#/blog/${encodeURIComponent(key)}`}>{memberName}</a>
  </h1>
  <button class="ic" aria-label="sort" onclick={() => (menuOpen = !menuOpen)}>
    {@html icon('sort')}
  </button>
  {#if menuOpen}
    <button class="menu-backdrop" aria-label="close menu" onclick={() => (menuOpen = false)}></button>
    <div class="blog-sort-menu" role="menu">
      {#each sortOptions as o (o.id)}
        <button role="menuitem" class:on={ui.blogMemberSort === o.id} onclick={() => pickSort(o.id)}>
          <span>{o.label}</span>
          {#if ui.blogMemberSort === o.id}{@html icon('check')}{/if}
        </button>
      {/each}
    </div>
  {/if}
  <!-- dark-mode toggle in the trailing slot — keeps the title centered, and
       the theme is reachable on every blog screen -->
  <button
    class="ic"
    aria-label={ui.theme === 'dark' ? 'ライトモード / light mode' : 'ダークモード / dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
</header>

<div class="searchbar">
  <input
    type="search"
    placeholder={`Search ${memberName}'s blog posts`}
    aria-label={`Search ${memberName}'s blog posts`}
    value={ui.query}
    onfocus={() => {
      ui.blogMember = key
      ui.searchScope = 'blog-member'
      ui.view = 'search'
    }}
    onkeydown={(e) =>
      e.key === 'Enter' && ((ui.blogMember = key), (ui.searchScope = 'blog-member'), (ui.view = 'search'))}
    oninput={(e) => (ui.query = e.currentTarget.value)}
  />
</div>

{#if entries && total > 0}
  <div class="blog-count blog-count-strip">
    <span>Showing {countStart}-{countEnd} of {total} blogs</span>
    <span class="rd-progress" title="{readCount} of {total} read">
      {#if unreadCount > 0}{unreadCount} unread ·{/if} {readCount}/{total} read
    </span>
    {#if unreadCount > 0}
      <!-- the two actions sit together as ONE flex child: the strip is
           space-between, so two loose buttons would be pinned to opposite
           ends with the whole gap between them -->
      <span class="mark-actions">
        <button class="mark-all" disabled={jumpBusy} onclick={jumpToOldestUnread}>
          {jumpBusy ? 'Looking…' : 'First unread'}
        </button>
        <button class="mark-all" onclick={markAll}>Mark all read</button>
      </span>
    {/if}
  </div>
{/if}

<div class="screen" bind:this={screen}>
  {#if TRACE}
    <div
      style="position:fixed;top:8px;left:50%;translate:-50% 0;z-index:999;background:#000c;color:#5f5;font:12px/1.5 monospace;padding:6px 10px;white-space:pre;pointer-events:none;border-radius:4px"
    >
      {flingInfo || 'flingtrace on'}
    </div>
  {/if}
  <div class="col blog-member" class:selmode={selMode} bind:clientWidth={colW}>
    <Scrollbar />
  {#if error}
    <div class="muted-note">読み込み失敗 / {error}</div>
  {:else if !entries}
    <div class="muted-note">読み込み中…</div>
  {:else}
    {#each entries as e, i (e.id)}
      <!-- split-anchor row (same layout the feed uses) so the checkbox can
           live OUTSIDE the links: a plain click opens the post, a checkbox
           click selects, a row tap toggles while selecting, long-press
           enters selection, right-click offers a per-row mark -->
      <div
        class="blog-post-row"
        role="presentation"
        data-i={i}
        data-id={Number(e.id)}
        class:sel={sel.has(Number(e.id))}
        class:range={inPreview(i)}
        class:unread={!isBlogRead(key, e.id)}
        class:flash={jumpFlash === Number(e.id)}
        onpointerenter={() => (hoverIdx = i)}
        onpointerleave={() => hoverIdx === i && (hoverIdx = null)}
        onpointerdown={(ev) => pressStart(ev, Number(e.id))}
        onclickcapture={clickCapture}
        oncontextmenu={(ev) => rowCtx(ev, Number(e.id))}
      >
        <input
          type="checkbox"
          class="row-check"
          checked={sel.has(Number(e.id))}
          aria-label="Select this post"
          onclick={(ev) => checkClick(ev, Number(e.id), i)}
        />
        {#if !isBlogRead(key, e.id)}
          {@const pr = blogProgress(key, e.id)}
          {#if pr != null}
            <span class="rd-chip" title="{Math.round(pr)}% read">{Math.round(pr)}%</span>
          {:else}
            <span class="rd-dot" aria-label="unread"></span>
          {/if}
        {/if}
        <a class="row-thumb" href={postHref(e.id)} onclick={(ev) => rowClick(ev, Number(e.id), i)}>
          {#if e.thumbnail}
            <!-- thumb = server-generated square crop; the full file is the
                 fallback (e.g. --no-thumbs builds) and stays the lightbox src -->
            <img
              src={e.thumb ??
                (info?.site
                  ? `/media/${info.site}/blogs/${encodeURIComponent(key)}/blog/${e.thumbnail}`
                  : `/media/blogs/${encodeURIComponent(key)}/blog/${e.thumbnail}`)}
              loading="lazy"
              alt=""
              draggable="false"
            />
          {:else}
            <div class="ph"></div>
          {/if}
        </a>
        <a class="row-text" href={postHref(e.id)} onclick={(ev) => rowClick(ev, Number(e.id), i)}>
          <span class="tx">
            <span class="ttl">{e.title || '(無題)'}</span>
            <span class="lead">{e.lead ?? ''}</span>
            <span class="dt">{fmtBlogStamp(e.at)}</span>
          </span>
        </a>
      </div>
    {/each}
    <BlogPager bind:page={ui.blogPage} {pages} {colW} />
  {/if}
  </div>
</div>

{#if sel.size > 0}
  <!-- the selection action bar: sits above the tab bar like the gallery's
       voice player; Esc or ✕ leaves selection without touching anything -->
  <div class="sel-bar" role="toolbar" aria-label="selection actions">
    <span class="sel-count">{sel.size} selected</span>
    <button class="sel-btn" onclick={togglePageSel}>
      {pageAllSelected ? 'Unselect page' : 'Select page'}
    </button>
    <button class="sel-btn primary" onclick={() => markSel(true)}>Mark read</button>
    <button class="sel-btn" onclick={() => markSel(false)}>Mark unread</button>
    <button class="sel-x" aria-label="cancel selection" onclick={clearSel}>
      <i class="fa-solid fa-xmark"></i>
    </button>
  </div>
{/if}

{#if ctx}
  <!-- desktop right-click menu: flip one post without entering selection -->
  <div
    class="row-ctx"
    role="menu"
    style:left="{ctx.x}px"
    style:top="{ctx.y}px"
  >
    <button role="menuitem" onclick={ctxMark}>
      <span>{isBlogRead(key, ctx.id) ? 'Mark unread' : 'Mark read'}</span>
    </button>
    <button role="menuitem" onclick={ctxSelect}>
      <span>Select</span>
    </button>
  </div>
{/if}