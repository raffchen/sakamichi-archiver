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
export type ViewKind = 'site'

/* the shared-element name a photo or video carries while it travels between
   its thumbnail (a picture, or a video's poster) and the media viewer: the
   thumbnail holds it in the old state, the viewer's media element in the new
   one */
export const MEDIA_NAME = 'media'

type Options = {
  /** the screen identity after `apply`; equal to before → no transition */
  key?: () => string
  /** true after `apply` → drop the animation (someone else animated) */
  skip?: () => boolean
  /** the travel direction for the CSS, or null for the plain crossfade */
  direction?: () => ViewDirection | null
  /** the route's choreography family: 'site' swaps the stage with the
      directional clip-path wipe and traveling site marker */
  kind?: ViewKind
  /** a hash-route change: marks <html data-vt-route> so desktop CSS can pin
      the shell and run the press-and-lift stage choreography */
  route?: boolean
  /** runs once the transition has settled (finished or skipped) */
  onFinish?: () => void
  /** do not let another transition replace this one while it runs */
  protect?: boolean
  /** the media morph this transition is (written to `<html data-vt-media>`
      for the CSS: the app chrome sits above the media on the way back in) */
  media?: 'open' | 'close'
}

/* the running transition: a second parse in the same task (an anchor click
   fires BOTH hashchange and popstate) skips the old one instead of stacking
   two animations on the same snapshot. A protected transition (the photo
   morph) is never skipped under: the history pop that follows closing the
   viewer lands on the screen already showing and must not kill the animation */
let active: { vt: ViewTransition; protect: boolean } | null = null

export function supportsViewTransitions(): boolean {
  return typeof document !== 'undefined' && typeof document.startViewTransition === 'function'
}

/** whether a transition would actually run (API present, motion allowed) */
export function canAnimate(): boolean {
  return supportsViewTransitions() && !prefersReducedMotion()
}

/**
 * Open the media viewer as a shared-element transition shaped around the
 * clicked thumbnail (a picture, or a video's poster): the source is named for
 * the old snapshot and drops the name before the new one, so only the viewer's
 * media element carries it and the browser morphs one box into the other
 * instead of crossfading two different pictures.
 *
 * `apply` must mount the viewer synchronously (it runs inside the snapshot
 * callback), and `onFinish` runs when the animation has settled.
 */
export function runMediaTransition(
  source: Element | null,
  apply: () => void,
  { onFinish }: { onFinish?: () => void } = {},
): void {
  if (!source || !canAnimate()) {
    apply()
    return
  }
  const el = source as HTMLElement
  el.style.viewTransitionName = MEDIA_NAME
  runViewTransition(
    () => {
      /* the name must exist in exactly one element per state: the viewer's
         media takes it over, and a duplicate would make the browser drop the
         whole morph */
      el.style.viewTransitionName = ''
      apply()
    },
    { onFinish, protect: true, media: 'open' },
  )
}

export function runViewTransition(
  apply: () => void,
  { key, skip, direction, kind, route, onFinish, protect, media }: Options = {},
): void {
  if (!supportsViewTransitions() || prefersReducedMotion()) {
    apply()
    onFinish?.()
    return
  }
  if (active) {
    /* a protected transition (the photo morph) keeps running: the change lands
       under it (the history pop after closing the viewer is a no-op) rather
       than aborting a real animation for a parse that has nothing to animate */
    if (active.protect) {
      apply()
      onFinish?.()
      return
    }
    /* otherwise this is a real navigation during a running one — replace it:
       the old snapshot is the live DOM (already the intermediate screen) and
       the new one is where the user just went */
    active.vt.skipTransition()
  }
  const before = key?.()
  /* the media flag has to be on <html> before the old snapshot is taken — the
     chrome layers it adds exist in both states and the CSS orders them above
     the media only while this transition runs */
  if (media) document.documentElement.dataset.vtMedia = media
  /* route is the same kind of flag: the old snapshot has to see the shell
     layers (rail/header) named, and the CSS keys the press-and-lift off it so
     the lightbox's own media morph keeps the plain crossfade */
  if (route) document.documentElement.dataset.vtRoute = '1'
  else delete document.documentElement.dataset.vtRoute
  if (kind) document.documentElement.dataset.vtKind = kind
  else delete document.documentElement.dataset.vtKind
  /* the crossfade is Chromium's default; a parse that lands on the same
     screen must not leave a snapshot pair blinking on top of it */
  let animate = true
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
  active = { vt, protect: !!protect }
  const clear = () => {
    if (active?.vt === vt) {
      active = null
      delete document.documentElement.dataset.vtDir
      delete document.documentElement.dataset.vtMedia
      delete document.documentElement.dataset.vtRoute
      delete document.documentElement.dataset.vtKind
    }
    onFinish?.()
  }
  void vt.updateCallbackDone.then(() => {
    if (!animate) vt.skipTransition()
  })
  void vt.finished.then(clear, clear)
}
