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

export type NotableSiteUIState = {
  hiddenKinds: Record<string, boolean>
  activeMonth: string | null
  monthLimit: number
  expanded: Record<string, boolean>
  scrollTop: number
}

export const notableView = $state({
  payload: null as NotablePayload | null,
  error: '',
  loaded: false,
  /* the site the active UI fields below belong to, plus its per-site
     snapshots so Digest paging/filters/expanded rows/scroll survive a cited
     post -> Back remount and switching sites */
  site: null as string | null,
  sites: {} as Record<string, NotableSiteUIState>,
  /* true means the kind is hidden; missing/false keeps it visible */
  hiddenKinds: {} as Record<string, boolean>,
  activeMonth: null as string | null,
  monthLimit: 4,
  expanded: {} as Record<string, boolean>,
  scrollTop: 0,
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

const freshSiteUI = (): NotableSiteUIState => ({
  hiddenKinds: {},
  activeMonth: null,
  monthLimit: 4,
  expanded: {},
  scrollTop: 0,
})

function persistNotableSite(): void {
  const site = notableView.site
  if (!site) return
  notableView.sites[site] = {
    hiddenKinds: { ...notableView.hiddenKinds },
    activeMonth: notableView.activeMonth,
    monthLimit: notableView.monthLimit,
    expanded: { ...notableView.expanded },
    scrollTop: notableView.scrollTop,
  }
}

/* Bind the active Digest UI fields to a site, saving the previous site's
   state and restoring the target's cached snapshot (fresh on first visit).
   Re-entering the same site leaves the live fields untouched, so opening a
   cited post and pressing Back restores paging, filters, expanded related
   lists and scroll position without refetching the feed. */
export function syncNotableViewSite(site: string): void {
  if (notableView.site === site) return
  persistNotableSite()
  notableView.site = site
  const state = notableView.sites[site] ?? freshSiteUI()
  notableView.hiddenKinds = { ...state.hiddenKinds }
  notableView.activeMonth = state.activeMonth
  notableView.monthLimit = state.monthLimit
  notableView.expanded = { ...state.expanded }
  notableView.scrollTop = state.scrollTop
  notableView.jumpMonth = ''
  notableView.sheetOpen = false
}

export function rememberNotableScroll(scrollTop: number): void {
  notableView.scrollTop = Math.max(0, Math.round(scrollTop))
}

/* Leaving the Digest screen only clears transient overlay/jump state and
   persists the current site snapshot; it intentionally does not reset the
   site's filters/paging/expanded rows/scroll so Back can restore them. */
export function leaveNotableView(): void {
  persistNotableSite()
  notableView.sheetOpen = false
  notableView.jumpMonth = ''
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
