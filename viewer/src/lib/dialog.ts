/* Shared modal-dialog behaviour for the info sheet and login gate:
   focus moves inside on mount, Tab/Shift+Tab wrap between the focusable
   controls, Esc runs onClose, and focus returns to the opener on unmount.
   The background is made inert by App.svelte (the lightbox does the same).
   The blog filter sheet stays on its own equivalent trap because it lives
   inside .phone (the inert target), not beside it. */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export type DialogOptions = {
  onClose?: () => void
  /* self = the dialog container (it needs tabindex="-1"/"0")
     first = the first control; none = leave focus to the component */
  focus?: 'self' | 'first' | 'none'
  /* explicit opener when the dialog was opened from a transient sheet that
     unmounts first (e.g. MobileMenuSheet -> InfoSheet) */
  returnFocus?: HTMLElement | null
}

export function dialog(
  node: HTMLElement,
  opts: DialogOptions = {},
): { update: (next: DialogOptions) => void; destroy: () => void } {
  const previous = document.activeElement as HTMLElement | null
  let options = opts

  const focusables = () =>
    Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => !el.hidden && el.offsetParent !== null,
    )

  const focusInitial = () => {
    if (options.focus === 'none') return
    if (options.focus === 'first') {
      ;(focusables()[0] ?? node).focus({ preventScroll: true })
      return
    }
    if (node.hasAttribute('tabindex')) node.focus({ preventScroll: true })
    else (focusables()[0] ?? node).focus({ preventScroll: true })
  }
  const t = setTimeout(focusInitial, 0)

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      options.onClose?.()
      return
    }
    if (e.key !== 'Tab') return
    const items = focusables()
    if (!items.length) {
      e.preventDefault()
      node.focus({ preventScroll: true })
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (!node.contains(active)) {
      e.preventDefault()
      first.focus({ preventScroll: true })
    } else if (e.shiftKey && (active === first || active === node)) {
      e.preventDefault()
      last.focus({ preventScroll: true })
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus({ preventScroll: true })
    }
  }
  /* Listen on the document in the capture phase rather than the node: an
     immediate Esc can arrive while the deferred focusInitial() is still
     pending (the click that opened the sheet left focus on the trigger
     behind the inert background), and a race at slow CI timings otherwise
     drops the key. The dialog is modal, so it owns Esc while mounted. */
  document.addEventListener('keydown', onKey, true)

  return {
    update(next) {
      options = next
    },
    destroy() {
      clearTimeout(t)
      document.removeEventListener('keydown', onKey, true)
      /* defer one task: the app's inert effect removes the background's
         inert attribute after this unmount, and focusing while it is still
         inert is a no-op (the opener is usually the Info tab inside .phone) */
      setTimeout(() => {
        const target = options.returnFocus ?? previous
        if (target?.isConnected) target.focus({ preventScroll: true })
      }, 0)
    },
  }
}
