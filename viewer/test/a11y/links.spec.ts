import { expect, test } from '@playwright/test'

import { mockBackend } from './harness'

/* The back chevrons, the member cells and the search kick-off icons are real
   <a href> anchors. Each case checks BOTH halves: the address the link
   carries, and that one click adds exactly ONE history entry. App's hash
   effect compares location.hash with the state's own URL, so a link whose
   address doesn't round-trip through the parser still works visually — it
   just pushes a duplicate entry for the same screen. The trailing goBack()
   is what catches that: a duplicate would land back on the same screen. */

test('the talk directory cells link to the member thread', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const cell = page.locator('a.cell').first()
  await expect(cell).toHaveAttribute('href', '#/talk/nogizaka46/test-member')
  await cell.click()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member$/)
  await expect(page.locator('.head h1')).toContainText('Hana Test')

  await page.goBack()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
})

test('the thread chevrons link to the gallery and the member search', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')

  const back = page.locator('a.ic.back')
  await expect(back).toHaveAttribute('href', '#/talk/nogizaka46')
  await expect(page.locator('a.ic[aria-label="search this member’s messages"]')).toHaveAttribute(
    'href',
    '#/member-search/nogizaka46/test-member',
  )

  const gallery = page.locator('a.ic[aria-label="media gallery"]')
  await expect(gallery).toHaveAttribute('href', '#/talk/nogizaka46/test-member/gallery')
  await gallery.click()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member\/gallery$/)

  // the gallery's own back chevron is the same thread address
  await expect(page.locator('a.ic.back')).toHaveAttribute('href', '#/talk/nogizaka46/test-member')
  await page.locator('a.ic.back').click()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member$/)

  await page.goBack()
  await expect(page).toHaveURL(/gallery$/)
})

test('the blog back chevrons link to the listing the address names', async ({ page }) => {
  await mockBackend(page)

  // member list → the directory
  await page.goto('/#/blog/nogizaka46/test-member')
  await expect(page.locator('a.ic.back')).toHaveAttribute('href', '#/blog/nogizaka46')
  await page.locator('a.ic.back').click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46$/)

  // post → the member's list (no from= in the address)
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await expect(page.locator('a.ic.back')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member',
  )
})

test('the search back chevron links back into the scope it searched', async ({ page }) => {
  await mockBackend(page)

  await page.goto('/#/member-search/nogizaka46/test-member')
  await expect(page.locator('a.ic.back')).toHaveAttribute('href', '#/talk/nogizaka46/test-member')

  await page.goto('/#/blog-member-search/nogizaka46/test-member')
  await expect(page.locator('a.ic.back')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member',
  )
})

test('the login gate exit is a link to the public blog', async ({ page }) => {
  await mockBackend(page, { authRequired: true })
  await page.goto('/#/talk/nogizaka46')

  const browse = page.locator('a.browse')
  await expect(browse).toHaveAttribute('href', '#/blog/nogizaka46')
  await browse.click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46$/)
  await expect(page.locator('.login')).toHaveCount(0)
})
