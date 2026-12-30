import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* 1.4: Digest / Search / Thread reading measures cap at 48rem on desktop,
   and Digest gains kind + month filters: a sticky right rail at ≥ 73.75rem,
   a bottom sheet on phones and a right-side drawer on 2-pane desktop. */

const post = (month: string, id: string) => ({
  post_id: id,
  member_key: 'test-member',
  member_name: 'Hana Test',
  site: 'nogizaka46',
  at: `${month}/15 10:00:00`,
  title: `Post ${id}`,
  angle: '',
  attached: false,
})

function story(month: string, kind: string, id: string) {
  const p = post(month, id)
  return {
    id: `nogizaka46:${id}`,
    site: 'nogizaka46',
    month,
    kind,
    title: `${month} ${kind}`,
    summary: 'Summary text. '.repeat(8),
    significance: 'Why chosen',
    anchor_post_id: id,
    anchor_at: p.at,
    first_at: p.at,
    last_at: p.at,
    date_range: { start: p.at, end: p.at },
    post_count: 1,
    post_ids: [id],
    key_posts: [p],
    posts: [p],
  }
}

const months = [
  { month: '2027-01', kinds: ['release', 'live'] },
  { month: '2026-12', kinds: ['solo'] },
  { month: '2026-11', kinds: ['milestone'] },
  { month: '2026-10', kinds: ['release'] },
  { month: '2026-09', kinds: ['live'] },
].map(({ month, kinds }, mi) => ({
  month,
  start: `${month}-01`,
  end: `${month}-28`,
  generated_at: `${month}-28T00:00:00Z`,
  storylines: kinds.map((kind, ki) => story(month, kind, String(mi * 10 + ki + 1))),
}))

const filterFeed = {
  months: [
    ...months,
    {
      month: '2027-02',
      start: '2027-02-01',
      end: '2027-02-28',
      generated_at: '2027-02-28T00:00:00Z',
      storylines: [
        {
          ...story('2027-02', 'release', '99'),
          id: 'sakurazaka46:99',
          site: 'sakurazaka46',
          key_posts: [{ ...story('2027-02', 'release', '99').key_posts[0], site: 'sakurazaka46' }],
          posts: [{ ...story('2027-02', 'release', '99').posts[0], site: 'sakurazaka46' }],
        },
      ],
    },
  ],
  generated: { months: 6, storylines: 7, entries: 7, latest_at: '2027-02-28T00:00:00Z' },
}

async function routeFilterFeed(page: import('@playwright/test').Page) {
  await page.route('**/api/digests/notable*', (route) => route.fulfill({ json: filterFeed }))
}

/* Playwright's setViewportSize can return before Chromium finishes the
   responsive layout pass: media queries flip the 3-pane rail on while the
   grid still measures the old width (stage = oldWidth - leftRail, so the
   thread briefly reports 580px instead of 768px on slow CI). Wait until the
   shell and stage agree with the new viewport before measuring. */
async function waitForShellWidth(page: import('@playwright/test').Page, width: number) {
  await page.waitForFunction((w) => {
    if (window.innerWidth !== w) return false
    const shell = document.querySelector('.app-shell')?.getBoundingClientRect()
    const left = document.querySelector('.rail-left')?.getBoundingClientRect()
    const stage = document.querySelector('.app-stage')?.getBoundingClientRect()
    if (!shell || !left || !stage) return false
    return (
      Math.round(shell.width) === w && Math.round(stage.width) === w - Math.round(left.width)
    )
  }, width)
}

test('desktop reading columns cap at 48rem', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  // Digest feed + scroll-plane count + right rail
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await expect(page.locator('#main .col.notable-col .notable-count')).toHaveCount(1)
  const col = await page.locator('.col.notable-col').boundingBox()
  const count = await page.locator('.notable-count').boundingBox()
  expect(Math.round(col!.width)).toBe(768)
  expect(Math.round(count!.width)).toBe(740)
  expect(Math.abs(count!.x - (col!.x + 14))).toBeLessThanOrEqual(1)
  await expect(page.locator('aside.rail-right')).toBeVisible()
  await expect(page.locator('.notable-filter-trigger')).toBeHidden()
  // the overlay scrollbar hugs the scroll-plane's right edge, not the 48rem col
  const plane = await page.locator('#main').boundingBox()
  const bar = await page.locator('#main .sb-rail').boundingBox()
  expect(Math.abs(plane!.x + plane!.width - (bar!.x + bar!.width))).toBeLessThanOrEqual(1)

  // Search field + results share the same 48rem column
  await page.goto('/#/search/nogizaka46')
  await page.locator('.searchbar.search-page input').fill('テスト')
  await page.locator('.hit').first().waitFor()
  const field = await page.locator('.searchbar.search-page').boundingBox()
  const hits = await page.locator('.col.search-col').boundingBox()
  expect(Math.round(field!.width)).toBe(768)
  expect(Math.round(hits!.width)).toBe(768)
  expect(Math.abs(field!.x - hits!.x)).toBeLessThanOrEqual(1)

  // Thread: 48rem at 2-pane and 3-pane (previously uncapped below 73.75rem
  // and 52rem with the right rail)
  await page.setViewportSize({ width: 1100, height: 800 })
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await waitForShellWidth(page, 1100)
  let thread = await page.locator('.thread').boundingBox()
  expect(Math.round(thread!.width)).toBe(768)
  await expect(page.locator('aside.rail-right')).toBeHidden()

  await page.setViewportSize({ width: 1440, height: 900 })
  await waitForShellWidth(page, 1440)
  await expect(page.locator('aside.rail-right')).toBeVisible()
  thread = await page.locator('.thread').boundingBox()
  expect(Math.round(thread!.width)).toBe(768)
})

