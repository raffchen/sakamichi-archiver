import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

/* 3.3: the month/year archive calendar lives in BlogMember at every width:
   below 45rem a pinned header calendar button opens a bottom sheet; at 45rem+
   a labelled toolbar pill inside sticky .blog-chrome opens an anchored
   popover. Selecting a month drives the same ?month= filter as the chip and
   post-rail link. */

const MONTHS = [
  { month: '2026-12', count: 1 },
  { month: '2025-11', count: 1 },
]
const POSTS = [
  {
    id: '21',
    title: 'December 2026 post',
    creator: 'テスト 花',
    at: '2026/12/02 10:00:00',
    link: null,
    thumbnail: null,
    thumb: null,
    content: '<p>december</p>',
    lead: 'december',
  },
  {
    id: '5',
    title: 'November 2025 post',
    creator: 'テスト 花',
    at: '2025/11/03 10:00:00',
    link: null,
    thumbnail: null,
    thumb: null,
    content: '<p>november</p>',
    lead: 'november',
  },
]

async function mockMemberMonths(page: Page) {
  await mockBackend(page)
  await page.route('**/api/blog/test-member*', (route) => {
    const month = new URL(route.request().url()).searchParams.get('month')
    const entries = month
      ? POSTS.filter((p) => p.at.startsWith(month.replace('-', '/')))
      : POSTS
    return route.fulfill({
      json: { entries, total: entries.length, key: 'test-member', months: MONTHS },
    })
  })
}

