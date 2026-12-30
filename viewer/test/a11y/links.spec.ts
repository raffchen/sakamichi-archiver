import { expect, test } from '@playwright/test'

import { archive } from './fixture'
import { mockBackend } from './harness'

/* one cross-site unread fixture: the default member on Nogizaka46 keeps its
   three unread messages, and a second member on Sakurazaka46 adds two more.
   Tests use it to prove inactive site pills and the mobile Talk tab surface
   unread counts from sites that are not on screen. */
const sakuraMessages = archive.members[0]!.messages.slice(0, 2).map((m, i) => ({
  ...m,
  id: 100 + i,
}))
const crossSiteArchive = {
  ...archive,
  members: [
    ...archive.members,
    {
      ...archive.members[0]!,
      slug: 'sakura-member',
      name: '桜 花',
      roman: 'Hana Sakura',
      site: 'sakurazaka46',
      messages: sakuraMessages,
      message_count: sakuraMessages.length,
      counts: { text: sakuraMessages.length },
    },
  ],
}
const otherOnlyArchive = {
  ...crossSiteArchive,
  members: crossSiteArchive.members.map((m) =>
    m.site === 'nogizaka46' ? { ...m, messages: [], message_count: 0 } : m,
  ),
}

async function routeCrossSiteArchive(page: import('@playwright/test').Page, data: object) {
  await page.route('**/api/index', (route) => route.fulfill({ json: data }))
  await page.route('**/index.json', (route) => route.fulfill({ json: data }))
}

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

test('the thread chevrons link to the gallery and open the member search palette', async ({
  page,
}) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')

  const back = page.locator('a.ic.back')
  await expect(back).toHaveAttribute('href', '#/talk/nogizaka46')

  const search = page.locator('button.ic[aria-label="search this member’s messages"]')
  await search.click()
  const dialog = page.getByRole('dialog', { name: 'Search Nogizaka46' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Current Member · Messages' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member\?q=&scope=member$/)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(search).toBeFocused()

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

test('closing the search palette leaves the previous screen in place', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')
  await expect(page.locator('.head h1')).toHaveText('Talk')

  const trigger = page.locator('.searchbar .search-trigger')
  await trigger.click()
  await page.getByRole('dialog', { name: 'Search Nogizaka46' }).getByRole('searchbox').fill('テスト')
  await expect(page.getByRole('dialog', { name: 'Search Nogizaka46' }).locator('.hit').first()).toBeVisible()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\?q=/)

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Search Nogizaka46' })).toHaveCount(0)
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
  await expect(page.locator('.head h1')).toHaveText('Talk')
  await expect(page.locator('.cell').first()).toBeVisible()
  await expect(trigger).toBeFocused()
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

/* the pager: page numbers and the four arrows are links to the page's own
   address, the ends are inert slots (an anchor can't be disabled) */
test('the blog pager links from page to page', async ({ page }) => {
  await mockBackend(page)
  // 60 posts = 3 pages of 25; the route registered last wins over the fixture
  const entries = Array.from({ length: 25 }, (_, i) => ({
    id: String(100 + i),
    title: `post ${100 + i}`,
    creator: 'テスト 花',
    at: '2026/11/01 10:00:00',
    link: null,
    thumbnail: null,
    thumb: null,
    content: '<p>body</p>',
    lead: 'body',
  }))
  await page.route('**/api/blog/**', (route) =>
    route.fulfill({ json: { entries, total: 60, key: 'test-member' } }),
  )

  await page.goto('/#/blog/nogizaka46/test-member')
  const pager = page.locator('nav.blog-pager')
  await expect(pager).toBeVisible()

  // page 1 is where we are: a marker, not a link; the ends are inert
  await expect(pager.locator('.pg-num.cur')).toHaveText('1')
  await expect(pager.locator('a[aria-label="first page"]')).toHaveCount(0)
  await expect(pager.locator('a[aria-label="previous page"]')).toHaveCount(0)
  await expect(pager.locator('.pg-btn.off')).toHaveCount(2)

  // every other number and arrow carries its page's address
  await expect(pager.locator('a.pg-num', { hasText: '2' })).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?p=2',
  )
  const next = pager.locator('a[aria-label="next page"]')
  await expect(next).toHaveAttribute('href', '#/blog/nogizaka46/test-member?p=2')
  await expect(pager.locator('a[aria-label="last page"]')).toHaveAttribute(
    'href',
    '#/blog/nogizaka46/test-member?p=3',
  )

  await next.click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member\?p=2$/)
  await expect(page.locator('.pg-num.cur')).toHaveText('2')

  // one entry per click, not two
  await page.goBack()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46\/test-member$/)
})

