import { expect, test } from '@playwright/test'
import { archive } from './fixture'
import { mockBackend } from './harness'

test('lightbox caption is a fixed one-line strip with a full-text dialog', async ({ page }) => {
  await mockBackend(page)
  const base = archive.members[0]!
  const photo = base.messages.find((m) => m.id === 2)!
  const extraPhoto = {
    ...photo,
    id: 4,
    at: '2026-11-04T10:00:00Z',
    text: '',
  }
  const longArchive = {
    ...archive,
    totals: { ...archive.totals, messages: base.message_count + 1, media: 2 },
    members: archive.members.map((member) =>
      member.slug === 'test-member'
        ? {
            ...member,
            messages: [
              ...member.messages.map((message) =>
                message.id === 2
                  ? { ...message, text: '長いキャプションです。\n'.repeat(120) }
                  : message,
              ),
              extraPhoto,
            ],
            counts: { ...member.counts, picture: 2 },
            message_count: member.message_count + 1,
            media_count: 2,
          }
        : member,
    ),
  }
  await page.route('**/index.json', (route) => route.fulfill({ json: longArchive }))
  await page.route('**/api/index', (route) => route.fulfill({ json: longArchive }))

  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await page.locator('.shot-btn').first().click()

  const lb = page.locator('.lb')
  const caption = page.locator('.lb-cap')
  await expect(caption).toBeVisible()
  // the strip is one fixed-height line; caption length cannot move the media box
  const strip = await caption.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      height: el.getBoundingClientRect().height,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflowing: el.scrollWidth > el.clientWidth,
    }
  })
  expect(strip.height).toBe(44)
  expect(strip.whiteSpace).toBe('nowrap')
  expect(strip.textOverflow).toBe('ellipsis')
  expect(strip.overflowing).toBe(true)
  const longBody = (await lb.locator('.lb-body').boundingBox())!
  const longWrap = (await lb.locator('.lb-cap-wrap').boundingBox())!
  expect(longWrap.height).toBe(44)

  // the caption-less neighbour keeps the same media box and strip height
  await lb.locator('.lb-nav.r').click()
  await expect(lb.locator('.lb-top')).toContainText('2 / 2')
  const shortBody = (await lb.locator('.lb-body').boundingBox())!
  const shortWrap = (await lb.locator('.lb-cap-wrap').boundingBox())!
  expect(shortBody.height).toBe(longBody.height)
  expect(shortWrap.height).toBe(longWrap.height)
  await expect(lb.locator('.lb-cap')).toHaveCount(0)

  // back to the long caption; tapping the strip opens the full text dialog
  await lb.locator('.lb-nav.l').click()
  await expect(lb.locator('.lb-top')).toContainText('1 / 2')
  await caption.click()
  const dialog = page.getByRole('dialog', { name: 'Caption' })
  await expect(dialog).toBeVisible()
  await expect(lb).toBeVisible()
  const full = dialog.locator('.lb-cap-full')
  await expect(full).toBeVisible()
  // 5.5: the full caption is a custom-scroll region too (no native scrollbar)
  await expect(dialog.locator('.lb-cap-full-wrap > .sb')).toHaveCount(1)
  await expect(page.locator('.sb-hit')).toHaveCount(0)
  expect(await full.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe('none')

  const metrics = await full.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      tabIndex: el.tabIndex,
    }
  })
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight)
  expect(metrics.tabIndex).toBe(0)

  // keyboard: Esc closes only the caption dialog and returns focus to the strip
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(lb).toBeVisible()
  await expect(caption).toBeFocused()

  // keyboard: Enter opens it, Tab reaches the overflowing full caption, PageDown scrolls
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  for (let i = 0; i < 4; i++) {
    if (await full.evaluate((el) => el === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(full).toBeFocused()
  const outline = await full.evaluate((el) => {
    const style = getComputedStyle(el)
    return { outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) }
  })
  expect(outline.outlineStyle).not.toBe('none')
  expect(outline.outlineWidth).toBeGreaterThanOrEqual(2)
  const before = await full.evaluate((el) => el.scrollTop)
  await page.keyboard.press('PageDown')
  await expect
    .poll(() => full.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(before)
})
