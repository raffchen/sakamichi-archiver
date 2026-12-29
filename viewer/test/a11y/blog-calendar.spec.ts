import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

const RAIL_POSTS: Record<string, { id: number; title: string; at: string; thumb: null; thumbnail: null }[]> = {
  '2026-12': [
    { id: 21, title: 'December post', at: '2026/12/02 10:00:00', thumb: null, thumbnail: null },
  ],
  '2026-11': [
    { id: 20, title: 'November post', at: '2026/11/20 10:00:00', thumb: null, thumbnail: null },
    { id: 19, title: 'November early post', at: '2026/11/01 10:00:00', thumb: null, thumbnail: null },
  ],
  '2019-02': [{ id: 5, title: 'February 2019 post', at: '2019/02/03 10:00:00', thumb: null, thumbnail: null }],
}
const RAIL_MONTHS = [
  { month: '2026-12', count: 1 },
  { month: '2026-11', count: 2 },
  { month: '2019-02', count: 1 },
]

async function mockRail(page: Page) {
  await mockBackend(page)
  await page.route(/\/api\/blog\/test-member\?/, (route) => {
    const month = new URL(route.request().url()).searchParams.get('month')
    if (month) {
      const count = RAIL_MONTHS.find((m) => m.month === month)?.count ?? 0
      return route.fulfill({
        json: { entries: RAIL_POSTS[month] ?? [], total: count, key: 'test-member', months: RAIL_MONTHS },
      })
    }
    return route.fulfill({
      json: {
        entries: [...RAIL_POSTS['2026-12']!, ...RAIL_POSTS['2026-11']!],
        total: 4,
        key: 'test-member',
        months: RAIL_MONTHS,
      },
    })
  })
}

