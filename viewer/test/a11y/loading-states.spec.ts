import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'
import { memberDigests } from './fixture'

/* 4.3: cold-load skeleton states, stale-while-revalidate page refreshes with
   retained rows/chrome/pager and pager focus, explicit empty/error states with
   Retry, the reserved and smoothly-collapsing MemberDigests slot, and the
   matching feed behaviour. */

const MONTHS = [{ month: '2026-11', count: 2 }]

function post(id: number) {
  return {
    id: String(id),
    title: `Post ${id}`,
    creator: 'テスト 花',
    at: '2026/11/01 10:00:00',
    link: null,
    thumbnail: null,
    thumb: null,
    content: '<p>body</p>',
    lead: 'Lead text for this post.',
  }
}

function feedPost(id: number) {
  return {
    key: 'test-member',
    member: 'テスト 花',
    id: String(id),
    title: `Feed post ${id}`,
    at: '2026/11/01 10:00:00',
    thumbnail: null,
    thumb: null,
    lead: 'Feed lead text.',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function mockMemberList(
  page: Page,
  opts: {
    total?: number
    pageEntries?: (page: number) => unknown[]
    delay?: (page: number) => Promise<void> | void
  } = {},
) {
  const total = opts.total ?? 2
  await page.route(/\/api\/blog\/test-member\?/, async (route) => {
    const url = new URL(route.request().url())
    const offset = Number(url.searchParams.get('offset') ?? '0')
    const page = Math.floor(offset / 25) + 1
    await opts.delay?.(page)
    const entries = opts.pageEntries
      ? opts.pageEntries(page)
      : page === 1
        ? [post(2), post(1)]
        : []
    return route.fulfill({
      json: { entries, total, key: 'test-member', months: MONTHS },
    })
  })
}

test('cold load shows skeleton rows and reserves the digest slot with no settle shift', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockBackend(page)
  const memberGate = deferred<void>()
  const digestGate = deferred<void>()
  await mockMemberList(page, {
    total: 2,
    pageEntries: () => [post(2), post(1)],
    delay: (pg) => (pg === 1 ? memberGate.promise : undefined),
  })
  await page.route('**/api/digests/member/**', async (route) => {
    await digestGate.promise
    return route.fulfill({ json: memberDigests })
  })

  await page.goto('/#/blog/nogizaka46/test-member')
  await expect(page.locator('.rows-region .blog-post-row.is-skel')).toHaveCount(4)
  await expect(page.locator('.rows-region')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.blog-count-strip.is-placeholder')).toBeVisible()
  await expect(page.locator('.skel-pager')).toBeVisible()
  const skelThumb = await page.locator('.rows-region .skel-thumb').first().boundingBox()
  expect(Math.round(skelThumb!.width)).toBe(106)
  expect(Math.round(skelThumb!.height)).toBe(106)
  const skelRow = await page.locator('.rows-region .blog-post-row.is-skel').first().boundingBox()
  expect(Math.round(skelRow!.height)).toBe(130)
  await expect(page.locator('.col.blog-member > p[role="status"]')).toHaveText('Loading posts')

  // digest skeleton holds the slot before any digest content arrives
  await expect(page.locator('.digest-slot')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.digest-skeleton')).toBeVisible()
  const digestSlotBefore = await page.locator('.rows-region').evaluate((el) => el.getBoundingClientRect().y)

  memberGate.resolve()
  await expect(page.locator('.rows-region .blog-post-row:not(.is-skel)')).toHaveCount(2)
  await expect(page.locator('.rows-region')).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.blog-count-strip.is-placeholder')).toHaveCount(0)
  await expect(page.locator('.blog-count-strip .strip-compact')).toContainText('2 posts · 0 read')
  await expect(page.locator('.col.blog-member > p[role="status"]')).toHaveText(
    'Page 1 of 1, 2 posts',
  )
  // rows still wait below the digest skeleton
  expect(
    Math.abs(
      (await page.locator('.rows-region').evaluate((el) => el.getBoundingClientRect().y)) -
        digestSlotBefore,
    ),
  ).toBeLessThan(1)

  digestGate.resolve()
  await expect(page.locator('.member-digests:not(.digest-skeleton)')).toBeVisible()
  await expect(page.locator('.digest-slot')).not.toHaveAttribute('aria-busy', 'true')
  const shift = await page.evaluate((before) => {
    return Math.abs(document.querySelector('.rows-region')!.getBoundingClientRect().y - before)
  }, digestSlotBefore)
  expect(shift).toBeLessThan(2)
})

test('digest skeleton collapses smoothly when the payload is empty and has no persistent line', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await mockBackend(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await mockMemberList(page)
  const digestGate = deferred<void>()
  await page.route('**/api/digests/member/**', async (route) => {
    await digestGate.promise
    return route.fulfill({
      json: {
        card: null,
        facts: null,
        months: [],
        generated: { count: 0, newest_month: null, oldest_month: null, latest_at: null },
      },
    })
  })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await expect(page.locator('.digest-skeleton')).toBeVisible()
  // the collapse uses the shared grid-row disclosure transition
  const transition = await page.locator('.digest-slot .disc').evaluate((el) => {
    const s = getComputedStyle(el)
    return { property: s.transitionProperty, duration: parseFloat(s.transitionDuration) }
  })
  expect(transition.property).toContain('grid-template-rows')
  expect(transition.duration).toBeCloseTo(0.18, 2)
  digestGate.resolve()
  await expect(page.locator('.digest-slot.closing')).toBeVisible()
  await expect(page.locator('.digest-slot')).toHaveCount(0)
  await expect(page.locator('.member-digests')).toHaveCount(0)
  await expect(page.locator('.digest-empty')).toHaveCount(0)
})

test('page refresh keeps stale rows, count strip and pager; focus moves to the current page marker', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 844 })
  await mockBackend(page)
  const page2Gate = deferred<void>()
  await mockMemberList(page, {
    total: 60,
    pageEntries: (pg) => Array.from({ length: 25 }, (_, i) => post((pg === 1 ? 100 : 200) + i)),
    delay: (pg) => (pg === 2 ? page2Gate.promise : undefined),
  })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.rows-region .blog-post-row:not(.is-skel)').first().waitFor()
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(25)
  const pager = page.locator('nav.blog-pager')
  const page2 = pager.locator('a.pg-num[data-page="2"]')
  await page2.focus()
  await page2.click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?p=2$/)

  await expect(page.locator('.rows-region')).toHaveClass(/is-stale/)
  await expect(page.locator('.rows-region')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.load-bar')).toHaveClass(/\bon\b/)
  // old page rows and pager stay mounted, dimmed, and still clickable
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(25)
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Post 100')
  await expect(page.locator('.rows-region .blog-post-row').first()).toHaveCSS('opacity', '0.55')
  await expect(pager.locator('.pg-num.cur')).toHaveText('1')
  await expect(page.locator('.blog-count-strip .strip-compact')).toContainText('1–25 of 60')
  await expect(page.locator('.blog-count-strip .strip-compact .loading-suffix')).toContainText('Updating…')
  await expect(page.locator('.col.blog-member > p[role="status"]')).toHaveText(
    'Refreshing page 2',
  )
  expect(
    await page
      .locator('.blog-count-strip')
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0)

  page2Gate.resolve()
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Post 200')
  await expect(page.locator('.rows-region')).not.toHaveClass(/is-stale/)
  await expect(page.locator('.rows-region')).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.load-bar')).not.toHaveClass(/\bon\b/)
  await expect(page.locator('.blog-count-strip .strip-compact')).toContainText('26–50 of 60')
  await expect(page.locator('.blog-count-strip .loading-suffix')).toHaveCount(0)
  await expect(pager.locator('.pg-num.cur')).toHaveText('2')
  await expect(pager.locator('.pg-num.cur')).toBeFocused()
  await expect(page.locator('.col.blog-member > p[role="status"]')).toHaveText(
    'Page 2 of 3, 25 posts',
  )
})

