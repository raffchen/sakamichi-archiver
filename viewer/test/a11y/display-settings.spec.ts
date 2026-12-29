import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* 3.5: Theme (Light / Dark / System) and Reading (100–200%) live in one
   persistent shell control — a rail popover on desktop (≥45rem) and the
   unified Menu sheet on phones. The repeated header theme toggles and the
   BlogPost Aa shortcut are gone. */

async function openDesktop(page: import('@playwright/test').Page, path: string) {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(path)
  await page.locator('.head').waitFor()
}

test('desktop Display Settings is a rail disclosure with Theme, Reading and Account', async ({
  page,
}) => {
  await openDesktop(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  const rail = page.locator('aside.rail-left')
  await expect(page.locator('.head .ic.theme-toggle')).toHaveCount(0)
  const trigger = rail.getByRole('button', { name: /Display Settings/ })
  await expect(trigger).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await expect(trigger).toContainText('Display Settings')
  // guest default: stored system resolves under the default light OS
  await expect(trigger).toContainText('System (Light)')
  await expect(trigger).toContainText('100%')

  await trigger.click()
  const panel = page.getByRole('group', { name: 'Display Settings' })
  await expect(panel).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')

  // Theme is a 3-way pressed control.
  for (const name of ['Light', 'Dark', 'System']) {
    await expect(panel.getByRole('button', { name, exact: true })).toBeVisible()
  }
  await expect(panel.getByRole('button', { name: 'System', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  // Reading has all five presets (inside its labelled group).
  const reading = panel.getByRole('group', { name: 'Reading' })
  await expect(reading.getByRole('button')).toHaveCount(5)
  await expect(reading.getByRole('button', { name: '100%' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await reading.getByRole('button', { name: '150%' }).click()
  expect(
    await page.evaluate(() => localStorage.getItem('sakamichi-viewer:post-scale')),
  ).toBe('1.5')
  await expect(trigger).toContainText('150%')

  // Account is a separate section and hidden for guests.
  await expect(panel.getByRole('heading', { name: 'Account' })).toHaveCount(0)

  // Escape closes the disclosure and restores focus to its trigger.
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')

  // Outside click closes too.
  await trigger.click()
  await expect(panel).toBeVisible()
  await page.locator('.head h1').click()
  await expect(panel).toHaveCount(0)
})

test('System is stored literally and follows live OS colour-scheme changes', async ({
  page,
}) => {
  await openDesktop(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  const trigger = page.locator('aside.rail-left').getByRole('button', {
    name: /Display Settings/,
  })
  await trigger.click()
  const panel = page.getByRole('group', { name: 'Display Settings' })

  await panel.getByRole('button', { name: 'System', exact: true }).click()
  expect(
    await page.evaluate(() => localStorage.getItem('sakamichi-viewer:theme')),
  ).toBe('system')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(panel).toContainText('Follows device · currently Light')

  // OS flips dark while the app stays on System → theme updates live.
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(panel).toContainText('Follows device · currently Dark')
  await expect(trigger).toContainText('System (Dark)')
  expect(
    await page.evaluate(() => localStorage.getItem('sakamichi-viewer:theme')),
  ).toBe('system')

  // Explicit Light overrides a dark OS and persists that side.
  await panel.getByRole('button', { name: 'Light', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(() => localStorage.getItem('sakamichi-viewer:theme'))).toBe(
    'light',
  )

  // Stored system restores on reload and resolves dark under the dark OS.
  await panel.getByRole('button', { name: 'System', exact: true }).click()
  await page.reload()
  await page.locator('.cell').first().waitFor()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const reloaded = page.locator('aside.rail-left').getByRole('button', {
    name: /Display Settings/,
  })
  await expect(reloaded).toContainText('System (Dark)')
})

test('signed-in Account keeps its own section inside Display Settings', async ({ page }) => {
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
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  const rail = page.locator('aside.rail-left')
  await rail.getByRole('button', { name: /Display Settings/ }).click()
  const panel = page.getByRole('group', { name: 'Display Settings' })
  await expect(panel.getByRole('heading', { name: 'Account' })).toBeVisible()
  await expect(panel).toContainText('Preferred name')
  const name = panel.getByLabel('Preferred name')
  await expect(name).toHaveValue('Original Name')
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await name.fill('New Name')
  await panel.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(panel.getByRole('status')).toContainText('Saved')
  await expect(rail).toContainText('New Name')
  // Logout stays in the profile block below the panel.
  await expect(rail.getByRole('button', { name: 'Log out', exact: true })).toBeVisible()
})

test('no screen duplicates the theme toggle or the BlogPost Aa shortcut', async ({ page }) => {
  await mockBackend(page)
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
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const route of routes) {
      await page.goto(route)
      await page.locator('.head').waitFor()
      await expect(page.locator('.head .ic.theme-toggle')).toHaveCount(0)
      await expect(page.locator('.bp-aa')).toHaveCount(0)
      await expect(page.locator('.bp-textsize')).toHaveCount(0)
    }
  }
})
