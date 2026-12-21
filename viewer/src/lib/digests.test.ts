import { describe, expect, it, vi } from 'vitest'
import type { BlogUrlState } from './blog-hash'
import { parseBlogHash } from './blog-hash'
import {
  digestCitationHref,
  digestKindLabel,
  digestMetaLabel,
  digestModelLabel,
  digestMonthHref,
  findDigestForMonth,
  loadMemberDigests,
  normalizeDigestMonth,
  sanitizeMemberDigests,
} from './digests'
import type { DigestMonth } from './types'

const base: BlogUrlState = {
  site: 'nogizaka46',
  blogMember: 'test-member',
  blogPost: null,
  blogSort: 'gen-asc',
  blogFeedPage: 1,
  blogMemberSort: 'latest',
  blogPage: 2,
  blogMonth: null,
  blogHiddenGens: [],
  blogHiddenMembers: [],
  blogPostFrom: null,
}

const monthDigest = (over: Partial<DigestMonth> = {}): DigestMonth => ({
  month: '2026-11',
  post_count: 2,
  title: 'November',
  summary: 'A summary.',
  bullets: [{ text: 'Something happened', post_ids: ['1'] }],
  notable: [{ post_id: '2', kind: 'promo', blurb: 'A promo' }],
  src: 'e4b',
  prompt: 'md-v1',
  generated_at: '2026-11-30T00:00:00Z',
  ...over,
})

describe('month normalization', () => {
  it('accepts YYYY/MM and YYYY-MM and rejects bad months', () => {
    expect(normalizeDigestMonth('2026/12')).toBe('2026-12')
    expect(normalizeDigestMonth('2026-01')).toBe('2026-01')
    expect(normalizeDigestMonth('2026/13')).toBeNull()
    expect(normalizeDigestMonth('2026/00')).toBeNull()
    expect(normalizeDigestMonth('')).toBeNull()
    expect(normalizeDigestMonth(null)).toBeNull()
  })
})

describe('labels', () => {
  it('names the model from translationSourceLabel and falls back to the raw src', () => {
    expect(digestModelLabel('e4b')).toBe('Gemma 4 E4B')
    expect(digestModelLabel('gemma4')).toBe('Gemma 4 26B A4B')
    expect(digestModelLabel('custom-model')).toBe('custom-model')
    expect(digestModelLabel('')).toBe('')
  })
  it('pluralizes the post count in the provenance line', () => {
    expect(digestMetaLabel({ post_count: 1, src: 'e4b' })).toBe(
      'Machine generated from 1 post · Gemma 4 E4B',
    )
    expect(digestMetaLabel({ post_count: 5, src: 'e4b' })).toBe(
      'Machine generated from 5 posts · Gemma 4 E4B',
    )
    expect(digestMetaLabel({ post_count: 0, src: '' })).toBe('Machine generated from 0 posts')
  })
  it('title-cases notable kinds', () => {
    expect(digestKindLabel('milestone')).toBe('Milestone')
    expect(digestKindLabel('')).toBe('Update')
  })
})

describe('findDigestForMonth', () => {
  const months = [monthDigest({ month: '2026-11' }), monthDigest({ month: '2026-09' })]
  it('finds a digest by UI month regardless of input separator', () => {
    expect(findDigestForMonth(months, '2026-11')?.month).toBe('2026-11')
    expect(findDigestForMonth(months, '2026/09')?.month).toBe('2026-09')
    expect(findDigestForMonth(months, '2026-10')).toBeNull()
    expect(findDigestForMonth(months, null)).toBeNull()
  })
})

