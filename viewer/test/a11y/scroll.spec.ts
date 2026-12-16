import { expect, test, type Page } from '@playwright/test'
import { archive } from './fixture'
import { mockBackend } from './harness'

/* A taller gallery than the single-photo fixture: the All tab overflows (so
   the rail has a thumb at the bottom), while Videos is two items across two
   months that fit on screen. Switching tabs used to keep the old thumb's grab
   band below the scrollport and leave a scroll range on a fitting tab. */
function oversizedGallery() {
  const base = archive.members[0]!
  const pic = base.messages[1]!
  const media = Array.from({ length: 32 }, (_, i) => {
    const month = i < 16 ? 9 : 10
    const day = (i % 16) + 1
    const at = new Date(Date.UTC(2026, month, day, 10)).toISOString()
    return { ...pic, id: 100 + i, at, updated: at, text: `photo ${i}` }
  })
  const videos = [0, 1].map((i) => {
    const at = new Date(Date.UTC(2026, 9 + i, 20, 10)).toISOString()
    return {
      ...pic,
      id: 200 + i,
      type: 'video' as const,
      at,
      updated: at,
      dur: 10,
      text: `video ${i}`,
    }
  })
  const messages = [...base.messages.filter((m) => m.type === 'text'), ...media, ...videos]
  return {
    ...archive,
    totals: { messages: messages.length, media: media.length + videos.length },
    members: [{ ...base, messages, message_count: messages.length, media_count: media.length + videos.length }],
  }
}

async function serveGallery(page: Page) {
  const data = oversizedGallery()
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: data }))
  await page.route('**/api/index', (route) => route.fulfill({ json: data }))
}

test('a gallery tab whose media fit does not scroll', async ({ page }) => {
  await serveGallery(page)
  await page.goto('/#/talk/nogizaka46/test-member/gallery')

  const screen = page.locator('.screen')
  await expect(page.locator('.mgrid figure')).toHaveCount(34)
  await expect
    .poll(() => screen.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(16)

  await page.locator('.tabs-row button[aria-label="Videos"]').click()
  await expect(page.locator('.mgrid figure')).toHaveCount(2)
  /* let the gallery's own scroll-to-newest rAF and 350ms settle pass */
  await page.waitForTimeout(450)
  expect(await screen.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
  expect(await screen.evaluate((el) => el.scrollTop)).toBe(0)

  await screen.focus()
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(100)
  expect(await screen.evaluate((el) => el.scrollTop)).toBe(0)

  /* browser/CSS zoom leaves the plane a fractional layout height while
     clientHeight rounds to an integer. The rail takes the fractional height,
     so it cannot hang past the scrollport and open a subpixel scroll range. */
  await screen.evaluate((el) => {
    el.style.flex = 'none'
    el.style.height = '500.6px'
  })
  await expect
    .poll(() =>
      screen.evaluate(
        (el) =>
          el.querySelector('.sb-rail')!.getBoundingClientRect().height <=
          el.getBoundingClientRect().height + 0.01,
      ),
    )
    .toBe(true)
  const fractional = await screen.evaluate((el) => {
    el.scrollTop = 99999
    const max = el.scrollTop
    el.scrollTop = 0
    return { max }
  })
  expect(fractional.max).toBe(0)
})
