import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* 2.1: the phone bottom bar keeps only Talk / Blog / Digest; every mobile
   header has one top-right Menu / Profile trigger that opens a modal sheet
   holding News / Official site links, Archive info, theme and account
   controls. The desktop left rail still carries the full section list. */

test('phone bottom bar has three core destinations and desktop keeps the rail', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  const nav = page.locator('nav.tabs')
  await expect(nav.getByRole('link')).toHaveCount(3)
  await expect(nav.getByRole('button')).toHaveCount(0)
  await expect(nav.locator('a[target="_blank"]')).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Blog', exact: true })).toHaveAttribute(
    'href',
    '#/blog/nogizaka46',
  )
  await expect(nav.getByRole('link', { name: 'Digest', exact: true })).toHaveAttribute(
    'href',
    '#/digest/nogizaka46',
  )
  await nav.getByRole('link', { name: 'Digest', exact: true }).click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('nav.tabs')).toBeHidden()
  const rail = page.locator('aside.rail-left')
  await expect(rail).toBeVisible()
  for (const name of ['Talk', 'Blog', 'Digest', 'News', 'Official', 'Info']) {
    await expect(rail.locator('.rail-nav').getByText(name, { exact: true })).toBeVisible()
  }
  await expect(page.locator('.mobile-menu-btn')).toBeHidden()
  await expect(page.locator('.head .ic.theme-toggle')).toHaveCount(0)
  await expect(rail.getByRole('button', { name: /Display Settings/ })).toBeVisible()
})

test('every mobile screen offers the Menu trigger and hides the header theme icon', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const routes = [
    '/#/talk/nogizaka46',
    '/#/talk/nogizaka46/test-member',
    '/#/talk/nogizaka46/test-member/gallery',
    '/#/search/nogizaka46',
    '/#/blog/nogizaka46',
    '/#/blog/nogizaka46/test-member',
    '/#/blog/nogizaka46/test-member?post=1',
    '/#/digest/nogizaka46',
  ]
  for (const route of routes) {
    await page.goto(route)
    await page.locator('.head').waitFor()
    const menu = page.locator('.head .mobile-menu-btn')
    await expect(menu).toHaveCount(1)
    await expect(menu).toBeVisible()
    await expect(page.locator('.head .ic.theme-toggle')).toHaveCount(0)
    await expect(page.locator('.head [aria-label="reader settings"]')).toHaveCount(0)
  }
})

test('mobile Menu sheet is modal, traps focus, closes by Esc/backdrop and restores focus', async ({
  page,
}) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  const trigger = page.getByRole('button', { name: 'Menu', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Menu' })
  await expect(dialog).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')
  await expect(dialog).toBeFocused()

  // Tab cycles inside the modal
  await page.keyboard.press('Tab')
  expect(
    await page.evaluate(() => !!document.activeElement?.closest('#mobile-menu-sheet')),
  ).toBe(true)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')
  await expect(trigger).toBeFocused()

  // backdrop click closes; close button also restores focus
  await trigger.click()
  await expect(dialog).toBeVisible()
  await page.locator('.sheet.mobile-menu-sheet').click({ position: { x: 12, y: 12 } })
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()

  await trigger.click()
  await page.getByRole('button', { name: 'Close menu', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('mobile Menu sheet contains theme, external links and Archive info', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Menu' })

  // Appearance is a 3-way pressed segmented control inside the sheet.
  const light = dialog.getByRole('button', { name: 'Light', exact: true })
  const dark = dialog.getByRole('button', { name: 'Dark', exact: true })
  const system = dialog.getByRole('button', { name: 'System', exact: true })
  await expect(system).toHaveAttribute('aria-pressed', 'true') // stored default
  await dark.click()
  await expect(dark).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await light.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await system.click()
  await expect(system).toHaveAttribute('aria-pressed', 'true')
  expect(
    await page.evaluate(() => localStorage.getItem('sakamichi-viewer:theme')),
  ).toBe('system')

  // Reading controls live in the same unified sheet (3.5).
  const reading = dialog.getByRole('group', { name: 'Reading' })
  await expect(reading.getByRole('button')).toHaveCount(5)
  await expect(reading.getByRole('button', { name: '100%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await reading.getByRole('button', { name: '150%' }).click()
  await expect(reading.getByRole('button', { name: '150%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(
    await page.evaluate(() => localStorage.getItem('sakamichi-viewer:post-scale')),
  ).toBe('1.5')

  // External links are real new-tab anchors with a visible ↗ cue.
  const links = dialog.locator('a[target="_blank"]')
  await expect(links).toHaveCount(2)
  await expect(links.first()).toHaveAttribute('href', /^https:\/\/www\.nogizaka46\.com\//)
  await expect(links.first()).toHaveAttribute('rel', 'noopener')
  await expect(links.first()).toContainText('↗')
  await expect(links.nth(1)).toContainText('Official site')
  await expect(links.nth(1)).toContainText('↗')

  // Archive info closes the menu, opens the existing InfoSheet, and closing it
  // returns focus to the header Menu trigger.
  const trigger = page.getByRole('button', { name: 'Menu', exact: true })
  await dialog.getByRole('button', { name: /Archive info/ }).click()
  const info = page.getByRole('dialog', { name: 'archive info' })
  await expect(info).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(info).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('mobile Menu sheet shows account settings when signed in', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/auth', (route) =>
    route.fulfill({
      json: {
        required: true,
        authed: true,
        user: 'reader',
        display_name: 'Original Name',
      },
    }),
  )
  await page.route('**/api/profile', (route) =>
    route.fulfill({ json: { display_name: 'New Name' } }),
  )
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Menu' })
  await expect(dialog).toContainText('Original Name')
  const name = dialog.getByLabel('Preferred name')
  await expect(name).toHaveValue('Original Name')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await name.fill('New Name')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Saved')
  await expect(dialog).toContainText('New Name')
  await expect(dialog.getByRole('button', { name: 'Log out', exact: true })).toBeVisible()
})

test('resizing into the desktop shell closes the phone Menu sheet', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole('dialog', { name: 'Menu' })).toHaveCount(0)
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')
  await expect(page.locator('aside.rail-left')).toBeVisible()
})
