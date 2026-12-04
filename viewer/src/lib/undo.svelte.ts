/* Transient undo affordance for bulk read-state actions. App mounts the toast
   outside .phone so it stays above the tab bar and is not swallowed by a
   screen's sticky layout. One action at a time: a newer action replaces the
   older toast (and its timer). */
type Undo = { message: string; undo: () => void }

const TTL = 12_000

let current = $state<Undo | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined

export function undoState(): Undo | null {
  return current
}

export function showUndo(message: string, undo: () => void, ttl = TTL): void {
  dismissUndo()
  current = { message, undo }
  timer = setTimeout(dismissUndo, ttl)
}

export function dismissUndo(): void {
  if (timer) {
    clearTimeout(timer)
    timer = undefined
  }
  current = null
}

export function runUndo(): void {
  const c = current
  dismissUndo()
  c?.undo()
}
