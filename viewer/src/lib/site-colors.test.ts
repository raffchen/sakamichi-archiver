import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { SITE_CHROME, siteFromHash } from './site-colors'

/* The pre-paint copy in index.html can't import (classic inline script), so
   these tests keep the two maps identical and the URL rule shared: a drift
   means the browser chrome shows the wrong group's color until the app mounts
   — the exact flash step 6 exists to remove. */

describe('SITE_CHROME', () => {
  it('has the three site keys with hex values', () => {
    expect(Object.keys(SITE_CHROME).sort()).toEqual([
      'hinatazaka46',
      'nogizaka46',
      'sakurazaka46',
    ])
    for (const v of Object.values(SITE_CHROME)) expect(v).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('index.html pre-paints exactly the shared map', () => {
    /* vitest runs from the viewer package root; import.meta.url is an http
       URL under the transform, so the cwd is the reliable anchor */
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8')
    const block = html.match(/const chrome = \{([^}]*)\}/)
    expect(block, 'index.html pre-paint map not found').not.toBeNull()
    const inline = Object.fromEntries(
      [...block![1].matchAll(/([a-z0-9]+):\s*'(#[0-9a-f]{6})'/g)].map((m) => [m[1], m[2]]),
    )
    expect(inline).toEqual(SITE_CHROME)
  })
})

describe('siteFromHash', () => {
  it('reads the second segment on every route family', () => {
    expect(siteFromHash('#/talk/nogizaka46')).toBe('nogizaka46')
    expect(siteFromHash('#/talk/sakurazaka46/test-member')).toBe('sakurazaka46')
    expect(siteFromHash('#/talk/hinatazaka46/test-member/gallery')).toBe('hinatazaka46')
    expect(siteFromHash('#/media/sakurazaka46/test-member?msg=7')).toBe('sakurazaka46')
    expect(siteFromHash('#/blog/nogizaka46')).toBe('nogizaka46')
    expect(siteFromHash('#/blog/nogizaka46/test-member?post=1')).toBe('nogizaka46')
    expect(siteFromHash('#/search/sakurazaka46')).toBe('sakurazaka46')
    expect(siteFromHash('#/member-search/hinatazaka46/test-member')).toBe('hinatazaka46')
    expect(siteFromHash('#/blog-search/nogizaka46')).toBe('nogizaka46')
    expect(siteFromHash('#/blog-member-search/sakurazaka46/test-member')).toBe('sakurazaka46')
  })

  it('returns null when the address names no (known) site', () => {
    for (const h of [
      '',
      '#',
      '#/',
      '#/talk',
      '#/talk/',
      '#/thread/test-member', // retired: segment 2 is a member, not a site
      '#/gallery/test-member',
      '#/media/test-member/7',
      '#/blog/test-member', // retired site-less member form
      '#/search',
    ])
      expect(siteFromHash(h)).toBeNull()
  })
})
