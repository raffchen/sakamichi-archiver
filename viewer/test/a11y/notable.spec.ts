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
  await page.route('**/api/digests/notable*', (route) =>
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
  await page.route('**/api/digests/notable*', (route) =>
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

test('Back from a cited post restores Digest paging, filters, expanded lists and scroll without refetching', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const source = (month: string, id: string, site = 'nogizaka46') => ({
    post_id: id,
    member_key: site === 'nogizaka46' ? 'test-member' : 'sakura-member',
    member_name: site === 'nogizaka46' ? 'Hana Test' : 'Sakura Test',
    site,
    at: `${month}/15 10:00:00`,
    title: `Post ${id}`,
    angle: '',
    attached: false,
  })
  const makeStory = (
    month: string,
    kind: string,
    id: string,
    site = 'nogizaka46',
    keyId = '1',
  ) => {
    const key = { ...source(month, keyId, site), angle: 'Key angle' }
    const related = { ...source(month, '2', site), angle: 'Related angle', attached: true }
    return {
      id: `${site}:${id}`,
      site,
      month,
      kind,
      title: `${month} ${kind}`,
      summary: 'Summary text. '.repeat(40),
      significance: 'Why chosen',
      anchor_post_id: keyId,
      anchor_at: key.at,
      first_at: key.at,
      last_at: related.at,
      date_range: { start: key.at, end: related.at },
      post_count: 2,
      post_ids: [keyId, '2'],
      key_posts: [key],
      posts: [key, related],
    }
  }
  const months = [
    { month: '2027-01', kind: 'release' },
    { month: '2026-12', kind: 'release' },
    { month: '2026-11', kind: 'live' },
    { month: '2026-10', kind: 'release' },
    { month: '2026-09', kind: 'release' },
  ].map(({ month, kind }, i) => ({
    month,
    start: `${month}-01`,
    end: `${month}-28`,
    generated_at: `${month}-28T00:00:00Z`,
    storylines: [makeStory(month, kind, String(80 + i))],
  }))
  months
    .find((m) => m.month === '2026-11')!
    .storylines.push(makeStory('2026-11', 'milestone', '99', 'sakurazaka46', '99'))
  const feed = {
    months,
    generated: { months: 6, storylines: 6, entries: 12, latest_at: '2027-01-28T00:00:00Z' },
  }
  let feedFetches = 0
  await page.route('**/api/digests/notable*', (route) => {
    feedFetches += 1
    return route.fulfill({ json: feed })
  })

  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.notable-storyline')).toHaveCount(4)
  await expect(feedFetches).toBe(1)

  await page.getByRole('button', { name: 'Show older months' }).click()
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Show older months' })).toHaveCount(0)

  const first = page.locator('.notable-month').first()
  await first.locator('.notable-related-toggle').click()
  await expect(first.locator('.notable-related-list')).toBeVisible()

  const live = page.locator('aside.rail-right .notable-kind-filter').filter({ hasText: 'Live' })
  await live.click()
  await expect(live).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.notable-month')).toHaveCount(4)

  const oldest = page.locator('#notable-month-2026-09')
  await oldest.scrollIntoViewIfNeeded()
  const before = await page.locator('#main').evaluate((el) => el.scrollTop)
  expect(before).toBeGreaterThan(100)
  await oldest.locator('.notable-key-post .notable-cite').evaluate((el) => (el as HTMLElement).click())
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')

  await page.goBack()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=release&month=2026-09$/)
  await expect(page.locator('.notable-month')).toHaveCount(4)
  expect(feedFetches).toBe(1)
  await expect(live).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.notable-related').first()).toHaveJSProperty('open', true)
  await expect(page.locator('.notable-related-list').first()).toBeVisible()
  await expect
    .poll(() => page.locator('#main').evaluate((el, target) => Math.abs(el.scrollTop - target), before))
    .toBeLessThanOrEqual(2)

  // resetting filters proves the expanded 5-month paging limit survived Back
  await page.locator('aside.rail-right').getByRole('button', { name: 'Reset filters' }).click()
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Show older months' })).toHaveCount(0)

  // per-site state: switching sites and back restores the same Digest snapshot
  const kept = await page.locator('#main').evaluate((el) => el.scrollTop)
  await page.locator('.rail-sites a[href="#/digest/sakurazaka46"]').click()
  await expect(page.locator('.notable-month-head')).toContainText('November 2026')
  await expect(page.locator('.notable-storyline')).toHaveCount(1)
  await page.locator('.rail-sites a[href="#/digest/nogizaka46"]').click()
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect(page.locator('.notable-related').first()).toHaveJSProperty('open', true)
  await expect
    .poll(() => page.locator('#main').evaluate((el, target) => Math.abs(el.scrollTop - target), kept))
    .toBeLessThanOrEqual(2)
  // one request per visited site (nogi initially, sakura on the site switch);
  // returning to nogi uses its per-site cache
  expect(feedFetches).toBe(2)
})