test('refresh failure keeps page 1 rows under an alert and Retry loads the failed page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockBackend(page)
  let failNext = false
  await page.route(/\/api\/blog\/test-member\?/, (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? '0')
    const page = Math.floor(offset / 25) + 1
    if (page === 2 && failNext) {
      failNext = false
      return route.fulfill({ status: 500, json: { error: 'boom' } })
    }
    return route.fulfill({
      json: {
        entries:
          page === 1
            ? Array.from({ length: 25 }, (_, i) => post(100 + i))
            : Array.from({ length: 25 }, (_, i) => post(200 + i)),
        total: 60,
        key: 'test-member',
        months: MONTHS,
      },
    })
  })
  // page 2 fails first, then Retry succeeds
  failNext = true
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.rows-region .blog-post-row:not(.is-skel)').first().waitFor()
  await page.locator('nav.blog-pager a.pg-num[data-page="2"]').click()
  await expect(page.locator('.stale-alert[role="alert"]')).toContainText(
    'Could not load — HTTP 500. Showing page 1.',
  )
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(25)
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Post 100')
  await expect(page.locator('.rows-region')).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toHaveText('1')

  await page.locator('.stale-alert .retry-btn').click()
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Post 200')
  await expect(page.locator('.stale-alert')).toHaveCount(0)
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toHaveText('2')
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toBeFocused()
})