describe('hrefs', () => {
  it('timeline chip selects the month on page 1 and keeps the listing context', () => {
    const h = digestMonthHref({ ...base, blogMemberSort: 'oldest' }, '2026/11')
    expect(h).toBe('#/blog/nogizaka46/test-member?month=2026-11&sort=oldest')
    expect(parseBlogHash(h)).toMatchObject({
      kind: 'member',
      site: 'nogizaka46',
      member: 'test-member',
      sort: 'oldest',
      page: 1,
      month: '2026-11',
    })
  })
  it('citation opens the post and keeps the month/page context', () => {
    const h = digestCitationHref({ ...base, blogMonth: '2026-11' }, '72002')
    expect(h).toBe('#/blog/nogizaka46/test-member?month=2026-11&p=2&post=72002')
    expect(parseBlogHash(h)).toMatchObject({
      kind: 'post',
      site: 'nogizaka46',
      member: 'test-member',
      post: 72002,
      page: 2,
      month: '2026-11',
      from: null,
    })
  })
})

describe('sanitizeMemberDigests', () => {
  it('normalizes months, sorts newest-first, cleans fields and derives generated', () => {
    const out = sanitizeMemberDigests({
      card: { as_of: '2026/12', sections: {} },
      months: [
        {
          month: '2026/11',
          post_count: '2',
          title: ' Nov ',
          summary: 's',
          bullets: [{ text: 'b', post_ids: [1, '2', 'x', '2'] }],
          notable: [{ post_id: 2, kind: 'promo', blurb: 'why' }],
          src: 'e4b',
          prompt: 'md-v1',
          generated_at: '2026-11-30T00:00:00Z',
        },
        { month: '2026/12', post_count: 3, title: 'Dec', generated_at: '2026-12-20T00:00:00Z' },
        { month: '2026/13', title: 'bad month' },
        { month: '2026/11', title: 'duplicate' },
        null,
      ],
    })
    expect(out.months.map((m) => m.month)).toEqual(['2026-12', '2026-11'])
    expect(out.months[1]).toMatchObject({
      post_count: 2,
      title: ' Nov ',
      bullets: [{ text: 'b', post_ids: ['1', '2'] }],
      notable: [{ post_id: '2', kind: 'promo', blurb: 'why' }],
    })
    expect(out.card).toEqual({ as_of: '2026/12', sections: {} })
    expect(out.generated).toEqual({
      count: 2,
      newest_month: '2026-12',
      oldest_month: '2026-11',
      latest_at: '2026-12-20T00:00:00Z',
    })
  })
  it('collapses junk payloads to the empty model without throwing', () => {
    for (const junk of [null, 42, 'str', [], { months: 'nope', card: [] }]) {
      expect(sanitizeMemberDigests(junk)).toEqual({
        card: null,
        months: [],
        generated: { count: 0, newest_month: null, oldest_month: null, latest_at: null },
      })
    }
  })
  it('derives latest_at from the card when it is newest', () => {
    const out = sanitizeMemberDigests({
      card: { generated_at: '2027-01-01T00:00:00Z' },
      months: [monthDigest({ generated_at: '2026-11-30T00:00:00Z' })],
    })
    expect(out.generated.latest_at).toBe('2027-01-01T00:00:00Z')
  })
})

describe('loadMemberDigests', () => {
  it('encodes the member key and sanitizes the response', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe(`/api/digests/member/${encodeURIComponent('上村_ひなの')}`)
      return new Response(JSON.stringify({ months: [{ month: '2026/12', title: 'Dec' }] }), {
        status: 200,
      })
    })
    const out = await loadMemberDigests('上村_ひなの', fetchMock as unknown as typeof fetch)
    expect(out?.months).toHaveLength(1)
    expect(out?.months[0].month).toBe('2026-12')
  })
  it('returns null on 401/404/503, invalid JSON or a network failure', async () => {
    for (const status of [401, 403, 404, 503]) {
      const f = vi.fn(async () => new Response('{}', { status }))
      expect(await loadMemberDigests('m', f as unknown as typeof fetch)).toBeNull()
    }
    const badJson = vi.fn(async () => new Response('not json', { status: 200 }))
    expect(await loadMemberDigests('m', badJson as unknown as typeof fetch)).toBeNull()
    const offline = vi.fn(async () => {
      throw new Error('offline')
    })
    expect(await loadMemberDigests('m', offline as unknown as typeof fetch)).toBeNull()
  })
})
