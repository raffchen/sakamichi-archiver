/* One polite live region for short-lived status that has no natural visible
   home: route changes, mark-all/selection results, and copy-link feedback.
   Screens keep their own loading/result status regions next to the content
   they describe; this one is mounted once by App.

   The trailing zero-width space alternates so saying the SAME message twice
   still mutates the region (screen readers announce DOM changes, not
   identical assignments). It is not spoken. */
let text = $state('')
let flip = 0

export function announcement(): string {
  return text
}

export function announce(message: string): void {
  if (!message) {
    text = ''
    return
  }
  text = message + (++flip % 2 ? '\u200B' : '')
}