test('phone header calendar opens a 3-column bottom sheet and filters the list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockMemberMonths(page)
  await page.goto('/#/blog/nogizaka46/test-member')
  await expect(page.locator('.blog-post-row')).toHaveCount(2)

  const cal = page.locator('.head-cal')
  await expect(cal).toBeVisible()
  await expect(cal).toHaveAccessibleName('Filter posts by month: All months')
  await expect(cal).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.month-picker')).toBeHidden()
  const calBox = (await cal.boundingBox())!
  expect(Math.round(calBox.width)).toBe(34)

  await cal.click()
  const sheet = page.getByRole('dialog', { name: 'Filter posts by month' })
  await expect(sheet).toBeVisible()
  await expect(cal).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')
  const sheetBox = (await sheet.boundingBox())!
  expect(Math.round(sheetBox.x)).toBe(0)
  expect(Math.round(sheetBox.width)).toBe(390)
  expect(Math.round(sheetBox.y + sheetBox.height)).toBe(844)

  // touch sizing: 44px year controls/close, 50px 3-column cells, 46px All months
  for (const sel of ['.mbm-close', '.rail-cal-step', '.rail-cal-year']) {
    const box = (await sheet.locator(sel).first().boundingBox())!
    expect(Math.min(box.width, box.height), sel).toBeGreaterThanOrEqual(44)
  }
  const cells = sheet.locator('.rail-cal-grid button')
  await expect(cells).toHaveCount(12)
  const cellBoxes = await cells.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    }),
  )
  expect(cellBoxes[0]!.y).toBe(cellBoxes[1]!.y)
  expect(cellBoxes[1]!.y).toBe(cellBoxes[2]!.y)
  expect(cellBoxes[3]!.y).toBeGreaterThan(cellBoxes[0]!.y)
  expect(cellBoxes[0]!.h).toBeGreaterThanOrEqual(50)
  const allMonths = sheet.getByRole('button', { name: 'All months', exact: true })
  expect((await allMonths.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(allMonths).toHaveAttribute('aria-pressed', 'true')
  await expect(sheet.getByRole('button', { name: /January 2026, no posts/ })).toBeDisabled()

  const year = sheet.getByRole('combobox', { name: /Calendar year/ })
  await expect(year).toHaveValue('2026')
  await expect(year.locator('option')).toHaveText(['2026', '2025'])
  await year.selectOption('2025')
  await expect(sheet.getByRole('group', { name: 'Months in 2025' })).toBeVisible()
  await sheet.getByRole('button', { name: /November 2025, 1 post/ }).click()

  await expect(sheet).toHaveCount(0)
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')
  await expect(cal).toBeFocused()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?month=2025-11$/)
  await expect(cal).toHaveAccessibleName('Filter posts by month: November 2025, 1 post')
  await expect(cal.locator('.cal-badge')).toHaveText('1')
  await expect(page.locator('.month-filter-chip')).toContainText('2025.11')
  await expect(page.locator('.blog-post-row')).toHaveCount(1)
  await expect(page.locator('.blog-post-row')).toContainText('November 2025 post')
  await expect(page.locator('.blog-count-strip .strip-compact')).toHaveText('1 post · 0/2 read')

  // chip × clears the filter (and the header badge)
  await page.getByRole('button', { name: 'Clear month filter' }).click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member$/)
  await expect(page.locator('.blog-post-row')).toHaveCount(2)
  await expect(cal).toHaveAccessibleName('Filter posts by month: All months')
  await expect(cal.locator('.cal-badge')).toHaveCount(0)

  // reopening starts on the selected year; Esc / backdrop close and restore focus
  await cal.click()
  await expect(page.getByRole('dialog', { name: 'Filter posts by month' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(cal).toBeFocused()

  await cal.click()
  await expect(sheet).toBeVisible()
  await page.mouse.click(8, 8)
  await expect(sheet).toHaveCount(0)
  await expect(cal).toBeFocused()
})

test('desktop toolbar pill opens an anchored 4-column calendar popover', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await mockMemberMonths(page)
  await page.goto('/#/blog/nogizaka46/test-member')
  await expect(page.locator('.blog-post-row')).toHaveCount(2)

  await expect(page.locator('.head-cal')).toBeHidden()
  const trigger = page.locator('.month-trigger')
  await expect(trigger).toBeVisible()
  await expect(trigger).toHaveAccessibleName('Filter posts by month: All months')
  await expect(trigger).toContainText('All months')

  await trigger.click()
  const panel = page.getByRole('dialog', { name: 'Filter posts by month' })
  await expect(panel).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const cells = panel.locator('.rail-cal-grid button')
  await expect(cells).toHaveCount(12)
  const cellBoxes = await cells.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { y: Math.round(r.y) }
    }),
  )
  expect(cellBoxes[0]!.y).toBe(cellBoxes[1]!.y)
  expect(cellBoxes[1]!.y).toBe(cellBoxes[2]!.y)
  expect(cellBoxes[2]!.y).toBe(cellBoxes[3]!.y)
  expect(cellBoxes[4]!.y).toBeGreaterThan(cellBoxes[0]!.y)

  const year = panel.getByRole('combobox', { name: /Calendar year/ })
  await expect(year).toHaveValue('2026')
  await panel.getByRole('button', { name: 'All months', exact: true }).click()
  await expect(panel).toHaveCount(0)
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member$/)

  await trigger.click()
  await panel.getByRole('button', { name: 'Older year' }).click()
  await expect(year).toHaveValue('2025')
  await expect(panel.getByRole('button', { name: /November 2025, 1 post/ })).toBeEnabled()
  await panel.getByRole('button', { name: /November 2025, 1 post/ }).click()
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?month=2025-11$/)
  await expect(trigger).toContainText('Nov 2025')
  await expect(trigger.locator('.mt-count')).toHaveText('1')
  await expect(trigger).toHaveAccessibleName('Filter posts by month: November 2025, 1 post')
  await expect(page.locator('.month-filter-chip')).toContainText('2025.11')
  await expect(page.locator('.blog-post-row')).toHaveCount(1)

  // reopening marks the active month + selected year, and All months clears it
  await trigger.click()
  await expect(panel.getByRole('combobox', { name: /Calendar year/ })).toHaveValue('2025')
  await expect(panel.getByRole('button', { name: /November 2025, 1 post/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await panel.getByRole('button', { name: 'All months', exact: true }).click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member$/)
  await expect(trigger).toContainText('All months')
  await expect(trigger.locator('.mt-count')).toHaveCount(0)
  await expect(page.locator('.blog-post-row')).toHaveCount(2)
  await expect(trigger).toBeFocused()

  // Escape closes and restores focus; an outside press closes the popover
  await trigger.click()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(panel).toBeVisible()
  await page.locator('.head h1').click()
  await expect(panel).toHaveCount(0)

  // the picker also exists at the 3-pane 1440 width (member list has no rail)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => window.innerWidth === 1440)
  await expect(page.locator('.month-trigger')).toBeVisible()
  await expect(page.locator('.head-cal')).toBeHidden()
})

test('the open month picker has no axe violations on phone and desktop', async ({ page }) => {
  await mockMemberMonths(page)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/blog/nogizaka46/test-member')
  await expect(page.locator('.blog-post-row')).toHaveCount(2)
  await page.locator('.head-cal').click()
  await expect(page.getByRole('dialog', { name: 'Filter posts by month' })).toBeVisible()
  await expect(page.locator('.month-sheet .rail-cal-grid')).toBeVisible()

  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
  const structure = await new AxeBuilder({ page })
    .withTags(tags)
    .disableRules(['color-contrast'])
    .analyze()
  expect(structure.violations).toEqual([])
  let contrast = new AxeBuilder({ page }).withRules(['color-contrast'])
  for (const selector of [
    '.head',
    '.sheet.login .card',
    '.count-badge',
    '.rail-nav-count',
    '.unread-badge',
    '.pill',
    '.site-unread',
    '.sites a.on',
  ]) {
    contrast = contrast.exclude(selector)
  }
  expect((await contrast.analyze()).violations).toEqual([])

  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.waitForFunction(() => window.innerWidth === 1024)
  await page.locator('.month-trigger').click()
  await expect(page.getByRole('dialog', { name: 'Filter posts by month' })).toBeVisible()
  const structure2 = await new AxeBuilder({ page })
    .withTags(tags)
    .disableRules(['color-contrast'])
    .analyze()
  expect(structure2.violations).toEqual([])
})