test('desktop Digest right rail filters kinds, resets and jumps to older months', async ({
  page,
}) => {
  await mockBackend(page)
  await routeFilterFeed(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/digest/nogizaka46')

  await expect(page.locator('.notable-storyline')).toHaveCount(5)
  await expect(page.locator('.notable-count')).toContainText('6 happenings · 5 months')
  const rail = page.locator('aside.rail-right')
  await expect(rail).toBeVisible()
  await expect(rail.locator('.notable-month-jump')).toHaveCount(5)
  await expect(rail.locator('.notable-kind-filter')).toHaveCount(4) // Roster has no stories here

  // 6.1: per-site generated timestamp comes from this site's months (2027-01-28),
  // not the global payload max from another site (2027-02-28)
  const updated = rail.locator('.notable-rail-updated')
  await expect(updated).toContainText('Digest generated')
  await expect(updated.locator('time')).toHaveAttribute('datetime', '2027-01-28T00:00:00Z')
  await expect(updated).toBeVisible()

  // Kinds sits above Months, and both cards collapse independently
  const kinds = rail.locator('details.notable-rail-details').nth(0)
  const months = rail.locator('details.notable-rail-details').nth(1)
  const kindsToggle = kinds.locator('summary')
  const monthsToggle = months.locator('summary')
  const kindsBox = await kindsToggle.boundingBox()
  const monthsBox = await monthsToggle.boundingBox()
  expect(kindsBox!.y).toBeLessThan(monthsBox!.y)
  await expect(kinds).toHaveJSProperty('open', true)
  await kindsToggle.click()
  await expect(kinds).toHaveJSProperty('open', false)
  await expect(rail.locator('#digest-rail-kinds')).toBeHidden()
  await expect(rail.locator('.notable-kind-filter').first()).toBeHidden()
  await kindsToggle.click()
  await expect(rail.locator('#digest-rail-kinds')).toBeVisible()
  await monthsToggle.click()
  await expect(months).toHaveJSProperty('open', false)
  await expect(rail.locator('#digest-rail-months')).toBeHidden()
  await expect(rail.locator('.notable-month-jump').first()).toBeHidden()
  await expect(updated).toBeVisible()
  await monthsToggle.click()
  await expect(rail.locator('#digest-rail-months')).toBeVisible()

  const live = rail.locator('.notable-kind-filter').filter({ hasText: 'Live' })
  await expect(live).toHaveAttribute('aria-pressed', 'true')
  await live.click()
  await expect(live).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.notable-storyline')).toHaveCount(4)
  await expect(page.locator('.notable-count')).toContainText('4 happenings · 4 months')
  await expect(rail.locator('.notable-kind-summary')).toHaveText('Showing 4 of 6 happenings')
  const reset = rail.getByRole('button', { name: 'Reset filters' })
  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(live).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.notable-storyline')).toHaveCount(5)
  await expect(reset).toBeDisabled()

  // jumping to the fifth month reveals it (past the initial 4-month page)
  await rail.locator('.notable-month-jump[data-month="2026-09"]').click()
  await expect(page.locator('#notable-month-2026-09')).toBeVisible()
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Show older months' })).toHaveCount(0)
  await expect(rail.locator('.notable-month-jump[data-month="2026-09"]')).toHaveClass(/\bon\b/)
  await expect(rail.locator('.notable-month-jump[data-month="2026-09"]')).toHaveAttribute(
    'aria-current',
    'true',
  )
  await expect
    .poll(() => page.locator('#main').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0)
})

test('phone Digest filter opens a bottom sheet, filters and jumps to months', async ({ page }) => {
  await mockBackend(page)
  await routeFilterFeed(page)
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()

  const trigger = page.locator('.notable-filter-trigger')
  await expect(trigger).toBeVisible()
  await expect(page.locator('aside.rail-right')).toBeHidden()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Filter Digest' })
  await expect(dialog).toBeVisible()
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')
  await expect(dialog.locator('.notable-month-jump')).toHaveCount(5)

  // month jump closes the sheet, reveals the fifth month and returns focus
  await dialog.locator('.notable-month-jump[data-month="2026-09"]').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('#notable-month-2026-09')).toBeVisible()
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('notable-filter-trigger'))).toBe(true)

  // kind filters stay in sync with the badge and count
  await trigger.click()
  const dialog2 = page.getByRole('dialog', { name: 'Filter Digest' })
  const live = dialog2.locator('.notable-kind-filter').filter({ hasText: 'Live' })
  await live.click()
  await expect(live).toHaveAttribute('aria-pressed', 'false')
  await expect(dialog2.locator('.notable-kind-summary')).toHaveText('Showing 4 of 6 happenings')
  await dialog2.getByRole('button', { name: 'Done' }).click()
  await expect(dialog2).toHaveCount(0)
  await expect(page.locator('.notable-count')).toContainText('4 happenings · 4 months')
  await expect(page.locator('.notable-filter-trigger .count-badge')).toHaveText('1')
  await expect(trigger).toHaveAttribute('aria-label', 'Filter Digest (1 active)')

  // Reset and Escape both work
  await trigger.click()
  const dialog3 = page.getByRole('dialog', { name: 'Filter Digest' })
  await dialog3.getByRole('button', { name: 'Reset filters' }).click()
  await dialog3.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.notable-filter-trigger .count-badge')).toHaveCount(0)
  await expect(page.locator('.notable-count')).toContainText('6 happenings · 5 months')
  await trigger.click()
  await expect(page.getByRole('dialog', { name: 'Filter Digest' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Filter Digest' })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('notable-filter-trigger'))).toBe(true)
})

test('Digest navigates with the full-stage tab animation including its rail', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  // slow the transition so its pseudo-elements can be inspected mid-flight
  await page.addStyleTag({
    content:
      'html[data-vt-route]::view-transition-old(vt-stage), html[data-vt-route]::view-transition-new(vt-stage) { animation-duration: 2s !important; }',
  })
  await page.locator('aside.rail-left').getByRole('link', { name: 'Digest', exact: true }).click()
  await page.waitForTimeout(150)
  const info = await page.evaluate(() => {
    const css = (sel: string) => getComputedStyle(document.documentElement, sel).animationName
    const stage = document.querySelector('.app-stage')
    const main = document.querySelector('.app-main')
    const rail = document.querySelector('aside.rail-right')
    return {
      oldStage: css('::view-transition-old(vt-stage)'),
      newStage: css('::view-transition-new(vt-stage)'),
      stageName: stage ? getComputedStyle(stage).viewTransitionName : '',
      mainName: main ? getComputedStyle(main).viewTransitionName : '',
      railInStage: !!(stage && rail && stage.contains(rail)),
    }
  })
  expect(info.oldStage).toBe('vt-press-out')
  expect(info.newStage).toBe('vt-lift-in')
  expect(info.stageName).toBe('vt-stage')
  expect(info.mainName).toBe('none')
  expect(info.railInStage).toBe(true)
})

test('phone Digest count summary scrolls away inside the scroll plane', async ({ page }) => {
  await mockBackend(page)
  await routeFilterFeed(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()

  await expect(page.locator('.blog-count.notable-count')).toHaveCount(0)
  await expect(page.locator('#main .col.notable-col .notable-count')).toHaveCount(1)
  const count = page.locator('.notable-count')
  const top0 = (await count.boundingBox())!.y
  await expect(count).toContainText('6 happenings · 5 months')
  await page.locator('#main').evaluate((el) => el.scrollTo(0, 220))
  await expect
    .poll(() => count.evaluate((el) => el.getBoundingClientRect().top))
    .toBeLessThan(top0 - 50)
})

test('2-pane Digest filter opens as a right-side drawer', async ({ page }) => {
  await mockBackend(page)
  await routeFilterFeed(page)
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()

  await expect(page.locator('aside.rail-right')).toBeHidden()
  const trigger = page.locator('.notable-filter-trigger')
  await expect(trigger).toBeVisible()
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Filter Digest' })
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  expect(box!.x).toBeGreaterThan(500)
  expect(box!.width).toBeGreaterThan(300)
  expect(box!.height).toBeGreaterThanOrEqual(800)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})
