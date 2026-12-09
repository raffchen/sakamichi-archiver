import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* The 文A chip is anchored to the original bubble's bottom-right corner and
   the translation renders as its own block underneath, so revealing it must
   never move the control (the bubble's height stays put). */
test('the translation chip holds its corner when the translation appears', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')

  const msg = page.locator('.msg.text').first()
  const bubble = msg.locator('.bubble')
  const chip = msg.getByRole('button', { name: 'Show English translation' })
  await chip.waitFor()

  const before = { bubble: await bubble.boundingBox(), chip: await chip.boundingBox() }
  expect(before.bubble).not.toBeNull()
  expect(before.chip).not.toBeNull()

  // outside the bubble, its bottom edge level with the bubble's bottom edge
  expect(before.chip!.x).toBeGreaterThan(before.bubble!.x + before.bubble!.width)
  expect(
    Math.abs(before.chip!.y + before.chip!.height - (before.bubble!.y + before.bubble!.height)),
  ).toBeLessThanOrEqual(1)

  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  const translated = msg.locator('.bubble-en')
  await expect(translated).toBeVisible()

  const after = { bubble: await bubble.boundingBox(), chip: await chip.boundingBox() }
  expect(after.bubble).toEqual(before.bubble)
  expect(after.chip).toEqual(before.chip)

  // the translation is laid out below the original bubble, not inside it
  const en = await translated.boundingBox()
  expect(en!.y).toBeGreaterThanOrEqual(before.bubble!.y + before.bubble!.height)
})

/* the label names which model produced the English, so the reader can tell
   the off-box Gemma backfill from the server-side FuguMT filler */
test('the translation label names the source model', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')

  const text = page.locator('.msg.text').first()
  const picture = page.locator('.msg.picture').first()

  await text.getByRole('button', { name: 'Show English translation' }).click()
  await expect(text.locator('.bubble-en-label')).toHaveText('Machine translation · Gemma 4 26B A4B')

  await picture.getByRole('button', { name: 'Show English translation' }).click()
  await expect(picture.locator('.bubble-en-label')).toHaveText('Machine translation · FuguMT')
})
