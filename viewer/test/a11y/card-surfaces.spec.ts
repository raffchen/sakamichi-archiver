import { expect, test, type Locator, type Page } from '@playwright/test'
import { blogEntries } from './fixture'
import { mockBackend } from './harness'

/* 5.1: tinted canvas + elevated card surface (crisp line + subtle shadow),
   bubble reserved for chat/pills, and hover/elevation only on interactive
   card rows (not static digest, member-digest or rail cards). */

async function cardStyle(locator: Locator) {
  return locator.evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      bg: s.backgroundColor,
      border: s.borderTopColor,
      shadow: s.boxShadow,
    }
  })
}

async function tokens(page: Page) {
  return page.evaluate(() => {
    const s = getComputedStyle(document.documentElement)
    return {
      canvas: s.getPropertyValue('--canvas').trim(),
      surface: s.getPropertyValue('--surface').trim(),
      line: s.getPropertyValue('--line').trim(),
      bar: s.getPropertyValue('--bar').trim(),
      bubble: s.getPropertyValue('--bubble').trim(),
    }
  })
}

test('light: canvas, card surfaces and interactive-only row hover', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/blog/test-member*', (route) =>
    route.fulfill({
      json: { entries: blogEntries, total: 60, key: 'test-member', months: [{ month: '2026-11', count: 2 }] },
    }),
  )
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await page.locator('.member-digests').waitFor()

  expect(await tokens(page)).toEqual({
    canvas: '#f9f9fb',
    surface: '#fff',
    line: '#e5e7ed',
    bar: '#f2f3f7',
    bubble: '#f1f3f6',
  })

  const col = await page.locator('.col.blog-member').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(col).toBe('rgb(249, 249, 251)')

  const facts = page.locator('.facts-panel')
  const factsRest = await cardStyle(facts)
  expect(factsRest.bg).toBe('rgb(255, 255, 255)')
  expect(factsRest.border).toBe('rgb(229, 231, 237)')
  expect(factsRest.shadow).not.toBe('none')
  await facts.hover()
  await page.waitForTimeout(40)
  expect(await cardStyle(facts)).toEqual(factsRest)

  // month chips remain subtle --bubble pills
  const chip = page.locator('.digest-month-chip').first()
  expect(await chip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(241, 243, 246)')

  // pager circles share the card surface + border
  const pgBtn = page.locator('.blog-pager .pg-btn').first()
  expect(await pgBtn.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)')
  expect(await pgBtn.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe('rgb(229, 231, 237)')

  // clickable rows get the hover wash + accent border + elevated shadow
  const row = page.locator('.blog-post-row').first()
  const rowRest = await cardStyle(row)
  await row.hover()
  await page.waitForTimeout(40)
  const rowHover = await cardStyle(row)
  expect(rowHover.bg).not.toBe(rowRest.bg)
  expect(rowHover.border).not.toBe(rowRest.border)
  expect(rowHover.shadow).not.toBe(rowRest.shadow)

  // Digest storylines and rail cards are static: no hover treatment
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => window.innerWidth === 1440)
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await page.locator('.rail-right .rail-card').first().waitFor()
  const story = page.locator('.notable-storyline').first()
  const storyRest = await cardStyle(story)
  expect(storyRest.bg).toBe('rgb(255, 255, 255)')
  await story.hover()
  await page.waitForTimeout(40)
  expect(await cardStyle(story)).toEqual(storyRest)
  const railCard = page.locator('.rail-right .rail-card').first()
  const railRest = await cardStyle(railCard)
  await railCard.hover()
  await page.waitForTimeout(40)
  expect(await cardStyle(railCard)).toEqual(railRest)
})

test('dark: card/canvas separation, strong row hover, static cards and bubbles', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await page.locator('.member-digests').waitFor()
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
  })

  expect(await tokens(page)).toEqual({
    canvas: '#121216',
    surface: '#1c1c22',
    line: '#2e2f38',
    bar: '#19191f',
    bubble: '#26262c',
  })
  const col = await page.locator('.col.blog-member').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(col).toBe('rgb(18, 18, 22)')

  const facts = page.locator('.facts-panel')
  const factsRest = await cardStyle(facts)
  expect(factsRest.bg).toBe('rgb(28, 28, 34)')
  await facts.hover()
  await page.waitForTimeout(40)
  expect(await cardStyle(facts)).toEqual(factsRest)

  const row = page.locator('.blog-post-row').first()
  const rowRest = await cardStyle(row)
  expect(rowRest.bg).toBe('rgb(28, 28, 34)')
  await row.hover()
  await page.waitForTimeout(40)
  const rowHover = await cardStyle(row)
  expect(rowHover.bg).not.toBe(rowRest.bg)
  expect(rowHover.border).not.toBe(rowRest.border)
  expect(rowHover.shadow).not.toBe(rowRest.shadow)
  const brightness = (rgb: string) => {
    const n = rgb.match(/\d+/g)!.slice(0, 3).map(Number)
    return (n[0]! + n[1]! + n[2]!) / 3
  }
  expect(brightness(rowHover.bg)).toBeGreaterThan(brightness(rowRest.bg) + 5)

  // thread: bubbles keep --bubble while rail cards are static card surfaces
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await page.locator('.rail-right .rail-card').first().waitFor()
  const bubble = page.locator('.bubble').first()
  expect(await bubble.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(38, 38, 44)')
  const railCard = page.locator('.rail-right .rail-card').first()
  const railRest = await cardStyle(railCard)
  expect(railRest.bg).toBe('rgb(28, 28, 34)')
  await railCard.hover()
  await page.waitForTimeout(40)
  expect(await cardStyle(railCard)).toEqual(railRest)
})
