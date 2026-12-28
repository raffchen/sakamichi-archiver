import type { Archive } from './types'
import { ui } from './store.svelte'
import { blogTabHref, talkHomeHref } from './back-href'
import { notableHash } from './notables'
import { fillNewsMonth } from './news'

/* The app sections shared by the phone bottom tab bar and the desktop
   left rail. Keeping the route/active logic here stops the two navigation
   surfaces from drifting apart. The phone bar now shows only the core
   in-app destinations (mobileSectionTabs); external links and Archive info
   live in the top-right MobileMenuSheet. */
export type SectionTab = {
  id: string
  label: string
  ic: string
  href?: string // in-app route
  url?: string // external page
  on?: boolean // the current section
}

export function sectionTabs(archive: Archive): SectionTab[] {
  const isSaka = ui.site === 'sakurazaka46'
  const isHinata = ui.site === 'hinatazaka46'
  const officialUrl = archive.sites[ui.site]?.official ?? null
  const newsTpl = archive.sites[ui.site]?.news ?? null

  const onTalk = () =>
    ui.view === 'home' ||
    ui.view === 'thread' ||
    ui.view === 'gallery' ||
    (ui.view === 'search' && (ui.searchScope === 'message' || ui.searchScope === 'message-member'))
  const onBlog = () =>
    ui.view === 'blog' ||
    (ui.view === 'search' && (ui.searchScope === 'blog' || ui.searchScope === 'blog-member'))
  const onNotable = () => ui.view === 'notable'

  const out: SectionTab[] = [
    { id: 'talk', label: 'Talk', ic: 'talk', href: talkHomeHref(ui), on: onTalk() },
    { id: 'blog', label: 'Blog', ic: 'blog', href: blogTabHref(ui), on: onBlog() },
    { id: 'notable', label: 'Digest', ic: 'notable', href: notableHash(ui.site), on: onNotable() },
  ]
  if (newsTpl) out.push({ id: 'news', label: 'News', ic: 'news', url: fillNewsMonth(newsTpl) })
  if (officialUrl)
    out.push({
      id: 'official',
      label: 'Official',
      ic: isSaka ? 'official-saka' : isHinata ? 'official-hinata' : 'official',
      url: officialUrl,
    })
  out.push({ id: 'info', label: 'Info', ic: 'info' })
  return out
}

/* 2.1: the phone bottom bar keeps three core in-app destinations; desktop
   NavRail still renders the full sectionTabs() list (external + Info). */
export function mobileSectionTabs(archive: Archive): SectionTab[] {
  return sectionTabs(archive).filter(
    (t) => t.id === 'talk' || t.id === 'blog' || t.id === 'notable',
  )
}
