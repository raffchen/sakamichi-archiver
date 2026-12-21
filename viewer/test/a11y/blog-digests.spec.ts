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


test('member facts and profile card render with evidence links and hide stale current items', async ({
  page,
}) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/test-member')

  const facts = page.locator('.facts-panel')
  await expect(facts).toBeVisible()
  await expect(facts.locator('.panel-title')).toHaveText('Career facts')
  await expect(facts.locator('.digest-meta')).toHaveText('Source: fan wiki')
  await expect(facts).toContainText('Birthday')
  await expect(facts).toContainText('2004-04-12')
  await expect(facts).toContainText('Tokyo, Japan')
  await expect(facts).toContainText('160 cm')
  await expect(facts).toContainText('2 A-sides')
  await expect(facts).toContainText('Centers')
  await expect(facts).toContainText('Test Single')

  const card = page.locator('.card-panel')
  await expect(card).toBeVisible()
  await expect(card.locator('.panel-title')).toHaveText('Profile')
  await expect(card.locator('.card-meta')).toHaveText(
    'Machine generated · as of 2026.11 · from 1 monthly digest · Gemma 4 E4B',
  )
  await expect(card.locator('.card-stats')).toHaveText('2 posts · 2026.10–2026.11 · 1/active month')
  await expect(card).toContainText('Themes')
  await expect(card).toContainText('Music and events')
  await expect(card).toContainText('Joined the group')
  await expect(card).not.toContainText('Old hobby') // stale current item hidden
  const cite = card.locator('.card-section a', { hasText: '#1' })
  await expect(cite).toHaveAccessibleName('Open post 1')
  await expect(cite).toHaveAttribute('href', '#/blog/nogizaka46/test-member?post=1')
})

test('a member with no digests, card or facts shows the empty state', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/digests/member/**', (route) =>
    route.fulfill({
      json: {
        card: null,
        facts: null,
        months: [],
        generated: { count: 0, newest_month: null, oldest_month: null, latest_at: null },
      },
    }),
  )
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.blog-post-row').first().waitFor()
  await expect(page.locator('.digest-empty')).toHaveText('No digests or member card yet.')
  await expect(page.locator('.digest-timeline')).toHaveCount(0)
  await expect(page.locator('.digest-panel')).toHaveCount(0)
  await expect(page.locator('.facts-panel')).toHaveCount(0)
  await expect(page.locator('.card-panel')).toHaveCount(0)
})
