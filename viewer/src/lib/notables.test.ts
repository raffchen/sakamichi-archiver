import { describe, expect, it, vi } from 'vitest'
import type { BlogUrlState } from './blog-hash'
import { parseBlogHash } from './blog-hash'
import { postBackHref } from './back-href'
import {
  filterNotableWeeks,
  groupNotableEntries,
  loadNotableFeed,
  normalizeWeekKey,
  notableEntryHref,
  notableHash,
  notableKindLabel,
  notableWeekLabel,
  parseNotableHash,
  sanitizeNotablePayload,
} from './notables'

const base: BlogUrlState = {
  site: 'nogizaka46',
  blogMember: null,
  blogPost: null,
  blogSort: 'gen-asc',
  blogFeedPage: 1,
  blogMemberSort: 'latest',
  blogPage: 1,
  blogMonth: null,
  blogHiddenGens: [],
  blogHiddenMembers: [],
  blogPostFrom: null,
}

const entry = (over = {}) => ({
  member_key: '上村_ひなの',
  member_name: '上村 ひなの',
  site: 'hinatazaka46',
  post_id: '72105',
  at: '2026/12/21 10:00:00',
  title: 'New single',
  kind: 'announcement',
  blurb: 'Announced the 19th single.',
  ...over,
})

describe('notable route', () => {
  it('uses #/digest, accepts legacy #/notable as stale, and marks bare/extra/query shapes stale', () => {
    expect(notableHash('sakurazaka46')).toBe('#/digest/sakurazaka46')
    expect(parseNotableHash('#/digest/nogizaka46')).toEqual({ site: 'nogizaka46', stale: false })
    expect(parseNotableHash('#/digest')).toEqual({ site: null, stale: false })
    expect(parseNotableHash('#/digest/nogizaka46?x=1')).toEqual({ site: 'nogizaka46', stale: true })
    expect(parseNotableHash('#/digest/nogizaka46/extra')).toEqual({ site: 'nogizaka46', stale: true })
    expect(parseNotableHash('#/notable/nogizaka46')).toEqual({ site: 'nogizaka46', stale: true })
    expect(parseNotableHash('#/notable')).toEqual({ site: null, stale: true })
    expect(parseNotableHash('#/talk/nogizaka46')).toBeNull()
  })
})

describe('week labels and keys', () => {
  it('validates week keys', () => {
    expect(normalizeWeekKey('2026-W01')).toBe('2026-W01')
    expect(normalizeWeekKey('2026-W54')).toBeNull()
    expect(normalizeWeekKey('2026-W1')).toBeNull()
    expect(normalizeWeekKey('')).toBeNull()
  })
  it('formats same-year and cross-year week ranges', () => {
    expect(notableWeekLabel({ start: '2026-11-30', end: '2026-12-06' })).toBe(
      'Nov 30 – Dec 6, 2026',
    )
    expect(notableWeekLabel({ start: '2025-12-29', end: '2026-01-04' })).toBe(
      'Dec 29, 2025 – Jan 4, 2026',
    )
    expect(notableWeekLabel({ start: 'bad', end: '2026-01-04' })).toBe('')
  })
  it('title-cases notable kinds', () => {
    expect(notableKindLabel('milestone')).toBe('Milestone')
    expect(notableKindLabel('promo')).toBe('Promo')
    expect(notableKindLabel('')).toBe('Update')
  })
})

describe('entry href', () => {
  it('opens the post with from=notable and preserves site', () => {
    const href = notableEntryHref(base, entry())
    expect(href).toBe('#/blog/hinatazaka46/%E4%B8%8A%E6%9D%91_%E3%81%B2%E3%81%AA%E3%81%AE?post=72105&from=notable')
    expect(parseBlogHash(href)).toMatchObject({
      kind: 'post',
      site: 'hinatazaka46',
      member: '上村_ひなの',
      post: 72105,
      from: 'notable',
    })
    // the post's back chevron returns to the global notable page
    expect(postBackHref({ ...base, site: 'hinatazaka46', blogPost: 72105, blogMember: '上村_ひなの', blogPostFrom: 'notable' })).toBe('#/digest/hinatazaka46')
  })
})

