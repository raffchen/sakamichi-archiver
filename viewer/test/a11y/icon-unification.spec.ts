import { expect, test, type Page } from '@playwright/test'
import { archive, blogEntries } from './fixture'
import { mockBackend } from './harness'

/* 5.4: the last Font Awesome Solid glyphs are now inline stroke SVGs from
   lib/icons.ts — no Font Awesome CSS/font request, no <i class="fa-solid">,
   consistent SVG sizing across headers/pager/nav/selection/volume. */

const voiceMsg = {
  id: 99,
  type: 'voice' as const,
  at: '2026-11-04T10:00:00Z',
  updated: '2026-11-04T10:00:00Z',
  text: '',
  silent: false,
  fav: false,
  mime: null,
  file: null,
  thumb: null,
  poster: null,
  ratio: null,
  dur: 12,
  missing: false,
  textsTruncated: false,
}

const voiceArchive = {
  ...archive,
  members: [
    {
      ...archive.members[0]!,
      messages: [...archive.members[0]!.messages, voiceMsg],
      message_count: archive.members[0]!.message_count + 1,
    },
  ],
}

async function expectNoFontAwesome(page: Page, label: string) {
  await expect(page.locator('.fa-solid, i[class*="fa-"]'), label).toHaveCount(0)
  const families = await page.evaluate(() =>
    [...document.fonts].map((f) => f.family).filter((f) => /font.?awesome/i.test(f)),
  )
  expect(families, `${label}: Font Awesome font faces`).toEqual([])
}

test('screens render inline SVG icons with no Font Awesome markup or font requests', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (req) => requests.push(req.url()))
  await mockBackend(page)
  // pager (>= 2 pages) for the pager assertions below
  await page.route('**/api/blog/test-member*', (route) =>
    route.fulfill({ json: { entries: blogEntries, total: 105, key: 'test-member', months: [] } }),
  )

  // Thread header: back + media gallery replacements are SVGs sized 20px
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await expectNoFontAwesome(page, 'thread')
  const back = page.locator('.head .ic.back svg')
  await expect(back).toHaveAttribute('aria-hidden', 'true')
  await expect(back).toHaveCSS('width', '20px')
  const media = page.locator('.head .thread-media-link svg')
  await expect(media).toHaveAttribute('aria-hidden', 'true')
  await expect(media).toHaveCSS('width', '20px')
  await expect(media.locator('rect')).toHaveCount(1)

  // Gallery header: comment-dots is an outline bubble + 3 dots
  await page.goto('/#/talk/nogizaka46/test-member/gallery')
  await page.locator('.gbtn').first().waitFor()
  await expectNoFontAwesome(page, 'gallery')
  const thread = page.locator('.head a[aria-label="open thread"] svg')
  await expect(thread).toHaveAttribute('aria-hidden', 'true')
  await expect(thread).toHaveCSS('width', '20px')
  await expect(thread.locator('circle')).toHaveCount(3)

  // BlogPost: header back 20px, previous/next chevrons 14px
  await page.route('**/api/blog/test-member/1*', (route) =>
    route.fulfill({
      json: {
        entry: blogEntries[0],
        prev: { id: '2', title: '今日の出来事' },
        next: { id: '2', title: '今日の出来事' },
      },
    }),
  )
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await page.locator('.bp-title').waitFor()
  await expectNoFontAwesome(page, 'blog post')
  await expect(page.locator('.head .ic.back svg')).toHaveCSS('width', '20px')
  const navSvgs = page.locator('.bp-nav-btn svg')
  await expect(navSvgs).toHaveCount(2)
  await expect(navSvgs.first()).toHaveCSS('width', '14px')
  await expect(navSvgs.first()).toHaveAttribute('aria-hidden', 'true')

  // Pager: 14px arrows desktop, 12px compact on phone; accessible labels kept
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-pager').waitFor()
  await expectNoFontAwesome(page, 'pager desktop')
  const pagerSvgs = page.locator('.blog-pager .pg-btn svg')
  await expect(pagerSvgs).toHaveCount(4)
  await expect(pagerSvgs.first()).toHaveCSS('width', '14px')
  await expect(page.locator('.blog-pager .pg-btn[aria-label="next page"] svg')).toHaveAttribute(
    'aria-hidden',
    'true',
  )
  await page.setViewportSize({ width: 390, height: 800 })
  await page.waitForTimeout(150)
  await expect(page.locator('.blog-pager')).toHaveClass(/compact/)
  await expect(pagerSvgs.first()).toHaveCSS('width', '12px')

  // Selection bar: reused xmark SVG at 16px
  await page.locator('.blog-post-row .row-check').first().click({ force: true })
  await expect(page.locator('.sel-bar')).toBeVisible()
  await expectNoFontAwesome(page, 'selection')
  const selX = page.locator('.sel-bar .sel-x svg')
  await expect(selX).toHaveAttribute('aria-hidden', 'true')
  await expect(selX).toHaveCSS('width', '16px')

  expect(requests.filter((u) => /fontawesome|fa-solid/i.test(u))).toEqual([])
})

test('voice volume toggle uses the outline volume SVGs across mute/low/medium/high', async ({
  page,
}) => {
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: voiceArchive }))
  await page.route('**/api/index', (route) => route.fulfill({ json: voiceArchive }))
  await page.route('**/api/member/test-member', (route) =>
    route.fulfill({ json: voiceArchive.members[0] }),
  )
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/#/talk/nogizaka46/test-member')
  const toggle = page.locator('.vol-toggle')
  await expect(toggle).toBeVisible()
  await expectNoFontAwesome(page, 'voice')
  const volSvg = toggle.locator('svg')
  await expect(volSvg).toHaveAttribute('aria-hidden', 'true')
  await expect(volSvg).toHaveCSS('width', '14px')

  // default persisted volume is high (>= 2/3): three-wave path
  await expect(volSvg.locator('path')).toHaveCount(4)

  // mute swaps to the volume-xmark outline (same icon as the new mute state)
  await expect(toggle).toHaveAccessibleName('mute')
  await toggle.click()
  await expect(toggle).toHaveAccessibleName('unmute')
  expect(await volSvg.locator('path').last().getAttribute('d')).toContain('M15.5 9.5')

  // moving the slider unmutes and selects low / medium / high wave counts
  const slider = page.locator('.vol-slider')
  for (const [value, expectedD] of [
    ['0.1', 'M14.8 9.9a3.1 3.1'],
    ['0.5', 'M17.2 7.3a6.8 6.8'],
    ['0.9', 'M19.4 5.1a9.4 9.4'],
  ] as const) {
    await slider.evaluate((el, v) => {
      ;(el as HTMLInputElement).value = v
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    await expect(toggle).toHaveAccessibleName('mute')
    expect(await volSvg.locator('path').last().getAttribute('d')).toContain(expectedD)
  }
  await expectNoFontAwesome(page, 'voice unmuted')
})
