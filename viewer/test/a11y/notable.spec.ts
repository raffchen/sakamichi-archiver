import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'
import type { NotableEntry } from '../../src/lib/types'

/* Phase 4 site-scoped notable digest: nav entry, shared site selector pins,
   weekly groups for the current site, category badges, shared label, empty
   state, and entry → post navigation returning to the site's notable page. */

test('the Digest tab is site-scoped and lists that site’s week groups', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const tab = page.locator('nav.tabs').getByRole('link', { name: 'Digest', exact: true })
  await expect(tab).toHaveAttribute('href', '#/digest/nogizaka46')
  await tab.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(tab).toHaveAttribute('aria-current', 'page')

  await page.locator('.notable-entry').first().waitFor()
  await expect(page.locator('.notable-shared')).toHaveText('Shared digest')
  await expect(page.locator('.notable-count')).toContainText('2 notable posts · 1 week')
  await expect(page.locator('.notable-week')).toHaveCount(1)
  const week = page.locator('.notable-week').first()
  await expect(week.locator('.notable-week-head')).toContainText('Nov 30 – Dec 6, 2026')
  await expect(week.locator('.notable-week-code')).toHaveText('2026-W49')
  await expect(week.locator('.notable-entry')).toHaveCount(2)
  await expect(week.locator('.digest-kind')).toHaveText(['Milestone', 'Promo'])
  await expect(week.locator('.notable-blurb').first()).toHaveText('Hana reached a milestone.')
  await expect(week.locator('.notable-meta').first()).toContainText('テスト 花')

  const link = week.locator('.notable-title', { hasText: 'はじめまして' })
  await expect(link).toHaveAttribute('href', '#/blog/nogizaka46/test-member?post=1&from=notable')
  await link.click()
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')
  const back = page.locator('a.ic.back')
  await expect(back).toHaveAttribute('href', '#/digest/nogizaka46')
  await back.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(page.locator('.notable-entry')).toHaveCount(2)
})

test('notable reuses the shared site selector and switches site in place', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-entry').first().waitFor()

  const pills = page.locator('nav.sites a')
  await expect(pills).toHaveCount(2)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('乃木坂46')
  await expect(page.locator('nav.sites a[href="#/digest/sakurazaka46"]')).toHaveCount(1)
  await expect(page.locator('.notable-filter')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'All sites', exact: true })).toHaveCount(0)

  await page.locator('nav.sites a[href="#/digest/sakurazaka46"]').click()
  await expect(page).toHaveURL(/#\/digest\/sakurazaka46$/)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('櫻坂46')
  await expect(page.locator('.notable-count')).toContainText('1 notable post · 1 week')
  await expect(page.locator('.notable-week-code')).toHaveText('2026-W48')
  await expect(page.locator('.notable-entry')).toHaveCount(1)
  await expect(page.locator('.digest-kind')).toHaveText('Announcement')

  // a bare #/digest adopts the current site (sakura here) and rewrites in place
  await page.goto('/#/digest')
  await expect(page).toHaveURL(/#\/digest\/sakurazaka46$/)
  await page.locator('.notable-entry').first().waitFor()
})

test('an empty notable feed for the site shows the empty state', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/digests/notable', (route) =>
    route.fulfill({
      json: {
        weeks: [],
        generated: { weeks: 0, entries: 0, latest_at: null },
      },
    }),
  )
  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.muted-note')).toHaveText('No notable posts for Nogizaka46 yet.')
  await expect(page.locator('.notable-week')).toHaveCount(0)
  await expect(page.locator('.notable-shared')).toHaveText('Shared digest')
})


test('similar notable posts are grouped under one topic card with related links', async ({ page }) => {
  await mockBackend(page)
  const group = {
    key: '16th single backs live',
    label: '16th Single BACKS LIVE!!',
    count: 3,
    summary: 'Three members posted about the 16th Single BACKS LIVE!!.',
  }
  const entries: NotableEntry[] = [
    {
      member_key: '松本_和子',
      member_name: '松本 和子',
      site: 'sakurazaka46',
      post_id: '72198',
      at: '2026/12/15 12:00:00',
      title: "It's showtime",
      kind: 'milestone',
      blurb: "Wakoko Matsumoto performed as the center for the song 'It's showtime' at the 16th Single BACKS LIVE!!.",
      group,
    },
    {
      member_key: '佐藤_愛桜',
      member_name: '佐藤 愛桜',
      site: 'sakurazaka46',
      post_id: '72160',
      at: '2026/12/14 12:00:00',
      title: 'ありがとうございました',
      kind: 'promo',
      blurb: 'The 16th Single BACKS LIVE!! is scheduled to begin soon.',
      group,
    },
    {
      member_key: '勝又_春',
      member_name: '勝又 春',
      site: 'sakurazaka46',
      post_id: '72156',
      at: '2026/12/14 10:00:00',
      title: '眼鏡お貸ししたら',
      kind: 'promo',
      blurb: 'The 16th Single BACKS LIVE!! is scheduled to take place.',
      group,
    },
    {
      member_key: '小田倉_麗奈',
      member_name: '小田倉 麗奈',
      site: 'sakurazaka46',
      post_id: '72191',
      at: '2026/12/14 09:00:00',
      title: 'Where there is a will',
      kind: 'announcement',
      blurb: 'Reina Odakura is featured in the January/February 2027 issue of EX Taishu.',
    },
  ]
  await page.route('**/api/digests/notable', (route) =>
    route.fulfill({
      json: {
        weeks: [{ week: '2026-W51', start: '2026-12-14', end: '2026-12-20', entries }],
        generated: { weeks: 1, entries: 4, latest_at: null },
      },
    }),
  )
  await page.goto('/#/digest/sakurazaka46')
  await page.locator('.notable-group').waitFor()
  await expect(page.locator('.notable-group')).toHaveCount(1)
  await expect(page.locator('.notable-group-label')).toHaveText('16th Single BACKS LIVE!!')
  await expect(page.locator('.notable-group-count')).toHaveText('3 related posts')
  await expect(page.locator('.notable-group-summary')).toHaveText(
    'Three members posted about the 16th Single BACKS LIVE!!.',
  )
  await expect(page.locator('.notable-group .notable-entry')).toHaveCount(0)
  await expect(page.locator('.notable-group .notable-blurb')).toHaveCount(0)
  await expect(page.locator('.notable-group-item')).toHaveCount(3)
  await expect(page.locator('.notable-group-item .notable-title')).toHaveText([
    "It's showtime",
    'ありがとうございました',
    '眼鏡お貸ししたら',
  ])
  // only the unrelated singleton keeps the normal full entry card
  await expect(page.locator('.notable-week .notable-entry')).toHaveCount(1)
  await expect(page.locator('.notable-week .notable-entry .notable-title')).toHaveText(
    'Where there is a will',
  )
  await expect(page.locator('.notable-group-item a', { hasText: 'ありがとうございました' })).toHaveAttribute(
    'href',
    '#/blog/sakurazaka46/%E4%BD%90%E8%97%A4_%E6%84%9B%E6%A1%9C?post=72160&from=notable',
  )
})


test('a legacy #/notable URL redirects to the canonical #/digest route', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/notable/nogizaka46')
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(page.locator('.blog-title')).toHaveText('Digest')
  await page.locator('.notable-entry').first().waitFor()
  await expect(page.locator('nav.tabs').getByRole('link', { name: 'Digest', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
})
