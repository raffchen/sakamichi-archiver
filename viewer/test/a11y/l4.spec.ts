import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

test('member mark-all confirms in-app and can be undone', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46/test-member')
  const markAll = page.locator('.mark-all').filter({ hasText: 'Mark all read' })
  await markAll.waitFor()

  const progress = page.locator('.blog-count-strip .rd-progress')
  await expect(progress).toHaveText('0/2 read')

  await markAll.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Mark all 2 posts read?')
  await expect(dialog).toContainText("This only affects テスト 花's posts")
  await expect(page.locator('.phone')).toHaveAttribute('inert', '')

  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(progress).toHaveText('0/2 read')
  await expect(page.locator('.phone')).not.toHaveAttribute('inert', '')

  await markAll.click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Mark all read' })
    .click()
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible()
  await expect(progress).toHaveText('2/2 read')

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await expect(progress).toHaveText('0/2 read')
})