test('Digest kind and month state is shareable, canonical and updates the URL in place (6.5)', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const makePost = (month: string, id: string) => ({
    post_id: id,
    member_key: 'test-member',
    member_name: 'Hana Test',
    site: 'nogizaka46',
    at: `${month}/15 10:00:00`,
    title: `Post ${id}`,
    angle: '',
    attached: false,
  })
  const kinds = ['live', 'release', 'live', 'release', 'live']
  const months = ['2027-01', '2026-12', '2026-11', '2026-10', '2026-09'].map((month, i) => {
    const key = { ...makePost(month, '1'), angle: 'Key angle' }
    const related = { ...makePost(month, '2'), angle: 'Related angle', attached: true }
    return {
      month,
      start: `${month}-01`,
      end: `${month}-28`,
      generated_at: `${month}-28T00:00:00Z`,
      storylines: [
        {
          id: `nogizaka46:${70 + i}`,
          site: 'nogizaka46',
          month,
          kind: kinds[i],
          title: `${month} ${kinds[i]}`,
          summary: 'Summary text. '.repeat(30),
          significance: 'Why chosen',
          anchor_post_id: '1',
          anchor_at: key.at,
          first_at: key.at,
          last_at: related.at,
          date_range: { start: key.at, end: related.at },
          post_count: 2,
          post_ids: ['1', '2'],
          key_posts: [key],
          posts: [key, related],
        },
      ],
    }
  })
  await page.route('**/api/digests/notable*', (route) =>
    route.fulfill({
      json: {
        months,
        generated: { months: 5, storylines: 5, entries: 10, latest_at: '2027-01-28T00:00:00Z' },
      },
    }),
  )

  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.notable-month')).toHaveCount(4)
  const live = page.locator('aside.rail-right .notable-kind-filter').filter({ hasText: 'Live' })
  await live.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=release$/)
  await expect(page.locator('.notable-month')).toHaveCount(2)

  await page.locator('aside.rail-right .notable-month-jump[data-month="2026-10"]').click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=release&month=2026-10$/)
  await expect(page.locator('.notable-month-jump[data-month="2026-10"]')).toHaveAttribute(
    'aria-current',
    'true',
  )

  // citation links carry the Digest query; the back chevron returns to it
  const cite = page.locator('#notable-month-2026-10 .notable-key-post .notable-cite')
  await expect(cite).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?post=1&from=notable&kind=release&month=2026-10',
  )
  await cite.click()
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')
  await expect(page.locator('a.ic.back')).toHaveAttribute(
    'href',
    '#/digest/nogizaka46?kind=release&month=2026-10',
  )
  // the return context survives a reload / new tab, not just in-memory state
  await page.reload()
  await expect(page.locator('.bp-title')).toHaveText('はじめまして')
  await expect(page.locator('a.ic.back')).toHaveAttribute(
    'href',
    '#/digest/nogizaka46?kind=release&month=2026-10',
  )
  await page.locator('a.ic.back').click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=release&month=2026-10$/)
  await expect(page.locator('.notable-month')).toHaveCount(2)
  await expect(page.locator('.notable-month-jump[data-month="2026-10"]')).toHaveAttribute(
    'aria-current',
    'true',
  )

  // deep link to a month past the 4-month page reveals and scrolls to it
  await page.goto('/#/digest/nogizaka46?month=2026-09')
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?month=2026-09$/)
  await expect(page.locator('.notable-month')).toHaveCount(5)
  await expect(page.locator('.notable-month-jump[data-month="2026-09"]')).toHaveAttribute(
    'aria-current',
    'true',
  )
  await expect
    .poll(() => page.locator('#main').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0)
  // scrolling back to the newest visible month drops the month param again
  await page.locator('#main').evaluate((el) => el.scrollTo(0, 0))
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)

  // combined kind + month deep link; newest visible month omission leaves kind only
  await page.goto('/#/digest/nogizaka46?kind=live&month=2026-09')
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=live&month=2026-09$/)
  await expect(page.locator('.notable-month')).toHaveCount(3)
  await expect(
    page.locator('aside.rail-right .notable-kind-filter[aria-pressed="true"]'),
  ).toHaveCount(1)
  await expect(page.locator('.notable-kind-filter[aria-pressed="false"]')).toHaveCount(1)

})

test('Digest all-off filter encodes ?kind=none and Reset returns to the bare default URL', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.notable-storyline')).toHaveCount(1)
  const live = page.locator('aside.rail-right .notable-kind-filter').filter({ hasText: 'Live' })
  await live.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=none$/)
  await expect(page.locator('.notable-filter-empty')).toBeVisible()
  await page.locator('.notable-filter-empty .notable-more').click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46$/)
  await expect(page.locator('.notable-storyline')).toHaveCount(1)
  await expect(live).toHaveAttribute('aria-pressed', 'true')
})

