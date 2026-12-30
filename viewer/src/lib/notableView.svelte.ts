import type { NotableMonth, NotablePayload } from './types'
import {
  filterNotableMonths,
  filterNotableMonthsToKinds,
  loadNotableFeed,
  notableFeedStamp,
} from './notables'
import { NOTABLE_KIND_ORDER, sortNotableKinds } from './notable-params'

export { NOTABLE_KIND_ORDER } from './notable-params'

/* Shared Digest (/digest) state. The feed component, the desktop right rail
   and the mobile/2-pane filter sheet all read the same identifier/month state
   and loaded payload; the rail and sheet live outside .phone, so this module
   is the hand-off between them and Notable.svelte.

   6.5: URL-addressable state is a visible-kind subset (`visibleKinds`: null =
   all kinds, [] = ?kind=none, array = visible subset) and `activeMonth`.
   App's parser applies the route into these fields before the screen mounts;
   the hash effect writes them back out as ?kind=/?month= and the post links
   carry the same state through from=notable. */

export type NotableSiteUIState = {
  visibleKinds: string[] | null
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
  /* null = all kinds visible; [] = ?kind=none (all off); array = visible kinds */
  visibleKinds: null as string[] | null,
  activeMonth: null as string | null,
  monthLimit: 4,
  expanded: {} as Record<string, boolean>,
  scrollTop: 0,
  jumpMonth: '',
  jumpNonce: 0,
  sheetOpen: false,
})

/* 6.7: per-site feed cache. Each site gets its own `?site=<site>` request and
   cached payload keyed by the site + its generated stamp; switching back to a
   visited group activates the cached payload immediately (no refetch), while
   the active site's payload/loaded/error mirror `notableView.site`. */
type SiteFeedEntry = { payload: NotablePayload; stamp: string | null }
const siteFeeds = new Map<string, SiteFeedEntry>()
const loadingSites = new Map<string, Promise<void>>()

function activateNotableFeed(site: string): void {
  const entry = siteFeeds.get(site)
  notableView.payload = entry?.payload ?? null
  notableView.loaded = !!entry
  notableView.error = ''
}

export function ensureNotableFeed(site: string | null = notableView.site): void {
  if (!site) return
  const cached = siteFeeds.get(site)
  if (cached) {
    if (notableView.site === site && notableView.payload !== cached.payload) {
      notableView.payload = cached.payload
      notableView.loaded = true
      notableView.error = ''
    }
    return
  }
  if (loadingSites.has(site)) return
  if (notableView.site === site) {
    if (notableView.loaded && notableView.payload) return
    notableView.error = ''
  }
  const pending = loadNotableFeed(site)
    .then((payload) => {
      siteFeeds.set(site, { payload, stamp: notableFeedStamp(payload) })
      if (notableView.site === site) {
        notableView.payload = payload
        notableView.loaded = true
        notableView.error = ''
      }
    })
    .catch((err) => {
      if (notableView.site === site) {
        notableView.error = String(err?.message ?? err)
        notableView.loaded = false
      }
    })
    .finally(() => {
      loadingSites.delete(site)
    })
  loadingSites.set(site, pending)
}

const freshSiteUI = (): NotableSiteUIState => ({
  visibleKinds: null,
  activeMonth: null,
  monthLimit: 4,
  expanded: {},
  scrollTop: 0,
})

function persistNotableSite(): void {
  const site = notableView.site
  if (!site) return
  notableView.sites[site] = {
    visibleKinds:
      notableView.visibleKinds === null ? null : [...notableView.visibleKinds],
    activeMonth: notableView.activeMonth,
    monthLimit: notableView.monthLimit,
    expanded: { ...notableView.expanded },
    scrollTop: notableView.scrollTop,
  }
}

function loadNotableSite(site: string): void {
  const state = notableView.sites[site] ?? freshSiteUI()
  notableView.visibleKinds =
    state.visibleKinds === null ? null : [...state.visibleKinds]
  notableView.activeMonth = state.activeMonth
  notableView.monthLimit = state.monthLimit
  notableView.expanded = { ...state.expanded }
  notableView.scrollTop = state.scrollTop
}

/* Bind the active Digest UI fields to a site, saving the previous site's
   state and restoring the target's cached snapshot (fresh on first visit).
   Re-entering the same site leaves the live fields untouched, so opening a
   cited post and pressing Back restores paging/expanded lists/scroll without
   refetching the feed. */
