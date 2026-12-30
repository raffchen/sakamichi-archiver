import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

/* 5.3: Latin-first body stack, 11px micro-text floor (12px for meta/prose),
   tabular numerals on dates/counts/chart values, and the small geometry
   adjustments that keep the floor comfortable (calendar cells, chart gutter). */

async function style(page: Page, selector: string, prop: string): Promise<string> {
  return page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop)
}

async function mockRail(page: Page) {
  await mockBackend(page)
  const months = [
    { month: '2026-12', count: 1 },
    { month: '2026-11', count: 2 },
    { month: '2019-02', count: 1 },
  ]
  const posts = [
    { id: 21, title: 'December post', at: '2026/12/02 10:00:00', thumb: null, thumbnail: null },
    { id: 20, title: 'November post', at: '2026/11/20 10:00:00', thumb: null, thumbnail: null },
  ]
  await page.route(/\/api\/blog\/test-member\?/, (route) =>
    route.fulfill({ json: { entries: posts, total: 4, key: 'test-member', months } }),
  )
}

test('body uses a Latin-first stack and the right rail holds the 11px floor with tabular numerals', async ({
  page,
}) => {
  await mockRail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await page.locator('aside.rail-right .rail-card h3').first().waitFor()

  const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily)
  expect(fontFamily.indexOf('system-ui')).toBeLessThan(fontFamily.indexOf('Hiragino Sans'))
  expect(fontFamily.indexOf('Segoe UI')).toBeLessThan(fontFamily.indexOf('Yu Gothic UI'))
  expect(fontFamily.indexOf('Hiragino Sans')).toBeLessThan(fontFamily.indexOf('Noto Sans JP'))

  await expect(page.locator('.rail-card h3').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.rail-btn').first()).toHaveCSS('font-size', '11.5px')
  await expect(page.locator('.rail-progress-line')).toHaveCSS('font-size', '11.5px')
  await expect(page.locator('.rail-note').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.rail-link')).toHaveCSS('font-size', '12px')
  await expect(page.locator('.rail-mini-date').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.bp-date')).toHaveCSS('font-size', '12px')

  for (const sel of ['.rail-progress-line', '.rail-mini-date', '.bp-date']) {
    expect(await style(page, sel, 'font-variant-numeric')).toBe('tabular-nums')
  }

  // the month picker opens to the 38px cells + 11px day counts
  const cal = page.locator('aside.rail-right details.rail-cal')
  await cal.locator('summary.rail-cal-trigger').click()
  const panel = cal.locator('.rail-cal-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.rail-cal-n').first()).toHaveCSS('font-size', '11px')
  await expect(panel.locator('.rail-cal-grid button').first()).toHaveCSS('font-size', '11px')
  await expect(panel.locator('.rail-cal-grid button').first()).toHaveCSS('min-height', '38px')
  expect(await style(page, '.rail-cal-n', 'font-variant-numeric')).toBe('tabular-nums')
})

test('Digest and member digest fine print meets the floor with tabular dates/counts', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()

  // 6.11: month h2 18px > headline h3 16px > summary 13.5px > metadata 12px
  // (5.3's 11px floor still holds for the rail/filter/badge micro-text)
  await expect(page.locator('.notable-month-head').first()).toHaveCSS('font-size', '18px')
  await expect(page.locator('.notable-headline').first()).toHaveCSS('font-size', '16px')
  await expect(page.locator('.notable-summary').first()).toHaveCSS('font-size', '13.5px')
  await expect(page.locator('.notable-cite-title').first()).toHaveCSS('font-size', '13px')
  await expect(page.locator('.notable-month-count').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.notable-kind').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.notable-significance').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.notable-date').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.notable-post-date').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.notable-angle').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.notable-related-toggle').first()).toHaveCSS('font-size', '12.5px')
  await expect(page.locator('.rail-right .rail-card h3').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.notable-kind-filter-count').first()).toHaveCSS('font-size', '11px')
  for (const sel of ['.notable-date', '.notable-post-date', '.notable-kind-filter-count']) {
    expect(await style(page, sel, 'font-variant-numeric')).toBe('tabular-nums')
  }
  // sticky month heading with translucent canvas + blur wash
  const monthHead = page.locator('.notable-month-head').first()
  await expect(monthHead).toHaveCSS('position', 'sticky')
  await expect(monthHead).toHaveCSS('top', '0px')
  expect(await style(page, '.notable-month-head', 'backdrop-filter')).toContain('blur(10px)')

  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.blog-post-row').first().waitFor()
  await page.locator('.digest-panel').waitFor()
  await page.locator('details.card-panel summary').click()
  await page.locator('.card-item-seen').first().waitFor()

  await expect(page.locator('.digest-timeline-label')).toHaveCSS('font-size', '11px')
  await expect(page.locator('.digest-month-chip').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.digest-month')).toHaveCSS('font-size', '11px')
  await expect(page.locator('.digest-meta').first()).toHaveCSS('font-size', '12px')
  await expect(page.locator('.card-stats')).toHaveCSS('font-size', '12px')
  await expect(page.locator('.card-section h3').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.card-item-seen').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.digest-kind').first()).toHaveCSS('font-size', '11px')
  await expect(page.locator('.digest-cite').first()).toHaveCSS('font-size', '11px')
  for (const sel of ['.digest-meta', '.card-stats', '.card-item-seen', '.digest-cite']) {
    expect(await style(page, sel, 'font-variant-numeric')).toBe('tabular-nums')
  }
})

