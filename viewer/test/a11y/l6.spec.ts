import { expect, test } from '@playwright/test'
import { blogEntries } from './fixture'
import { mockBackend } from './harness'

test('blog post sanitises archived HTML and normalises links', async ({ page }) => {
  await mockBackend(page)
  const entry = {
    ...blogEntries[0]!,
    content:
      '<p>safe</p>' +
      '<script>window.__xss = 1</script>' +
      '<style>.col { display: none }</style>' +
      '<iframe src="https://evil.example"></iframe>' +
      '<img src="x" onerror="window.__xss = 2">' +
      '<form action="https://evil.example"><input name="pw">form text</form>' +
      '<a href="https://example.com/post" target="_top" rel="opener">external</a>',
  }
  await page.route('**/api/blog/test-member/1', (route) =>
    route.fulfill({ json: { entry, prev: null, next: null } }),
  )
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await page.locator('.bp-title').waitFor()

  const body = page.locator('.blog-post div[lang="ja"]')
  await expect(body).toContainText('safe')
  await expect(body.locator('script, style, iframe, form, input')).toHaveCount(0)
  await expect(body.locator('[onerror]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as Window & { __xss?: number }).__xss)).toBeUndefined()

  const external = body.getByRole('link', { name: 'external' })
  await expect(external).toHaveAttribute('target', '_blank')
  await expect(external).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(external).toHaveAttribute('referrerpolicy', 'no-referrer')
})