export function syncNotableViewSite(site: string): void {
  if (notableView.site === site) return
  persistNotableSite()
  notableView.site = site
  loadNotableSite(site)
  activateNotableFeed(site)
  notableView.jumpMonth = ''
  notableView.sheetOpen = false
}

export type NotableRouteState = {
  visibleKinds?: string[] | null
  month?: string | null
}

/* App's route parser calls this for every Digest address (including bare
   links, back/forward and deep links). It switches the active site first
   (persisting the leaving site's snapshot), then applies the URL's kind and
   month state over the in-memory snapshot. A month in the URL that wasn't
   already active queues a jump/reveal once the screen and payload are ready;
   a bare URL clears kind/month to defaults (all kinds visible, newest month)
   while the rest of the per-site 6.4 snapshot still restores. */
export function applyNotableRouteState(site: string, state: NotableRouteState): void {
  const targetKinds =
    state.visibleKinds === undefined || state.visibleKinds === null
      ? null
      : sortNotableKinds(state.visibleKinds)
  const targetMonth = state.month ?? null
  const siteChanged = notableView.site !== site
  if (siteChanged) {
    persistNotableSite()
    notableView.site = site
    loadNotableSite(site)
    activateNotableFeed(site)
    notableView.sheetOpen = false
  }
  const monthChanged = notableView.activeMonth !== targetMonth
  notableView.visibleKinds = targetKinds
  notableView.activeMonth = targetMonth
  if (targetMonth && (siteChanged || monthChanged)) {
    notableView.jumpMonth = targetMonth
    notableView.jumpNonce += 1
  }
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
  visibleKinds: string[] | null = notableView.visibleKinds,
): NotableMonth[] {
  return filterNotableMonthsToKinds(months, visibleKinds)
}

/** The URL-ready view state for the active site (6.5): visible kinds are
 *  omitted (null) when every kind present in the site's feed is visible,
 *  `none`/[] when none are; month is omitted when it is the newest visible
 *  month (or nothing is visible). Used by App's hash writer and the citation
 *  links' from=notable return context. */
export function currentNotableUrlState(
  site: string | null = notableView.site,
): { visibleKinds: string[] | null; month: string | null } {
  if (!site || notableView.site !== site) return { visibleKinds: null, month: null }
  const months = siteNotableMonths(site)
  const present = notableView.payload ? notableKindsFor(months) : null
  const vis = notableView.visibleKinds
  let visibleKinds: string[] | null = null
  if (vis !== null) {
    const sorted = sortNotableKinds(vis)
    if (present) {
      const visible = present.filter((k) => sorted.includes(k))
      if (visible.length === present.length && present.length > 0) visibleKinds = null
      else visibleKinds = visible
    } else {
      visibleKinds = sorted.length ? sorted : []
    }
  }
  let month = notableView.activeMonth
  if (month && present) {
    const visibleMonths = filterNotableMonthsToKinds(months, vis)
    const top = visibleMonths[0]?.month ?? null
    if (!top || month === top) month = null
  }
  return { visibleKinds, month }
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

function currentSiteKinds(): string[] {
  const site = notableView.site
  if (site && notableView.payload) return notableKindsFor(siteNotableMonths(site))
  return [...NOTABLE_KIND_ORDER]
}

export function notableKindCounts(months: NotableMonth[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const m of months) {
    for (const s of m.storylines) counts[s.kind] = (counts[s.kind] ?? 0) + 1
  }
  return counts
}

export function notableKindHidden(kind: string): boolean {
  return notableView.visibleKinds !== null && !notableView.visibleKinds.includes(kind)
}

export function toggleNotableKind(kind: string): void {
  const all = currentSiteKinds()
  const visible =
    notableView.visibleKinds === null
      ? all
      : all.filter((k) => notableView.visibleKinds!.includes(k))
  const next = new Set(visible)
  if (next.has(kind)) next.delete(kind)
  else next.add(kind)
  const ordered = all.filter((k) => next.has(k))
  notableView.visibleKinds = ordered.length === all.length ? null : ordered
}

export function resetNotableKinds(): void {
  notableView.visibleKinds = null
}

export function activeNotableKindFilters(): number {
  if (notableView.visibleKinds === null) return 0
  const all = currentSiteKinds()
  return all.filter((k) => !notableView.visibleKinds!.includes(k)).length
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
