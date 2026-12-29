import { expect, test, type Page } from '@playwright/test'
import { blogEntries } from './fixture'
import { mockBackend } from './harness'

/* The shell's Reading control (3.5): a device preference that multiplies the
   post's text only. On phones it lives in the unified Menu sheet's Reading
   section; desktop uses Display Settings in the NavRail footer. The archived
   markup keeps its own inline type sizes (they ride the same multiplier
   through the calc() wrappers cleanStyle adds), and images keep their size —
   2× is a bigger page, not a magnified screenshot. */

const KEY = 'sakamichi-viewer:post-scale'

/* one post with the type sizes real posts carry: an absolute 20px sub-head,
   a relative 1.2em line, and a 24px fixed line-height */
const inlineSized = {
  ...blogEntries[0]!,
  content:
    '<p>こんにちは。ブログの本文です。</p>' +
    '<div style="font-size:20px">大きい見出し</div>' +
    '<div style="font-size:1.2em">少し大きい行</div>' +
    '<div style="line-height:24px">固定行間の行</div>',
}

async function openPost(page: Page) {
  await mockBackend(page)
  await page.route('**/api/blog/test-member/1', (route) =>
    route.fulfill({ json: { entry: inlineSized, prev: null, next: null } }),
  )
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await page.locator('.bp-title').waitFor()
}

async function openMenuReading(page: Page) {
  const trigger = page.getByRole('button', { name: 'Menu', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Menu' })
  await expect(dialog).toBeVisible()
  return { trigger, dialog, reading: dialog.getByRole('group', { name: 'Reading' }) }
}

const bodyFont = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.querySelector('.bp-body')!).fontSize)

const postScale = (page: Page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--post-scale').trim(),
  )

test('the Reading section sets a text size that scales the post body', async ({ page }) => {
  await openPost(page)
  expect(await bodyFont(page)).toBe('14.5px')
  // no orphan Aa shortcut in the post header (3.5 decision)
  await expect(page.locator('.bp-aa')).toHaveCount(0)
  await expect(page.locator('.bp-textsize')).toHaveCount(0)

  const { trigger, dialog, reading } = await openMenuReading(page)
  await expect(reading.getByRole('button', { name: '100%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  await reading.getByRole('button', { name: '150%' }).click()
  // the choice applies live behind the sheet, persists, and stays pressed
  await expect.poll(() => bodyFont(page)).toBe('21.75px')
  expect(await postScale(page)).toBe('1.5')
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe('1.5')
  await expect(reading.getByRole('button', { name: '150%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(dialog).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('archived inline type sizes scale with the post, keeping their ratio', async ({ page }) => {
  await openPost(page)
  const sized = page.locator('.bp-body > div[style]')

  const read = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.bp-body > div[style]')].map((el) => ({
        font: parseFloat(getComputedStyle(el).fontSize),
        line: parseFloat(getComputedStyle(el).lineHeight),
      })),
    )

  /* engine rounding puts a hair on the computed line-heights (Blink: 62.64,
     Gecko: 62.6333) — the sizes are the contract, the leading gets a tolerance */
  const expectLead = async (want: [number, number][]) => {
    await expect
      .poll(async () => {
        const got = await read()
        return got.length === want.length &&
          got.every((g, i) => g.font === want[i]![0] && Math.abs(g.line - want[i]![1]) < 0.2)
      })
      .toBe(true)
  }

  await expectLead([
    [20, 36],
    [17.4, 31.32],
    [14.5, 24],
  ])

  const { reading } = await openMenuReading(page)
  await reading.getByRole('button', { name: '200%' }).click()
  /* absolute 20px → 40px, the 1.2em line scales with the base (29 × 1.2), and
     the post's fixed 24px line-height rides along instead of clamping the text */
  await expectLead([
    [40, 72],
    [34.8, 62.64],
    [29, 48],
  ])
  await expect(sized).toHaveCount(3)
})

test('the size survives a reload and is applied before the app mounts', async ({ page }) => {
  await openPost(page)
  const { dialog, reading } = await openMenuReading(page)
  await reading.getByRole('button', { name: '125%' }).click()
  await expect.poll(() => postScale(page)).toBe('1.25')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await page.reload()
  await page.locator('.bp-title').waitFor()
  // index.html's pre-paint script reads the same key (no flash of 1× text)
  expect(await postScale(page)).toBe('1.25')
  const reopened = await openMenuReading(page)
  await expect(reopened.reading.getByRole('button', { name: '125%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('Escape closes the unified Menu and returns focus to the trigger', async ({ page }) => {
  await openPost(page)
  const { trigger, dialog } = await openMenuReading(page)
  await expect(dialog).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})