test('feed cold skeleton and SWR refresh keep the card grid and pager mounted', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 844 })
  await mockBackend(page)
  const page1Gate = deferred<void>()
  const page2Gate = deferred<void>()
  await page.route('**/api/blog?*', async (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? '0')
    const page = Math.floor(offset / 25) + 1
    await (page === 1 ? page1Gate.promise : page2Gate.promise)
    return route.fulfill({
      json: {
        posts: Array.from({ length: 25 }, (_, i) => feedPost((page === 1 ? 100 : 200) + i)),
        total: 60,
      },
    })
  })
  await page.goto('/#/blog/nogizaka46?sort=latest')
  await expect(page.locator('.rows-region .blog-latest .blog-post-row.is-skel')).toHaveCount(4)
  await expect(page.locator('.rows-region')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.blog-count-strip.is-placeholder')).toBeVisible()
  await expect(page.locator('.skel-pager')).toBeVisible()
  await expect(page.locator('.col.blog-directory > p[role="status"]')).toHaveText(
    'Loading posts',
  )
  page1Gate.resolve()
  await expect(page.locator('.rows-region .blog-post-row:not(.is-skel)').first()).toBeVisible()
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(25)
  await expect(page.locator('.blog-count-strip .strip-compact')).toContainText('1–25 of 60')
  await expect(page.locator('.col.blog-directory > p[role="status"]')).toHaveText(
    'Page 1 of 3, 25 posts',
  )

  const pager = page.locator('nav.blog-pager')
  await pager.locator('a.pg-num[data-page="2"]').click()
  await expect(page.locator('.rows-region')).toHaveClass(/is-stale/)
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Feed post 100')
  await expect(page.locator('.blog-count-strip .strip-compact .loading-suffix')).toContainText('Updating…')
  await expect(page.locator('.rows-region')).toHaveAttribute('aria-busy', 'true')
  page2Gate.resolve()
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Feed post 200')
  await expect(page.locator('.rows-region')).not.toHaveClass(/is-stale/)
  await expect(page.locator('.blog-count-strip .strip-compact')).toContainText('26–50 of 60')
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toHaveText('2')
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toBeFocused()
  await expect(page.locator('.col.blog-directory > p[role="status"]')).toHaveText(
    'Page 2 of 3, 25 posts',
  )
})

test('feed empty state is explicit and clears busy/chrome', async ({ page }) => {
  await mockBackend(page)
  await page.route('**/api/blog?*', (route) =>
    route.fulfill({ json: { posts: [], total: 0 } }),
  )
  await page.goto('/#/blog/nogizaka46?sort=latest')
  await expect(page.locator('.rows-region .muted-note')).toHaveText('No posts yet.')
  await expect(page.locator('.rows-region')).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.blog-count-strip')).toHaveCount(0)
  await expect(page.locator('.blog-pager')).toHaveCount(0)
  await expect(page.locator('.col.blog-directory > p[role="status"]')).toHaveText('No posts yet')
})

test('clearing the month chip hands focus to the month trigger on phone and desktop', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockBackend(page)
  await mockMemberList(page)
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.month-filter-chip button').click()
  await expect(page.locator('.head-cal')).toBeFocused()

  await page.setViewportSize({ width: 1024, height: 800 })
  await page.waitForFunction(() => window.innerWidth === 1024)
  await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
  await page.locator('.month-filter-chip button').click()
  await expect(page.locator('.month-trigger')).toBeFocused()
})

test('reduced motion makes skeleton and progress-bar motion static', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockBackend(page)
  const gate = deferred<void>()
  await mockMemberList(page, {
    total: 60,
    pageEntries: (pg) => Array.from({ length: 25 }, (_, i) => post((pg === 1 ? 100 : 200) + i)),
    delay: (pg) => (pg === 2 ? gate.promise : undefined),
  })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.rows-region .blog-post-row:not(.is-skel)').first().waitFor()
  await page.locator('nav.blog-pager a.pg-num[data-page="2"]').click()
  await expect(page.locator('.load-bar')).toHaveClass(/\bon\b/)
  const styles = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('.load-bar i')!
    return {
      barAnim: getComputedStyle(bar).animationName,
      barWidth: getComputedStyle(bar).width,
    }
  })
  expect(styles.barAnim).toBe('none')
  // default test context is reduced-motion; a separate no-preference check
  // verifies the shimmer/sweep names are present when motion is allowed
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const moving = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('.load-bar i')!
    return getComputedStyle(bar).animationName
  })
  expect(moving).toBe('load-sweep')
})