describe('sanitize + filter + load', () => {
  const payload = {
    weeks: [
      {
        week: '2025-W53',
        start: '2025-12-22',
        end: '2025-12-28',
        entries: [entry({ member_key: 'old', site: 'nogizaka46', post_id: '9', kind: 'milestone' })],
      },
      {
        week: '2026-W01',
        start: '2025-12-29',
        end: '2026-01-04',
        entries: [
          entry(),
          entry({ member_key: 'saku', site: 'sakurazaka46', post_id: '100', kind: '' }),
          { ...entry(), post_id: 'bad', blurb: 'x' },
        ],
        generated_at: '2026-01-04T00:00:00Z',
      },
      { week: 'bad', start: 'x', end: 'y', entries: [entry()] },
    ],
    generated: { weeks: 99, entries: 99, latest_at: 'ignored' },
  }

  it('drops malformed weeks/entries, sorts newest-first and derives generated', () => {
    const out = sanitizeNotablePayload(payload)
    expect(out.weeks.map((w) => w.week)).toEqual(['2026-W01', '2025-W53'])
    expect(out.weeks[0].entries).toHaveLength(1)
    expect(out.weeks[0].entries[0].post_id).toBe('72105')
    expect(out.generated).toEqual({ weeks: 2, entries: 2, latest_at: '2026-01-04T00:00:00Z' })
    expect(sanitizeNotablePayload(null)).toEqual({
      weeks: [],
      generated: { weeks: 0, entries: 0, latest_at: null },
    })
  })

  it('filters weeks by site and drops empty groups', () => {
    const feed = sanitizeNotablePayload(payload)
    expect(filterNotableWeeks(feed.weeks, null).map((w) => w.week)).toEqual(['2026-W01', '2025-W53'])
    expect(filterNotableWeeks(feed.weeks, 'sakurazaka46')).toEqual([])
    expect(filterNotableWeeks(feed.weeks, 'nogizaka46').map((w) => w.week)).toEqual(['2025-W53'])
  })

  it('preserves groups and collapses consecutive grouped entries for display', () => {
    const grouped = sanitizeNotablePayload({
      weeks: [
        {
          week: '2026-W51',
          start: '2026-12-14',
          end: '2026-12-20',
          entries: [
            entry({
              post_id: '10',
              member_key: 'a',
              kind: 'milestone',
              group: { key: '16th single backs live', label: '16th Single BACKS LIVE!!', count: 2, summary: 'Members marked the live.' },
            }),
            entry({
              post_id: '11',
              member_key: 'b',
              kind: 'promo',
              group: { key: '16th single backs live', label: '16th Single BACKS LIVE!!', count: 2, summary: 'Members marked the live.' },
            }),
            entry({ post_id: '12', member_key: 'c' }),
          ],
        },
      ],
      generated: { weeks: 1, entries: 3, latest_at: null },
    })
    expect(grouped.weeks[0].entries[0].group).toEqual({
      key: '16th single backs live',
      label: '16th Single BACKS LIVE!!',
      count: 2,
      summary: 'Members marked the live.',
    })
    const groups = groupNotableEntries(grouped.weeks[0].entries)
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({ label: '16th Single BACKS LIVE!!', summary: 'Members marked the live.' })
    expect(groups[0].entries.map((e) => e.post_id)).toEqual(['10', '11'])
    expect(groups[1]).toMatchObject({ label: '' })
    expect(groups[1].entries.map((e) => e.post_id)).toEqual(['12'])
  })

  it('loads and sanitizes', async () => {
    const f = vi.fn(async (url: string) => {
      expect(url).toBe('/api/digests/notable')
      return new Response(JSON.stringify(payload), { status: 200 })
    })
    const out = await loadNotableFeed(f as unknown as typeof fetch)
    expect(out.weeks).toHaveLength(2)
    const bad = vi.fn(async () => new Response('{}', { status: 503 }))
    await expect(loadNotableFeed(bad as unknown as typeof fetch)).rejects.toThrow(/HTTP 503/)
  })
})
