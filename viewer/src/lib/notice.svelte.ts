/* Transient, VISIBLE explanation for a dead address (a member key from
   another site, an unknown site). The polite live region in
   lib/announce.svelte.ts already speaks the same text; this is its
   sighted-user twin, so it is aria-hidden and carries no controls:
   duplicating it into the accessibility tree would make screen readers hear
   it twice, and a dismiss button inside an aria-hidden toast would be
   unreachable. Auto-dismisses; one at a time. */
const TTL = 8_000

let current = $state<string | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined

export function noticeState(): string | null {
  return current
}

export function showNotice(message: string, ttl = TTL): void {
  dismissNotice()
  current = message
  timer = setTimeout(dismissNotice, ttl)
}

export function dismissNotice(): void {
  if (timer) {
    clearTimeout(timer)
    timer = undefined
  }
  current = null
}
