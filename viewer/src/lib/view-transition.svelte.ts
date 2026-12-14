/* Screen-to-screen motion: a route change crossfades instead of swapping DOM
   in one frame. The browser's View Transitions API snapshots the old page into
   pseudo-elements and animates it against the new one, so the switch is one
   compositor job — no live-DOM outro. That matters here: a thread or a blog
   post can be thousands of nodes, and keeping the outgoing screen mounted to
   fade it out (a Svelte `transition:`) costs layout on every frame.

   Routing stays the caller's job: `apply` is the state change that a hash
   parse performs. It must be flushed synchronously, because the "after"
   snapshot is taken the moment the callback returns.

   Two gates keep this off screens that already have their own motion:
   - `key` identifies the screen the parse landed on. Unchanged (an edited URL
     that resolves to what is already showing, an in-place rewrite) → the
     transition is skipped: there would be nothing to animate.
   - `skip` is checked after `apply`, for transitions another layer owns. The
     lightbox is its own slide/fade and its own history entry, so opening or
     closing it must not also crossfade the page behind it.

   `direction` lets the CSS pick a choreography: the tab sides are ordered
   (Talk left of Blog), so a switch between them pushes sideways instead of
   just crossfading. The value is written to `<html data-vt-dir>` for the
   duration of the transition and removed when it ends — the attribute only
   ever describes the transition that is running.

   Reduced motion drops the API entirely (rather than speeding it up), and
   browsers without it run `apply` alone — exactly the pre-transition app.
   See docs/interaction.md for the vocabulary. */

import { flushSync } from 'svelte'
import { prefersReducedMotion } from './motion.svelte'

export type ViewDirection = 'fwd' | 'back'

type Options = {
  /** the screen identity after `apply`; equal to before → no transition */
  key?: () => string
  /** true after `apply` → drop the animation (someone else animated) */
  skip?: () => boolean
  /** the travel direction for the CSS, or null for the plain crossfade */
  direction?: () => ViewDirection | null
}

/* the running transition, so a second parse in the same task (an anchor click
   fires BOTH hashchange and popstate) skips the old one instead of stacking
   two animations on the same snapshot */
let active: ViewTransition | null = null

export function supportsViewTransitions(): boolean {
  return typeof document !== 'undefined' && typeof document.startViewTransition === 'function'
}

export function runViewTransition(
  apply: () => void,
  { key, skip, direction }: Options = {},
): void {
  if (!supportsViewTransitions() || prefersReducedMotion()) {
    apply()
    return
  }
  const before = key?.()
  /* the crossfade is Chromium's default; a parse that lands on the same
     screen must not leave a snapshot pair blinking on top of it */
  let animate = true
  active?.skipTransition()
  const vt = document.startViewTransition(() => {
    apply()
    /* the state is set first, then flushed: the "after" snapshot is taken when
       this callback returns, so the new DOM has to exist by then. Called
       separately (rather than flushSync(apply)) so a test environment whose
       `flushSync` is the server no-op still performs the state change. */
    flushSync()
    if ((key && key() === before) || skip?.()) animate = false
    /* the pseudo-elements read this, so it has to be in place before they are
       styled — i.e. by the end of this callback */
    const dir = direction?.()
    if (dir) document.documentElement.dataset.vtDir = dir
    else delete document.documentElement.dataset.vtDir
  })
  active = vt
  const clear = () => {
    if (active === vt) active = null
    /* a skipped transition still settles, so this is the one exit path */
    delete document.documentElement.dataset.vtDir
  }
  void vt.updateCallbackDone.then(() => {
    if (!animate) vt.skipTransition()
  })
  void vt.finished.then(clear, clear)
}
