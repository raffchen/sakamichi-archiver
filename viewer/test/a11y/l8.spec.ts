import { expect, test } from '@playwright/test'
import { archive } from './fixture'
import { mockBackend } from './harness'

test('a long lightbox caption becomes a keyboard scroll target', async ({ page }) => {
  await mockBackend(page)
  const longArchive = {
    ...archive,
    members: archive.members.map((member) =>
      member.slug === 'test-member'
        ? {
            ...member,
            messages: member.messages.map((message) =>
              message.id === 2
                ? { ...message, text: '長いキャプションです。\n'.repeat(120) }
                : message,
            ),
          }
        : member,
    ),
  }
  await page.route('**/index.json', (route) => route.fulfill({ json: longArchive }))
  await page.route('**/api/index', (route) => route.fulfill({ json: longArchive }))

  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await page.locator('.shot-btn').first().click()

  const caption = page.locator('.lb-cap')
  await expect(caption).toBeVisible()
  await expect(caption).toHaveAttribute('tabindex', '0')
  await expect(page.locator('.lb')).toBeFocused()
  for (let i = 0; i < 8; i++) {
    if (await caption.evaluate((el) => el === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(caption).toBeFocused()

  const metrics = await caption.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
    }
  })
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight)
  expect(metrics.outlineStyle).not.toBe('none')
  expect(metrics.outlineWidth).toBeGreaterThanOrEqual(2)
  // 5.5: the caption is a custom-scroll region too (no native scrollbar)
  await expect(page.locator('.lb-cap-wrap .sb')).toHaveCount(1)
  await expect(page.locator('.sb-hit')).toHaveCount(0)
  expect(await caption.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe('none')

  const before = await caption.evaluate((el) => el.scrollTop)
  await page.keyboard.press('PageDown')
  await expect
    .poll(() => caption.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(before)
})
