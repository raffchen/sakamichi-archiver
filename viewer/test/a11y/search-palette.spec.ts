import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

/* 3.2: search is a command palette (desktop centered modal) / top sheet
   (phone) over the current screen; query + scope ride the current route as
   ?q=&scope= so the result URL is shareable. Legacy #/search/… routes stay
   for old links (covered by the existing SearchScreen tests). */

async function openHome(page: Page) {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
}

test('trigger opens the palette, typing stays in place, and URL reloads the search', async ({
  page,
}) => {
  await openHome(page)
  const trigger = page.locator('.searchbar .search-trigger')
  await expect(trigger).toBeVisible()
  await expect(page.locator('.searchbar input')).toHaveCount(0)

  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('searchbox', { name: 'Search query' })
  await expect(input).toBeFocused()
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\?q=&scope=messages$/)
  await expect(dialog.getByRole('button', { name: 'Messages', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const disabledMember = dialog.getByRole('button', { name: 'Current Member · Messages' })
  await expect(disabledMember).toBeDisabled()
  await expect(page.locator('.cell').first()).toBeAttached()

  // Esc closes, strips q/scope and returns focus to the trigger
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
  await expect(trigger).toBeFocused()
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')

  // reopen, type: results render inline and the address names query + scope
  await trigger.click()
  await input.fill('テスト')
  await expect(dialog.locator('.hit').first()).toBeVisible()
  await expect(input).toBeFocused()
  const hash = await page.evaluate(() => location.hash)
  expect(hash.startsWith('#/talk/nogizaka46?')).toBe(true)
  const params = new URLSearchParams(hash.split('?')[1])
  expect(params.get('q')).toBe('テスト')
  expect(params.get('scope')).toBe('messages')
  await expect(page.locator('.head h1')).toHaveText('Talk')
  await expect(page.locator('.cell').first()).toBeAttached()

  // a shared/reloaded URL reopens the palette over the same screen + query
  await page.reload()
  const reopened = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(reopened).toBeVisible()
  await expect(reopened.getByRole('searchbox', { name: 'Search query' })).toHaveValue('テスト')
  await expect(reopened.locator('.hit').first()).toBeVisible()
  await expect(page.locator('.cell').first()).toBeAttached()
  await page.keyboard.press('Escape')
  await expect(reopened).toHaveCount(0)
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
})

test('scope pills carry the Current Member suffix and switch corpus in place', async ({
  page,
}) => {
  const searches: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/search')) searches.push(req.url())
  })
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  const basePath = (await page.evaluate(() => location.hash)).split('?')[0]

  await page.locator('.search-trigger').click()
  let dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  const memberPill = dialog.getByRole('button', { name: 'Current Member · Posts' })
  await expect(memberPill).toBeEnabled()
  await expect(memberPill).toHaveAttribute('aria-pressed', 'true')
  const input = dialog.getByRole('searchbox', { name: 'Search query' })
  await expect(input).toHaveAttribute('placeholder', "Search テスト 花's blog posts")
  await input.fill('ライブ')
  await expect(dialog.locator('.hit').first()).toBeVisible()
  await expect
    .poll(() => searches.at(-1) ?? '')
    .toMatch(/\/api\/search\?.*type=blog.*member=test-member/)
  await expect(page).toHaveURL(/scope=member/)
  expect((await page.evaluate(() => location.hash)).split('?')[0]).toBe(basePath)

  // Blogs switches to the site-wide blog corpus without changing the route
  await dialog.getByRole('button', { name: 'Blogs', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Blogs', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(memberPill).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(() => searches.at(-1) ?? '')
    .toMatch(/\/api\/search\?.*type=blog&site=nogizaka46/)
  await expect.poll(() => searches.at(-1) ?? '').not.toContain('member=')
  await expect(page).toHaveURL(/scope=blogs/)
  expect((await page.evaluate(() => location.hash)).split('?')[0]).toBe(basePath)
  await expect(input).toBeFocused()
  await page.keyboard.press('Escape')

  // Thread opens the same palette scoped to that member's messages
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await page.locator('button.ic[aria-label="search this member’s messages"]').click()
  dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  const msgPill = dialog.getByRole('button', { name: 'Current Member · Messages' })
  await expect(msgPill).toBeEnabled()
  await expect(msgPill).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('button', { name: 'Current Member · Posts' })).toHaveCount(0)
  await dialog.getByRole('searchbox', { name: 'Search query' }).fill('テスト')
  await expect(dialog.locator('.hit').first()).toBeVisible()
  await expect
    .poll(() => searches.at(-1) ?? '')
    .toMatch(/\/api\/search\?.*type=message.*member=test-member/)
  await expect(page).toHaveURL(/scope=member/)
  await dialog.getByRole('button', { name: 'Messages', exact: true }).click()
  await expect
    .poll(() => searches.at(-1) ?? '')
    .toMatch(/\/api\/search\?.*type=message&site=nogizaka46/)
  await expect.poll(() => searches.at(-1) ?? '').not.toContain('member=')
})

test('shared palette URLs reopen over the same route and normalize a bad member scope', async ({
  page,
}) => {
  await mockBackend(page)
  await page.goto(
    `/#/blog/nogizaka46/test-member?sort=oldest&q=${encodeURIComponent('ライブ')}&scope=blogs`,
  )
  await page.locator('.blog-post-row').first().waitFor()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('searchbox', { name: 'Search query' })).toHaveValue('ライブ')
  await expect(dialog.getByRole('button', { name: 'Blogs', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?sort=oldest&q=/)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?sort=oldest$/)

  // member scope on a screen with no member falls back to Messages and fixes the URL
  await page.goto('/#/talk/nogizaka46?q=hello&scope=member')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Messages', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('scope=messages')
})

test('⌘K, / and Escape work with modal focus trap; arrows + Enter open a hit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await openHome(page)
  const trigger = page.locator('.search-trigger')
  await trigger.focus()
  await page.keyboard.press('Control+k')
  let dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('searchbox', { name: 'Search query' })
  await expect(input).toBeFocused()
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')

  // Tab stays inside the dialog
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('.sp-panel'))).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()

  // `/` opens from a non-editable target; `/` typed in the input stays text
  await page.keyboard.press('/')
  await expect(dialog).toBeVisible()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('')
  await input.type('/')
  await expect(input).toHaveValue('/')
  await dialog.getByRole('button', { name: 'Clear query' }).click()
  await expect(input).toHaveValue('')

  await input.fill('テスト')
  await expect(dialog.locator('.hit').first()).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(dialog.locator('.hit').first()).toHaveClass(/active/)
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member/)
  await expect(page.locator('.msg').first()).toBeVisible()
})


