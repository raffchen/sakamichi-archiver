import { expect, test, type Page } from '@playwright/test'
import { archive } from './fixture'
import { mockBackend } from './harness'

/* 4.4: the lightbox track commits its slide on the track's own transform
   transitionend, with a 400ms token-guarded fallback, queued rapid steps,
   child-transition filtering, synchronous reduced motion, and cleanup when the
   viewer closes mid-settle. */

const PHOTO =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="#5c7ab8"/><circle cx="650" cy="380" r="140" fill="#ffe3a8"/></svg>',
  )

function fivePhotoArchive() {
  const base = archive.members[0]!
  const pic = base.messages[1]!
  const photos = [10, 11, 12, 13, 14].map((id, i) => ({
    ...pic,
    id,
    at: `2026-11-0${i + 2}T10:00:00Z`,
    updated: `2026-11-0${i + 2}T10:00:00Z`,
    text: `photo ${i + 1}`,
    file: PHOTO,
    thumb: PHOTO,
    ratio: 0.75,
  }))
  const lastText = { ...base.messages[2]!, id: 99 }
  const messages = [base.messages[0]!, ...photos, lastText]
  return {
    ...archive,
    totals: { messages: messages.length, media: photos.length },
    members: [
      {
        ...base,
        messages,
        message_count: messages.length,
        media_count: photos.length,
      },
    ],
  }
}

async function serveFivePhotos(page: Page) {
  const data = fivePhotoArchive()
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: data }))
  await page.route('**/api/index', (route) => route.fulfill({ json: data }))
}

async function openLightbox(page: Page) {
  await page.setViewportSize({ width: 1024, height: 800 })
  await serveFivePhotos(page)
  await page.goto('/#/talk/nogizaka46/test-member')
  await page.locator('.msg').first().waitFor()
  await page.locator('.shot-btn').first().click()
  await page.locator('.lb-track').waitFor()
  // let the morph open settle before exercising the carousel
  await page.waitForTimeout(320)
  const counter = page.locator('.lb-top > span').first()
  await expect(counter).toHaveText('1 / 5')
  return counter
}

test('normal step commits on transitionend and ignores child/non-transform events', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const counter = await openLightbox(page)
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.lb-track')).toHaveClass(/settle/)

  // child zoom transitionend and a non-transform track event must not commit
  await page.evaluate(() => {
    document
      .querySelector('.lb-cur')!
      .dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'transform' }))
    document
      .querySelector('.lb-track')!
      .dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: 'opacity' }))
  })
  await page.waitForTimeout(80)
  await expect(counter).toHaveText('1 / 5')

  await expect(counter).toHaveText('2 / 5', { timeout: 1500 })
  await expect(page.locator('.lb-track')).not.toHaveClass(/settle/)
  // the fallback was cleared — still exactly one commit after it would fire
  await page.waitForTimeout(460)
  await expect(counter).toHaveText('2 / 5')
})

test('rapid next-next queues both steps and clamps at the end', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const counter = await openLightbox(page)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(90)
  await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('3 / 5', { timeout: 2000 })
  await page.waitForTimeout(450)
  await expect(counter).toHaveText('3 / 5')

  // a fast burst past the end commits every valid step and stops at 5 / 5
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('5 / 5', { timeout: 3000 })
  await page.waitForTimeout(500)
  await expect(counter).toHaveText('5 / 5')
})

test('missing transitionend falls back after 400ms and commits once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const counter = await openLightbox(page)
  await page.addStyleTag({ content: '.lb-track.settle { transition: none !important; }' })
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(180)
  await expect(counter).toHaveText('1 / 5')
  await expect(counter).toHaveText('2 / 5', { timeout: 1500 })
  await page.waitForTimeout(480)
  await expect(counter).toHaveText('2 / 5')
  await expect(page.locator('.lb-track')).not.toHaveClass(/settle/)
})

test('reduced motion flips synchronously with no settle class or fallback', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const counter = await openLightbox(page)
  await page.keyboard.press('ArrowRight')
  await expect(counter).toHaveText('2 / 5')
  await expect(page.locator('.lb-track')).not.toHaveClass(/settle/)
  await page.keyboard.press('ArrowLeft')
  await expect(counter).toHaveText('1 / 5')
})

test('switching to reduced motion mid-settle commits promptly', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const counter = await openLightbox(page)
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.lb-track')).toHaveClass(/settle/)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(counter).toHaveText('2 / 5', { timeout: 1000 })
  await expect(page.locator('.lb-track')).not.toHaveClass(/settle/)
})

test('closing mid-settle cancels the fallback and leaves no late mutation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const counter = await openLightbox(page)
  await page.addStyleTag({ content: '.lb-track.settle { transition: none !important; }' })
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(40)
  await expect(counter).toHaveText('1 / 5')
  await page.locator('.lb .x').click()
  await expect(page.locator('.lb')).toHaveCount(0)
  await page.waitForTimeout(650)
  await expect(page.locator('.lb')).toHaveCount(0)
  expect(errors).toEqual([])
})
