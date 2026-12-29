import { expect, test } from '@playwright/test'
import { archive } from './fixture'
import { mockBackend } from './harness'

/* Phase 4 group Digest page: site-scoped month-grouped happenings, domain
   badges, why-chosen significance tags, key perspectives, collapsed related
   posts, shared site selector, empty state, blank-title trimming, older-month
   paging, and post navigation returning to the site's Digest page. */

test('the Digest tab is site-scoped and lists month-grouped happenings', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const tab = page.locator('nav.tabs').getByRole('link', { name: 'Digest', exact: true })
  await expect(tab).toHaveAttribute('href', '#/digest/nogizaka46')
  await tab.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(tab).toHaveAttribute('aria-current', 'page')

  await page.locator('.notable-storyline').first().waitFor()
  await expect(page.locator('.notable-count')).toContainText('1 happening · 1 month')
  await expect(page.locator('.notable-month')).toHaveCount(1)

  const month = page.locator('.notable-month').first()
  await expect(month.locator('.notable-month-head')).toContainText('December 2026')
  await expect(month.locator('.notable-month-count')).toHaveText('1 happening')

  const story = month.locator('.notable-storyline').first()
  await expect(story.locator('.notable-kind')).toHaveText('Live')
  await expect(story.locator('.notable-kind')).toHaveAttribute('data-kind', 'live')
  await expect(story.locator('.notable-significance')).toHaveText('Kohaku selection')
  await expect(story.locator('.notable-date')).toHaveText('Dec 1 – Dec 2')
  await expect(story.locator('.notable-headline')).toHaveText('Nogizaka46 Selected for Kohaku Uta Gassen')
  await expect(story.locator('.notable-summary')).toHaveText(
    'Nogizaka46 was selected to perform at the Kohaku Uta Gassen.',
  )

  const key = story.locator('.notable-key-post')
  await expect(key).toHaveCount(1)
  await expect(key.locator('.notable-cite')).toHaveCount(1)
  await expect(key.locator('.notable-member')).toHaveText('Hana Test')
  await expect(key.locator('.notable-angle')).toHaveText('Shared the news')
  await expect(key.locator('.notable-post-date')).toHaveText('Dec 1')
  const link = key.locator('.notable-cite')
  await expect(link.locator('.notable-cite-title')).toHaveText('はじめまして')
  await expect(link.locator('.notable-cite-title')).toHaveAttribute('lang', 'ja')
  await expect(link.locator('.notable-cite-ava')).toHaveCount(1)
  await expect(link.locator('.notable-cite-chev')).toHaveCount(1)
  await expect(link).toHaveAttribute('href', '#/blog/nogizaka46/test-member?post=1&from=notable')

  const related = story.locator('.notable-related')
  await expect(related.locator('.notable-related-toggle')).toContainText('+ 1 related post')
  await expect(related.locator('.notable-related-list')).toBeHidden()
  await related.locator('.notable-related-toggle').click()
  await expect(related.locator('.notable-related-item')).toHaveCount(1)
  await expect(related.locator('.notable-related-item .notable-cite-title')).toHaveText('今日の出来事')
  await expect(related.locator('.notable-related-item .notable-angle')).toHaveText('Reacted')
  await expect(related.locator('.notable-related-item .notable-cite')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?post=2&from=notable',
  )

  await link.click()
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')
  const back = page.locator('a.ic.back')
  await expect(back).toHaveAttribute('href', '#/digest/nogizaka46')
  await back.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(page.locator('.notable-storyline')).toHaveCount(1)
})

test('Digest reuses the shared site selector and switches site in place', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()

  const pills = page.locator('nav.sites a')
  await expect(pills).toHaveCount(2)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('乃木坂46')
  await expect(page.locator('nav.sites a[href="#/digest/sakurazaka46"]')).toHaveCount(1)
  await expect(page.locator('.notable-filter')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'All sites', exact: true })).toHaveCount(0)

  await page.locator('nav.sites a[href="#/digest/sakurazaka46"]').click()
  await expect(page).toHaveURL(/#\/digest\/sakurazaka46$/)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('櫻坂46')
  await expect(page.locator('.notable-count')).toContainText('1 happening · 1 month')
  await expect(page.locator('.notable-month-head')).toContainText('November 2026')
  await expect(page.locator('.notable-storyline')).toHaveCount(1)
  await expect(page.locator('.notable-kind')).toHaveText('Milestone')
  await expect(page.locator('.notable-headline')).toHaveText('Sakurazaka46 6th Anniversary Live')
  await expect(page.locator('.notable-storyline')).not.toContainText('Kohaku')

  // a bare #/digest adopts the current site (sakura here) and rewrites in place
  await page.goto('/#/digest')
  await expect(page).toHaveURL(/#\/digest\/sakurazaka46$/)
  await page.locator('.notable-storyline').first().waitFor()
})

test('an empty Digest feed for the site shows the empty state', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/digests/notable', (route) =>
    route.fulfill({
      json: {
        months: [],
        generated: { months: 0, storylines: 0, entries: 0, latest_at: null },
      },
    }),
  )
  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.muted-note')).toHaveText('No happenings for Nogizaka46 yet.')
  await expect(page.locator('.notable-month')).toHaveCount(0)
})

