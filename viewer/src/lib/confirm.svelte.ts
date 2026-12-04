/* One app-level confirmation sheet, mounted by App outside .phone so it can
   make the app inert and use the shared dialog focus/trap/restore action.

   Usage:
     const ok = await askConfirm({ title, body, confirmLabel })
     if (!ok) return
     ...apply...
     showUndo(message, () => restoreSnapshot(snapshot))

   Only one confirmation can be pending; starting a second resolves the first
   as cancelled, which is the safe default. */
export type ConfirmOptions = {
  title: string
  body: string
  confirmLabel?: string
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void }

let pending = $state<Pending | null>(null)

export function confirmState(): Pending | null {
  return pending
}

export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  pending?.resolve(false)
  return new Promise((resolve) => {
    pending = { ...opts, resolve }
  })
}

export function resolveConfirm(ok: boolean): void {
  const p = pending
  if (!p) return
  pending = null
  p.resolve(ok)
}
