import { expect, test } from '@playwright/test'

test('no-JavaScript fallback explains that the viewer needs JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false })
  const page = await context.newPage()
  await page.goto('/')

  await expect(
    page.getByRole('heading', { name: 'Sakamichi Message Archive' }),
  ).toBeVisible()
  await expect(page.locator('.noscript p').first()).toHaveText(
    'This viewer needs JavaScript to display the archive.',
  )
  await expect(page.locator('.noscript p').nth(1)).toHaveText(
    'Enable JavaScript in your browser, then reload this page.',
  )

  await context.close()
})
