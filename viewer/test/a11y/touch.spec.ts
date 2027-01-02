import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { archive, blogEntries } from './fixture'
import { mockBackend } from './harness'

/* 2.3: comfort touch targets (invisible 44×44 hit areas around small visual
   controls) and non-gesture touch lightbox controls: visible arrows while
   chrome is up, a zoom toggle, single-tap chrome hiding, and swipe-down
   dismiss with backdrop fade / snap-back. */

const PHOTO =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="#b85c7a"/><circle cx="650" cy="380" r="140" fill="#ffe3a8"/></svg>',
  )

/* 160×120 VP8 webm (0.4s) so the lightbox mounts a real playable video */
const VIDEO =
  'data:video/webm;base64,' +
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMKEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggL07AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjIuMy4xMDBXQYxMYXZmNjIuMy4xMDBEiYhAeQAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIMLsNKZ4DYpacgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QCYloA4JCwgaC6gXiagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYyLjMuMTAwc3PWY8CLY8WIMLsNKZ4DYpZnyKFFo4dFTkNPREVSRIeUTGF2YzYyLjExLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjQwMDAwMDAwMAAfQ7Z1QUvngQCj3IEAAIAQBwCdASqgAHgAAEcIhYWIhYSIAgICdaoD+AIGk5BY1ReWvOGk1znDSa5zhpNc5w0muc4aTXOcNJrnOGk1znDR+AD+5zD//AnfgTvwJ3/gTv/n5nduL+cwo5iBACgAEQIAARAQABgAGFgv9AAIgIEMsACjmIEAUAARAgABEBAAGAAYWC/0AAiAgQywAKOYgQB4ABECAAEQEAAYABhYL/QACICBDLAAo5iBAKAAEQIAARAQABgAGFgv9AAIgIEMsACjmIEAyAARAgABEBAAGAAYWC/0AAiAgQywAKOYgQDwABECAAEQEAAYABhYL/QACICBDLAAo5iBARgAEQIAARAQFGAAYWC/0AAiAgQywACjmIEBQAARAgABEBAAGAAYWC/0AAiAgQywAKOYgQFoABECAAEQEAAYABhYL/QACICBDLAAHFO7a5G7j7OBALeK94EB8YIBo/CBAw=='

function twoPhotoArchive() {
  const base = archive.members[0]!
  const pic = base.messages[1]!
  const photos = [2, 4].map((id, i) => ({
    ...pic,
    id,
    at: `2026-11-0${i + 2}T10:00:00Z`,
    updated: `2026-11-0${i + 2}T10:00:00Z`,
    text: `photo ${i + 1}`,
    file: PHOTO,
    thumb: PHOTO,
    ratio: 0.75,
  }))
  const messages = [base.messages[0]!, photos[0]!, base.messages[2]!, photos[1]!]
  return {
    ...archive,
    totals: { messages: messages.length, media: 2 },
    members: [
      {
        ...base,
        messages,
        message_count: messages.length,
        media_count: 2,
      },
    ],
  }
}

async function serveTwoPhotos(page: Page) {
  const data = twoPhotoArchive()
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: data }))
  await page.route('**/api/index', (route) => route.fulfill({ json: data }))
}

function videoArchive() {
  const base = archive.members[0]!
  const pic = base.messages[1]!
  const video = {
    ...pic,
    type: 'video' as const,
    mime: 'video/webm',
    text: 'video 1',
    file: VIDEO,
    thumb: PHOTO,
    poster: PHOTO,
    dur: 0.4,
  }
  const messages = [base.messages[0]!, video, base.messages[2]!]
  return {
    ...archive,
    totals: { messages: messages.length, media: 1 },
    members: [
      {
        ...base,
        messages,
        message_count: messages.length,
        media_count: 1,
      },
    ],
  }
}

async function serveVideo(page: Page) {
  const data = videoArchive()
  await mockBackend(page)
  await page.route('**/index.json', (route) => route.fulfill({ json: data }))
  await page.route('**/api/index', (route) => route.fulfill({ json: data }))
}

async function hitAt(page: Page, selector: string, x: number, y: number) {
  return page.evaluate(
    ({ selector, x, y }) => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null
      return !!el?.closest(selector)
    },
    { selector, x, y },
  )
}