test('domain badges, blank-title trimming and older-month paging work', async ({ page }) => {
  await mockBackend(page)
  const kinds = ['release', 'live', 'roster', 'solo', 'milestone']
  const months = kinds.map((kind, i) => {
    const month = `2027-0${5 - i}`
    const slash = month.replace('-', '/')
    const postId = String(900 + i)
    const post = {
      post_id: postId,
      member_key: 'test-member',
      member_name: 'Hana Test',
      site: 'nogizaka46',
      at: `${slash}/01 10:00:00`,
      title: '\u3000',
      angle: '',
      attached: false,
    }
    return {
      month,
      start: `${month}-01`,
      end: `${month}-28`,
      generated_at: '2027-06-01T00:00:00Z',
      storylines: [
        {
          id: `nogizaka46:${postId}`,
          site: 'nogizaka46',
          month,
          kind,
          title: `Happening ${i + 1}`,
          summary: 'Summary.',
          significance: 'Why chosen',
          anchor_post_id: postId,
          anchor_at: post.at,
          first_at: post.at,
          last_at: post.at,
          date_range: { start: post.at, end: post.at },
          post_count: 1,
          post_ids: [postId],
          key_posts: [{ ...post }],
          posts: [post],
        },
      ],
    }
  })
  await page.route('**/api/digests/notable', (route) =>
    route.fulfill({
      json: {
        months,
        generated: { months: 5, storylines: 5, entries: 5, latest_at: '2027-06-01T00:00:00Z' },
      },
    }),
  )
  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.notable-month')).toHaveCount(4)
  await expect(page.locator('.notable-kind')).toHaveText(['Release', 'Live', 'Roster', 'Solo'])
  await expect(page.locator('.notable-month-head').first()).toContainText('May 2027')
  // full-width blank post titles trim to the Untitled fallback
  await expect(page.locator('.notable-cite-title').first()).toHaveText('(Untitled)')

  const more = page.getByRole('button', { name: 'Show older months' })
  await expect(more).toBeVisible()
  await more.click()
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect(page.locator('.notable-kind')).toHaveText([
    'Release',
    'Live',
    'Roster',
    'Solo',
    'Milestone',
  ])
  await expect(page.locator('.notable-month-head').last()).toContainText('January 2027')
  await expect(more).toHaveCount(0)
})

test('Digest citations are full-row 44px targets with avatars and lang-ja titles', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()

  const list = page.locator('.notable-key-list').first()
  const link = list.locator('.notable-cite').first()
  const linkBox = (await link.boundingBox())!
  const listBox = (await list.boundingBox())!
  expect(Math.abs(linkBox.width - listBox.width)).toBeLessThanOrEqual(1)
  expect(linkBox.height).toBeGreaterThanOrEqual(44)

  await expect(link.locator('.notable-cite-ava')).toHaveCount(1)
  await expect(link.locator('.notable-cite-initial')).toHaveText('H')
  const title = link.locator('.notable-cite-title')
  await expect(title).toHaveAttribute('lang', 'ja')
  await expect(title).toHaveCSS('font-size', '13px')
  await expect(link.locator('.notable-post-date')).toHaveCSS('font-variant-numeric', 'tabular-nums')

  const rest = await link.evaluate((el) => getComputedStyle(el).backgroundColor)
  await link.hover()
  await expect
    .poll(() => link.evaluate((el) => getComputedStyle(el).backgroundColor))
    .not.toBe(rest)

  await page.locator('.notable-related-toggle').first().click()
  const relatedLink = page.locator('.notable-related-item .notable-cite').first()
  await expect(relatedLink).toBeVisible()
  expect((await relatedLink.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('Digest citation avatars prefer the member single artwork over the latest post thumb', async ({
  page,
}) => {
  await mockBackend(page)
  const blogs = archive.blogs!
  const single =
    'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2210%22 height=%2210%22%3E%3Crect width=%2210%22 height=%2210%22 fill=%22red%22/%3E%3C/svg%3E'
  const thumb =
    'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2210%22 height=%2210%22%3E%3Crect width=%2210%22 height=%2210%22 fill=%22blue%22/%3E%3C/svg%3E'
  const custom = {
    ...archive,
    blogs: {
      ...blogs,
      members: blogs.members.map((m) =>
        m.key === 'test-member' ? { ...m, home: single, thumb } : m,
      ),
    },
  }
  await page.route('**/api/index', (route) => route.fulfill({ json: custom }))
  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  const img = page.locator('.notable-key-post .notable-cite-ava img')
  await expect(img).toHaveAttribute('src', single)
  await expect(img).toHaveAttribute('alt', '')
  await expect(img).toHaveAttribute('loading', 'lazy')
})

test('a legacy #/notable URL redirects to the canonical #/digest route', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/notable/nogizaka46')
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(page.locator('.blog-title')).toHaveText('Digest')
  await page.locator('.notable-storyline').first().waitFor()
  await expect(page.locator('nav.tabs').getByRole('link', { name: 'Digest', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
})