/* gallery tiles: an address for the item, plain click keeps the filtered
   list the viewer steps through (the filter isn't part of the address) */
test('the gallery tiles link to their media and keep the filtered viewer', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member/gallery')

  const tile = page.locator('a.gbtn').first()
  await expect(tile).toHaveAttribute('href', '#/media/nogizaka46/test-member?msg=2')
  await tile.click()
  // the viewer opened at the item the tile named, and took the address (the
  // same push the programmatic open did) — closing pops it back to the gallery
  await expect(page.locator('.lb')).toBeVisible()
  await expect(page).toHaveURL(/#\/media\/nogizaka46\/test-member\?msg=2$/)
  await page.locator('.lb .x').click()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member\/gallery$/)
})

test('external links live in the phone Menu sheet with a new-tab cue', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const nav = page.locator('nav.tabs')
  await expect(nav.locator('a[target="_blank"]')).toHaveCount(0)
  // the in-app tabs are links to their own sections, not window.open buttons
  await expect(nav.getByRole('link', { name: /^Talk(\s|,|$)/ })).toHaveCount(1)
  await expect(nav.getByRole('link', { name: 'Blog', exact: true })).toHaveCount(1)
  await expect(nav.getByRole('link', { name: 'Digest', exact: true })).toHaveCount(1)

  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Menu' })
  const out = sheet.locator('a[target="_blank"]')
  await expect(out).toHaveCount(2)
  await expect(out.first()).toHaveAttribute('href', /^https:\/\/www\.nogizaka46\.com\//)
  await expect(out.first()).toHaveAttribute('rel', 'noopener')
  await expect(out.first()).toContainText('News')
  await expect(out.first()).toContainText('↗')
  await expect(out.first()).toContainText('(opens in a new tab)')
  await expect(out.nth(1)).toContainText('Official site')
  await expect(out.nth(1)).toContainText('↗')
})

/* the 2.1 tab bar offers only the three core real destinations — all links,
   no action button, and nothing is ever disabled */
test('the tab bar links talk and blog, and never disables a tab', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const nav = page.locator('nav.tabs')
  await expect(nav.locator('a[aria-current="page"]')).toHaveText(/Talk/)

  const blog = nav.getByRole('link', { name: 'Blog', exact: true })
  await expect(blog).toHaveAttribute('href', '#/blog/nogizaka46')

  // the current tab is still marked: accent ink plus the non-colour bar (M1)
  const talk = nav.getByRole('link', { name: /^Talk(\s|,|$)/ })
  const [onInk, offInk] = await Promise.all([
    talk.evaluate((el) => getComputedStyle(el).color),
    blog.evaluate((el) => getComputedStyle(el).color),
  ])
  expect(onInk).not.toBe(offInk)
  /* the bar is one element on the active tab's slot, not a pseudo-element of
     the tab: it slides between tabs, and a pseudo-element cannot be a view
     transition layer (see .tab-mark / docs/interaction.md) */
  const marker = nav.locator('.tab-mark')
  await expect(marker).toHaveCount(1)
  const sitsOn = async (tab: typeof talk) => {
    const [t, m] = await Promise.all([tab.boundingBox(), marker.boundingBox()])
    expect(m!.height).toBe(3)
    expect(m!.x).toBeGreaterThanOrEqual(t!.x)
    expect(m!.x + m!.width).toBeLessThanOrEqual(t!.x + t!.width + 1)
  }
  await sitsOn(talk)
  await expect(nav.getByRole('link', { name: /^Talk(\s|,|$)/ })).toHaveAttribute(
    'href',
    '#/talk/nogizaka46',
  )
  // links, but they still read as tabs: the label is not underlined
  await expect(blog).toHaveCSS('text-decoration-line', 'none')
  await expect(nav.getByRole('link', { name: /^Talk(\s|,|$)/ })).toHaveCSS(
    'text-decoration-line',
    'none',
  )
  // 2.1: the phone bar is three real destinations only — no action button
  await expect(nav.getByRole('button')).toHaveCount(0)
  await expect(nav.locator('a')).toHaveCount(3)
  await expect(nav.locator('[aria-disabled="true"]')).toHaveCount(0)

  await blog.click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46$/)
  await expect(nav.locator('a[aria-current="page"]')).toHaveText('Blog')
  // the marker followed the state to the new tab's slot
  await sitsOn(blog)

  await page.goBack()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
})

