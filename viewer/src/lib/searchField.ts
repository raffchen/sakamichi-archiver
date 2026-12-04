/* The screen-level search bars (Home, the blog directory, a member's post
   list) open the search screen from TYPING, not from focus: focus-nav
   unmounted the field under a keyboard user's Tab and teleported them to
   another screen. Two easy-to-miss guards live here instead of being copied
   into the three inputs:

   - input during an IME composition must not navigate — swapping screens
     would kill the composition; the committed event that follows does;
   - Enter during composition is the commit key, not a submit (keyCode 229
     marks the same thing where keyCode is still the reliable signal), and a
     bare Enter with an empty query shouldn't open an empty search screen. */

export function inputOpensSearch(e: Event): boolean {
  /* Svelte types oninput as a plain Event; the DOM delivers an InputEvent */
  return !(e as InputEvent).isComposing
}

export function enterOpensSearch(e: KeyboardEvent, value: string): boolean {
  return e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && value.trim() !== ''
}
