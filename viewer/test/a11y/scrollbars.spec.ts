import { expect, test, type Page } from '@playwright/test'
import { archive, blogEntries, notableFeed } from './fixture'
import { mockBackend } from './harness'

/* 5.5: the custom Scrollbar overlay is used on every scroll surface — the
   screen plane, desktop right rails, left-rail conversation list, search
   palette results, filter sheets, sheet bodies and the lightbox caption — and
   the 32px inboard .sb-hit band is gone everywhere. Native vertical
   scrollbars are hidden on all of them. */

const manyMonths = Array.from({ length: 24 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 11 - i, 1))
  const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  const base = notableFeed.months[0]!
  return {
    ...base,
    month,
    start: `${month}-01`,
    end: `${month}-28`,
    generated_at: `${month}-28T00:00:00Z`,
    storylines: base.storylines.map((s) => ({
      ...s,
      id: `${s.id}:${month}`,
      month,
      title: `${month} happening`,
    })),
  }
})
const manyMonthsFeed = {
  ...notableFeed,
  months: manyMonths,
  generated: { months: 24, storylines: 24, entries: 24, latest_at: '2026-12-28T00:00:00Z' },
}

const manyMembersArchive = {
  ...archive,
  members: Array.from({ length: 24 }, (_, i) => ({
    ...archive.members[0]!,
    slug: `member-${i}`,
    name: `Member ${i}`,
    roman: `Member ${i}`,
  })),
}

async function scrollbarWidth(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => getComputedStyle(el).scrollbarWidth)
}