test('cold failure shows the alert and Retry recovers the list', async ({ page }) => {
  await mockBackend(page)
  let fail = true
  await page.route(/\/api\/blog\/test-member\?/, (route) => {
    if (fail) {
      fail = false
      return route.fulfill({ status: 500, json: { error: 'boom' } })
    }
    return route.fulfill({
      json: { entries: [post(2), post(1)], total: 2, key: 'test-member', months: MONTHS },
    })
  })
  await page.goto('/#/blog/nogizaka46/test-member')
  const alert = page.locator('.stale-alert[role="alert"]')
  await expect(alert).toContainText('Could not load — HTTP 500')
  await expect(alert).not.toContainText('Showing page')
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(0)
  await expect(page.locator('.blog-count-strip')).toHaveCount(0)
  await expect(page.locator('.rows-region')).not.toHaveAttribute('aria-busy', 'true')
  await alert.locator('.retry-btn').click()
  await expect(page.locator('.rows-region .blog-post-row:not(.is-skel)')).toHaveCount(2)
  await expect(page.locator('.stale-alert')).toHaveCount(0)
  await expect(page.locator('.col.blog-member > p[role="status"]')).toHaveText(
    'Page 1 of 1, 2 posts',
  )
})

test('feed refresh failure keeps rows and Retry loads the failed page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockBackend(page)
  let failNext = false
  await page.route('**/api/blog?*', (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? '0')
    const pg = Math.floor(offset / 25) + 1
    if (pg === 2 && failNext) {
      failNext = false
      return route.fulfill({ status: 500, json: { error: 'boom' } })
    }
    return route.fulfill({
      json: {
        posts: Array.from({ length: 25 }, (_, i) => feedPost((pg === 1 ? 100 : 200) + i)),
        total: 60,
      },
    })
  })
  failNext = true
  await page.goto('/#/blog/nogizaka46?sort=latest')
  await page.locator('.rows-region .blog-post-row:not(.is-skel)').first().waitFor()
  await page.locator('nav.blog-pager a.pg-num[data-page="2"]').click()
  await expect(page.locator('.stale-alert[role="alert"]')).toContainText(
    'Could not load — HTTP 500. Showing page 1.',
  )
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Feed post 100')
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(25)
  await page.locator('.stale-alert .retry-btn').click()
  await expect(page.locator('.rows-region .blog-post-row').first()).toContainText('Feed post 200')
  await expect(page.locator('.rows-region .blog-post-row')).toHaveCount(25)
  await expect(page.locator('.stale-alert')).toHaveCount(0)
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toHaveText('2')
  await expect(page.locator('nav.blog-pager .pg-num.cur')).toBeFocused()
})

test('desktop cold load keeps the two-column rows and digest slot stable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mockBackend(page)
  const memberGate = deferred<void>()
  const digestGate = deferred<void>()
  await mockMemberList(page, {
    total: 60,
    pageEntries: (pg) => Array.from({ length: 25 }, (_, i) => post((pg === 1 ? 100 : 200) + i)),
    delay: (pg) => (pg === 1 ? memberGate.promise : undefined),
  })
  await page.route('**/api/digests/member/**', async (route) => {
    await digestGate.promise
    return route.fulfill({ json: memberDigests })
  })
  await page.goto('/#/blog/nogizaka46/test-member')
  await expect(page.locator('.digest-skeleton')).toBeVisible()
  const beforeY = await page.locator('.rows-region').evaluate((el) => el.getBoundingClientRect().y)
  const skelBox = await page.locator('.digest-skeleton').boundingBox()
  memberGate.resolve()
  await expect(page.locator('.rows-region .blog-post-row:not(.is-skel)')).toHaveCount(25)
  // rows sit two per grid row at 73.75rem+
  const rowBoxes = await page.locator('.rows-region .blog-post-row').evaluateAll((els) =>
    els.slice(0, 2).map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y }
    }),
  )
  expect(Math.abs(rowBoxes[0]!.y - rowBoxes[1]!.y)).toBeLessThan(1)
  expect(rowBoxes[1]!.x).toBeGreaterThan(rowBoxes[0]!.x)
  digestGate.resolve()
  await expect(page.locator('.member-digests:not(.digest-skeleton)')).toBeVisible()
  const afterY = await page.locator('.rows-region').evaluate((el) => el.getBoundingClientRect().y)
  expect(Math.abs(afterY - beforeY)).toBeLessThan(2)
  const loadedBox = await page.locator('.member-digests').boundingBox()
  expect(Math.abs(loadedBox!.height - skelBox!.height)).toBeLessThan(2)
})
