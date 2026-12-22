import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'
import { memberDigests } from './fixture'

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
  const factsBtn = facts.getByRole('button', { name: 'Career facts' })
  await expect(factsBtn).toHaveAttribute('aria-expanded', 'false')
  await expect(facts.locator('.panel-title')).toHaveText('Career facts')
  await expect(facts.locator('.digest-meta')).toHaveText('Source: fan wiki')
  await expect(page.locator('#digest-facts-body')).toBeHidden()
  await factsBtn.click()
  await expect(factsBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#digest-facts-body')).toBeVisible()
  await expect(facts).toContainText('Birthday')
  await expect(facts).toContainText('2004-04-12')
  await expect(facts).toContainText('Tokyo, Japan')
  await expect(facts).toContainText('160 cm')
  await expect(facts).toContainText('2 A-sides')
  await expect(facts).toContainText('Centers')
  await expect(facts).toContainText('Test Single')

  const card = page.locator('.card-panel')
  await expect(card).toBeVisible()
  const cardBtn = card.getByRole('button', { name: 'Profile' })
  await expect(cardBtn).toHaveAttribute('aria-expanded', 'false')
  await expect(card.locator('.card-meta')).toHaveText(
    'Machine generated · as of 2026.11 · from 1 monthly digest · Gemma 4 E4B',
  )
  await expect(card.locator('.card-stats')).toHaveText('2 posts · 2026.10–2026.11 · 1/active month')
  await expect(page.locator('#digest-card-body')).toBeHidden()
  await cardBtn.click()
  await expect(cardBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#digest-card-body')).toBeVisible()
  await expect(card).toContainText('Themes')
  await expect(card).toContainText('Music and events')
  await expect(card).toContainText('Joined the group')
  await expect(card).not.toContainText('Old hobby') // stale current item hidden
  const cite = card.locator('.card-section a', { hasText: '#1' })
  await expect(cite).toHaveAccessibleName('Open post 1')
  await expect(cite).toHaveAttribute('href', '#/blog/nogizaka46/test-member?post=1')
  await cardBtn.click()
  await expect(page.locator('#digest-card-body')).toBeHidden()
})

test('the month digest panel is collapsible too', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  const panel = page.locator('.digest-panel')
  await expect(panel).toBeVisible()
  const toggle = panel.getByRole('button', { name: 'November reflections' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(panel.locator('.digest-summary')).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#digest-month-body')).toBeHidden()
})

test('career facts render independently before any card or monthly digest exists', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/digests/member/**', (route) =>
    route.fulfill({
      json: {
        ...memberDigests,
        card: null,
        months: [],
        generated: { count: 0, newest_month: null, oldest_month: null, latest_at: null },
      },
    }),
  )
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  const facts = page.locator('.facts-panel')
  await expect(facts).toBeVisible()
  await expect(page.locator('.card-panel')).toHaveCount(0)
  await expect(page.locator('.digest-timeline')).toHaveCount(0)
  await facts.getByRole('button', { name: 'Career facts' }).click()
  await expect(facts).toContainText('2004-04-12')
  await expect(facts).toContainText('Test Single')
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


test('desktop two-column member list keeps digest surfaces full width and cards side by side', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await page.getByRole('button', { name: 'Career facts' }).click()
  await page.getByRole('button', { name: 'Profile' }).click()
  const boxes = await page.evaluate(() => {
    const rect = (sel: string) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom }
    }
    return {
      col: rect('.col.blog-member'),
      md: rect('.member-digests'),
      facts: rect('.facts-panel'),
      card: rect('.card-panel'),
      row: rect('.blog-post-row'),
    }
  })
  expect(boxes.col).not.toBeNull()
  expect(boxes.md).not.toBeNull()
  expect(boxes.facts).not.toBeNull()
  expect(boxes.card).not.toBeNull()
  expect(boxes.row).not.toBeNull()
  // the digest block spans both post columns (col includes 14px side padding)
  expect(boxes.md!.w).toBeGreaterThan(boxes.col!.w * 0.9)
  // facts + profile sit side by side inside the two-column grid
  expect(Math.abs(boxes.facts!.y - boxes.card!.y)).toBeLessThan(2)
  expect(boxes.card!.x).toBeGreaterThanOrEqual(boxes.facts!.x + boxes.facts!.w - 1)
  expect(Math.abs(boxes.facts!.w - boxes.card!.w)).toBeLessThan(2)
  // the post rows start in the next grid row below the digest block
  expect(boxes.row!.y).toBeGreaterThanOrEqual(Math.max(boxes.facts!.bottom, boxes.card!.bottom) - 1)
})
