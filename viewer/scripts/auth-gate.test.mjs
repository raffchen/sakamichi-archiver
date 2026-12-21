// @vitest-environment node
/* The login boundary (scripts/auth-gate.mjs). The digest endpoint is derived
   from public blog content, so it stays public like the blog archive; the
   member/translations side stays gated. */
import { describe, expect, it } from 'vitest'
import { needsAuth } from './auth-gate.mjs'

const q = (s = '') => new URLSearchParams(s)

describe('needsAuth', () => {
  it('gates member payloads and translations', () => {
    expect(needsAuth('/api/member/foo', q())).toBe(true)
    expect(needsAuth('/api/translations/foo', q())).toBe(true)
  })

  it('keeps blog search, feeds/posts, digests and blog media public', () => {
    expect(needsAuth('/api/digests/member/test-member', q())).toBe(false)
    expect(needsAuth('/api/digests/member/%E4%B8%8A%E6%9D%91_%E3%81%B2%E3%81%AA%E3%81%AE', q())).toBe(false)
    expect(needsAuth('/api/digests/member/', q())).toBe(false)
    expect(needsAuth('/api/digests/notable', q())).toBe(false)
    expect(needsAuth('/api/search', q('type=blog'))).toBe(false)
    expect(needsAuth('/api/search', q('type=message'))).toBe(true)
    expect(needsAuth('/api/search', q())).toBe(true)
    expect(needsAuth('/api/blog', q())).toBe(false)
    expect(needsAuth('/api/blog/test-member', q())).toBe(false)
    expect(needsAuth('/api/blog/test-member/1', q())).toBe(false)
    expect(needsAuth('/thumbs/blog/test-member/x.jpg', q())).toBe(false)
    expect(needsAuth('/thumbs/test-member/1.jpg', q())).toBe(true)
    expect(needsAuth('/media/nogizaka46/blogs/k/blog/files/x.jpg', q())).toBe(false)
    expect(needsAuth('/media/nogizaka46/messages/k/picture/x.jpg', q())).toBe(true)
    expect(needsAuth('/media/nogizaka46/blogs/k/%E0%A4%A', q())).toBe(true) // un-decodable
  })

  it('gates reader state and the raw index, leaves normal assets public', () => {
    expect(needsAuth('/api/blog-read', q())).toBe(true)
    expect(needsAuth('/index.json', q())).toBe(true)
    expect(needsAuth('/api/index', q())).toBe(false)
    expect(needsAuth('/api/auth', q())).toBe(false)
    expect(needsAuth('/api/version', q())).toBe(false)
    expect(needsAuth('/api/health', q())).toBe(false)
    expect(needsAuth('/api/translation-status', q())).toBe(false)
    expect(needsAuth('/status', q())).toBe(false)
    expect(needsAuth('/dist/index.js', q())).toBe(false)
    expect(needsAuth('/', q())).toBe(false)
  })
})
