import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

/* A member key is scoped to the site its URL names (lib/app routing): a key
   from another group is a not-found that lands on that section's index for
   the site. It must explain itself twice over — visibly in the notice toast
   (the sighted-user twin, aria-hidden) and in the polite live region that
   screen readers get. The toast is not a second live region. */

const hash = (page: Page) => page.evaluate(() => location.hash)
const toast = (page: Page) => page.locator('.notice-toast')
const live = (page: Page) => page.locator('#app-status')

test('a blog key from another group: directory + visible notice + live region', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/sakura-member') // sakurazaka46's blog member
  await expect.poll(() => hash(page)).toBe('#/blog/nogizaka46')
  await expect(toast(page)).toBeVisible()
  await expect(toast(page)).toHaveText(
    'No such member in Nogizaka46. Showing the blog directory.',
  )
  await expect(toast(page)).toHaveAttribute('aria-hidden', 'true')
  await expect(live(page)).toContainText('No such member in Nogizaka46.')
})

test('a same-document hash edit gets the same feedback', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await page.evaluate(() => {
    location.hash = '#/talk/sakurazaka46/test-member' // test-member is nogizaka46's
  })
  await expect.poll(() => hash(page)).toBe('#/talk/sakurazaka46')
  await expect(toast(page)).toHaveText('No such member in Sakurazaka46. Showing Talk.')
  await expect(live(page)).toContainText('No such member in Sakurazaka46.')
})

test('a member-scoped search falls back to the unscoped screen with a note', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/member-search/nogizaka46/sakura-member')
  await expect.poll(() => hash(page)).toBe('#/search/nogizaka46')
  await expect(toast(page)).toHaveText(
    'No such member in Nogizaka46. Showing the message search.',
  )
})

test('an unknown site says so; an unknown route stays quiet', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nope/test-member')
  await expect.poll(() => hash(page)).toBe('#/blog/nogizaka46')
  await expect(toast(page)).toHaveText('Unknown site. Showing the blog directory.')

  await page.goto('/#/nope')
  await expect.poll(() => hash(page)).toBe('#/talk/nogizaka46')
  await expect(toast(page)).toHaveCount(0)
})

test('a real navigation clears the notice', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/sakura-member')
  await expect(toast(page)).toBeVisible()
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.head-name').first().waitFor()
  await expect(toast(page)).toHaveCount(0)
})