test.describe('touch phone shell', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('small controls expose 44×44 hit areas on touch', async ({ page }) => {
    await mockBackend(page)
    await page.goto('/#/talk/nogizaka46/test-member')
    await page.locator('.msg').first().waitFor()
    expect(
      await page.evaluate(() => matchMedia('(hover: none), (pointer: coarse)').matches),
    ).toBe(true)

    for (const sel of ['.head .ic.back', '.msg .translate']) {
      const box = (await page.locator(sel).first().boundingBox())!
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      expect(await hitAt(page, sel, cx, box.y - 4), `${sel} top hit`).toBe(true)
      expect(await hitAt(page, sel, cx, box.y + box.height + 4), `${sel} bottom hit`).toBe(true)
      // the visual control itself is still well under 44px
      expect(Math.min(box.width, box.height)).toBeLessThan(44)
    }
    // message kebab triggers are hidden at rest on touch; a long-press reveals
    // the trigger + menu and keeps the 44×44 hit area
    await page.evaluate(() => {
      const target = document.querySelector('.msg .bubble')!
      const r = target.getBoundingClientRect()
      target.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 31,
          pointerType: 'touch',
          button: 0,
          clientX: r.left + 20,
          clientY: r.top + 20,
        }),
      )
    })
    await expect(page.locator('.msg').first()).toHaveClass(/menu-open/)
    const kebab = (await page.locator('.msg .kebab').first().boundingBox())!
    const kcx = kebab.x + kebab.width / 2
    expect(await hitAt(page, '.msg.menu-open .kebab', kcx, kebab.y - 4), 'kebab top hit').toBe(true)
    expect(Math.min(kebab.width, kebab.height)).toBeLessThan(44)
    // the menu now sits directly below the trigger; verify the invisible 44×44
    // hit extension comes from the pseudo-element insets instead
    const after = await page.locator('.msg .kebab').first().evaluate((el) => {
      const s = getComputedStyle(el, '::after')
      return { top: s.top, right: s.right, bottom: s.bottom, left: s.left }
    })
    expect(after).toEqual({ top: '-7px', right: '-7px', bottom: '-7px', left: '-7px' })

    // BlogMember: month-clear target inside the chip and compact pager controls
    await page.route('**/api/blog/test-member*', (route) =>
      route.fulfill({ json: { entries: blogEntries, total: 105 } }),
    )
    await page.goto('/#/blog/nogizaka46/test-member?month=2026-11')
    await page.locator('.blog-pager.compact').waitFor()
    const chip = page.locator('.month-filter-chip')
    const chipStyle = await chip.evaluate((el) => {
      const s = getComputedStyle(el)
      return { gap: s.gap, paddingRight: s.paddingRight }
    })
    expect(chipStyle).toEqual({ gap: '12px', paddingRight: '12px' })
    const clear = (await chip.locator('button').boundingBox())!
    expect(
      await hitAt(page, '.month-filter-chip button', clear.x + clear.width / 2, clear.y - 9),
    ).toBe(true)

    const pager = page.locator('.blog-pager.compact')
    await pager.scrollIntoViewIfNeeded()
    expect(await pager.evaluate((el) => getComputedStyle(el).gap)).toBe('10px')
    const num = (await pager.locator('.pg-num:not(.cur)').first().boundingBox())!
    expect(
      await hitAt(page, '.blog-pager.compact .pg-num', num.x - 4, num.y + num.height / 2),
    ).toBe(true)
    // the widened row still fits inside the narrowest phone column
    await page.setViewportSize({ width: 360, height: 800 })
    await page.waitForFunction(() => window.innerWidth === 360)
    const fits = await pager.evaluate((el) => {
      const col = el.closest('.col')!.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return r.left >= col.left - 0.5 && r.right <= col.right + 0.5 && el.scrollWidth <= el.clientWidth + 1
    })
    expect(fits).toBe(true)
  })

  test('touch lightbox has arrows, zoom button, tap-toggle chrome and swipe-down dismiss', async ({
    page,
  }) => {
    await serveTwoPhotos(page)
    await page.goto('/#/talk/nogizaka46/test-member')
    await page.locator('.msg').first().waitFor()
    await page.locator('.shot-btn').first().tap()
    const lb = page.locator('.lb')
    await expect(lb).toBeVisible()
    await expect(lb.locator('.lb-cur')).toBeVisible()
    await expect(lb.locator('.lb-top .zoom')).toBeVisible()

    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations, JSON.stringify(axe.violations, null, 2)).toEqual([])

    // while chrome is visible, touch gets visible arrows and working next
    await expect(lb.locator('.lb-glyph.r')).toBeVisible()
    await expect(lb.locator('.lb-nav.r')).toBeVisible()
    await expect(lb.locator('.lb-top')).toContainText('1 / 2')
    await lb.locator('.lb-nav.r').tap()
    await expect(lb.locator('.lb-top')).toContainText('2 / 2')

    // tapping the one-line caption strip opens the full caption dialog without
    // toggling chrome or closing the viewer
    await lb.locator('.lb-cap').tap()
    const capDialog = page.getByRole('dialog', { name: 'Caption' })
    await expect(capDialog).toBeVisible()
    await expect(lb).not.toHaveClass(/chrome-off/)
    await capDialog.locator('.cap-close').tap()
    await expect(capDialog).toHaveCount(0)
    await expect(lb).toBeVisible()

    // zoom toggle is a real non-gesture control (wait for the new slide's
    // natural size to load so the button is present)
    const zoom = lb.locator('.lb-top .zoom')
    await expect(zoom).toBeVisible()
    await expect(zoom).toHaveAttribute('aria-label', 'Zoom in')
    await zoom.tap()
    await expect(zoom).toHaveAttribute('aria-label', 'Zoom out')
    await expect(lb.locator('.lb-cur')).toHaveAttribute('style', /scale\(2\)/)
    await zoom.tap()
    await expect(zoom).toHaveAttribute('aria-label', 'Zoom in')

    // single tap toggles chrome (+ arrows) off, then back on
    const img = (await lb.locator('.lb-cur').boundingBox())!
    const cx = img.x + img.width / 2
    const cy = img.y + img.height / 2
    await page.touchscreen.tap(cx, cy)
    await expect(lb).toHaveClass(/chrome-off/)
    await expect(lb.locator('.lb-top')).toHaveCSS('opacity', '0')
    await expect(lb.locator('.lb-nav.l')).toBeHidden()
    await page.touchscreen.tap(cx, cy)
    await expect(lb).not.toHaveClass(/chrome-off/)
    await expect(lb.locator('.lb-top')).toHaveCSS('opacity', '1')
    await expect(lb.locator('.lb-nav.l')).toBeVisible()

    // swipe helpers via CDP touch events
    const cdp = await page.context().newCDPSession(page)
    const swipe = async (dy: number, check?: () => Promise<void>) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: cx, y: cy }],
      })
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: cx, y: cy + (dy * i) / 8 }],
        })
        await page.waitForTimeout(18)
      }
      if (check) await check()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }

    // below threshold: content follows the finger, backdrop fades, then snaps back
    await swipe(60, async () => {
      const during = await lb.evaluate((el) => {
        const s = getComputedStyle(el)
        const body = el.querySelector('.lb-body')!
        return {
          dy: Number(s.getPropertyValue('--lb-dy').replace('px', '')),
          fade: Number(s.getPropertyValue('--lb-fade')),
          transform: getComputedStyle(body).transform,
        }
      })
      expect(during.dy).toBeGreaterThan(40)
      expect(during.fade).toBeLessThan(1)
      expect(during.transform).not.toBe('none')
    })
    await expect(lb).toBeVisible()
    await expect
      .poll(() => lb.evaluate((el) => getComputedStyle(el).getPropertyValue('--lb-dy').trim()))
      .toBe('0px')

    // past threshold: closes the viewer
    await swipe(140)
    await expect(lb).toHaveCount(0)
  })

  test('touch lightbox video uses lightbox-owned controls synced to chrome', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await serveVideo(page)
    await page.goto('/#/talk/nogizaka46/test-member')
    await page.locator('.msg').first().waitFor()
    // stretch the media morph so the first-paint controls can be asserted
    // while the transition is still running
    await page.addStyleTag({
      content: '::view-transition-group(media) { animation-duration: 1200ms !important; }',
    })
    await page.locator('.msg .play').first().tap()
    const lb = page.locator('.lb')
    await expect(lb).toBeVisible()
    const video = lb.locator('video.lb-cur')
    await expect(video).toBeVisible()
    // touch replaces the native controls with the lightbox bar from first paint
    await expect(lb).toHaveClass(/morphing/)
    expect(await video.evaluate((el) => (el as HTMLVideoElement).controls)).toBe(false)
    const vctl = lb.locator('.lb-vctl')
    await expect(vctl).toBeVisible()
    await expect(lb).not.toHaveClass(/morphing/, { timeout: 5000 })

    // play/pause and seek are real controls
    const play = vctl.locator('button').first()
    const wasPaused = await video.evaluate((el) => (el as HTMLVideoElement).paused)
    await play.tap()
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).paused))
      .toBe(!wasPaused)
    await expect(play).toHaveAttribute('aria-label', wasPaused ? 'Pause video' : 'Play video')
    await vctl.locator('.vscrub').evaluate((el) => {
      const input = el as HTMLInputElement
      input.value = '0.2'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0.1)
    // mute is a real control and shares the persisted volume preference
    const mute = vctl.locator('button[aria-label="Mute video"]')
    await expect(mute).toBeVisible()
    await mute.tap()
    await expect(vctl.locator('button[aria-label="Unmute video"]')).toBeVisible()
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).muted))
      .toBe(true)
    await vctl.locator('button[aria-label="Unmute video"]').tap()
    await expect(vctl.locator('button[aria-label="Mute video"]')).toBeVisible()
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).muted))
      .toBe(false)
    await expect(vctl.locator('button').last()).toHaveAttribute('aria-label', 'Fullscreen')

    // tapping the bar itself neither closes the viewer nor toggles chrome
    await vctl.tap({ position: { x: 3, y: 20 } })
    await expect(lb).not.toHaveClass(/chrome-off/)
    await expect(lb).toBeVisible()

    const box = (await video.boundingBox())!
    const cx = box.x + box.width / 2
    const tapY = box.y + box.height * 0.25

    // tap the picture surface: chrome + custom controls hide, tap restores both
    await page.touchscreen.tap(cx, tapY)
    await expect(lb).toHaveClass(/chrome-off/)
    await expect(vctl).toHaveCSS('opacity', '0')
    await expect(lb.locator('.lb-top')).toHaveCSS('opacity', '0')
    await page.touchscreen.tap(cx, box.y + box.height * 0.6)
    await expect(lb).not.toHaveClass(/chrome-off/)
    await expect(vctl).toHaveCSS('opacity', '1')
  })
})
