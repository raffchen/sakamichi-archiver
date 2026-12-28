import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* 1.6: below the 45rem desktop shell the phone layout fills the window, even
   between 480px and 719px where the old 430px --phone-w strip left desk
   gutters; at 45rem the left-rail shell takes over as before. */

async function shellBoxes(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const box = (sel: string) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), width: Math.round(r.width) }
    }
    return {
      col: box('.col'),
      head: box('.head'),
      tabs: box('.tabs'),
      phoneShadow: getComputedStyle(document.querySelector('.phone')!).boxShadow,
      railDisplay: getComputedStyle(document.querySelector('.rail-left')!).display,
    }
  })
}

test('narrow windows below 45rem use a full-width responsive column', async ({
  page,
}) => {
  await mockBackend(page)
  await page.goto('/#/talk/nogizaka46')
  await page.locator('.cell').first().waitFor()

  for (const width of [390, 480, 600, 719]) {
    await page.setViewportSize({ width, height: 800 })
    // wait for both the viewport and the layout (the shell must reflow to it)
    await page.waitForFunction(
      (w) =>
        window.innerWidth === w &&
        Math.round(document.querySelector('.col')!.getBoundingClientRect().width) === w,
      width,
    )
    const boxes = await shellBoxes(page)
    expect(boxes.col).toEqual({ x: 0, width })
    expect(boxes.head).toEqual({ x: 0, width })
    expect(boxes.tabs).toEqual({ x: 0, width })
    expect(boxes.phoneShadow).toBe('none')
    expect(boxes.railDisplay).toBe('none')
  }

  // 45rem / 720px is still the desktop two-pane boundary.
  await page.setViewportSize({ width: 720, height: 800 })
  await page.waitForFunction(
    () =>
      window.innerWidth === 720 &&
      Math.round(document.querySelector('.col')!.getBoundingClientRect().width) === 520,
  )
  await expect(page.locator('aside.rail-left')).toBeVisible()
  await expect(page.locator('.tabs')).toBeHidden()
  const desktop = await shellBoxes(page)
  expect(desktop.railDisplay).toBe('flex')
  // 720px - the 12.5rem (200px) left rail = the 520px main column.
  expect(desktop.col).toEqual({ x: 200, width: 520 })
})

test.describe('touch narrow window', () => {
  test.use({ hasTouch: true, viewport: { width: 600, height: 800 } })

  test('touch devices below 45rem also fill the window', async ({ page }) => {
    await mockBackend(page)
    await page.goto('/#/talk/nogizaka46')
    await page.locator('.cell').first().waitFor()
    // confirm the touch media query is really active in this context
    expect(
      await page.evaluate(() =>
        matchMedia('(hover: none), (pointer: coarse)').matches,
      ),
    ).toBe(true)
    const boxes = await shellBoxes(page)
    expect(boxes.col).toEqual({ x: 0, width: 600 })
    expect(boxes.tabs).toEqual({ x: 0, width: 600 })
  })
})