test('Digest filter changes replace the history entry so Back leaves Digest', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('aside.rail-left').getByRole('link', { name: 'Digest', exact: true }).click()
  await expect(page.locator('.notable-storyline').first()).toBeVisible()
  const live = page.locator('aside.rail-right .notable-kind-filter').filter({ hasText: 'Live' })
  await live.click()
  await expect(page).toHaveURL(/#\/digest\/nogizaka46\?kind=none$/)
  await page.goBack()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
})

test('Digest fetches only the active site feed and caches each site separately (6.7)', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const makeFeed = (site: string, month: string, title: string, latest: string) => {
    const key = {
      post_id: site === 'nogizaka46' ? '1' : '99',
      member_key: site === 'nogizaka46' ? 'test-member' : 'sakura-member',
      member_name: site === 'nogizaka46' ? 'Hana Test' : 'Sakura Test',
      site,
      at: `${month}/15 10:00:00`,
      title: `Post ${month}`,
      angle: 'Key angle',
    }
    return {
      months: [
        {
          month,
          start: `${month}-01`,
          end: `${month}-28`,
          generated_at: latest,
          storylines: [
            {
              id: `${site}:${month}`,
              site,
              month,
              kind: 'live',
              title,
              summary: 'Summary.',
              significance: 'Why chosen',
              anchor_post_id: key.post_id,
              anchor_at: key.at,
              first_at: key.at,
              last_at: key.at,
              date_range: { start: key.at, end: key.at },
              post_count: 1,
              post_ids: [key.post_id],
              key_posts: [key],
              posts: [{ ...key, attached: false }],
            },
          ],
        },
      ],
      generated: { months: 1, storylines: 1, entries: 1, latest_at: latest },
    }
  }
  const feeds: Record<string, unknown> = {
    nogizaka46: makeFeed('nogizaka46', '2026-12', 'Nogizaka storyline', '2026-12-31T00:00:00Z'),
    sakurazaka46: makeFeed('sakurazaka46', '2026-11', 'Sakura storyline', '2026-11-30T00:00:00Z'),
  }
  const requests: string[] = []
  await page.route(/\/api\/digests\/notable(?:\?|$)/, (route) => {
    const url = new URL(route.request().url())
    requests.push(url.pathname + url.search)
    const site = url.searchParams.get('site')
    return route.fulfill({
      json:
        feeds[site ?? 'nogizaka46'] ?? {
          months: [],
          generated: { months: 0, storylines: 0, entries: 0, latest_at: null },
        },
    })
  })

  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.notable-headline')).toHaveText('Nogizaka storyline')
  await expect(page.locator('.notable-count')).toContainText('1 happening · 1 month')
  expect(requests).toEqual(['/api/digests/notable?site=nogizaka46'])

  await page.locator('.rail-sites a[href="#/digest/sakurazaka46"]').click()
  await expect(page.locator('.notable-headline')).toHaveText('Sakura storyline')
  await expect(page.locator('.notable-count')).toContainText('1 happening · 1 month')
  expect(requests).toEqual([
    '/api/digests/notable?site=nogizaka46',
    '/api/digests/notable?site=sakurazaka46',
  ])

  // returning to a visited group activates its cached site feed — no refetch
  await page.locator('.rail-sites a[href="#/digest/nogizaka46"]').click()
  await expect(page.locator('.notable-headline')).toHaveText('Nogizaka storyline')
  expect(requests).toHaveLength(2)
})

