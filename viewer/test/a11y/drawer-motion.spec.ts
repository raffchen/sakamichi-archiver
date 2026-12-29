import { expect, test } from '@playwright/test'
import { mockBackend } from './harness'

/* 4.1: desktop right-side drawers and phone bottom sheets use the shared
   sheetFly() transition — geometry-matched GPU transforms (x: 100% at
   ≥45rem, y: 100% below) over 240ms cubicOut, with the existing 120ms scrim
   fade and instant reduced-motion behavior. No height/padding reflow. */

test.describe('sheet motion (4.1)', () => {
  test('desktop drawers fly in on x at full height and no height reflow', async ({ page }) => {
    await mockBackend(page)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.setViewportSize({ width: 1024, height: 800 })
    await page.goto('/#/talk/nogizaka46')
    await page.locator('.cell').first().waitFor()

    const opened = await page.evaluate(async () => {
      const btn = [...document.querySelectorAll<HTMLButtonElement>('aside.rail-left .rail-nav button')]
        .find((b) => b.textContent?.trim() === 'Info')
      btn!.click()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const sheet = document.querySelector<HTMLElement>('.sheet')!
      const card = sheet.querySelector<HTMLElement>('.card')!
      const rect = card.getBoundingClientRect()
      return {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        sheetDurations: sheet.getAnimations().map((a) => a.effect?.getTiming().duration),
        cardAnims: card.getAnimations().map((a) => ({
          duration: a.effect?.getTiming().duration,
          transforms: (((a.effect as unknown as { getKeyframes?: () => Record<string, string>[] } | null)?.getKeyframes?.() ?? []) as Record<string, string>[])
            .map((k) => k.transform ?? '')
            .filter(Boolean),
          opacities: (((a.effect as unknown as { getKeyframes?: () => Record<string, string>[] } | null)?.getKeyframes?.() ?? []) as Record<string, string>[])
            .map((k) => k.opacity ?? '')
            .filter(Boolean),
        })),
      }
    })
    await expect(page.locator('.sheet .card')).toBeVisible()
    // 28rem drawer, full 100dvh from the start (no animated height)
    expect(Math.round(opened.rect.width)).toBe(448)
    expect(Math.round(opened.rect.height)).toBe(800)
    expect(Math.round(opened.rect.y)).toBe(0)
    const fly = opened.cardAnims.find((a) => a.duration === 240)
    expect(fly).toBeTruthy()
    // translated horizontally (x axis), opacity stays 1 on the card
    expect(fly!.transforms.some((t) => /translate\((?!0px, 0px)/.test(t) && /,\s*0px\)/.test(t))).toBe(true)
    expect(fly!.transforms.every((t) => /,\s*0(px|%)\)/.test(t))).toBe(true)
    expect(new Set(fly!.opacities)).toEqual(new Set(['1']))
    // the wrapper keeps its shorter scrim fade
    expect(opened.sheetDurations).toContain(120)

    // Digest filter is another desktop right drawer (mid-width where the rail doesn't replace it)
    await page.keyboard.press('Escape')
    await expect(page.locator('.sheet')).toHaveCount(0)
    await page.goto('/#/digest/nogizaka46')
    const digestTrigger = page.locator('.head .notable-filter-trigger')
    await expect(digestTrigger).toBeVisible()
    const digest = await page.evaluate(async () => {
      document.querySelector<HTMLButtonElement>('.head .notable-filter-trigger')!.click()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const card = document.querySelector<HTMLElement>('.sheet.dfs .card')!
      const rect = card.getBoundingClientRect()
      return {
        rect: { width: rect.width, height: rect.height },
        anims: card.getAnimations().map((a) => ({
          duration: a.effect?.getTiming().duration,
          transforms: (((a.effect as unknown as { getKeyframes?: () => Record<string, string>[] } | null)?.getKeyframes?.() ?? []) as Record<string, string>[])
            .map((k) => k.transform ?? '')
            .filter(Boolean),
        })),
      }
    })
    expect(Math.round(digest.rect.width)).toBe(448)
    expect(Math.round(digest.rect.height)).toBe(800)
    const digestFly = digest.anims.find((a) => a.duration === 240)
    expect(digestFly).toBeTruthy()
    expect(digestFly!.transforms.some((t) => /translate\((?!0px, 0px)/.test(t) && /,\s*0px\)/.test(t))).toBe(true)
  })

  test('phone bottom sheets fly on y and close out instead of snapping', async ({ page }) => {
    await mockBackend(page)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/#/blog/nogizaka46')
    await page.locator('.head').waitFor()

    const info = await page.evaluate(async () => {
      document.querySelector<HTMLButtonElement>('.head button[aria-label="filters"]')!.click()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const card = document.querySelector<HTMLElement>('.sheet.bfs .card')!
      return {
        anims: card.getAnimations().map((a) => ({
          duration: a.effect?.getTiming().duration,
          transforms: (((a.effect as unknown as { getKeyframes?: () => Record<string, string>[] } | null)?.getKeyframes?.() ?? []) as Record<string, string>[])
            .map((k) => k.transform ?? '')
            .filter(Boolean),
          opacities: (((a.effect as unknown as { getKeyframes?: () => Record<string, string>[] } | null)?.getKeyframes?.() ?? []) as Record<string, string>[])
            .map((k) => k.opacity ?? '')
            .filter(Boolean),
        })),
      }
    })
    const fly = info.anims.find((a) => a.duration === 240)
    expect(fly).toBeTruthy()
    // translated vertically (y axis), full card height already laid out
    expect(fly!.transforms.some((t) => /translate\(0px,/.test(t))).toBe(true)
    expect(fly!.transforms.every((t) => /translate\(0px,/.test(t))).toBe(true)
    expect(new Set(fly!.opacities)).toEqual(new Set(['1']))

    // Close the filter sheet before navigating (it is a modal over the route).
    await page.keyboard.press('Escape')
    await expect(page.locator('.sheet.bfs')).toHaveCount(0)

    // Phone Menu sheet is now a transition: (not in: only), so closing flies out.
    await page.goto('/#/talk/nogizaka46')
    await page.locator('.cell').first().waitFor()
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Menu' })
    await expect(dialog).toBeVisible()
    // Let the open flight settle so the close is a fresh out transition.
    await expect
      .poll(() =>
        page.evaluate(
          () => document.querySelector('.mobile-menu-sheet .card')?.getAnimations().length ?? 0,
        ),
      )
      .toBe(0)
    const closing = await page.evaluate(async () => {
      ;(document.querySelector<HTMLButtonElement>('.ms-close'))!.click()
      await new Promise((r) => setTimeout(r, 60))
      const sheet = document.querySelector('.mobile-menu-sheet')
      const card = sheet?.querySelector<HTMLElement>('.card')
      return {
        mounted: !!sheet,
        anims: card?.getAnimations().map((a) => ({
          duration: a.effect?.getTiming().duration,
          transforms: (((a.effect as unknown as { getKeyframes?: () => Record<string, string>[] } | null)?.getKeyframes?.() ?? []) as Record<string, string>[])
            .map((k) => k.transform ?? '')
            .filter(Boolean),
        })) ?? [],
      }
    })
    expect(closing.mounted).toBe(true)
    expect(closing.anims.some((a) => a.duration === 240)).toBe(true)
    await expect(dialog).toHaveCount(0)
  })

  test('reduced motion makes sheet transitions instant', async ({ page }) => {
    await mockBackend(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1024, height: 800 })
    await page.goto('/#/talk/nogizaka46')
    await page.locator('.cell').first().waitFor()
    const opened = await page.evaluate(async () => {
      const btn = [...document.querySelectorAll<HTMLButtonElement>('aside.rail-left .rail-nav button')]
        .find((b) => b.textContent?.trim() === 'Info')
      btn!.click()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const sheet = document.querySelector<HTMLElement>('.sheet')!
      const card = sheet.querySelector<HTMLElement>('.card')!
      const rect = card.getBoundingClientRect()
      const durations = (el: HTMLElement) =>
        el
          .getAnimations({ subtree: false })
          .map((a) => Number(a.effect?.getTiming().duration ?? 0))
      return {
        sheetDurations: durations(sheet),
        cardDurations: durations(card),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      }
    })
    await expect(page.locator('.sheet .card')).toBeVisible()
    // no 120/240ms sheet animation remains in flight; the card is at its final box
    expect(opened.sheetDurations.filter((d) => d > 1)).toEqual([])
    expect(opened.cardDurations.filter((d) => d > 1)).toEqual([])
    expect(Math.round(opened.rect.x)).toBe(576)
    expect(Math.round(opened.rect.y)).toBe(0)
    expect(Math.round(opened.rect.width)).toBe(448)
    expect(Math.round(opened.rect.height)).toBe(800)
  })
})
