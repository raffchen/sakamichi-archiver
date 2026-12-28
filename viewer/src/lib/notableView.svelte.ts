import type { NotableMonth, NotablePayload } from './types'
import {
  filterNotableMonths,
  filterNotableMonthsByKinds,
  loadNotableFeed,
} from './notables'

/* Shared Digest (/digest) state. The feed component, the desktop right rail
   and the mobile/2-pane filter sheet all read the same kind filters, active
   month and loaded payload; the rail and sheet live outside .phone, so this
   module is the hand-off between them and Notable.svelte. */

export const NOTABLE_KIND_ORDER = [
  'release',
  'live',
  'roster',
  'solo',
  'milestone',
] as const

export const notableView = $state({
  payload: null as NotablePayload | null,
  error: '',
  loaded: false,
  /* true means the kind is hidden; missing/false keeps it visible */
  hiddenKinds: {} as Record<string, boolean>,
  activeMonth: null as string | null,
  monthLimit: 4,
  jumpMonth: '',
  jumpNonce: 0,
  sheetOpen: false,
})

let loadingPromise: Promise<void> | null = null

export function ensureNotableFeed(): void {
  if (notableView.loaded || loadingPromise) return
  notableView.error = ''
  loadingPromise = loadNotableFeed()
    .then((payload) => {
      notableView.payload = payload
      notableView.loaded = true
    })
    .catch((err) => {
      notableView.error = String(err?.message ?? err)
    })
    .finally(() => {
      loadingPromise = null
    })
}

/* Site switches and leaving the page start fresh at the newest months with
   all kinds visible; the fetched payload stays cached for instant returns. */
export function resetNotableView(): void {
  notableView.monthLimit = 4
  notableView.hiddenKinds = {}
  notableView.activeMonth = null
  notableView.jumpMonth = ''
  notableView.sheetOpen = false
}

export function siteNotableMonths(site: string): NotableMonth[] {
  return notableView.payload ? filterNotableMonths(notableView.payload.months, site) : []
}

export function visibleNotableMonths(
  months: NotableMonth[],
  hiddenKinds: Record<string, boolean | undefined> = notableView.hiddenKinds,
): NotableMonth[] {
  return filterNotableMonthsByKinds(months, hiddenKinds)
}

/** Kinds present in the site's feed, known domain kinds in their fixed order
 *  first, then any extra kinds the payload carries alphabetically. */
export function notableKindsFor(months: NotableMonth[]): string[] {
  const seen = new Set<string>()
  for (const m of months) for (const s of m.storylines) seen.add(s.kind)
  const known = NOTABLE_KIND_ORDER.filter((k) => seen.has(k))
  const extras = [...seen]
    .filter((k) => !(NOTABLE_KIND_ORDER as readonly string[]).includes(k))
    .sort()
  return [...known, ...extras]
}

export function notableKindCounts(months: NotableMonth[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const m of months) {
    for (const s of m.storylines) counts[s.kind] = (counts[s.kind] ?? 0) + 1
  }
  return counts
}

export function notableKindHidden(kind: string): boolean {
  return !!notableView.hiddenKinds[kind]
}

export function toggleNotableKind(kind: string): void {
  notableView.hiddenKinds[kind] = !notableView.hiddenKinds[kind]
}

export function resetNotableKinds(): void {
  notableView.hiddenKinds = {}
}

export function activeNotableKindFilters(): number {
  return Object.values(notableView.hiddenKinds).filter(Boolean).length
}

export function openNotableFilterSheet(): void {
  notableView.sheetOpen = true
}

export function closeNotableFilterSheet(): void {
  notableView.sheetOpen = false
}

/** Ask the feed to reveal (if necessary) and scroll to a month. */
export function requestNotableMonthJump(month: string): void {
  notableView.jumpMonth = month
  notableView.activeMonth = month
  notableView.jumpNonce += 1
}