test('Show older months animates arrivals, anchors the first new month and keeps focus (6.8)', async ({
  page,
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 600 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const makeMonth = (month: string, i: number) => {
    const key = {
      post_id: String(100 + i),
      member_key: 'test-member',
      member_name: 'Hana Test',
      site: 'nogizaka46',
      at: `${month}/15 10:00:00`,
      title: `Post ${month}`,
      angle: 'Key angle',
      attached: false,
    }
    const related = {
      ...key,
      post_id: String(200 + i),
      title: `Related ${month}`,
      angle: 'Related angle',
      attached: true,
    }
    return {
      month,
      start: `${month}-01`,
      end: `${month}-28`,
      generated_at: '2027-06-01T00:00:00Z',
      storylines: [
        {
          id: `nogizaka46:${month}`,
          site: 'nogizaka46',
          month,
          kind: 'live',
          title: `Happening ${month}`,
          summary: 'Summary.',
          significance: 'Why chosen',
          anchor_post_id: key.post_id,
          anchor_at: key.at,
          first_at: key.at,
          last_at: related.at,
          date_range: { start: key.at, end: related.at },
          post_count: 2,
          post_ids: [key.post_id, related.post_id],
          key_posts: [key],
          posts: [key, related],
        },
      ],
    }
  }
  const months = [
    '2027-05',
    '2027-04',
    '2027-03',
    '2027-02',
    '2027-01',
    '2026-12',
    '2026-11',
    '2026-10',
  ].map(makeMonth)
  await page.route('**/api/digests/notable*', (route) =>
    route.fulfill({
      json: {
        months,
        generated: { months: 8, storylines: 8, entries: 16, latest_at: '2027-06-01T00:00:00Z' },
      },
    }),
  )
  await page.goto('/#/digest/nogizaka46')
  await expect(page.locator('.notable-month')).toHaveCount(4)
  await expect(page.locator('.notable-month.arriving')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Show older months' })).toHaveCSS(
    'font-size',
    '12.5px',
  )

  // 6.8 disclosure half is already handled by the shared 4.2 .disc recipe
  const related = page.locator('details.notable-related').first()
  const disc = related.locator(':scope > .disc')
  await expect(disc).toHaveAttribute('inert', '')
  const recipe = await disc.evaluate((el) => {
    const s = getComputedStyle(el)
    const chev = el.closest('details')!.querySelector('.notable-related-chevron')!
    const cs = getComputedStyle(chev)
    return {
      property: s.transitionProperty,
      duration: parseFloat(s.transitionDuration),
      chevron: parseFloat(cs.transitionDuration),
    }
  })
  expect(recipe.property).toContain('grid-template-rows')
  expect(recipe.duration).toBeCloseTo(0.18, 2)
  expect(recipe.chevron).toBeCloseTo(0.18, 2)
  await related.locator('summary').click()
  await expect(related).toHaveJSProperty('open', true)
  await expect(disc).not.toHaveAttribute('inert', '')
  await related.locator('summary').click()
  await expect(related).toHaveJSProperty('open', false)
  await expect(disc).toHaveAttribute('inert', '')

  // click from inside the page so the transient arrival animation can be read
  const arrival = await page
    .getByRole('button', { name: 'Show older months' })
    .evaluate(async (btn) => {
      ;(btn as HTMLButtonElement).click()
      await new Promise((r) => requestAnimationFrame(() => r(null)))
      return [...document.querySelectorAll<HTMLElement>('.notable-month.arriving')].map((el) => {
        const cs = getComputedStyle(el)
        return {
          month: el.dataset.month,
          name: cs.animationName,
          duration: Math.round(parseFloat(cs.animationDuration) * 1000),
          delay: Math.round(parseFloat(cs.animationDelay) * 1000),
        }
      })
    })
  expect(arrival.map((a) => a.month)).toEqual([
    '2027-01',
    '2026-12',
    '2026-11',
    '2026-10',
  ])
  expect(arrival.every((a) => a.name === 'notable-month-in')).toBe(true)
  expect(arrival.map((a) => a.duration)).toEqual([220, 220, 220, 220])
  expect(arrival.map((a) => a.delay)).toEqual([0, 28, 56, 84])

  await expect(page.locator('.notable-month')).toHaveCount(8)
  await expect(page.getByRole('button', { name: 'Show older months' })).toHaveCount(0)
  await expect(page.locator('#notable-month-head-2027-01')).toBeFocused()
  await expect(page.locator('#notable-month-head-2027-01')).toHaveAttribute('tabindex', '-1')
  await expect(
    page.locator('.notable-col > p[role="status"]').filter({ hasText: 'Showed 4 older months' }),
  ).toHaveText('Showed 4 older months, starting January 2027')
  await expect.poll(() => page.locator('.notable-month.arriving').count()).toBe(0)
  // the first newly revealed month is anchored near the top of the scroll plane
  await expect
    .poll(() =>
      page.locator('#notable-month-2027-01').evaluate((el) => {
        const main = document.querySelector('#main')!
        const top = el.getBoundingClientRect().top - main.getBoundingClientRect().top
        return top >= -12 && top <= 48
      }),
    )
    .toBe(true)

  // reduced motion skips the arrival class and lands without animation
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#/digest/nogizaka46')
  await page.reload()
  await expect(page.locator('.notable-month')).toHaveCount(4)
  const reducedArrival = await page
    .getByRole('button', { name: 'Show older months' })
    .evaluate(async (btn) => {
      ;(btn as HTMLButtonElement).click()
      await new Promise((r) => requestAnimationFrame(() => r(null)))
      return document.querySelectorAll('.notable-month.arriving').length
    })
  expect(reducedArrival).toBe(0)
  await expect(page.locator('#notable-month-head-2027-01')).toBeFocused()
  await expect
    .poll(() =>
      page.locator('#notable-month-2027-01').evaluate((el) => {
        const main = document.querySelector('#main')!
        const top = el.getBoundingClientRect().top - main.getBoundingClientRect().top
        return top >= -12 && top <= 48
      }),
    )
    .toBe(true)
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