test('the desktop rail marker travels between sections', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')

  const rail = page.locator('aside.rail-left')
  await expect(rail).toBeVisible()
  await expect(rail.locator('.rail-mark')).toHaveCount(1)
  await expect(rail.getByRole('link', { name: /^Talk(\s|,|$)/ }).locator('.rail-mark')).toHaveCount(1)

  await rail.getByRole('link', { name: 'Blog', exact: true }).click()
  await expect(page).toHaveURL(/#\/blog\/nogizaka46$/)
  await expect(rail.locator('.rail-mark')).toHaveCount(1)
  await expect(rail.getByRole('link', { name: 'Blog', exact: true }).locator('.rail-mark')).toHaveCount(1)
})

test('the active site pill moves between sites', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')

  const rail = page.locator('aside.rail-left')
  const nogi = rail.locator('.rail-sites a[href="#/talk/nogizaka46"]')
  const saku = rail.locator('.rail-sites a[href="#/talk/sakurazaka46"]')
  await expect(rail.locator('.rail-sites a.on')).toHaveCount(1)
  await expect(nogi).toHaveClass(/\bon\b/)
  await expect(nogi).toHaveAttribute('aria-current', 'page')

  await saku.click()
  await expect(page).toHaveURL(/#\/talk\/sakurazaka46$/)
  await expect(rail.locator('.rail-sites a.on')).toHaveCount(1)
  await expect(saku).toHaveClass(/\bon\b/)
  await expect(saku).toHaveAttribute('aria-current', 'page')
  await expect(nogi).not.toHaveClass(/\bon\b/)
})

test('the desktop rail site switcher uses circular logo bubbles', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  const rail = page.locator('aside.rail-left')
  const anchors = rail.locator('.rail-sites a')
  await expect(anchors).toHaveCount(2)
  const bubbles = rail.locator('.rail-sites .rail-site-bubble')
  await expect(bubbles).toHaveCount(2)
  const boxes = await bubbles.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { w: r.width, h: r.height }
    }),
  )
  for (const box of boxes) {
    expect(box.w).toBe(52)
    expect(box.h).toBe(52)
  }
  const imgs = rail.locator('.rail-sites .rail-site-bubble img')
  await expect(imgs).toHaveCount(2)
  await expect
    .poll(() =>
      imgs.evaluateAll((els) =>
        els.every((el) => {
          const img = el as HTMLImageElement
          return img.complete && img.naturalWidth > 0
        }),
      ),
    )
    .toBe(true)

  // logos are decorative marks; the name and unread count stay real text for AT
  await expect(rail.locator('.rail-sites a.on')).toHaveAttribute('aria-current', 'page')
  await expect(rail.locator('.rail-sites a.on .site-label')).toHaveClass(/sr-only/)
  const ring = rail.locator('.rail-sites a.on .site-fill')
  await expect(ring).toBeVisible()
  await expect(ring).toHaveCSS('border-top-width', '2px')
  // the active ring sits flush on the bubble edge (same 52×52 circular box)
  const ringBox = await ring.boundingBox()
  const activeBubbleBox = await rail.locator('.rail-sites a.on .rail-site-bubble').boundingBox()
  expect(ringBox!.width).toBe(activeBubbleBox!.width)
  expect(ringBox!.height).toBe(activeBubbleBox!.height)
  expect(Math.abs(ringBox!.x - activeBubbleBox!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(ringBox!.y - activeBubbleBox!.y)).toBeLessThanOrEqual(1)
  await expect(rail.locator('.rail-sites a[data-site="sakurazaka46"]')).toHaveAttribute(
    'title',
    '櫻坂46',
  )
  await expect(rail.locator('.rail-sites a[data-site="sakurazaka46"]')).toHaveAccessibleName(
    '櫻坂46',
  )
})

