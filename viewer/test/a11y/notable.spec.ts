import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* Phase 4 site-scoped notable digest: nav entry, shared site selector pins,
   weekly groups for the current site, category badges, shared label, empty
   state, and entry → post navigation returning to the site's notable page. */

test('the Notable tab is site-scoped and lists that site’s week groups', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const tab = page.locator('nav.tabs').getByRole('link', { name: 'Notable', exact: true })
  await expect(tab).toHaveAttribute('href', '#/notable/nogizaka46')
  await tab.click()
  await expect(page).toHaveURL(/#\/notable\/nogizaka46$/)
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
  await expect(back).toHaveAttribute('href', '#/notable/nogizaka46')
  await back.click()
  await expect(page).toHaveURL(/#\/notable\/nogizaka46$/)
  await expect(page.locator('.notable-entry')).toHaveCount(2)
})

test('notable reuses the shared site selector and switches site in place', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/notable/nogizaka46')
  await page.locator('.notable-entry').first().waitFor()

  const pills = page.locator('nav.sites a')
  await expect(pills).toHaveCount(2)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('乃木坂46')
  await expect(page.locator('nav.sites a[href="#/notable/sakurazaka46"]')).toHaveCount(1)
  await expect(page.locator('.notable-filter')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'All sites', exact: true })).toHaveCount(0)

  await page.locator('nav.sites a[href="#/notable/sakurazaka46"]').click()
  await expect(page).toHaveURL(/#\/notable\/sakurazaka46$/)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('櫻坂46')
  await expect(page.locator('.notable-count')).toContainText('1 notable post · 1 week')
  await expect(page.locator('.notable-week-code')).toHaveText('2026-W48')
  await expect(page.locator('.notable-entry')).toHaveCount(1)
  await expect(page.locator('.digest-kind')).toHaveText('Announcement')

  // a bare #/notable adopts the current site (sakura here) and rewrites in place
  await page.goto('/#/notable')
  await expect(page).toHaveURL(/#\/notable\/sakurazaka46$/)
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
  await page.goto('/#/notable/nogizaka46')
  await expect(page.locator('.muted-note')).toHaveText('No notable posts for Nogizaka46 yet.')
  await expect(page.locator('.notable-week')).toHaveCount(0)
  await expect(page.locator('.notable-shared')).toHaveText('Shared digest')
})
