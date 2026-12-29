import { expect, test, type Page } from '@playwright/test'
import type { Archive, Msg } from '../../src/lib/types'
import { archive } from './fixture'
import { mockBackend } from './harness'

/* 5.6: consecutive talk messages in the same local clock minute collapse into
   one group (header only on the first row, aligned follow-ups with a tight
   gap). The existing kebab copy-link menu stays on every message — on grouped
   follow-ups it rides the bubble row beside the favourite star. */

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII='

function msg(id: number, at: string, text: string, extra: Partial<Msg> = {}): Msg {
  return {
    id,
    type: 'text',
    at,
    updated: at,
    text,
    silent: false,
    fav: false,
    mime: null,
    file: null,
    thumb: null,
    poster: null,
    ratio: null,
    dur: null,
    missing: false,
    ...extra,
  }
}

const messages: Msg[] = [
  msg(11, '2026-11-12T02:57:00Z', '同じ分の1です。少し長めのメッセージで、吹き出しの幅を確認します。'),
  msg(12, '2026-11-12T02:57:20Z', '同じ分の2です。こちらも同じくらいの長さにして、幅が揃うことを確認します。', { fav: true }),
  msg(13, '2026-11-12T02:57:59Z', '写真です', {
    type: 'picture',
    mime: 'image/png',
    file: PNG,
    thumb: PNG,
    ratio: 1,
  }),
  msg(14, '2026-11-12T02:58:00Z', '次の分の1'),
  msg(15, '2026-11-12T02:58:30Z', '次の分の2'),
]

const groupedArchive: Archive = {
  ...archive,
  generated_at: '2026-11-12T03:00:00Z',
  totals: { messages: messages.length, media: 1 },
  members: archive.members.map((member) =>
    member.slug === 'test-member'
      ? {
          ...member,
          messages,
          message_count: messages.length,
          media_count: 1,
          first: messages[0]!.at,
          last: messages[messages.length - 1]!.at,
          counts: { text: 4, picture: 1 },
        }
      : member,
  ),
}

async function serveGrouped(page: Page) {
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: groupedArchive }))
  await page.route('**/api/index', (route) => route.fulfill({ json: groupedArchive }))
}

test('same-minute follow-ups group under one header and keep their own kebab menu', async ({
  page,
}) => {
  await serveGrouped(page)
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()

  await expect(page.locator('.msg')).toHaveCount(5)
  await expect(page.locator('.msg.grouped')).toHaveCount(3)
  await expect(page.locator('.msg .ava')).toHaveCount(2)
  await expect(page.locator('.msg .who-row')).toHaveCount(2)
  await expect(page.locator('.msg .kebab')).toHaveCount(5)

  // 02:57:00 / :20 / :59 group; 02:58:00 starts a new group and :30 follows it
  await expect(page.locator('#m-11')).not.toHaveClass(/grouped/)
  await expect(page.locator('#m-12')).toHaveClass(/grouped/)
  await expect(page.locator('#m-13')).toHaveClass(/grouped/)
  await expect(page.locator('#m-14')).not.toHaveClass(/grouped/)
  await expect(page.locator('#m-15')).toHaveClass(/grouped/)
  const stamp11 = await page.locator('#m-11 .when').textContent()
  const stamp14 = await page.locator('#m-14 .when').textContent()
  expect(stamp11).toMatch(/^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
  expect(stamp14).toMatch(/^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
  expect(stamp14).not.toBe(stamp11)
  await expect(page.locator('#m-12 .when')).toHaveCount(0)
  await expect(page.locator('#m-13 .when')).toHaveCount(0)

  // follow-ups omit the avatar/name header but keep favourite, caption and menu
  await expect(page.locator('#m-12 .ava')).toHaveCount(0)
  await expect(page.locator('#m-12 .who-row')).toHaveCount(0)
  await expect(page.locator('#m-12 .fav')).toBeVisible()
  await expect(page.locator('#m-12 .bubble-row .kebab')).toBeVisible()
  await expect(page.locator('#m-13 .ava')).toHaveCount(0)
  await expect(page.locator('#m-13 .bubble.media .cap')).toHaveText('写真です')
  await expect(page.locator('#m-13 .bubble-row .kebab')).toBeVisible()

  // tight inside the group (6px), 20px after the group ends
  const margins = await page.evaluate(() =>
    [11, 12, 13, 14, 15].map((id) => getComputedStyle(document.getElementById(`m-${id}`)!).marginBottom),
  )
  expect(margins).toEqual(['6px', '6px', '20px', '6px', '20px'])

  // every row's bubble shares the group-start column axis, and grouped
  // follow-ups keep the group-start bubble's width on a narrow phone (the
  // action cluster wraps below instead of squeezing the bubble)
  const boxes = await page.evaluate(() =>
    [11, 12, 13, 14, 15].map((id) => {
      const b = document.querySelector(`#m-${id} .bubble`)!.getBoundingClientRect()
      return { x: Math.round(b.x), w: Math.round(b.width) }
    }),
  )
  expect(new Set(boxes.map((b) => b.x)).size).toBe(1)
  expect(boxes[0]!.w).toBeGreaterThan(280)
  for (const box of boxes.slice(1, 3)) expect(Math.abs(box.w - boxes[0]!.w)).toBeLessThanOrEqual(1)
  expect(Math.abs(boxes[4]!.w - boxes[3]!.w)).toBeLessThanOrEqual(1)
  const wrapped = await page.evaluate(() => {
    const bubble = document.querySelector('#m-12 .bubble')!.getBoundingClientRect()
    const actions = document.querySelector('#m-12 .grouped-actions')!.getBoundingClientRect()
    return { gap: Math.round(actions.top - bubble.bottom), actionsRight: Math.round(actions.right), colRight: Math.round(document.querySelector('#m-12 .col')!.getBoundingClientRect().right) }
  })
  expect(wrapped.gap).toBeGreaterThanOrEqual(0)
  expect(Math.abs(wrapped.actionsRight - wrapped.colRight)).toBeLessThanOrEqual(1)

  // grouped follow-up kebab still opens its one-item menu and Esc restores focus
  const kebab = page.locator('#m-12 .kebab')
  await kebab.click()
  const menu = page.locator('#m-12 .menu')
  await expect(menu).toBeVisible()
  await expect(kebab).toHaveAttribute('aria-expanded', 'true')
  await expect(menu.getByRole('button', { name: /copy link/i })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(kebab).toBeFocused()
})

test('a deep-link to a grouped follow-up keeps alignment and highlight', async ({ page }) => {
  await serveGrouped(page)
  await page.goto('/#/talk/nogizaka46/test-member?msg=12')
  await page.locator('#m-12.linked').waitFor()
  await expect(page.locator('#m-11')).not.toHaveClass(/linked/)

  const layout = await page.evaluate(() => {
    const x = (id: number) => Math.round(document.querySelector(`#m-${id} .bubble`)!.getBoundingClientRect().x)
    const s = getComputedStyle(document.getElementById('m-12')!)
    return { xs: [x(11), x(12)], padLeft: s.paddingLeft, padTop: s.paddingTop }
  })
  expect(layout.xs[0]).toBe(layout.xs[1])
  expect(layout.padLeft).toBe('74px')
  expect(layout.padTop).toBe('6px')
})
