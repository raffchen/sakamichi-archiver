import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* Phase 4 global notable digest: nav entry, weekly groups, category badges,
   shared label, site filter, empty state, and entry → post navigation with
   the post's back chevron returning to /notable. */

test('the Notable tab lists week groups and entries link to posts and back', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const tab = page.locator('nav.tabs').getByRole('link', { name: 'Notable', exact: true })
  await expect(tab).toHaveAttribute('href', '#/notable')
  await tab.click()
  await expect(page).toHaveURL(/#\/notable$/)
  await expect(tab).toHaveAttribute('aria-current', 'page')

  await page.locator('.notable-entry').first().waitFor()
  await expect(page.locator('.notable-shared')).toHaveText('Shared digest')
  await expect(page.locator('.notable-count')).toContainText('3 notable posts · 2 weeks')
  await expect(page.locator('.notable-week')).toHaveCount(2)
  const firstWeek = page.locator('.notable-week').first()
  await expect(firstWeek.locator('.notable-week-head')).toContainText('Nov 30 – Dec 6, 2026')
  await expect(firstWeek.locator('.notable-week-code')).toHaveText('2026-W49')
  await expect(firstWeek.locator('.notable-entry')).toHaveCount(2)
  await expect(firstWeek.locator('.digest-kind')).toHaveText(['Milestone', 'Promo'])
  await expect(firstWeek.locator('.notable-blurb').first()).toHaveText('Hana reached a milestone.')
  await expect(firstWeek.locator('.notable-meta').first()).toContainText('テスト 花')

  const olderWeek = page.locator('.notable-week').nth(1)
  await expect(olderWeek.locator('.notable-week-head')).toContainText('Nov 23 – Nov 29, 2026')
  await expect(olderWeek.locator('.digest-kind')).toHaveText('Announcement')

  const link = firstWeek.locator('.notable-title', { hasText: 'はじめまして' })
  await expect(link).toHaveAttribute('href', '#/blog/nogizaka46/test-member?post=1&from=notable')
  await link.click()
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')
  const back = page.locator('a.ic.back')
  await expect(back).toHaveAttribute('href', '#/notable')
  await back.click()
  await expect(page).toHaveURL(/#\/notable$/)
  await expect(page.locator('.notable-entry')).toHaveCount(3)
})

test('the site filter narrows the weeks and drops empty groups', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/notable')
  await page.locator('.notable-entry').first().waitFor()

  const sakura = page.getByRole('button', { name: 'Sakurazaka46', exact: true })
  await sakura.click()
  await expect(sakura).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.notable-count')).toContainText('1 notable post · 1 week')
  await expect(page.locator('.notable-week')).toHaveCount(1)
  await expect(page.locator('.notable-week-code')).toHaveText('2026-W48')
  await expect(page.locator('.notable-entry')).toHaveCount(1)

  const nogi = page.getByRole('button', { name: 'Nogizaka46', exact: true })
  await nogi.click()
  await expect(page.locator('.notable-count')).toContainText('2 notable posts · 1 week')
  await expect(page.locator('.notable-week-code')).toHaveText('2026-W49')

  await page.getByRole('button', { name: 'All sites', exact: true }).click()
  await expect(page.locator('.notable-week')).toHaveCount(2)
})

test('an empty notable feed shows the empty state', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/digests/notable', (route) =>
    route.fulfill({
      json: {
        weeks: [],
        generated: { weeks: 0, entries: 0, latest_at: null },
      },
    }),
  )
  await page.goto('/#/notable')
  await expect(page.locator('.muted-note')).toHaveText('No notable posts yet.')
  await expect(page.locator('.notable-week')).toHaveCount(0)
  await expect(page.locator('.notable-shared')).toHaveText('Shared digest')
})