test.beforeEach(async ({ page }) => {
  await mockRail(page)
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('the post rail month picker is a compact calendar, not a chip wall', async ({ page }) => {
  await page.goto('/#/blog/nogizaka46/test-member?post=1')

  const rail = page.locator('aside.rail-right')
  const details = rail.locator('details.rail-cal')
  const trigger = details.locator('summary.rail-cal-trigger')
  await expect(trigger).toHaveAccessibleName(/Filter recent posts by month: Latest posts/)
  await expect(trigger).toBeVisible()
  await expect(details).toHaveJSProperty('open', false)
  await expect(rail.locator('.rail-month-chips')).toHaveCount(0)
  await expect(rail.locator('.rail-cal-panel')).toBeHidden()

  await trigger.click()
  await expect(details).toHaveJSProperty('open', true)
  const panel = rail.getByRole('group', { name: 'Filter member blog list by month' })
  await expect(panel).toBeVisible()
  const year = panel.getByRole('combobox', { name: /Calendar year/ })
  await expect(year).toHaveValue('2026')
  await expect(year.locator('option')).toHaveText(['2026', '2019'])

  // only months with posts are enabled; gaps stay visible in the calendar
  await expect(panel.getByRole('button', { name: 'December 2026, 1 post' })).toBeEnabled()
  await expect(panel.getByRole('button', { name: 'November 2026, 2 posts' })).toBeEnabled()
  await expect(panel.getByRole('button', { name: 'January 2026, no posts' })).toBeDisabled()
  await expect(panel.getByRole('button', { name: 'Latest posts', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  // jump to the older year via the calendar header, then pick a month
  await panel.getByRole('button', { name: 'Older year' }).click()
  await expect(year).toHaveValue('2019')
  await expect(panel.getByRole('group', { name: 'Months in 2019' })).toBeVisible()
  await panel.getByRole('button', { name: 'February 2019, 1 post' }).click()

  await expect(details).toHaveJSProperty('open', false)
  await expect(panel).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAccessibleName(/February 2019, 1 post/)
  await expect(rail.locator('.rail-mini-row')).toHaveCount(1)
  await expect(rail.locator('.rail-mini-row')).toContainText('February 2019 post')
  await expect(rail.locator('.rail-link')).toHaveText('Open all 1 post from February 2019 →')
  await expect(rail.locator('.rail-link')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?month=2019-02',
  )

  // reopening starts on the selected year and marks the selected month
  await trigger.click()
  await expect(panel.getByRole('combobox', { name: /Calendar year/ })).toHaveValue('2019')
  await expect(panel.getByRole('button', { name: 'February 2019, 1 post' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await panel.getByRole('combobox', { name: /Calendar year/ }).selectOption('2026')
  await panel.getByRole('button', { name: 'December 2026, 1 post' }).click()
  await expect(trigger).toHaveAccessibleName(/December 2026, 1 post/)
  await expect(rail.locator('.rail-link')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?month=2026-12',
  )

  // Latest clears the month selection and returns to the full latest preview
  await trigger.click()
  await panel.getByRole('button', { name: 'Latest posts', exact: true }).click()
  await expect(trigger).toHaveAccessibleName(/Latest posts/)
  await expect(rail.locator('.rail-mini-row')).toHaveCount(3)
  await expect(rail.locator('.rail-link')).toHaveAttribute('href', '#/blog/nogizaka46/test-member')
})

test('the calendar closes with Escape or an outside press and restores focus', async ({ page }) => {
  await page.goto('/#/blog/nogizaka46/test-member?post=1')

  const rail = page.locator('aside.rail-right')
  const details = rail.locator('details.rail-cal')
  const trigger = details.locator('summary.rail-cal-trigger')
  const panel = rail.getByRole('group', { name: 'Filter member blog list by month' })

  await trigger.click()
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(details).toHaveJSProperty('open', false)
  await expect(panel).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.click()
  await expect(panel).toBeVisible()
  await rail.locator('.rail-card h3').first().click()
  await expect(details).toHaveJSProperty('open', false)
  await expect(panel).toBeHidden()
})

test('the open month calendar has no axe violations', async ({ page }) => {
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  const rail = page.locator('aside.rail-right')
  await rail.locator('.rail-cal-trigger').click()
  await expect(rail.getByRole('group', { name: 'Filter member blog list by month' })).toBeVisible()

  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
  const structure = await new AxeBuilder({ page })
    .withTags(tags)
    .disableRules(['color-contrast'])
    .analyze()
  expect(structure.violations).toEqual([])

  let contrast = new AxeBuilder({ page }).withRules(['color-contrast'])
  for (const selector of ['.head', '.rail-nav-count', '.unread-badge', '.pill', '.site-unread', '.sites a.on']) {
    contrast = contrast.exclude(selector)
  }
  const colours = await contrast.analyze()
  expect(colours.violations).toEqual([])
})

test('the month filter clear button uses a centered drawn icon', async ({ page }) => {
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-12')
  const clear = page.getByRole('button', { name: 'Clear month filter' })
  await expect(clear).toBeVisible()
  await expect(clear.locator('svg')).toHaveCount(1)
  await expect(clear).toHaveText('')
  const offset = await clear.evaluate((el) => {
    const b = el.getBoundingClientRect()
    const i = el.querySelector('svg')!.getBoundingClientRect()
    return {
      dx: Math.abs(i.left + i.width / 2 - (b.left + b.width / 2)),
      dy: Math.abs(i.top + i.height / 2 - (b.top + b.height / 2)),
    }
  })
  expect(offset.dx).toBeLessThan(1)
  expect(offset.dy).toBeLessThan(1)
})

test('clearing the month filter stays in browser history', async ({ page }) => {
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  const rail = page.locator('aside.rail-right')

  await rail.locator('.rail-cal-trigger').click()
  await rail.getByRole('button', { name: 'December 2026, 1 post' }).click()
  await expect(rail.locator('.rail-link')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?month=2026-12',
  )
  await rail.locator('.rail-link').click()

  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?month=2026-12$/)
  await expect(page.locator('.month-filter-chip')).toContainText('2026.12')

  await page.getByRole('button', { name: 'Clear month filter' }).click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member$/)
  await expect(page.locator('.month-filter-chip')).toHaveCount(0)

  // Back restores the filtered month list; Forward returns to the cleared list
  await page.goBack()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?month=2026-12$/)
  await expect(page.locator('.month-filter-chip')).toContainText('2026.12')

  await page.goForward()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member$/)
  await expect(page.locator('.month-filter-chip')).toHaveCount(0)
})
