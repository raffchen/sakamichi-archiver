import { expect, test } from '@playwright/test'
import { blogEntries, feedPosts } from './fixture'
import { mockBackend } from './harness'

/* 2.2: Blog directory / feed / member-list search + month + count strips live
   inside the scroll plane on phones (they scroll away so only the header —
   plus site pills on the directory — stays pinned). The mobile count summary
   is compact and page-aware; desktop pins the whole chrome block sticky and
   keeps the full Showing range + progress text. */

test('phone blog chrome is inside the scroll plane and scrolls away', async ({ page }) => {
  await mockBackend(page)
  // a short window keeps the fixture directory scrollable so the chrome can
  // be observed leaving the pinned area
  await page.setViewportSize({ width: 390, height: 420 })
  await page.goto('/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()

  await expect(page.locator('#main .blog-chrome .searchbar')).toHaveCount(1)
  await expect(page.locator('#main .blog-chrome')).toHaveCount(1)

  const before = await page.evaluate(() => {
    const box = (sel: string) => {
      const r = document.querySelector(sel)!.getBoundingClientRect()
      return { y: r.y, bottom: r.bottom }
    }
    return {
      head: box('.head'),
      sites: box('.sites'),
      screen: box('#main'),
      chrome: box('.blog-chrome'),
    }
  })
  // only header + site pills sit above the scroll plane on the directory
  expect(Math.abs(before.screen.y - before.sites.bottom)).toBeLessThanOrEqual(1)
  expect(before.chrome.y).toBeGreaterThanOrEqual(before.screen.y)

  const compact = page.locator('.blog-progress-strip .strip-compact')
  await expect(compact).toBeVisible()
  await expect(compact).toHaveText(/^\d+ posts · \d+ read$/)
  await expect(page.locator('.blog-progress-strip .strip-wide')).toBeHidden()

  await page.locator('#main').evaluate((el) => {
    el.scrollTop = 260
  })
  await expect
    .poll(async () =>
      page.locator('.blog-chrome').evaluate((el) => el.getBoundingClientRect().bottom),
    )
    .toBeLessThanOrEqual(before.screen.y + 1)
  const after = await page.evaluate(() => {
    const r = document.querySelector('.head')!.getBoundingClientRect()
    return r.y
  })
  expect(after).toBe(0)
})

test('phone member count summary is compact, page-aware and live', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()

  const compact = page.locator('.blog-count-strip .strip-compact')
  await expect(compact).toBeVisible()
  await expect(compact).toHaveText('2 posts · 0 read')
  await expect(page.locator('.blog-count-strip .strip-wide')).toBeHidden()
  await expect(page.locator('.blog-count-strip .rd-progress')).toBeHidden()

  // marking all read updates the compact summary in place
  await page.locator('.mark-all').filter({ hasText: 'Mark all read' }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Mark all read' })
    .click()
  await expect(compact).toHaveText('2 posts · 2 read')
  await expect(page.locator('.blog-count-strip .rd-progress')).toHaveText('2/2 read')
})

test('multi-page member list keeps its page range in the compact summary', async ({
  page,
}) => {
  await mockBackend(page)
  await page.route('**/api/blog/test-member*', (route) =>
    route.fulfill({ json: { entries: blogEntries, total: 105 } }),
  )
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()

  const compact = page.locator('.blog-count-strip .strip-compact')
  await expect(compact).toBeVisible()
  await expect(compact).toHaveText('1–25 of 105 · 0 read')
  await expect(page.locator('.blog-count-strip .strip-wide')).toBeHidden()
  await expect(page.locator('.blog-count-strip .rd-progress')).toBeHidden()
})

test('multi-page feed keeps its page range in the compact summary', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/blog?*', (route) =>
    route.fulfill({ json: { posts: feedPosts, total: 105 } }),
  )
  await page.goto('/#/blog/nogizaka46?sort=latest')
  await page.locator('.blog-post-row').first().waitFor()

  const compact = page.locator('.blog-count-strip .strip-compact')
  await expect(compact).toBeVisible()
  await expect(compact).toHaveText('1–25 of 105 · 0 read')
  await expect(page.locator('.blog-count-strip .strip-wide')).toBeHidden()
  await expect(page.locator('.blog-count-strip .rd-progress')).toBeHidden()
})

test('desktop keeps the blog chrome sticky inside the scroll plane', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()

  await expect(page.locator('#main .blog-chrome')).toHaveCount(1)
  await expect
    .poll(async () =>
      page.locator('.blog-chrome').evaluate((el) => getComputedStyle(el).position),
    )
    .toBe('sticky')
  await expect(page.locator('.blog-count-strip .strip-wide')).toBeVisible()
  await expect(page.locator('.blog-count-strip .strip-compact')).toBeHidden()
  await expect(page.locator('.blog-count-strip .rd-progress')).toBeVisible()

  const screenTop = await page.locator('#main').evaluate((el) => el.getBoundingClientRect().y)
  await page.locator('#main').evaluate((el) => {
    el.scrollTop = 240
  })
  const stickyTop = await page
    .locator('.blog-chrome')
    .evaluate((el) => el.getBoundingClientRect().y)
  expect(Math.abs(stickyTop - screenTop)).toBeLessThanOrEqual(1)
})
