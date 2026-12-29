import { fly } from 'svelte/transition'
import { cubicOut } from 'svelte/easing'

/* One reactive source for the user's motion preference. CSS handles the
   declarative transitions/animations via the media query in app.css; Svelte
   transition directives and the few JS-driven animations (Lightbox settle/
   zoom, the thread jump, the Gecko fling) read this so they become instant
   rather than merely faster.

   `matchMedia` is absent in some test/SSR environments — fall back to "motion
   is fine". A live change listener keeps the flag current if the OS setting
   changes while the app is open. */
const query =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

let reduced = $state(query?.matches ?? false)

if (query) {
  query.addEventListener?.('change', (e) => {
    reduced = e.matches
  })
}

export function prefersReducedMotion(): boolean {
  return reduced
}

/** A transition duration that collapses to 0 when motion is reduced. */
export function motionDuration(ms: number): number {
  return reduced ? 0 : ms
}

/** Shared geometry-matched sheet flight (4.1): desktop (>=45rem) right-side
    drawers enter/leave on x: 100%, phone (<45rem) bottom sheets on y: 100%.
    The breakpoint is read per transition call so crossing 45rem between opens
    uses the current axis. Only transform animates — no height/padding layout
    reflow — over 240ms cubicOut; the sheet wrapper's 120ms backdrop fade is
    unchanged, so the card itself flies at opacity 1. Reduced motion collapses
    the duration to 0. */
export function sheetFly() {
  const desktop =
    typeof matchMedia === 'function' && matchMedia('(min-width: 45rem)').matches
  return {
    x: desktop ? '100%' : 0,
    y: desktop ? 0 : '100%',
    opacity: 1,
    duration: motionDuration(240),
    easing: cubicOut,
  } satisfies NonNullable<Parameters<typeof fly>[1]>
}

/** Shared anchored popover motion (4.2): every disclosure menu grows from
    its anchor corner (transform-origin lives on the panel's CSS) over 110ms
    while fading in. Svelte's scale transition defaults to cubicOut, matching
    the settle family used by sheets and disclosures. Reduced motion collapses
    the duration to 0. */
export function popoverScale() {
  return { start: 0.96, opacity: 0, duration: motionDuration(110) }
}