test('Digest right rail and main plane use the custom scrollbar with no hit band', async ({
  page,
}) => {
  await mockBackend(page)
  await page.route('**/api/digests/notable*', (route) =>
    route.fulfill({ json: manyMonthsFeed }),
  )
  await page.setViewportSize({ width: 1440, height: 500 })
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await expect(page.locator('.rail-right')).toBeVisible()

  await expect(page.locator('.sb-hit')).toHaveCount(0)
  expect(await scrollbarWidth(page, '#main')).toBe('none')
  expect(await scrollbarWidth(page, '.rail-right-scroll')).toBe('none')

  // the right rail is overflowing (14 months) and mounts its own custom rail
  const railScroll = page.locator('.rail-right-scroll')
  await expect
    .poll(() => railScroll.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(20)
  await expect(page.locator('.rail-right .sb')).toHaveCount(1)
  await railScroll.evaluate((el) => {
    el.scrollTop = 120
    el.dispatchEvent(new Event('scroll'))
  })
  const railSb = page.locator('.rail-right .sb')
  await expect(railSb).toHaveClass(/\bon\b/)
  const railGeom = await railSb.evaluate((el) => {
    const rail = el.querySelector<HTMLElement>('.sb-rail')!
    const thumb = el.querySelector<HTMLElement>('.sb-thumb')!
    return {
      railW: rail.getBoundingClientRect().width,
      thumbH: thumb.getBoundingClientRect().height,
      hit: el.querySelectorAll('.sb-hit').length,
    }
  })
  expect(Math.round(railGeom.railW)).toBe(14)
  expect(railGeom.thumbH).toBeGreaterThan(20)
  expect(railGeom.hit).toBe(0)

  // main plane uses the existing screen Scrollbar; scrolling flashes it
  await page.locator('#main').evaluate((el) => {
    el.scrollTop = 200
    el.dispatchEvent(new Event('scroll'))
  })
  await expect(page.locator('#main .sb')).toHaveClass(/\bon\b/)
  const mainRail = await page.locator('#main .sb-rail').boundingBox()
  expect(Math.round(mainRail!.width)).toBe(14)
})

test('conversation list, search results and filter sheets all use custom scrollbars', async ({
  page,
}) => {
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: manyMembersArchive }))
  await page.route('**/api/index', (route) => route.fulfill({ json: manyMembersArchive }))
  await page.route('**/api/member/member-0', (route) =>
    route.fulfill({ json: manyMembersArchive.members[0] }),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46/member-0')
  await page.locator('.msg').first().waitFor()

  // left-rail conversation list
  const conv = page.locator('.rail-conv-list')
  await expect(conv).toBeVisible()
  expect(await scrollbarWidth(page, '.rail-conv-list')).toBe('none')
  await expect(page.locator('.rail-conv-wrap > .sb')).toHaveCount(1)
  await expect
    .poll(() => conv.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(20)
  await conv.evaluate((el) => {
    el.scrollTop = 120
    el.dispatchEvent(new Event('scroll'))
  })
  await expect(page.locator('.rail-conv-wrap > .sb')).toHaveClass(/\bon\b/)

  // search palette results
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await page.locator('.search-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await dialog.getByRole('searchbox').fill('テスト')
  await dialog.locator('.hit').first().waitFor()
  expect(await scrollbarWidth(page, '.sp-results')).toBe('none')
  await expect(page.locator('.sp-results-wrap > .sb')).toHaveCount(1)
  await expect(page.locator('.sb-hit')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // blog filter sheet (desktop drawer) uses its nested custom rail
  await page.setViewportSize({ width: 1024, height: 700 })
  await page.goto('/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await page.getByRole('button', { name: /^filters/ }).click()
  const blogSheet = page.locator('.sheet.bfs')
  await expect(blogSheet).toBeVisible()
  expect(await scrollbarWidth(page, '.bfs-scroll')).toBe('none')
  await expect(blogSheet.locator('.bfs-scrollwrap > .sb')).toHaveCount(1)
  await page.keyboard.press('Escape')

  // Notable filter sheet (Digest drawer at 2-pane width) now uses custom too
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await page.locator('.notable-filter-trigger').click()
  const digestSheet = page.locator('.sheet.dfs')
  await expect(digestSheet).toBeVisible()
  expect(await scrollbarWidth(page, '.dfs-body')).toBe('none')
  await expect(digestSheet.locator('.dfs-scrollwrap > .sb')).toHaveCount(1)
  await expect(page.locator('.sb-hit')).toHaveCount(0)
})

test('sheet bodies, login gate, month picker and confirm dialog use custom scrollbars', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 640 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  // Menu sheet
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  const menu = page.getByRole('dialog', { name: 'Menu' })
  await expect(menu).toBeVisible()
  expect(await scrollbarWidth(page, '#mobile-menu-sheet .sheet-scroll')).toBe('none')
  await expect(menu.locator('.sheet-scrollwrap > .sb')).toHaveCount(1)

  // info sheet from the Menu
  await page.getByRole('button', { name: /Archive info/ }).click()
  const info = page.getByRole('dialog', { name: 'archive info' })
  await expect(info).toBeVisible()
  expect(await scrollbarWidth(page, '.sheet .sheet-scroll')).toBe('none')
  await expect(page.locator('.sheet .sheet-scrollwrap > .sb')).toHaveCount(1)
  await page.keyboard.press('Escape')

  // blog member month bottom sheet (needs at least one month for the header trigger)
  await page.route('**/api/blog/test-member*', (route) =>
    route.fulfill({
      json: {
        entries: blogEntries,
        total: blogEntries.length,
        key: 'test-member',
        months: [{ month: '2026-11', count: 2 }],
      },
    }),
  )
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await page.locator('.head .head-cal').click()
  const month = page.getByRole('dialog', { name: 'Filter posts by month' })
  await expect(month).toBeVisible()
  expect(await scrollbarWidth(page, '.month-sheet .sheet-scroll')).toBe('none')
  await expect(month.locator('.sheet-scrollwrap > .sb')).toHaveCount(1)
  await page.keyboard.press('Escape')

  // confirm dialog from Mark all read
  await page.locator('.mark-all', { hasText: 'Mark all read' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toBeVisible()
  expect(await scrollbarWidth(page, '.sheet.confirm .sheet-scroll')).toBe('none')
  await expect(confirm.locator('.sheet-scrollwrap > .sb')).toHaveCount(1)
  await expect(page.locator('.sb-hit')).toHaveCount(0)

})

test('login gate body uses the custom scrollbar', async ({ page }) => {
  await mockBackend(page, { authRequired: true })
  await page.setViewportSize({ width: 390, height: 640 })
  await page.goto('/#/talk/nogizaka46')
  const login = page.locator('.sheet.login')
  await expect(login).toBeVisible()
  expect(await scrollbarWidth(page, '.sheet.login .sheet-scroll')).toBe('none')
  await expect(login.locator('.sheet-scrollwrap > .sb')).toHaveCount(1)
  await expect(page.locator('.sb-hit')).toHaveCount(0)
})
