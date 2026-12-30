import { expect, test, type Page } from '@playwright/test'
import type { Archive, Msg } from '../../src/lib/types'
import { archive } from './fixture'
import { mockBackend } from './harness'

/* The 文A chip is anchored to the original bubble's bottom-right corner and
   the translation renders as its own block underneath, so revealing it must
   never move the control (the bubble's height stays put). The translation is
   visibly tied to the original bubble (inset, elbow connector, tighter gap)
   so same-minute grouped messages cannot be mistaken for its sibling. */
test('the translation chip holds its corner when the translation appears', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')

  const msg = page.locator('.msg.text').first()
  const bubble = msg.locator('.bubble')
  const chip = msg.getByRole('button', { name: 'Show English translation' })
  await chip.waitFor()

  const before = { bubble: await bubble.boundingBox(), chip: await chip.boundingBox() }
  expect(before.bubble).not.toBeNull()
  expect(before.chip).not.toBeNull()

  // outside the bubble, its bottom edge level with the bubble's bottom edge
  expect(before.chip!.x).toBeGreaterThan(before.bubble!.x + before.bubble!.width)
  expect(
    Math.abs(before.chip!.y + before.chip!.height - (before.bubble!.y + before.bubble!.height)),
  ).toBeLessThanOrEqual(1)

  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  const translated = msg.locator('.bubble-en')
  await expect(translated).toBeVisible()
  await expect(msg.locator('.bubble-stack .bubble-en')).toHaveCount(1)

  const after = { bubble: await bubble.boundingBox(), chip: await chip.boundingBox() }
  expect(after.bubble).toEqual(before.bubble)
  expect(after.chip).toEqual(before.chip)

  // the translation is laid out below the original bubble, not inside it, but
  // inset and close enough to read as attached to that bubble
  const en = await translated.boundingBox()
  expect(en!.y).toBeGreaterThanOrEqual(before.bubble!.y + before.bubble!.height)
  expect(en!.y - (before.bubble!.y + before.bubble!.height)).toBeLessThanOrEqual(4)
  expect(en!.x - before.bubble!.x).toBeGreaterThanOrEqual(12)
  const connector = await translated.evaluate((el) => getComputedStyle(el, '::before').content)
  expect(connector).not.toBe('none')
})

/* the label names which model produced the English, so the reader can tell
   the off-box Gemma backfill from the server-side FuguMT filler */
test('the translation label names the source model', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46/test-member')

  const text = page.locator('.msg.text').first()
  const picture = page.locator('.msg.picture').first()

  await text.getByRole('button', { name: 'Show English translation' }).click()
  await expect(text.locator('.bubble-en-label')).toHaveText('Machine translation · Gemma 4 26B A4B')

  await picture.getByRole('button', { name: 'Show English translation' }).click()
  await expect(picture.locator('.bubble-en-label')).toHaveText('Machine translation · FuguMT')
})

function msg(id: number, at: string, text: string): Msg {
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
  }
}

const groupedMessages = [
  msg(21, '2026-11-12T02:57:00Z', '同じ分の1です。少し長めのメッセージで、翻訳の位置を確認します。'),
  msg(22, '2026-11-12T02:57:20Z', '同じ分の2です。こちらも同じくらいの長さにして、並びを確認します。'),
]

const groupedArchive: Archive = {
  ...archive,
  generated_at: '2026-11-12T03:00:00Z',
  totals: { messages: groupedMessages.length, media: 0 },
  members: archive.members.map((member) =>
    member.slug === 'test-member'
      ? {
          ...member,
          messages: groupedMessages,
          message_count: groupedMessages.length,
          media_count: 0,
          first: groupedMessages[0]!.at,
          last: groupedMessages[groupedMessages.length - 1]!.at,
          counts: { text: groupedMessages.length },
        }
      : member,
  ),
}

const groupedTranslations = {
  slug: 'test-member',
  translations: {
    '21': { en: 'First one in the same minute. Checking where the translation sits.', src: 'gemma4' },
    '22': { en: 'Second one in the same minute. Checking the attachment too.', src: 'gemma4' },
  },
}

async function serveGrouped(page: Page) {
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: groupedArchive }))
  await page.route('**/api/index', (route) => route.fulfill({ json: groupedArchive }))
  await page.route('**/api/translations/**', (route) =>
    route.fulfill({ json: groupedTranslations }),
  )
}

test('same-minute grouped messages keep each translation attached to its own bubble', async ({
  page,
}) => {
  await serveGrouped(page)
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()

  await page.locator('#m-21').getByRole('button', { name: 'Show English translation' }).click()
  await page.locator('#m-22').getByRole('button', { name: 'Show English translation' }).click()
  await expect(page.locator('.bubble-en')).toHaveCount(2)
  await expect(page.locator('#m-21 .bubble-en')).toBeVisible()
  await expect(page.locator('#m-22 .bubble-en')).toBeVisible()
  await expect(page.locator('#m-22')).toHaveClass(/grouped/)

  const layout = await page.evaluate(() => {
    const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect()
    const b1 = box('#m-21 .bubble')
    const e1 = box('#m-21 .bubble-en')
    const b2 = box('#m-22 .bubble')
    const e2 = box('#m-22 .bubble-en')
    return {
      originalToEn1: Math.round(e1.top - b1.bottom),
      en1ToNextBubble: Math.round(b2.top - e1.bottom),
      originalToEn2: Math.round(e2.top - b2.bottom),
      en1Inset: Math.round(e1.left - b1.left),
      en2Inset: Math.round(e2.left - b2.left),
    }
  })

  // each translation sits tight under its own bubble (3px), while the next
  // grouped message starts further away (6px), so no translation reads as the
  // follow-up message's bubble
  expect(layout.originalToEn1).toBeGreaterThanOrEqual(0)
  expect(layout.originalToEn1).toBeLessThanOrEqual(4)
  expect(layout.en1ToNextBubble).toBeGreaterThan(layout.originalToEn1)
  expect(layout.originalToEn2).toBeGreaterThanOrEqual(0)
  expect(layout.originalToEn2).toBeLessThanOrEqual(4)
  expect(layout.en1Inset).toBeGreaterThanOrEqual(12)
  expect(layout.en2Inset).toBeGreaterThanOrEqual(12)
})
