import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

async function open(
  page: Page,
  path: string,
  opts: Parameters<typeof mockBackend>[1] = {},
) {
  await mockBackend(page, opts)
  await page.goto(path)
}

test('skip link is the first tab stop and focuses the scroll plane', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  await page.keyboard.press('Tab')
  await expect(page.locator('.skip-link')).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(page.locator('#main')).toBeFocused()
})

test('search bar opens the palette and typing stays on the screen', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  const trigger = page.locator('.searchbar .search-trigger')
  await trigger.click()

  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('searchbox', { name: 'Search query' })
  await expect(input).toBeFocused()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\?q=&scope=messages$/)

  await input.fill('テスト')
  await expect(dialog.locator('.hit').first()).toBeVisible()
  await expect(input).toBeFocused()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\?q=/)
  await expect(page.locator('.head h1')).toHaveText('Talk')
})

test('login gate traps focus and Esc exits to the public blog', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46', { authRequired: true })
  const input = page.locator('#login-pw')
  await expect(input).toBeFocused()
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')

  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('.browse')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(page.locator('.login')).toHaveCount(0)
  await expect(page).toHaveURL(/#\/blog\/nogizaka46/)
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')
})

test('info sheet traps focus and restores the opener', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  await menu.click()
  await page.getByRole('button', { name: /Archive info/ }).click()

  const card = page.getByRole('dialog', { name: 'archive info' })
  await expect(card).toBeFocused()
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')
  await page.keyboard.press('Tab')
  expect(
    await page.evaluate(() => !!document.activeElement?.closest('.sheet .card')),
  ).toBe(true)

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'archive info' })).toHaveCount(0)
  await expect(menu).toBeFocused()
})

test('lightbox traps focus, restores the opener and makes the app inert', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  const shot = page.locator('.shot-btn').first()
  await shot.click()

  const lb = page.locator('.lb')
  await expect(lb).toBeFocused()
  await expect(page.locator('.lb-cap')).not.toHaveAttribute('tabindex', '0')
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => !!document.activeElement?.closest('.lb'))).toBe(true)

  await page.keyboard.press('Escape')
  await expect(lb).toHaveCount(0)
  await expect(shot).toBeFocused()
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')
})

test('row checkboxes remain keyboard focusable', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46/test-member')
  const check = page.locator('.row-check').first()
  await check.waitFor()
  await check.focus()
  await expect(check).toBeFocused()
})

async function activeRing(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el) return null
    const s = getComputedStyle(el)
    return {
      tag: el.tagName,
      cls: String(el.className).slice(0, 40),
      style: s.outlineStyle,
      width: parseFloat(s.outlineWidth),
      shadow: s.boxShadow,
    }
  })
}

test('focus rings are visible on chrome, dialogs and the lightbox', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  await page.keyboard.press('Tab') // skip link
  let ring = await activeRing(page)
  expect(ring?.style).not.toBe('none')
  expect(ring?.width).toBeGreaterThanOrEqual(2)

  await page.keyboard.press('Tab') // phone Menu trigger in the coloured header
  ring = await activeRing(page)
  expect(ring?.style).not.toBe('none')
  expect(ring?.width).toBeGreaterThanOrEqual(2)

  // Login input uses the overlay ring (white + dark halo) on the gate.
  await mockBackend(page, { authRequired: true })
  await page.reload()
  await page.locator('#login-pw').waitFor()
  ring = await activeRing(page)
  expect(ring?.style).not.toBe('none')
  expect(ring?.width).toBeGreaterThanOrEqual(2)
  expect(ring?.shadow).not.toBe('none')

  // A lightbox control gets the light-on-dark ring after Tab.
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.reload()
  await page.locator('.msg').first().waitFor()
  await page.locator('.shot-btn').first().click()
  await page.locator('.lb').waitFor()
  await page.keyboard.press('Tab')
  ring = await activeRing(page)
  expect(ring?.style).not.toBe('none')
  expect(ring?.width).toBeGreaterThanOrEqual(2)
})