test('desktop header titles share one left axis', async ({ page }) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  const leftOffset = async () => {
    const head = await page.locator('.head').boundingBox()
    const title = await page.locator('.head h1').boundingBox()
    return title!.x - head!.x
  }

  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()
  expect(await leftOffset()).toBeLessThan(40) // Talk used to center

  await page.goto('/#/blog/nogizaka46/test-member')
  await page.locator('.blog-post-row').first().waitFor()
  expect(await leftOffset()).toBeLessThan(90) // member header (after the back icon)

  await page.goto('/#/blog/nogizaka46/test-member?post=1')
  await page.locator('.bp-title').waitFor()
  expect(await leftOffset()).toBeLessThan(90) // post header (after the back icon)
})

test('a site with no blog archive still opens the Blog tab and says so', async ({ page }) => {
  await mockBackend(page)
  // only nogizaka46 has blog members in this archive
  await page.route('**/api/index', (route) =>
    route.fulfill({
      json: {
        ...archive,
        blogs: { members: (archive.blogs?.members ?? []).filter((b) => b.site === 'nogizaka46') },
      },
    }),
  )
  await page.goto('/#/talk/sakurazaka46')

  const blog = page.locator('nav.tabs').getByRole('link', { name: 'Blog', exact: true })
  await expect(blog).toHaveAttribute('href', '#/blog/sakurazaka46')
  await expect(blog).not.toHaveAttribute('aria-disabled', 'true')

  await blog.click()
  await expect(page).toHaveURL(/#\/blog\/sakurazaka46$/)
  await expect(page.locator('.blog-directory')).toContainText('Nothing archived for this site yet')
})

/* the site pills are navigation too: the site is part of every route, so the
   pill is an <a href aria-current> rather than an aria-pressed toggle */
test('the site pills link to each group’s directory', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')

  const pills = page.locator('nav.sites a')
  await expect(pills).toHaveCount(2)
  await expect(page.locator('nav.sites a[aria-pressed]')).toHaveCount(0)
  // the talk pill carries its unread count badge, so match the label only
  await expect(page.locator('nav.sites a[aria-current="page"]')).toContainText('乃木坂46')

  const saku = page.locator('nav.sites a[href="#/talk/sakurazaka46"]')
  await expect(saku).toHaveText('櫻坂46')
  await saku.click()
  await expect(page).toHaveURL(/#\/talk\/sakurazaka46$/)
  await expect(page.locator('nav.sites a[aria-current="page"]')).toHaveText('櫻坂46')

  // one history entry per switch
  await page.goBack()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46$/)
})

test('a blog site pill carries the sort and resets the feed page', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46?sort=latest')

  // the pill keeps the directory's sort for the OTHER site and drops p=
  await expect(page.locator('nav.sites a[href="#/blog/sakurazaka46?sort=latest"]')).toHaveCount(1)
  // and the current site's own pill is the same screen, still sorted
  await expect(page.locator('nav.sites a[href="#/blog/nogizaka46?sort=latest"]')).toHaveCount(1)
})

test('the Blog tab is the tab home, not the current feed page', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/blog/nogizaka46?sort=latest&p=2')

  // re-entering the tab starts fresh: default sort, feed page 1
  await expect(page.locator('nav.tabs a[href="#/blog/nogizaka46"]')).toHaveCount(1)
})

