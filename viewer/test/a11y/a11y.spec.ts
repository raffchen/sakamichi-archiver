import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

/* C1: these are the deliberate brand-chrome exceptions documented in
   docs/accessibility.md — white chrome on the site headers, the login gate,
   and white count numerals on the official fills. Keep this list small and
   limited to the colour-contrast pass; every other rule still covers them. */
const CONTRAST_EXCEPTIONS = [
  '.head',
  '.sheet.login .card',
  '.count-badge',
  '.rail-nav-count',
  '.unread-badge',
  '.pill',
  '.site-unread',
  '.sites a.on',
]

async function scan(page: Page, label: string) {
  const structure = await new AxeBuilder({ page })
    .withTags(TAGS)
    .disableRules(['color-contrast'])
    .analyze()
  expect(
    structure.violations,
    `${label} — non-colour violations:\n${JSON.stringify(structure.violations, null, 2)}`,
  ).toEqual([])

  let contrast = new AxeBuilder({ page }).withRules(['color-contrast'])
  for (const selector of CONTRAST_EXCEPTIONS) contrast = contrast.exclude(selector)
  const colours = await contrast.analyze()
  expect(
    colours.violations,
    `${label} — contrast violations:\n${JSON.stringify(colours.violations, null, 2)}`,
  ).toEqual([])
}

async function open(page: Page, path: string, opts: Parameters<typeof mockBackend>[1] = {}) {
  await mockBackend(page, opts)
  await page.goto(path)
}

test('home has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await scan(page, 'home')
})

test('thread has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await scan(page, 'thread')
})

test('translated message has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  const toggle = page.getByRole('button', { name: 'Show English translation' }).first()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.bubble-en-text').first()).toHaveText('Hello, this is a test.')
  await expect(page.locator('.bubble-en-label').first()).toHaveText('Machine translation · Gemma 4 26B A4B')
  await scan(page, 'translated message')
})

test('gallery has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46/test-member/gallery')
  await page.locator('.gbtn').first().waitFor()
  await scan(page, 'gallery')
})

test('search has no axe violations', async ({ page }) => {
  await open(page, '/#/search/nogizaka46')
  await page.locator('.searchbar input').fill('テスト')
  await page.locator('.hit').first().waitFor()
  await scan(page, 'search')
})

test('search palette has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await page.locator('.search-trigger').click()
  await page.getByRole('dialog', { name: 'Search Nogizaka46' }).getByRole('searchbox').fill('テスト')
  await page.locator('.sp-results .hit').first().waitFor()
  await scan(page, 'search palette')
})

test('blog directory has no axe violations', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await scan(page, 'blog directory')
})

test('blog member list has no axe violations', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await page.locator('.digest-timeline').waitFor()
  await scan(page, 'blog member')
})

test('blog member month digest has no axe violations', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.digest-panel').waitFor()
  await scan(page, 'blog member digest')
})

test('blog post has no axe violations', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46/test-member?post=1')
  await page.locator('.bp-title').waitFor()
  await scan(page, 'blog post')
})

test('blog member expanded digest cards have no axe violations', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await page.getByRole('button', { name: 'Career facts' }).click()
  await page.getByRole('button', { name: 'Profile' }).click()
  await page.locator('#digest-card-body').waitFor()
  await scan(page, 'blog member expanded cards')
})

test('notable digest has no axe violations', async ({ page }) => {
  await open(page, '/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await scan(page, 'notable digest')
})

test('notable digest filter sheet has no axe violations', async ({ page }) => {
  await open(page, '/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await page.getByRole('button', { name: 'Filter Digest', exact: true }).click()
  await page.locator('.sheet.dfs .card').waitFor()
  await scan(page, 'notable digest filter sheet')
})

test('notable digest desktop rail has no axe violations', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, '/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  await page.locator('aside.rail-right .notable-kind-filter').first().waitFor()
  await scan(page, 'notable digest desktop rail')
})

test('blog filter sheet has no axe violations', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await page.getByRole('button', { name: 'filters', exact: true }).click()
  await page.locator('.bfs-head').waitFor()
  await scan(page, 'blog filter sheet')
})

test('mobile menu sheet has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('dialog', { name: 'Menu' }).waitFor()
  await scan(page, 'mobile menu sheet')
})

test('info sheet has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: /Archive info/ }).click()
  await page.getByRole('dialog', { name: 'archive info' }).waitFor()
  await scan(page, 'info sheet')
})

test('blog info timescale selector is accessible and re-scopes the stats', async ({ page }) => {
  await open(page, '/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: /Archive info/ }).click()
  await page.getByRole('dialog', { name: 'blog archive info' }).waitFor()

  const group = page.getByRole('group', { name: 'timescale' })
  await expect(group).toBeVisible()
  const day = page.getByRole('button', { name: '1M', exact: true })
  /* the panel opens on the last-month view */
  await expect(day).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.chartcap')).toContainText('posts per day')
  await day.click()
  await expect(day).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(page.locator('.chartcap')).toContainText('posts per day')
  await expect(page.locator('.card .big')).toContainText('2 posts · 1 members posted')

  /* the site table is the selector and sits above the chart, so the pulse
     stats below don't repeat the group name */
  const tableBox = await page.locator('.sheet .card table').boundingBox()
  const chartBox = await page.locator('.sheet .card .chart').boundingBox()
  expect(tableBox!.y).toBeLessThan(chartBox!.y)
  await expect(page.locator('.pulse').first()).toContainText('newest post')
  await expect(page.locator('.pulse').first()).toContainText('1 member posted in the last 30 days')

  /* the pulse stats follow the site row filter */
  await page.locator('tbody tr').first().click()
  await expect(page.locator('.pulse').nth(1)).toContainText('most active: テスト 花')

  await page.getByRole('button', { name: 'All', exact: true }).click()
  await expect(page.locator('.pulse').first()).toContainText('newest post')
  /* all time counts everyone who ever posted, without a 30-day qualifier */
  await expect(page.locator('.pulse').first()).toContainText('1 member posted')
  await expect(page.locator('.pulse').first()).not.toContainText('in the last 30 days')
  await scan(page, 'blog info sheet, All range, site filter')
})

test('login gate has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46', { authRequired: true })
  await page.locator('#login-pw').waitFor()
  await scan(page, 'login gate')
})

test('media lightbox has no axe violations', async ({ page }) => {
  await open(page, '/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await page.locator('.shot-btn').first().click()
  await page.locator('.lb').waitFor()
  await scan(page, 'lightbox')
})
