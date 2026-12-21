import type { Page } from '@playwright/test'
import { archive, blogEntries, feedPosts, memberDigests, notableFeed, searchHits, translations } from './fixture'

/* Serve the fixture through the same URLs the app uses. Routes are registered
   per page, so a test can opt into the login gate without affecting others. */
export async function mockBackend(
  page: Page,
  opts: { authRequired?: boolean } = {},
): Promise<void> {
  await page.route('**/index.json', (route) => route.fulfill({ json: archive }))

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname

    if (path === '/api/index') return route.fulfill({ json: archive })
    if (path === '/api/version')
      return route.fulfill({ status: 404, json: { error: 'not in preview' } })
    if (path === '/api/auth')
      return route.fulfill({ json: { required: !!opts.authRequired, authed: false } })
    if (path === '/api/sync/status')
      return route.fulfill({ json: { last_checked: archive.generated_at } })
    if (path === '/api/read') return route.fulfill({ json: { ok: true } })
    if (path === '/api/search')
      return route.fulfill({
        json: { available: true, exact: searchHits, related: [], took_ms: 1 },
      })
    if (path === '/api/blog')
      return route.fulfill({ json: { posts: feedPosts, total: feedPosts.length } })
    if (path === '/api/digests/notable')
      return route.fulfill({ json: notableFeed })
    if (path.startsWith('/api/digests/member/'))
      return route.fulfill({ json: memberDigests })

    if (path.startsWith('/api/blog/')) {
      const rest = path.slice('/api/blog/'.length).split('/')
      const key = decodeURIComponent(rest[0] ?? '')
      const id = rest[1] ? decodeURIComponent(rest[1]) : null
      if (id) {
        const entry = blogEntries.find((e) => String(e.id) === id)
        return route.fulfill({ json: entry ? { entry, prev: null, next: null } : {} })
      }
      return route.fulfill({ json: { entries: blogEntries, total: blogEntries.length, key } })
    }

    if (path.startsWith('/api/member/'))
      return route.fulfill({ json: archive.members[0] })

    if (path.startsWith('/api/translations/'))
      return route.fulfill({ json: translations })

    return route.fulfill({ json: { ok: true } })
  })
}