test('inactive site pills badge unread messages on other sites', async ({ page }) => {
  await mockBackend(page)
  await routeCrossSiteArchive(page, crossSiteArchive)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')

  const rail = page.locator('aside.rail-left')
  const saku = rail.locator('.rail-sites a[href="#/talk/sakurazaka46"]')
  const nogi = rail.locator('.rail-sites a[href="#/talk/nogizaka46"]')

  // the inactive site carries its own count; the active site's count stays on
  // the Talk nav item instead of duplicating on the pill
  await expect(saku.locator('.site-unread')).toHaveText('2')
  await expect(saku).toHaveAccessibleName(/2 unread/)
  await expect(saku).toHaveCSS('overflow', 'visible')
  // unread badge paints above the bubble (z:3 > bubble z:1)
  await expect(saku.locator('.site-unread')).toHaveCSS('z-index', '3')
  await expect(saku.locator('.rail-site-bubble')).toHaveCSS('z-index', '1')
  await expect(nogi.locator('.site-unread')).toHaveCount(0)
  await expect(rail.getByRole('link', { name: /^Talk/ })).toContainText('3')

  // switching sites moves the unread badge to the site that became inactive
  await saku.click()
  await expect(page).toHaveURL(/#\/talk\/sakurazaka46$/)
  await expect(rail.locator('.rail-sites a[href="#/talk/nogizaka46"] .site-unread')).toHaveText('3')
  await expect(rail.locator('.rail-sites a[href="#/talk/sakurazaka46"] .site-unread')).toHaveCount(0)
})

test('site switches do not shift the rail navigation rows', async ({ page }) => {
  await mockBackend(page)
  await routeCrossSiteArchive(page, otherOnlyArchive)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/#/talk/nogizaka46')
  const rail = page.locator('aside.rail-left')
  const rows = rail.locator('.rail-nav a, .rail-nav button')
  await expect(rail.locator('.rail-sites a.on')).toHaveAttribute('href', '#/talk/nogizaka46')
  await expect(rail.locator('.rail-nav-count')).toHaveCount(0)
  const before = await rows.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { y: r.y, h: r.height }
    }),
  )

  // Sakurazaka has 2 unread, so the Talk row gains its count badge; the rows
  // below must stay put instead of being pushed down.
  await rail.locator('.rail-sites a[href="#/talk/sakurazaka46"]').click()
  await expect(page).toHaveURL(/#\/talk\/sakurazaka46$/)
  await expect(rail.locator('.rail-nav-count')).toHaveText('2')
  const after = await rows.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { y: r.y, h: r.height }
    }),
  )
  expect(after).toEqual(before)
})

test('mobile site pills and the Talk tab surface unread on other sites', async ({ page }) => {
  await mockBackend(page)
  await routeCrossSiteArchive(page, crossSiteArchive)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/talk/nogizaka46')

  const saku = page.locator('nav.sites a[href="#/talk/sakurazaka46"]')
  await expect(saku.locator('.site-unread')).toHaveText('2')
  await expect(saku).toHaveAccessibleName(/2 unread/)

  const talk = page.locator('nav.tabs').getByRole('link', { name: /^Talk/ })
  await expect(talk.locator('.pill')).toHaveText('3')
  await expect(talk).toHaveAccessibleName(/3 unread.*2 unread on Sakurazaka46/)
  await expect(talk.locator('.tab-other-dot[data-site="sakurazaka46"]')).toHaveCount(1)
  await expect(talk.locator('.tab-other-dot')).toHaveCount(1)

  // the dots stay on the Talk tab when the site pills are off screen
  await page.locator('a.cell').first().click()
  await expect(page).toHaveURL(/#\/talk\/nogizaka46\/test-member$/)
  await expect(page.locator('nav.sites')).toHaveCount(0)
  await expect(page.locator('nav.tabs .tab-other-dot[data-site="sakurazaka46"]')).toBeVisible()
})

test('the Talk tab still marks other-site unread when the current site is read', async ({ page }) => {
  await mockBackend(page)
  await routeCrossSiteArchive(page, otherOnlyArchive)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/#/talk/nogizaka46')

  const talk = page.locator('nav.tabs').getByRole('link', { name: /^Talk/ })
  await expect(talk.locator('.pill')).toHaveCount(0)
  await expect(talk.locator('.tab-other-dot[data-site="sakurazaka46"]')).toBeVisible()
  await expect(talk).toHaveAccessibleName(/2 unread on Sakurazaka46/)
  await expect(talk).not.toHaveAccessibleName(/Talk, \d+ unread/)
})