test('search palette badges, sub-labels and keycaps use the 11px floor', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/search*', (route) =>
    route.fulfill({
      json: {
        available: true,
        took_ms: 12,
        exact: [
          {
            type: 'message',
            slug: 'test-member',
            id: 1,
            member: 'テスト 花',
            at: '2026-11-01T10:00:00Z',
            mtype: 'text',
            site: 'nogizaka46',
            avatar: null,
            parts: [{ s: 'こんにちは、' }, { s: 'テスト', hit: true }, { s: 'です。' }],
          },
        ],
        related: [
          {
            type: 'blog',
            key: 'test-member',
            id: '1',
            title: 'はじめまして',
            member: 'テスト 花',
            at: '2026/11/01 10:00:00',
            site: 'nogizaka46',
            avatar: null,
            parts: [{ s: 'こんにちは。' }],
            score: 0.87,
          },
          {
            type: 'message',
            slug: 'test-member',
            id: 2,
            member: 'テスト 花',
            at: '2026-11-02T10:00:00Z',
            mtype: 'text',
            site: 'nogizaka46',
            avatar: null,
            parts: [{ s: 'テスト' }],
            score: 0.72,
          },
        ],
      },
    }),
  )
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await page.locator('.search-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await dialog.getByRole('searchbox', { name: 'Search query' }).fill('テスト')
  await dialog.locator('.hit').first().waitFor()
  await dialog.locator('.sim').first().waitFor()

  await expect(dialog.locator('.hit .badge').first()).toHaveCSS('font-size', '11px')
  await expect(dialog.locator('.hit .sim').first()).toHaveCSS('font-size', '11px')
  await expect(dialog.locator('.sub-label').first()).toHaveCSS('font-size', '11px')
  await expect(dialog.locator('.sp-esc')).toHaveCSS('font-size', '11px')
  await expect(dialog.locator('.sp-keys kbd').first()).toHaveCSS('font-size', '11px')
  expect(
    await dialog.locator('.hit .sim').first().evaluate((el) => getComputedStyle(el).fontVariantNumeric),
  ).toBe('tabular-nums')
})

test('Info chart labels are 11px with a 48px gutter and tabular values', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll<HTMLButtonElement>('aside.rail-left .rail-nav button')]
      .find((b) => b.textContent?.trim() === 'Info')
    btn!.click()
  })
  const dialog = page.getByRole('dialog', { name: 'blog archive info' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'All', exact: true }).click()
  await dialog.locator('.chart').waitFor()

  await expect(dialog.locator('.tlabel').first()).toHaveCSS('font-size', '11px')
  await expect(dialog.locator('.xlab').first()).toHaveCSS('font-size', '11px')
  await expect(dialog.locator('.ycount').first()).toHaveCSS('font-size', '11px')
  expect(await style(page, '.sheet .card .chart', 'margin-left')).toBe('48px')
  expect(await style(page, '.sheet .card .tlabel', 'width')).toBe('44px')
  expect(await style(page, '.sheet .card .tline', 'left')).toBe('48px')
  expect(await style(page, '.sheet .card .xlabels', 'margin-left')).toBe('48px')
  expect(await style(page, '.sheet .card .grid', 'left')).toBe('-48px')
  for (const sel of ['.sheet .card .tlabel', '.sheet .card .xlab', '.sheet .card .ycount']) {
    expect(await style(page, sel, 'font-variant-numeric')).toBe('tabular-nums')
  }
})

test('no visible text below the 11px floor on representative screens', async ({ page }) => {
  await mockRail(page)
  const routes = [
    { path: '/#/talk/nogizaka46', width: 390, ready: '.cell' },
    { path: '/#/blog/nogizaka46', width: 390, ready: '.blog-card' },
    { path: '/#/blog/nogizaka46/test-member?month=2026-11', width: 390, ready: '.digest-panel' },
    { path: '/#/blog/nogizaka46/test-member?post=1', width: 1440, ready: '.rail-mini-row' },
    { path: '/#/digest/nogizaka46', width: 1440, ready: '.notable-storyline' },
    { path: '/#/talk/nogizaka46/test-member', width: 390, ready: '.msg' },
  ]
  for (const r of routes) {
    await page.setViewportSize({ width: r.width, height: 900 })
    await page.goto(r.path)
    await page.locator(r.ready).first().waitFor()
    const small = await page.evaluate(() => {
      const out: string[] = []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        const text = (node.textContent ?? '').trim()
        if (!text) continue
        const el = node.parentElement
        if (!el) continue
        if (el.closest('svg, script, style, noscript')) continue
        const cs = getComputedStyle(el)
        if (cs.display === 'none' || cs.visibility === 'hidden') continue
        if (el.getClientRects().length === 0) continue
        const size = parseFloat(cs.fontSize)
        if (size < 11) {
          out.push(`${el.tagName.toLowerCase()}.${el.className} ${size}px: ${text.slice(0, 30)}`)
        }
      }
      return [...new Set(out)]
    })
    expect(small, `sub-11px visible text on ${r.path}`).toEqual([])
  }
})
