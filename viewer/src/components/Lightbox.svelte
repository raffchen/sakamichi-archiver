<script lang="ts">
  import { fade } from 'svelte/transition'
  import { onDestroy, onMount } from 'svelte'
  import { keynav, noPageZoom, scrollFocus } from '../lib/actions'
  import { dialog } from '../lib/dialog'
  import { closeLightbox, claimMedia, releaseMedia, lightbox, stepLightbox } from '../lib/store.svelte'
  import { motionDuration, prefersReducedMotion } from '../lib/motion.svelte'
  import { fmtDur, fmtFull } from '../lib/format'
  import { icon } from '../lib/icons'
  import { loadVolume, saveVolume, loadPosition, savePosition, clearPosition } from '../lib/mediaPersist'
  import { expandReaderName } from '../lib/readerName'
  import Scrollbar from './Scrollbar.svelte'

  const m = $derived(lightbox.items[lightbox.i])
  const n = $derived(lightbox.items.length)
  /* message captions keep %%% in the archive; blog captions are already literal */
  const caption = $derived(
    lightbox.kind === 'message' ? expandReaderName(m?.text) : (m?.text ?? ''),
  )
  /* announced by the live region on every slide change (the visible header
     is plain text; a focus move alone wouldn't say the item changed) */
  const statusText = $derived(
    m ? `${lightbox.i + 1} / ${n} · ${m.type} · ${fmtFull(m.at)}` : `${lightbox.i + 1} / ${n}`,
  )

  /* The media strip is a carousel of up to three slides — previous, current,
     next — that follows the finger 1:1 while dragging (Twitter/X style) and
     settles onto the nearest slide on release. Arrows and keyboard ride the
     same settle animation, so every entry point looks identical. */

  /* neighbours of the current index, keeping their absolute index k so each
     slide can be placed at (k - i) * 100% of the track */
  const slides = $derived.by(() => {
    const out: { it: (typeof lightbox.items)[number]; k: number }[] = []
    for (let k = Math.max(0, lightbox.i - 1); k <= Math.min(n - 1, lightbox.i + 1); k++) {
      out.push({ it: lightbox.items[k], k })
    }
    return out
  })

  /* the track's own width — NOT the body's: slide offsets are percentages of
     the track (body minus the 8px side padding), so the settle target must be
     in the same units or the spring overshoots before the index flip */
  let bodyW = $state(0)
  let dragPx = $state(0) /* finger offset from the current slide, px */
  let settling = $state(false) /* the track is animating to its target */

  /* 4.4: commit the slide on the track's own transform transitionend, with a
     safety fallback longer than the 260ms CSS transition. A token guards each
     settle so transitionend and the fallback can never both flip the index;
     rapid steps are queued and replay one per settle after a frame so Svelte
     renders the new neighbours before the next slide animates. */
  const SETTLE_FALLBACK_MS = 400
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let settleToken = 0
  let pendingSteps: number[] = []
  let queueRaf = 0

  /* a programmatic step (arrow chip / keyboard): animate the track a full
     slide over, then flip the index underneath — visually identical to a
     committed drag, and clamped ends do nothing */
  function step(d: number) {
    if (settling) {
      pendingSteps.push(d)
      return
    }
    if (d < 0 ? lightbox.i === 0 : lightbox.i === n - 1) return
    beginSettle(-d * bodyW)
  }

  function beginSettle(target: number) {
    if (prefersReducedMotion()) {
      /* no carousel animation: park the track and flip the index now */
      dragPx = target
      flip()
      return
    }
    clearTimeout(settleTimer)
    settleTimer = undefined
    const token = ++settleToken
    settling = true
    dragPx = target
    settleTimer = setTimeout(() => {
      settleTimer = undefined
      finishSettle(token)
    }, SETTLE_FALLBACK_MS)
  }

  function onTrackTransitionEnd(e: TransitionEvent) {
    if (
      !settling ||
      !lightbox.open ||
      e.target !== trackEl ||
      e.propertyName !== 'transform'
    )
      return
    finishSettle(settleToken)
  }

  function finishSettle(token: number) {
    if (!settling || !lightbox.open || token !== settleToken) return
    clearTimeout(settleTimer)
    settleTimer = undefined
    flip()
    scheduleQueuedStep()
  }

  /* wait one frame after a flip so Svelte has rendered the new neighbour
     slides and reset dragPx = 0 before starting the next queued settle */
  function scheduleQueuedStep() {
    if (queueRaf || !pendingSteps.length || !lightbox.open) return
    queueRaf = requestAnimationFrame(() => {
      queueRaf = 0
      if (!lightbox.open) {
        pendingSteps.length = 0
        return
      }
      while (pendingSteps.length) {
        const d = pendingSteps.shift()!
        if (d < 0 ? lightbox.i === 0 : lightbox.i === n - 1) continue
        beginSettle(-d * bodyW)
        if (settling) return
      }
    })
  }

  function cleanupSettle() {
    clearTimeout(settleTimer)
    settleTimer = undefined
    if (queueRaf) {
      cancelAnimationFrame(queueRaf)
      queueRaf = 0
    }
    pendingSteps.length = 0
    settleToken++
  }

  /* closing or unmounting mid-settle must never mutate the store */
  $effect(() => {
    if (!lightbox.open) {
      cleanupSettle()
      settling = false
      dragPx = 0
    }
  })

  /* the settle animation ends here: with the track now parked one full slide
     over, swapping i (and zeroing the offset) recomputes every slide's
     position to the exact same pixels — no visible jump */
  function flip() {
    const d = Math.round(-dragPx / bodyW)
    settling = false
    dragPx = 0
    if (d) stepLightbox(d)
  }

  /* touch drag — vertical drags stay with the caption scroll, and touches
     that begin on a button/link never drag the track. Videos DO drag, except
     over their own controls strip (bottom edge of the element): that area is
     the seek bar, and horizontal drags there must keep seeking while the
     controls are shown (they hide with the lightbox chrome). While zoomed
     a one-finger drag on the image pans it instead of swiping (slides change
     only when fit); two fingers pinch-zoom with the midpoint's content
     pinned; a quick tap pairs with the previous one into a double-tap
     (fit ↔ 2× fit, centered on the tap — same geometry as the mouse). */
  let mode: '' | 'x' | 'y' | 'dismiss' | 'pan' | 'pinch' = ''
  let startX = 0
  let startY = 0
  let lastX = 0
  let lastT = 0
  let vel = 0 /* px/ms, for flick detection */
  let tapMoved = 0 /* furthest finger travel since touchstart — tap eligibility */
  let panZx0 = 0
  let panZy0 = 0
  let pinchD0 = 0
  let pinchScale0 = 1
  let pinchRaw = 1 /* undamped scale, settles on release */
  let pinchCx = 0.5 /* content fraction under the pinch midpoint */
  let pinchCy = 0.5
  let lastTapT = 0
  let lastTapX = 0
  let lastTapY = 0

  /* touch chrome + swipe-down dismiss (2.3): a single tap toggles the header/
     caption/arrows, while a downward drag on a fitted picture moves the
     content and fades the backdrop; past ~100px (or a downward flick) it
     closes, otherwise it springs back. */
  let chromeVisible = $state(true)
  /* Touch devices get a lightbox-owned video control bar instead of the
     native `<video controls>` UI: mobile browsers auto-hide native controls
     independently of the lightbox chrome (and Firefox Android never paints
     them until a tap), which desyncs the two layers and also swallows the
     picture taps that toggle the chrome. Desktop keeps native controls. */
  const touchUi =
    typeof matchMedia === 'function' &&
    (matchMedia('(hover: none), (pointer: coarse)').matches ||
      (!matchMedia('(pointer: fine)').matches &&
        typeof navigator !== 'undefined' &&
        navigator.maxTouchPoints > 0))
  type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void }
  let vidPlaying = $state(false)
  let vidCur = $state(0)
  let vidDur = $state(0)
  let vidFullscreen = $state(false)
  const vidTotal = $derived(vidDur || (m?.type === 'video' ? (m.dur ?? 0) : 0))
  let dismissY = $state(0)
  let dismissAnim = $state(false)
  let canDismiss = false
  let dragStartY = 0
  let lastY = 0
  let velY = 0
  let tapTimer: ReturnType<typeof setTimeout> | undefined
  let dismissTimer: ReturnType<typeof setTimeout> | undefined
  const lbStyle = $derived.by(() => {
    const p = Math.min(1, dismissY / 260)
    return `--lb-dy:${dismissY}px;--lb-fade:${(1 - p * 0.85).toFixed(3)};--lb-chrome-opacity:${(1 - p * 0.8).toFixed(3)};`
  })

  function clearTapTimer() {
    clearTimeout(tapTimer)
    tapTimer = undefined
  }
  function toggleChrome() {
    if (chromeVisible) {
      const active = document.activeElement as HTMLElement | null
      if (active && lbEl?.contains(active)) lbEl?.focus({ preventScroll: true })
    }
    chromeVisible = !chromeVisible
  }
  function toggleVideoPlay() {
    const el = mediaEl
    if (!el) return
    if (el.paused) void el.play().catch(() => {})
    else el.pause()
  }
  function toggleVideoMute() {
    if (vidMuted) {
      lbMuted = false
      if (lbVol === 0) lbVol = 0.8
    } else {
      lbMuted = true
    }
  }
  function toggleVideoFullscreen() {
    const el = mediaEl
    if (!el) return
    if (document.fullscreenElement === el) {
      if (document.exitFullscreen) void document.exitFullscreen().catch(() => {})
      return
    }
    const ios = el as IosVideo
    if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => ios.webkitEnterFullscreen?.())
    } else {
      ios.webkitEnterFullscreen?.()
    }
  }
  function onFullscreenChange() {
    vidFullscreen = document.fullscreenElement === mediaEl
  }
  function snapBackDismiss() {
    clearTimeout(dismissTimer)
    if (prefersReducedMotion() || dismissY === 0) {
      dismissY = 0
      dismissAnim = false
      return
    }
    dismissAnim = true
    dismissY = 0
    dismissTimer = setTimeout(() => {
      dismissTimer = undefined
      dismissAnim = false
    }, 220)
  }
  function dismissOut() {
    clearTimeout(dismissTimer)
    if (prefersReducedMotion()) {
      dismissY = 0
      closeLightbox({ morph: false })
      return
    }
    dismissAnim = true
    dismissY = Math.max(window.innerHeight * 0.45, 280)
    dismissTimer = setTimeout(() => {
      dismissTimer = undefined
      closeLightbox({ morph: false })
    }, 190)
  }

  onDestroy(() => {
    clearTapTimer()
    clearTimeout(dismissTimer)
    clearTimeout(zoomAnimTimer)
    cleanupSettle()
  })

  function startPinch(e: TouchEvent) {
    const a = e.touches[0]
    const b = e.touches[1]
    const tr = trackEl?.getBoundingClientRect()
    if (!tr || !a || !b) return
    pinchD0 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    if (!pinchD0) return
    const img = curImgEl
    if (!img) return
    const ir = img.getBoundingClientRect() /* includes any current transform */
    const mx = (a.clientX + b.clientX) / 2 - tr.left
    const my = (a.clientY + b.clientY) / 2 - tr.top
    pinchCx = (mx - (ir.left - tr.left)) / ir.width
    pinchCy = (my - (ir.top - tr.top)) / ir.height
    pinchScale0 = scale
    pinchRaw = scale
    zoomAnim = false
    dragPx = 0 /* a second finger mid-swipe cancels the swipe */
    mode = 'pinch'
  }

  function noteTap(e: TouchEvent) {
    const t = e.changedTouches[0]
    if (!t) return
    const target = e.target as HTMLElement | null
    /* a tap on a video's picture surface toggles the lightbox chrome (which
       carries the native controls with it); videos have no double-tap zoom,
       so the toggle is immediate. The controls strip is reserved in
       onTouchStart while the controls are shown. */
    if (target?.closest?.('.lb-media video')) {
      toggleChrome()
      return
    }
    if (!target?.closest?.('.lb-media img')) return
    const now = performance.now()
    if (now - lastTapT < 300 && Math.hypot(t.clientX - lastTapX, t.clientY - lastTapY) < 30) {
      clearTapTimer()
      lastTapT = 0
      /* fit → 2× fit (capped at natural), zoomed → back to fit; the tapped
         point centers, edge-flush when it can't */
      if (scale > 1) animateZoom(zoomOut)
      else if (shrunk) {
        const tr = trackEl?.getBoundingClientRect()
        const ir = curImgEl?.getBoundingClientRect()
        if (!tr || !ir) return
        animateZoom(() =>
          zoomAt((t.clientX - ir.left) / ir.width, (t.clientY - ir.top) / ir.height, Math.min(2, sNat)),
        )
      }
      return
    }
    lastTapT = now
    lastTapX = t.clientX
    lastTapY = t.clientY
    /* a single tap toggles overlay chrome after the double-tap window so a
       quick second tap can still zoom instead */
    clearTapTimer()
    tapTimer = setTimeout(() => {
      tapTimer = undefined
      if (lightbox.open) toggleChrome()
    }, 300)
  }

  function onTouchStart(e: TouchEvent) {
    clearTapTimer()
    canDismiss = false
    if (settling || (e.target as HTMLElement)?.closest('button, a, .lb-vctl, .lb-cap-modal')) {
      mode = 'y'
      return
    }
    const media = (e.target as HTMLElement)?.closest('video, audio')
    if (media) {
      const r = media.getBoundingClientRect()
      const controlsShown =
        media.tagName === 'AUDIO' || (!touchUi && chromeVisible && !lightbox.morph)
      if (controlsShown && e.touches[0].clientY > r.bottom - Math.max(48, r.height * 0.18)) {
        mode = 'y'
        return
      }
    }
    /* second finger down: pinch (unless the first touch owns a caption
       scroll); a swipe in flight is cancelled by startPinch */
    if (mode !== 'y' && e.touches.length >= 2 && nat.w > 0) {
      startPinch(e)
      return
    }
    startX = e.touches[0].clientX
    startY = e.touches[0].clientY
    lastX = startX
    lastY = startY
    lastT = performance.now()
    vel = 0
    velY = 0
    tapMoved = 0
    if (scale > 1) {
      /* zoomed: one finger on the image pans, everything else is dead —
         slides change only when fit */
      if ((e.target as HTMLElement)?.closest('.lb-media img')) {
        mode = 'pan'
        panZx0 = zx
        panZy0 = zy
      } else {
        mode = 'y'
      }
      return
    }
    canDismiss = !!(e.target as HTMLElement)?.closest?.('.lb-media img')
    mode = ''
  }
  function onTouchMove(e: TouchEvent) {
    if (settling || mode === 'y') return
    if (mode === 'pinch') {
      if (e.touches.length < 2) return
      const a = e.touches[0]
      const b = e.touches[1]
      const tr = trackEl?.getBoundingClientRect()
      if (!tr || !pinchD0) return
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
      pinchRaw = pinchScale0 * (d / pinchD0)
      /* elastic below fit and past the ceiling — settles on release */
      scale =
        pinchRaw < 1 ? 1 - (1 - pinchRaw) * 0.3 : pinchRaw > sMax ? sMax + (pinchRaw - sMax) * 0.3 : pinchRaw
      /* keep the pinch midpoint's content under the (moving) midpoint */
      const mx = (a.clientX + b.clientX) / 2 - tr.left
      const my = (a.clientY + b.clientY) / 2 - tr.top
      zx = clampZ(mx - pinchCx * dw, dw, bodyW)
      zy = clampZ(my - pinchCy * dh, dh, bodyH)
      return
    }
    if (mode === 'pan') {
      const t = e.touches[0]
      const dx = t.clientX - startX
      const dy = t.clientY - startY
      tapMoved = Math.max(tapMoved, Math.hypot(dx, dy))
      zx = clampZ(panZx0 + dx, dw, bodyW)
      zy = clampZ(panZy0 + dy, dh, bodyH)
      return
    }
    const t = e.touches[0]
    const dx = t.clientX - startX
    const dy = t.clientY - startY
    tapMoved = Math.max(tapMoved, Math.hypot(dx, dy))
    if (!mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      mode = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
      if (mode === 'y') {
        if (!(canDismiss && dy > 0 && scale <= 1)) return
        mode = 'dismiss'
        dragStartY = startY
        lastY = t.clientY
        lastT = performance.now()
      }
    }
    if (mode === 'dismiss') {
      dismissY = Math.max(0, t.clientY - dragStartY)
      const now = performance.now()
      if (now > lastT) {
        velY = (t.clientY - lastY) / (now - lastT)
        lastY = t.clientY
        lastT = now
      }
      return
    }
    /* rubber-band past the ends — there is nothing to slide in from there */
    let x = dx
    if ((lightbox.i === 0 && x > 0) || (lightbox.i === n - 1 && x < 0)) x *= 0.25
    dragPx = x
    const now = performance.now()
    if (now > lastT) {
      vel = (t.clientX - lastX) / (now - lastT)
      lastX = t.clientX
      lastT = now
    }
  }
  function onTouchEnd(e: TouchEvent) {
    if (mode === 'dismiss') {
      mode = ''
      const cancel = e.type === 'touchcancel'
      const far = dismissY > 100
      const flick = velY > 0.5 && dismissY > 24
      if (!cancel && (far || flick)) dismissOut()
      else snapBackDismiss()
      return
    }
    if (mode === 'pinch') {
      if (e.touches.length === 1) {
        /* one finger left: the pinch ends here (browsers lift fingers one
           touchend at a time, so this fires even for a two-finger release)
           — settle the elastic scale, then the finger pans at that scale */
        const t = e.touches[0]
        startX = t.clientX
        startY = t.clientY
        tapMoved = 99 /* the remaining finger is not a tap */
        const settled = Math.min(Math.max(pinchRaw, 1), sMax)
        animateZoom(() => {
          if (settled <= 1) zoomOut()
          else {
            scale = settled
            zx = clampZ(zx, dw, bodyW)
            zy = clampZ(zy, dh, bodyH)
          }
        })
        panZx0 = zx
        panZy0 = zy
        mode = 'pan'
        return
      }
      if (e.touches.length === 0) {
        mode = ''
        if (pinchRaw < 1) {
          animateZoom(zoomOut) /* pinched past fit — snap back */
          return
        }
        /* settle the elastic overshoot above the ceiling, re-clamp the pan
           for the settled scale */
        animateZoom(() => {
          scale = Math.min(Math.max(pinchRaw, 1), sMax)
          zx = clampZ(zx, dw, bodyW)
          zy = clampZ(zy, dh, bodyH)
        })
      }
      return /* 3+ fingers — wait for the count to settle */
    }
    if (mode === 'pan') {
      mode = ''
      if (tapMoved < 10) noteTap(e)
      return
    }
    if (mode !== 'x' || settling) {
      if (mode === '' && !settling && tapMoved < 10) noteTap(e)
      mode = ''
      return
    }
    mode = ''
    /* commit when the drag passes a quarter of the track, or on a quick flick
       in the drag direction even from a short distance */
    const towards = dragPx < 0 ? 1 : -1
    const canCommit = towards === 1 ? lightbox.i < n - 1 : lightbox.i > 0
    const far = Math.abs(dragPx) > bodyW * 0.25
    const flick = Math.abs(vel) > 0.5 && Math.abs(dragPx) > 24 && Math.sign(vel) === Math.sign(dragPx)
    beginSettle(canCommit && (far || flick) ? -towards * bodyW : 0)
  }

  /* full-size zoom (mouse)
     A fitted image smaller than its natural size offers a zoom-in cursor;
     clicking it zooms to 100% centered on the clicked point. While zoomed
     the cursor is grab and dragging pans freely; a release that moved <5px
     is a click and zooms back out to fit. One zoom model, three inputs:
     mouse click = jump to 100% natural, double-tap = 2× fit, pinch =
     continuous between fit and min(4× fit, natural) with the midpoint's
     content pinned. Scale 1 = fitted; while zoomed one finger pans and
     swiping navigates only when fit (zoom-out-first). Arrow keys still
     step slides while zoomed (the new slide opens fitted). */
  let scale = $state(1) /* 1 = fitted; >1 = zoomed; pinch may dip <1 (elastic) */
  let zx = $state(0) /* zoomed image top-left, box-relative px */
  let zy = $state(0)
  let dragging = $state(false)
  let downX = 0
  let downY = 0
  let downZx = 0
  let downZy = 0
  let moved = 0
  let bodyH = $state(0)
  let trackEl = $state<HTMLElement>()
  let curImgEl = $state<HTMLImageElement>()

  /* natural sizes by src: a neighbour that later becomes the current slide
     reuses its element without a fresh load event, so per-src is the only
     reliable key; imgTick makes the deriveds re-read the map on any load */
  const natSizes = new Map<string, { w: number; h: number }>()
  let imgTick = $state(0)
  function noteImg(e: Event) {
    const el = e.currentTarget as HTMLImageElement
    if (!el.naturalWidth) return
    natSizes.set(el.getAttribute('src') ?? '', { w: el.naturalWidth, h: el.naturalHeight })
    imgTick++
  }
  const curSrc = $derived(lightbox.items[lightbox.i]?.file ?? lightbox.items[lightbox.i]?.thumb ?? '')
  const nat = $derived.by(() => {
    void imgTick
    return natSizes.get(curSrc) ?? { w: 0, h: 0 }
  })
  /* the fitted view shrinks the image when the slide box is smaller than it */
  const fitScale = $derived(nat.w > 0 ? Math.min(bodyW / nat.w, bodyH / nat.h, 1) : 1)
  const fitW = $derived(nat.w * fitScale)
  const fitH = $derived(nat.h * fitScale)
  const sNat = $derived(fitW > 0 ? nat.w / fitW : 1) /* 100% natural, in fit units */
  const shrunk = $derived(sNat > 1)
  const sMax = $derived(Math.min(4, sNat)) /* pinch ceiling: 4× fit, never past natural */
  const dw = $derived(fitW * scale)
  const dh = $derived(fitH * scale)

  /* coverage clamp: an axis the image fills keeps its edges flush with the
     box (pan range [box-d, 0]); a narrower axis is centered. Clamped at
     write time so reversing a drag doesn't eat distance against the limit. */
  function clampZ(v: number, d: number, box: number) {
    return d > box ? Math.min(Math.max(v, box - d), 0) : (box - d) / 2
  }
  const zxView = $derived(clampZ(zx, dw, bodyW))
  const zyView = $derived(clampZ(zy, dh, bodyH))
  /* the img keeps its fitted layout; zoom is transform-only (compositor, no
     layout per pinch frame): translate so zxView/zyView land as top-left
     after scaling about the (always box-centered) layout center */
  const tx = $derived(zxView - (bodyW - dw) / 2)
  const ty = $derived(zyView - (bodyH - dh) / 2)
  /* zoom-initiated changes (double-tap, pinch release snap) animate; the
     pinching/panning itself tracks the finger with no transition */
  let zoomAnim = $state(false)
  let zoomAnimTimer: ReturnType<typeof setTimeout> | undefined
  function animateZoom(fn: () => void) {
    if (prefersReducedMotion()) {
      zoomAnim = false
      fn()
      return
    }
    zoomAnim = true
    fn()
    clearTimeout(zoomAnimTimer)
    zoomAnimTimer = setTimeout(() => (zoomAnim = false), 260)
  }

  /* shared zoom-in: put content fraction (fx, fy) of the image at the box
     center (a point near an edge can't be centered — not enough content
     beyond it — so the view settles with that edge flush instead) */
  function zoomAt(fx: number, fy: number, target: number) {
    const w = fitW * target
    const h = fitH * target
    zx = clampZ(bodyW / 2 - fx * w, w, bodyW)
    zy = clampZ(bodyH / 2 - fy * h, h, bodyH)
    scale = target
  }
  function zoomOut() {
    scale = 1
    zx = 0
    zy = 0
  }
  /* explicit non-gesture zoom control: same fit ↔ 2×-capped-at-natural step
     as double-tap, centered on the image */
  function toggleZoom() {
    if (scale > 1) animateZoom(zoomOut)
    else if (shrunk && nat.w > 0) animateZoom(() => zoomAt(0.5, 0.5, Math.min(2, sNat)))
  }

  /* any slide change (or close) returns to the fitted view */
  $effect(() => {
    void lightbox.i
    void lightbox.open
    scale = 1
    zx = 0
    zy = 0
    vidPlaying = false
    vidCur = 0
    vidDur = 0
    vidFullscreen = false
    capOpen = false
  })

  function zoomDown(e: PointerEvent) {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    dragging = true
    moved = 0
    downX = e.clientX
    downY = e.clientY
    downZx = zx
    downZy = zy
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function zoomMove(e: PointerEvent) {
    if (!dragging) return
    const dx = e.clientX - downX
    const dy = e.clientY - downY
    moved = Math.max(moved, Math.hypot(dx, dy))
    if (scale > 1) {
      zx = clampZ(downZx + dx, dw, bodyW)
      zy = clampZ(downZy + dy, dh, bodyH)
    }
  }
  function zoomUp(e: PointerEvent) {
    if (!dragging) return
    dragging = false
    if (moved >= 5) return /* a pan, not a click — keep the zoom */
    const img = e.currentTarget as HTMLImageElement
    if (scale > 1) {
      zoomOut()
      return
    }
    if (!shrunk || !img.naturalWidth) return
    const r = img.getBoundingClientRect()
    zoomAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, sNat)
  }

  /* wheel over a zoomable picture (mouse + trackpad): while zoomed it pans
     both axes like the drag does — a trackpad's two-finger scroll emits the
     same event with pixel deltas — and ctrl+wheel (what trackpad pinch-zoom
     emits) zooms toward the cursor between fit and the same ceiling the
     pinch uses. While fit it does nothing but is still swallowed: the wheel
     must never scroll the thread behind the overlay. Attached imperatively
     (see the effect below) because Svelte adds template wheel handlers as
     passive, which can't preventDefault. */
  function zoomWheel(e: WheelEvent) {
    if (!shrunk) return
    e.preventDefault()
    const tr = trackEl?.getBoundingClientRect()
    const img = curImgEl
    if (!tr || !img) return
    if (e.ctrlKey) {
      /* anchor: the content fraction under the cursor stays under it; the
         displayed rect (which includes the live transform) measures it */
      const ir = img.getBoundingClientRect()
      if (!ir.width || !ir.height) return
      const fx = (e.clientX - ir.left) / ir.width
      const fy = (e.clientY - ir.top) / ir.height
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bodyH : 1)
      const target = Math.min(sMax, Math.max(1, scale * Math.exp(-dy * 0.0022)))
      if (target === scale) return /* parked at fit or the ceiling */
      zx = clampZ(e.clientX - tr.left - fx * fitW * target, fitW * target, bodyW)
      zy = clampZ(e.clientY - tr.top - fy * fitH * target, fitH * target, bodyH)
      scale = target
      return
    }
    if (scale <= 1) return
    /* line/page delta modes normalize to pixels so Firefox wheel steps pan
       a usable distance too */
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bodyH : 1
    zx = clampZ(zx - e.deltaX * k, dw, bodyW)
    zy = clampZ(zy - e.deltaY * k, dh, bodyH)
  }

  /* decode the neighbours ahead of the drag — otherwise the incoming slide is
     blank until its image loads and the drag shows nothing arriving */
  $effect(() => {
    const { items, i } = lightbox
    for (const k of [i - 1, i + 1]) {
      const it = items[k]
      const src = it && (it.type === 'picture' ? (it.file ?? it.thumb) : (it.poster ?? it.thumb))
      if (src) new Image().src = src
    }
  })

  /* the wheel handler rides the whole track (not just the img) so trackpad
     two-finger scrolling pans even when the cursor sits over the empty strip
     beside a narrow zoomed image; non-passive (see zoomWheel) */
  $effect(() => {
    const tr = trackEl
    if (!tr) return
    tr.addEventListener('wheel', zoomWheel, { passive: false })
    return () => tr.removeEventListener('wheel', zoomWheel)
  })

  /* the lightbox media (video/audio) is ephemeral — pause its own element on
     teardown, otherwise a removed-but-playing video keeps playing in the
     background and the next voice claim has nothing to stop */
  let mediaEl = $state<HTMLMediaElement | undefined>()
  /* volume preference is global (localStorage, shared with the voice bubbles);
     position is per message id and session-scoped (in memory) — saved on
     pause, throttled while playing, and in the teardown effect so a slide
     change or close-and-reopen resumes, while a page reload starts fresh */
  const savedVol = loadVolume()
  let lbVol = $state(savedVol.vol)
  let lbMuted = $state(savedVol.muted)
  /* the video's mute toggle shares the voice player's device-wide volume
     preference; a persisted zero volume reads as muted and unmuting brings
     back a comfortable level (same escape as VoiceMsg on touch) */
  const vidMuted = $derived(lbMuted || lbVol === 0)
  $effect(() => {
    saveVolume(lbVol, lbMuted)
  })

  let lastSaved = 0
  const persistEl = (el: HTMLMediaElement | undefined, it: { id: number } | undefined) => {
    if (!el || !it) return
    const t = el.currentTime
    if (t > 0.5 && t < (el.duration || 0) - 0.5) {
      savePosition(it.id, t)
      lastSaved = t
    }
  }
  const resume = (el: HTMLMediaElement | undefined, it: { id: number } | undefined) => {
    if (!el || !it) return
    const t = loadPosition(it.id)
    if (t > 0 && t < (el.duration || 0) - 0.5) {
      el.currentTime = t
      lastSaved = t
    }
  }

  /* dependencies: the element itself (new slide ⇒ save the outgoing one) and
     the current item — the captured el/it are what the cleanup persists */
  $effect(() => {
    const el = mediaEl
    const it = lightbox.items[lightbox.i]
    return () => {
      persistEl(el, it)
      el?.pause()
    }
  })

  /* clicking the backdrop (anything that isn't the media, the nav buttons or
     the close/download buttons) returns to the thread */
  function onBackdrop(e: MouseEvent) {
    if (
      (e.target as HTMLElement)?.closest(
        'button, a, img, video, audio, .lb-vctl, .lb-cap-wrap, .lb-cap-modal',
      )
    )
      return
    closeLightbox()
  }

  /* focus management: the viewer is a modal dialog
     Focus moves in here; App puts the rest of the app inert and returns
     focus to the opener on close (restoreLightboxFocus, so the restore also
     works while the close fade is still playing). Tab stays inside — see
     onDialogKey. */
  let lbEl = $state<HTMLElement>()
  let capBtnEl = $state<HTMLElement | null>(null)
  let capFullEl = $state<HTMLElement | null>(null)
  let capOpen = $state(false)
  function closeCaption() {
    capOpen = false
  }

  onMount(() => {
    lbEl?.focus({ preventScroll: true })
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  })

  /** tabbable controls inside the dialog (visible ones only) */
  function focusables(): HTMLElement[] {
    if (!lbEl) return []
    return [
      ...lbEl.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), video[controls], audio[controls], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => el.getClientRects().length > 0)
  }

  /* Tab stays inside the dialog. */
  function onDialogKey(e: KeyboardEvent) {
    /* a fading-out viewer (lightbox.open already false) must not trap focus */
    if (!lightbox.open) return
    /* the nested caption dialog owns its own focus trap (use:dialog) */
    if (capOpen) return
    if (e.key === 'Tab') {
      const items = focusables()
      if (!items.length) {
        e.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      const inside = !!active && items.includes(active)
      if (e.shiftKey) {
        if (!inside || active === first || active === lbEl) {
          e.preventDefault()
          last.focus()
        }
      } else if (!inside || active === last || active === lbEl) {
        e.preventDefault()
        first.focus()
      }
      return
    }
  }

  /* download keeps the archive filename (<message-id>_<published-at>.<ext>) */
  function fileName(m: (typeof lightbox.items)[number]) {
    const p = m.file ?? m.thumb ?? ''
    return decodeURIComponent(p.split('/').pop() || '') || 'media'
  }
</script>

<!-- the backdrop click is a convenience; Esc (use:keynav) and ✕ are the
     accessible close paths. role=dialog + the inert app behind it + the Tab
     trap in onDialogKey make the viewer a real modal. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="lb"
  class:chrome-off={!chromeVisible}
  class:dismiss-anim={dismissAnim}
  class:morphing={lightbox.morph}
  style={lbStyle}
  role="dialog"
  aria-modal="true"
  aria-label="Media viewer"
  tabindex="-1"
  bind:this={lbEl}
  transition:fade={{ duration: lightbox.morph ? 0 : motionDuration(130) }}
  use:keynav={{
    onLeft: () => {
      if (!capOpen) step(-1)
    },
    onRight: () => {
      if (!capOpen) step(1)
    },
    onEsc: () => closeLightbox(),
  }}
  use:noPageZoom
  onclick={onBackdrop}
  onkeydown={onDialogKey}
  ontouchstart={onTouchStart}
  ontouchmove={onTouchMove}
  ontouchend={onTouchEnd}
  ontouchcancel={onTouchEnd}
>
  <!-- stepping changes the item without moving focus: announce it -->
  <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{statusText}</p>
  <div class="lb-top">
    <span>{lightbox.i + 1} / {n}</span>
    {#if m}<span class="lb-date">{fmtFull(m.at)}</span> · <span class="lb-type">{m.type}</span>{/if}
    <span class="lb-actions">
      {#if m?.type === 'picture' && (scale > 1 || shrunk)}
        <button
          class="zoom"
          aria-label={scale > 1 ? 'Zoom out' : 'Zoom in'}
          title={scale > 1 ? 'Zoom out' : 'Zoom in'}
          onclick={toggleZoom}
        >{@html icon(scale > 1 ? 'zoom-out' : 'zoom-in')}</button>
      {/if}
      {#if m?.file || m?.thumb}
        <a class="dl" href={m.file ?? m.thumb!} download={fileName(m)} aria-label="download" title="download">{@html icon('download')}</a>
      {/if}
      <button class="x" aria-label="close" onclick={() => closeLightbox()}>{@html icon('xmark')}</button>
    </span>
  </div>

  <div class="lb-body">
    {#if m}
      <div class="lb-track" bind:this={trackEl} bind:clientWidth={bodyW} bind:clientHeight={bodyH} class:settle={settling} style:transform={`translateX(${dragPx}px)`} ontransitionend={onTrackTransitionEnd}>
        {#each slides as s (s.it.id)}
          <div class="lb-media" class:on-top={s.k === lightbox.i && scale > 1} style:transform={`translateX(${(s.k - lightbox.i) * 100}%)`}>
            {#if s.k === lightbox.i}
              {#if s.it.type === 'picture'}
                <img
                  bind:this={curImgEl}
                  class="lb-cur"
                  src={s.it.file ?? s.it.thumb ?? ''}
                  alt={lightbox.kind === 'blog' ? 'Blog image' : 'Photo'}
                  draggable="false"
                  onload={noteImg}
                  class:zoomable={scale <= 1 && shrunk}
                  class:zoomed={scale > 1}
                  class:panning={scale > 1 && dragging}
                  class:zanim={zoomAnim}
                  style:transform={scale !== 1 ? `translate(${tx}px, ${ty}px) scale(${scale})` : null}
                  onpointerdown={zoomDown}
                  onpointermove={zoomMove}
                  onpointerup={zoomUp}
                  onpointercancel={() => (dragging = false)}
                />
              {:else if s.it.type === 'video'}
                <!-- no caption track exists for these clips; the message text is shown below -->
                <!-- svelte-ignore a11y_media_has_caption -->
                <!-- is_silent means the app autoplays it muted; muted playback is also the
                     only thing browsers allow without a user gesture -->
                <video
                  bind:this={mediaEl}
                  class="lb-cur"
                  src={s.it.file ?? ''}
                  poster={s.it.poster ?? undefined}
                  controls={!touchUi && chromeVisible}
                  autoplay
                  playsinline
                  aria-label="Video"
                  muted={s.it.silent || vidMuted}
                  bind:volume={lbVol}
                  onloadedmetadata={(e) => {
                    vidDur = e.currentTarget.duration || 0
                    resume(e.currentTarget, s.it)
                  }}
                  ontimeupdate={(e) => {
                    vidCur = e.currentTarget.currentTime
                    if (Math.abs(e.currentTarget.currentTime - lastSaved) > 2) persistEl(e.currentTarget, s.it)
                  }}
                  onplay={(e) => {
                    vidPlaying = true
                    claimMedia(e.currentTarget)
                  }}
                  onpause={(e) => {
                    vidPlaying = false
                    releaseMedia(e.currentTarget)
                    persistEl(e.currentTarget, s.it)
                  }}
                  onended={(e) => {
                    vidPlaying = false
                    vidCur = e.currentTarget.duration || vidTotal
                    releaseMedia(e.currentTarget)
                    clearPosition(s.it.id)
                  }}
                ></video>
              {:else if s.it.type === 'voice'}
                <!-- svelte-ignore a11y_media_has_caption -->
                <audio
                  bind:this={mediaEl}
                  class="lb-audio"
                  src={s.it.file ?? ''}
                  aria-label="Voice message"
                  controls
                  autoplay
                  bind:volume={lbVol}
                  bind:muted={lbMuted}
                  onloadedmetadata={(e) => resume(e.currentTarget, s.it)}
                  ontimeupdate={(e) => {
                    if (Math.abs(e.currentTarget.currentTime - lastSaved) > 2) persistEl(e.currentTarget, s.it)
                  }}
                  onplay={(e) => claimMedia(e.currentTarget)}
                  onpause={(e) => {
                    releaseMedia(e.currentTarget)
                    persistEl(e.currentTarget, s.it)
                  }}
                  onended={(e) => {
                    releaseMedia(e.currentTarget)
                    clearPosition(s.it.id)
                  }}
                ></audio>
              {/if}
            <!-- neighbours show a still instead of live media: a video sliding
                 by must not autoplay, an audio clip has nothing to show. They
                 stay decorative (alt="") — the live region announces the
                 current item. -->
            {:else if s.it.type === 'picture'}
              <img src={s.it.file ?? s.it.thumb ?? ''} alt="" />
            {:else if s.it.type === 'video'}
              <img src={s.it.poster ?? s.it.thumb ?? ''} alt="" />
            {:else}
              <span class="lb-voice-ph">{@html icon('voice')}</span>
            {/if}
          </div>
        {/each}
      </div>
      {#if n > 1}
        <!-- click zones are full-height screen halves (see .lb-nav); the visible
             chevrons are separate so they can sit above the media, pinned to the
             viewport center instead of riding on the caption height.
             Clamped stepping means an end has no further item — hide that chip.
             On touch/portrait screens both are display:none (CSS below): swipe
             is the only navigation there. -->
        {#if lightbox.i > 0}
          <button class="lb-nav l" aria-label="previous" onclick={() => step(-1)}></button>
          <span class="lb-glyph l" aria-hidden="true">{@html icon('back')}</span>
        {/if}
        {#if lightbox.i < n - 1}
          <button class="lb-nav r" aria-label="next" onclick={() => step(1)}></button>
          <span class="lb-glyph r" aria-hidden="true">{@html icon('forward')}</span>
        {/if}
      {/if}
      {#if touchUi && m.type === 'video'}
        <!-- lightbox-owned touch controls: shown and hidden only with the
             lightbox chrome, never auto-hidden by the browser -->
        <div class="lb-vctl">
          <button
            class="vctl-btn"
            aria-label={vidPlaying ? 'Pause video' : 'Play video'}
            title={vidPlaying ? 'Pause video' : 'Play video'}
            onclick={toggleVideoPlay}
          >{@html icon(vidPlaying ? 'pause' : 'play')}</button>
          <input
            class="vscrub"
            type="range"
            min="0"
            max={vidTotal || 1}
            step="0.1"
            value={vidCur}
            oninput={(e) => {
              vidCur = e.currentTarget.valueAsNumber || 0
              if (mediaEl && Number.isFinite(mediaEl.duration)) mediaEl.currentTime = vidCur
            }}
            style="--p: {vidTotal ? Math.round((vidCur / vidTotal) * 100) : 0}%"
            aria-label="video position"
          />
          <span class="vdur"
            >{vidCur ? fmtDur(vidCur) : '00:00'} / {fmtDur(vidTotal || null)}</span
          >
          {#if !m.silent}
            <button
              class="vctl-btn"
              aria-label={vidMuted ? 'Unmute video' : 'Mute video'}
              title={vidMuted ? 'Unmute video' : 'Mute video'}
              onclick={toggleVideoMute}
            >{@html icon(vidMuted ? 'volume-xmark' : 'volume-high')}</button>
          {/if}
          <button
            class="vctl-btn"
            aria-label={vidFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            title={vidFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            onclick={toggleVideoFullscreen}
          >{@html icon(vidFullscreen ? 'fullscreen-exit' : 'fullscreen')}</button>
        </div>
      {/if}
    {/if}
  </div>

  <div class="lb-cap-wrap">
    {#if caption}
      <button
        class="lb-cap"
        bind:this={capBtnEl}
        aria-haspopup="dialog"
        title="View full caption"
        onclick={() => (capOpen = true)}
      >{caption}</button>
    {/if}
  </div>

  {#if capOpen && caption}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="lb-cap-modal" role="presentation">
      <div class="lb-cap-scrim" onclick={closeCaption}></div>
      <div
        class="lb-cap-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Caption"
        tabindex="-1"
        use:dialog={{ onClose: closeCaption, focus: 'self', returnFocus: capBtnEl }}
      >
        <div class="lb-cap-sheet-head">
          <span>Caption</span>
          <button class="cap-close" aria-label="Close caption" onclick={closeCaption}>
            {@html icon('xmark')}
          </button>
        </div>
        <div class="lb-cap-full-wrap">
          <div class="lb-cap-full" bind:this={capFullEl} use:scrollFocus>{caption}</div>
          <Scrollbar nested scroller={capFullEl} />
        </div>
      </div>
    </div>
  {/if}
</div>
