import { expect, test, type Page } from '@playwright/test'
import { mockBackend } from './harness'

/* 4.2: native <details> disclosures animate their height through the shared
   .disc grid wrapper (180ms on the settle curve), while every anchored
   popover/context menu grows from its origin corner over 110ms via the shared
   Svelte scale recipe. Reduced motion collapses both to instant. */

async function recordWaapi(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __waapi: unknown[] }
    w.__waapi = []
    const orig = Element.prototype.animate
    Element.prototype.animate = function (keyframes, options) {
      const opts =
        typeof options === 'number' ? { duration: options } : (options ?? {})
      w.__waapi.push({
        cls: typeof this.className === 'string' ? this.className : this.id,
        id: this.id,
        duration: opts.duration,
        easing: opts.easing,
        frames: JSON.stringify(keyframes),
      })
      return orig.call(this, keyframes, options)
    }
  })
}

async function clearWaapi(page: Page) {
  await page.evaluate(() => {
    ;(window as unknown as { __waapi: unknown[] }).__waapi = []
  })
}

async function expectOrigin(
  locator: ReturnType<Page['locator']>,
  corner: 'top left' | 'top right' | 'bottom left' | 'bottom right',
) {
  const [vertical, horizontal] = corner.split(' ')
  const box = await locator.evaluate((el) => {
    const h = el as HTMLElement
    const parts = getComputedStyle(h).transformOrigin.split(' ')
    return {
      x: parseFloat(parts[0]!),
      y: parseFloat(parts[1]!),
      w: h.offsetWidth,
      h: h.offsetHeight,
    }
  })
  expect(Math.abs(box.x - (horizontal === 'right' ? box.w : 0))).toBeLessThan(1.5)
  expect(Math.abs(box.y - (vertical === 'bottom' ? box.h : 0))).toBeLessThan(1.5)
}

async function mockMemberMonths(page: Page) {
  const months = [
    { month: '2026-12', count: 1 },
    { month: '2026-11', count: 1 },
  ]
  await page.route(/\/api\/blog\/test-member\?/, (route) => {
    const month = new URL(route.request().url()).searchParams.get('month')
    const entries = month
      ? [
          {
            id: month === '2026-12' ? '21' : '5',
            title: month === '2026-12' ? 'December 2026 post' : 'November 2025 post',
            creator: 'テスト 花',
            at: month === '2026-12' ? '2026/12/02 10:00:00' : '2025/11/03 10:00:00',
            link: null,
            thumbnail: null,
            thumb: null,
            content: '<p>entry</p>',
            lead: 'entry',
          },
        ]
      : [
          {
            id: '21',
            title: 'December 2026 post',
            creator: 'テスト 花',
            at: '2026/12/02 10:00:00',
            link: null,
            thumbnail: null,
            thumb: null,
            content: '<p>entry</p>',
            lead: 'entry',
          },
          {
            id: '5',
            title: 'November 2025 post',
            creator: 'テスト 花',
            at: '2025/11/03 10:00:00',
            link: null,
            thumbnail: null,
            thumb: null,
            content: '<p>entry</p>',
            lead: 'entry',
          },
        ]
    return route.fulfill({
      json: { entries, total: entries.length, key: 'test-member', months },
    })
  })
}

async function lastAnimFor(page: Page, needle: string) {
  return page.evaluate((n) => {
    const list = (window as unknown as { __waapi: Record<string, unknown>[] }).__waapi
    /* Svelte's WAAPI transition pipeline creates a zero-duration dummy
       animation before the real one; ignore it so a fast read can't latch
       onto the dummy on a slower CI worker. */
    return (
      [...list]
        .reverse()
        .find(
          (a) =>
            Number(a.duration) > 0 &&
            (String(a.cls).includes(n) || String(a.id).includes(n)),
        ) ?? null
    )
  }, needle)
}

/* Svelte creates the real WAAPI animation in a microtask after the DOM node
   appears, so poll instead of reading the recording once on the visibility
   tick (a fast machine can observe the node before the animation exists). */
