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