test('opening a hit leaves the palette route and browser Back restores the search', async ({
  page,
}) => {
  await openHome(page)
  await page.locator('.search-trigger').click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await dialog.getByRole('searchbox', { name: 'Search query' }).fill('テスト')
  const hit = dialog.locator('.hit').first()
  await hit.waitFor()
  const href = await hit.getAttribute('href')
  expect(href).toContain('#/talk/nogizaka46/test-member')
  await hit.click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member/)
  await expect(page.locator('.msg').first()).toBeVisible()

  await page.goBack()
  await expect(page.getByRole('dialog', { name: 'Search Nogizaka46' })).toBeVisible()
  await expect(
    page.getByRole('dialog', { name: 'Search Nogizaka46' }).getByRole('searchbox', {
      name: 'Search query',
    }),
  ).toHaveValue('テスト')
  await expect(page.locator('.cell').first()).toBeAttached()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\?.*q=/)
})


test('desktop palette grows with the viewport and fills the screen better', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 800 })
  await openHome(page)
  const trigger = page.locator('.search-trigger')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  const small = (await dialog.boundingBox())!
  expect(small.width).toBeGreaterThanOrEqual(620)
  expect(small.height).toBeGreaterThanOrEqual(620)
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.waitForFunction(() => window.innerWidth === 1440)
  await trigger.click()
  await expect(dialog).toBeVisible()
  const large = (await dialog.boundingBox())!
  expect(large.width).toBeGreaterThan(small.width + 200)
  expect(large.height).toBeGreaterThan(small.height + 100)
  expect(large.width).toBeGreaterThanOrEqual(900)
  expect(large.height).toBeGreaterThanOrEqual(760)
  expect(large.x).toBeGreaterThan(0)
  expect(large.x + large.width).toBeLessThan(1440)
  expect(large.y + large.height).toBeLessThan(1000)
  // the taller results pane centres the empty prompt instead of leaving a small top strip
  await expect(dialog.locator('.sp-results')).toHaveCSS('display', 'flex')
})

test('phone shows a full-width top sheet with Cancel and 44px pill targets', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openHome(page)
  const trigger = page.locator('.search-trigger')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.sp-cancel')).toBeVisible()
  await expect(dialog.locator('.sp-esc')).toBeHidden()
  const box = (await dialog.boundingBox())!
  expect(Math.round(box.x)).toBe(0)
  expect(Math.round(box.width)).toBe(390)
  expect(box.y).toBeLessThanOrEqual(16)
  // pills expose an invisible 34px-high visual with 44px hover/hit extension
  const pill = dialog.getByRole('button', { name: 'Messages', exact: true })
  const pillBox = (await pill.boundingBox())!
  expect(pillBox.height).toBeGreaterThanOrEqual(34)
  expect(pillBox.height).toBeLessThan(44)

  await dialog.getByRole('searchbox', { name: 'Search query' }).fill('テスト')
  await expect(dialog.locator('.hit').first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
  await expect(trigger).toBeFocused()
})