async function waitAnimFor(page: Page, needle: string) {
  let found: Record<string, unknown> | null = null
  await expect
    .poll(async () => {
      found = (await lastAnimFor(page, needle)) as Record<string, unknown> | null
      return found?.duration
    })
    .toBe(110)
  return found!
}

test('native details disclosures animate grid rows and keep closed content inert', async ({
  page,
}) => {
  await mockBackend(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()

  const facts = page.locator('details.facts-panel')
  const disc = facts.locator(':scope > .disc')
  const inner = page.locator('#digest-facts-body')
  await expect(facts).toHaveJSProperty('open', false)
  await expect(disc).toHaveAttribute('inert', '')
  await expect(inner).toBeHidden()

  const recipe = await disc.evaluate((el) => {
    const s = getComputedStyle(el)
    const d = el.closest('details')!
    return {
      property: s.transitionProperty,
      duration: s.transitionDuration,
      easing: s.transitionTimingFunction,
      detailsContent: getComputedStyle(d, '::details-content').contentVisibility,
    }
  })
  expect(recipe.property).toContain('grid-template-rows')
  expect(parseFloat(recipe.duration)).toBeCloseTo(0.18, 2)
  expect(recipe.easing).not.toBe('ease')
  // the closed content stays rendered so the closing grid transition can run
  expect(recipe.detailsContent).toBe('visible')

  await facts.locator('summary').click()
  await expect(facts).toHaveJSProperty('open', true)
  await expect(disc).not.toHaveAttribute('inert', '')
  await expect(inner).toBeVisible()
  await facts.locator('summary').click()
  await expect(facts).toHaveJSProperty('open', false)
  await expect(disc).toHaveAttribute('inert', '')
  await expect(inner).toBeHidden()

  // chevron follows the same disclosure timing
  const chev = facts.locator('.panel-chev')
  await expect
    .poll(() => chev.evaluate((el) => getComputedStyle(el).transitionDuration))
    .toContain('0.18s')
})

test('filter sheet generations are native details and expand/collapse together', async ({
  page,
}) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await page.getByRole('button', { name: 'filters', exact: true }).click()
  await page.locator('.bfs-head').waitFor()

  const gens = page.locator('.bfs-gen-details')
  await expect(gens.first()).toBeVisible()
  await expect(gens.first()).toHaveJSProperty('open', false)
  await expect(page.locator('.bfs-chips').first()).toBeHidden()

  await page.getByRole('button', { name: 'Expand all' }).click()
  for (const g of await gens.all()) await expect(g).toHaveJSProperty('open', true)
  await expect(page.locator('.bfs-chips').first()).toBeVisible()

  await page.getByRole('button', { name: 'Collapse all' }).click()
  for (const g of await gens.all()) await expect(g).toHaveJSProperty('open', false)
  await expect(page.locator('.bfs-chips').first()).toBeHidden()

  // a generation summary opens its own native details and closes again
  const first = gens.first()
  await first.locator('summary').click()
  await expect(first).toHaveJSProperty('open', true)
  await first.locator('summary').click()
  await expect(first).toHaveJSProperty('open', false)
})

