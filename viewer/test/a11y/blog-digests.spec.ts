import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* Phase 2 digest surfaces on the member page: timeline chip selects the month
   filter, the month panel shows the digest with its provenance label, and
   citations open the post in the current listing context. */

test('the digest timeline selects a month and its panel renders citations', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/test-member')

  const chip = page.locator('.digest-month-chip', { hasText: '2026.11' })
  await expect(chip).toBeVisible()
  await expect(chip).toHaveAccessibleName('November 2026 digest — 2026.11')
  await expect(chip).toHaveAttribute('href', '#/blog/nogizaka46/test-member?month=2026-11')
  await expect(page.locator('.digest-panel')).toHaveCount(0)

  await chip.click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?month=2026-11$/)
  await expect(chip).toHaveAttribute('aria-current', 'true')

  const panel = page.locator('.digest-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.digest-title')).toHaveText('November reflections')
  await expect(panel.locator('.digest-meta')).toHaveText(
    'Machine generated from 2 posts · Gemma 4 E4B',
  )
  await expect(panel.locator('.digest-summary')).toHaveText(
    'Hana shared a greeting and a photo update.',
  )
  await expect(panel.locator('.digest-bullets li')).toHaveCount(2)
  await expect(panel.locator('.digest-bullets')).toContainText('Hana wrote a greeting.')
  await expect(panel.locator('.digest-bullets')).toContainText('She shared a photo update.')
  await expect(panel.locator('.digest-kind')).toHaveText('Announcement')
  await expect(panel.locator('.digest-blurb')).toHaveText('Hana announced a photo update.')

  const cite = panel.locator('.digest-bullets a', { hasText: '#1' })
  await expect(cite).toHaveAccessibleName('Open post 1')
  await expect(cite).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?month=2026-11&post=1',
  )
  await cite.click()
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?month=2026-11&post=1$/)
})

test('digests render for a blog reader even when the talk login gate is required', async ({
  page,
}) => {
  await mockBackend(page, { authRequired: true })
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.blog-post-row').first().waitFor()
  await page.locator('.digest-panel').waitFor()
  await expect(page.locator('.digest-panel .digest-title')).toHaveText('November reflections')
  await expect(page.locator('.digest-month-chip')).toHaveCount(1)
})

test('a failing digest endpoint hides the digest surfaces without breaking the feed', async ({
  page,
}) => {
  await mockBackend(page)
  await page.route('**/api/digests/member/**', (route) =>
    route.fulfill({ status: 503, json: { error: 'digests unavailable' } }),
  )
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.blog-post-row').first().waitFor()
  await expect(page.locator('.digest-timeline')).toHaveCount(0)
  await expect(page.locator('.digest-panel')).toHaveCount(0)
})