test('post rail calendar and Digest rail cards are native details disclosures', async ({
  page,
}) => {
  await mockBackend(page)
  await mockMemberMonths(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await page.locator('.rail-right').waitFor()
  const cal = page.locator('aside.rail-right details.rail-cal')
  await expect(cal).toHaveJSProperty('open', false)
  await expect(cal.locator('.rail-cal-panel')).toBeHidden()
  await cal.locator('summary').click()
  await expect(cal).toHaveJSProperty('open', true)
  await expect(cal.locator('.rail-cal-panel')).toBeVisible()
  await cal.locator('summary').click()
  await expect(cal).toHaveJSProperty('open', false)
  await expect(cal.locator('.rail-cal-panel')).toBeHidden()

  await page.goto('/#/digest/nogizaka46')
  await page.locator('.notable-storyline').first().waitFor()
  const kinds = page.locator('aside.rail-right .notable-rail-details').first()
  await expect(kinds).toHaveJSProperty('open', true)
  await kinds.locator('summary').click()
  await expect(kinds).toHaveJSProperty('open', false)
  await expect(page.locator('#digest-rail-kinds')).toBeHidden()
  await kinds.locator('summary').click()
  await expect(kinds).toHaveJSProperty('open', true)
  await expect(page.locator('#digest-rail-kinds')).toBeVisible()
})

test('anchored popovers and context menus share the 110ms scale recipe', async ({ page }) => {
  await recordWaapi(page)
  await mockBackend(page)
  await mockMemberMonths(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1024, height: 800 })

  // Blogs directory sort menu
  await page.goto('/#/blog/nogizaka46')
  await page.locator('.blog-card').first().waitFor()
  await clearWaapi(page)
  await page.getByRole('button', { name: 'sort', exact: true }).click()
  await expect(page.locator('#blog-sort-menu')).toBeVisible()
  let anim = await waitAnimFor(page, 'blog-sort-menu')
  expect(String(anim.frames)).toContain('scale(0.96')

  // BlogMember sort menu
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  await clearWaapi(page)
  await page.getByRole('button', { name: 'sort', exact: true }).click()
  await expect(page.locator('#blog-member-sort-menu')).toBeVisible()
  anim = await waitAnimFor(page, 'blog-member-sort-menu')
  expect(String(anim.frames)).toContain('scale(0.96')

  // Member month popover
  await clearWaapi(page)
  await page.locator('.month-trigger').click()
  await expect(page.locator('.month-panel')).toBeVisible()
  anim = await waitAnimFor(page, 'month-panel')
  await expectOrigin(page.locator('.month-panel'), 'top right')
  await page.keyboard.press('Escape')

  // Thread message kebab menu
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await clearWaapi(page)
  await page.locator('.msg').first().hover()
  await page.locator('.msg .kebab').first().click()
  await expect(page.locator('.msg .menu').first()).toBeVisible()
  anim = await waitAnimFor(page, 'menu')
  expect(String(anim.frames)).toContain('scale(0.96')
  await expectOrigin(page.locator('.msg .menu').first(), 'top right')

  // Display Settings popover
  await clearWaapi(page)
  await page.locator('.rail-prefs-btn').click()
  await expect(page.locator('.display-settings')).toBeVisible()
  anim = await waitAnimFor(page, 'display-settings')
  await expectOrigin(page.locator('.display-settings'), 'bottom left')
  await page.keyboard.press('Escape')

  // Feed row right-click context menu, at the pointer and clamped at edges
  await page.goto('/#/blog/nogizaka46?sort=latest')
  await page.locator('.blog-post-row').first().waitFor()
  await clearWaapi(page)
  const row = page.locator('.blog-post-row').first()
  await row.evaluate((el) => {
    el.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100, button: 2 }),
    )
  })
  const ctx = page.locator('.row-ctx')
  await expect(ctx).toBeVisible()
  anim = await waitAnimFor(page, 'row-ctx')
  await expectOrigin(ctx, 'top left')
  await page.keyboard.press('Escape')
  await expect(ctx).toHaveCount(0)

  await clearWaapi(page)
  await row.evaluate((el) => {
    el.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1000, clientY: 780, button: 2 }),
    )
  })
  await expect(ctx).toBeVisible()
  anim = await waitAnimFor(page, 'row-ctx')
  await expectOrigin(ctx, 'bottom right')
})

test('reduced motion collapses disclosures and popovers to instant', async ({ page }) => {
  await recordWaapi(page)
  await mockBackend(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()

  const facts = page.locator('details.facts-panel')
  const disc = facts.locator(':scope > .disc')
  const duration = await disc.evaluate((el) =>
    parseFloat(getComputedStyle(el).transitionDuration),
  )
  expect(duration).toBeLessThan(0.001)

  await clearWaapi(page)
  await page.getByRole('button', { name: 'sort', exact: true }).click()
  await expect(page.locator('#blog-member-sort-menu')).toBeVisible()
  // Svelte scale gets duration 0 and skips the WAAPI animation entirely
  expect(await lastAnimFor(page, 'blog-member-sort-menu')).toBeNull()
})
