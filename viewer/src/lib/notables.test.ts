import { describe, expect, it, vi } from 'vitest'
import type { BlogUrlState } from './blog-hash'
import { parseBlogHash } from './blog-hash'
import { postBackHref } from './back-href'
import {
  filterNotableMonths,
  filterNotableMonthsByKinds,
  filterNotableMonthsToKinds,
  latestNotableGenerated,
  loadNotableFeed,
  normalizeMonthKey,
  notableFeedStamp,
  notableFeedUrl,
  notableDateLabel,
  notableDateSpanLabel,
  notableEntryHref,
  notableHash,
  notableKindLabel,
  notableMonthLabel,
  notableTitleText,
  parseNotableHash,
  relatedNotablePosts,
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

const post = (over = {}) => ({
  post_id: '72105',
  member_key: '上村_ひなの',
  member_name: 'Hinano Kamimura',
  site: 'hinatazaka46',
  at: '2026/12/21 10:00:00',
  title: ' New single ',
  angle: '',
  attached: false,
  ...over,
})

const keyPost = (over = {}) => ({
  post_id: '72105',
  member_key: '上村_ひなの',
  member_name: 'Hinano Kamimura',
  angle: 'Announced the single',
  site: 'hinatazaka46',
  at: '2026/12/21 10:00:00',
  title: ' New single ',
  ...over,
})

const story = (over = {}) => ({
  id: 'hinatazaka46:72105',
  site: 'hinatazaka46',
  month: '2026-12',
  kind: 'release',
  title: '19th Single Announced',
  summary: 'Hinatazaka46 announced its 19th single.',
  significance: 'New single announcement',
  anchor_post_id: '72105',
  anchor_at: '2026/12/21 10:00:00',
  first_at: '2026/12/21 10:00:00',
  last_at: '2026/12/22 10:00:00',
  date_range: { start: '2026/12/21 10:00:00', end: '2026/12/22 10:00:00' },
  post_count: 2,
  post_ids: ['72105', '72106'],
  key_posts: [keyPost()],
  posts: [
    post(),
    post({ post_id: '72106', title: '　', at: '2026/12/22 10:00:00', angle: 'Reacted', attached: true }),
  ],
  ...over,
})

describe('notable route', () => {
  it('uses #/digest and accepts legacy #/notable as stale, plus bare/extra/query shapes', () => {
    expect(notableHash('sakurazaka46')).toBe('#/digest/sakurazaka46')
    expect(parseNotableHash('#/digest/nogizaka46')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: false,
    })
    expect(parseNotableHash('#/digest')).toEqual({
      site: null,
      visibleKinds: null,
      month: null,
      stale: false,
    })
    expect(parseNotableHash('#/digest/nogizaka46?x=1')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/digest/nogizaka46?q=ライブ&scope=blogs')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: false,
    })
    expect(parseNotableHash('#/digest/nogizaka46/extra')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/notable/nogizaka46')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/notable')).toEqual({
      site: null,
      visibleKinds: null,
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/talk/nogizaka46')).toBeNull()
  })

  it('parses and canonicalizes kind/month query state (6.5)', () => {
    expect(parseNotableHash('#/digest/nogizaka46?kind=live')).toEqual({
      site: 'nogizaka46',
      visibleKinds: ['live'],
      month: null,
      stale: false,
    })
    expect(parseNotableHash('#/digest/nogizaka46?kind=roster,live')).toEqual({
      site: 'nogizaka46',
      visibleKinds: ['live', 'roster'],
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/digest/nogizaka46?kind=release,live&month=2026-10')).toEqual({
      site: 'nogizaka46',
      visibleKinds: ['release', 'live'],
      month: '2026-10',
      stale: false,
    })
    expect(parseNotableHash('#/digest/nogizaka46?kind=none')).toEqual({
      site: 'nogizaka46',
      visibleKinds: [],
      month: null,
      stale: false,
    })
    expect(parseNotableHash('#/digest/nogizaka46?kind=live,live')).toEqual({
      site: 'nogizaka46',
      visibleKinds: ['live'],
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/digest/nogizaka46?kind=')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/digest/nogizaka46?month=2026/09')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: '2026-09',
      stale: true,
    })
    expect(parseNotableHash('#/digest/nogizaka46?month=bad')).toEqual({
      site: 'nogizaka46',
      visibleKinds: null,
      month: null,
      stale: true,
    })
    expect(parseNotableHash('#/digest/nogizaka46?kind=live&month=2026-09&q=red&scope=blogs')).toEqual({
      site: 'nogizaka46',
      visibleKinds: ['live'],
      month: '2026-09',
      stale: false,
    })
  })

  it('serializes kind/month state canonically and omits defaults', () => {
    expect(notableHash('nogizaka46', { visibleKinds: null, month: null })).toBe(
      '#/digest/nogizaka46',
    )
    expect(notableHash('nogizaka46', { visibleKinds: ['live'] })).toBe(
      '#/digest/nogizaka46?kind=live',
    )
    expect(notableHash('nogizaka46', { visibleKinds: ['roster', 'release'] })).toBe(
      '#/digest/nogizaka46?kind=release,roster',
    )
    expect(notableHash('nogizaka46', { visibleKinds: [] })).toBe(
      '#/digest/nogizaka46?kind=none',
    )
    expect(
      notableHash('nogizaka46', { visibleKinds: ['live'], month: '2026-09' }),
    ).toBe('#/digest/nogizaka46?kind=live&month=2026-09')
    expect(notableHash('nogizaka46', { month: '2026/10' })).toBe(
      '#/digest/nogizaka46?month=2026-10',
    )
    expect(notableHash('nogizaka46', { month: 'bad' })).toBe('#/digest/nogizaka46')
  })
})

describe('month, date, kind and title labels', () => {
  it('normalizes month keys and formats long month labels', () => {
    expect(normalizeMonthKey('2026-12')).toBe('2026-12')
    expect(normalizeMonthKey('2026/01')).toBe('2026-01')
    expect(normalizeMonthKey('2026-13')).toBeNull()
    expect(normalizeMonthKey('bad')).toBeNull()
    expect(notableMonthLabel('2026-12')).toBe('December 2026')
    expect(notableMonthLabel('2025/01')).toBe('January 2025')
    expect(notableMonthLabel('bad')).toBe('')
  })

  it('maps domain kinds and title-cases unknown/empty kinds', () => {
    expect(notableKindLabel('release')).toBe('Release')
    expect(notableKindLabel('live')).toBe('Live')
    expect(notableKindLabel('roster')).toBe('Roster')
    expect(notableKindLabel('solo')).toBe('Solo')
    expect(notableKindLabel('milestone')).toBe('Milestone')
    expect(notableKindLabel('announcement')).toBe('Announcement')
    expect(notableKindLabel('')).toBe('Update')
  })

  it('trims blank/full-width titles and falls back to (Untitled)', () => {
    expect(notableTitleText('  Hello  ')).toBe('Hello')
    expect(notableTitleText('\u3000 \t')).toBe('(Untitled)')
    expect(notableTitleText(null)).toBe('(Untitled)')
  })

  it('formats single dates and date spans across years', () => {
    expect(notableDateLabel('2026/12/21 10:00:00')).toBe('Dec 21')
    expect(notableDateLabel('2026-12-21T10:00:00Z')).toBe('Dec 21')
    expect(notableDateLabel('bad')).toBe('')
    expect(notableDateSpanLabel('2026/11/13 10:00:00', '2026/11/13 18:00:00')).toBe('Nov 13')
    expect(notableDateSpanLabel('2026/11/13 10:00:00', '2026/12/03 10:00:00')).toBe('Nov 13 – Dec 3')
    expect(notableDateSpanLabel('2026/12/30 10:00:00', '2027/01/02 10:00:00')).toBe(
      'Dec 30, 2026 – Jan 2, 2027',
    )
    expect(notableDateSpanLabel('', '2026/12/03 10:00:00')).toBe('Dec 3')
    expect(notableDateSpanLabel('bad', 'also bad')).toBe('')
  })
})

describe('post href', () => {
  it('opens the post with from=notable and preserves site', () => {
    const href = notableEntryHref(base, post())
    expect(href).toBe(
      '#/blog/hinatazaka46/%E4%B8%8A%E6%9D%91_%E3%81%B2%E3%81%AA%E3%81%AE?post=72105&from=notable',
    )
    expect(parseBlogHash(href)).toMatchObject({
      kind: 'post',
      site: 'hinatazaka46',
      member: '上村_ひなの',
      post: 72105,
      from: 'notable',
    })
    expect(
      postBackHref({
        ...base,
        site: 'hinatazaka46',
        blogPost: 72105,
        blogMember: '上村_ひなの',
        blogPostFrom: 'notable',
      }),
    ).toBe('#/digest/hinatazaka46')
  })

  it('carries the Digest kind/month query through from=notable links and back hrefs', () => {
    const href = notableEntryHref(base, post(), {
      visibleKinds: ['live'],
      month: '2026-12',
    })
    expect(href).toBe(
      '#/blog/hinatazaka46/%E4%B8%8A%E6%9D%91_%E3%81%B2%E3%81%AA%E3%81%AE?post=72105&from=notable&kind=live&month=2026-12',
    )
    expect(parseBlogHash(href)).toMatchObject({
      kind: 'post',
      site: 'hinatazaka46',
      post: 72105,
      from: 'notable',
      notableKinds: ['live'],
      notableMonth: '2026-12',
    })
    expect(
      postBackHref({
        ...base,
        site: 'hinatazaka46',
        blogPost: 72105,
        blogMember: '上村_ひなの',
        blogPostFrom: 'notable',
        blogNotableKinds: ['live'],
        blogNotableMonth: '2026-12',
      }),
    ).toBe('#/digest/hinatazaka46?kind=live&month=2026-12')
    expect(
      postBackHref({
        ...base,
        site: 'hinatazaka46',
        blogPost: 72105,
        blogMember: '上村_ひなの',
        blogPostFrom: 'notable',
        blogNotableKinds: [],
        blogNotableMonth: null,
      }),
    ).toBe('#/digest/hinatazaka46?kind=none')
  })
})

describe('sanitize + filter + load', () => {
  const payload = {
    months: [
      {
        month: '2025-12',
        start: '2025-12-01',
        end: '2025-12-31',
        generated_at: '2026-01-02T00:00:00Z',
        storylines: [
          story({
            id: 'nogizaka46:10',
            site: 'nogizaka46',
            month: '2025-12',
            kind: 'milestone',
            posts: [post({ member_key: 'old', site: 'nogizaka46', post_id: '10', title: 'Old' })],
            key_posts: [keyPost({ member_key: 'old', site: 'nogizaka46', post_id: '10', title: 'Old' })],
            post_ids: ['10'],
            post_count: 1,
          }),
        ],
      },
      { month: 'bad', start: 'x', end: 'y', storylines: [story()] },
      {
        month: '2026/12',
        generated_at: '2026-12-31T00:00:00Z',
        storylines: [
          story(),
          story({
            id: 'sakurazaka46:99',
            site: 'sakurazaka46',
            kind: 'live',
            key_posts: [],
            posts: [post({ member_key: 'saku', site: 'sakurazaka46', post_id: '99', title: 'Sakura post' })],
            post_ids: ['99'],
            post_count: 1,
          }),
          { id: '', kind: 'solo', title: 'Broken id' },
        ],
      },
      {
        month: '2026-12',
        storylines: [story({ id: 'duplicate-month' })],
      },
    ],
    generated: { months: 99, storylines: 99, entries: 99, latest_at: 'ignored' },
  }

  it('drops malformed months/storylines/posts, trims titles, derives month bounds and generated', () => {
    const out = sanitizeNotablePayload(payload)
    expect(out.months.map((m) => m.month)).toEqual(['2026-12', '2025-12'])
    const dec = out.months[0]
    expect(dec.start).toBe('2026-12-01')
    expect(dec.end).toBe('2026-12-31')
    expect(dec.storylines.map((s) => s.id)).toEqual(['hinatazaka46:72105', 'sakurazaka46:99'])
    const hina = dec.storylines[0]
    expect(hina.title).toBe('19th Single Announced')
    expect(hina.significance).toBe('New single announcement')
    expect(hina.posts.map((p) => [p.post_id, p.title, p.attached])).toEqual([
      ['72105', 'New single', false],
      ['72106', null, true],
    ])
    expect(hina.key_posts[0]).toMatchObject({
      post_id: '72105',
      member_name: 'Hinano Kamimura',
      angle: 'Announced the single',
    })
    // missing key_posts falls back to the posts list
    const saka = dec.storylines[1]
    expect(saka.key_posts.map((k) => k.post_id)).toEqual(['99'])
    expect(notableTitleText(saka.posts[0].title)).toBe('Sakura post')
    expect(notableTitleText(hina.posts[1].title)).toBe('(Untitled)')
    // malformed post entries are dropped and duplicate story/month entries ignored
    expect(out.months).toHaveLength(2)
    expect(out.generated).toEqual({
      months: 2,
      storylines: 3,
      entries: 4,
      latest_at: '2026-12-31T00:00:00Z',
    })
    expect(sanitizeNotablePayload(null)).toEqual({
      months: [],
      generated: { months: 0, storylines: 0, entries: 0, latest_at: null },
    })
  })

  it('filters months by site and drops empty month groups', () => {
    const feed = sanitizeNotablePayload(payload)
    expect(filterNotableMonths(feed.months, null).map((m) => m.month)).toEqual(['2026-12', '2025-12'])
    expect(filterNotableMonths(feed.months, 'sakurazaka46').map((m) => m.month)).toEqual(['2026-12'])
    expect(filterNotableMonths(feed.months, 'sakurazaka46')[0].storylines.map((s) => s.id)).toEqual([
      'sakurazaka46:99',
    ])
    expect(filterNotableMonths(feed.months, 'nogizaka46').map((m) => m.month)).toEqual(['2025-12'])
    expect(filterNotableMonths(feed.months, 'hinatazaka46')[0].storylines.map((s) => s.id)).toEqual([
      'hinatazaka46:72105',
    ])
  })

  it('drops hidden kinds and any month left empty', () => {
    const feed = sanitizeNotablePayload(payload)
    const noRelease = filterNotableMonthsByKinds(feed.months, { release: true })
    expect(noRelease.map((m) => m.month)).toEqual(['2026-12', '2025-12'])
    expect(noRelease[0].storylines.map((s) => s.id)).toEqual(['sakurazaka46:99'])
    expect(noRelease[1].storylines.map((s) => s.id)).toEqual(['nogizaka46:10'])
    const none = filterNotableMonthsByKinds(feed.months, {
      release: true,
      live: true,
      milestone: true,
    })
    expect(none).toEqual([])
    expect(filterNotableMonthsByKinds(feed.months, {})).toHaveLength(2)
  })

  it('filters months to a visible kind subset (null = all, [] = none)', () => {
    const feed = sanitizeNotablePayload(payload)
    expect(filterNotableMonthsToKinds(feed.months, null)).toBe(feed.months)
    expect(filterNotableMonthsToKinds(feed.months, [])).toEqual([])
    const release = filterNotableMonthsToKinds(feed.months, ['release'])
    expect(release.map((m) => m.month)).toEqual(['2026-12'])
    expect(release[0].storylines.map((s) => s.id)).toEqual(['hinatazaka46:72105'])
    const extra = filterNotableMonthsToKinds(feed.months, ['milestone', 'live'])
    expect(extra.map((m) => m.month)).toEqual(['2026-12', '2025-12'])
    expect(extra.flatMap((m) => m.storylines.map((s) => s.id))).toEqual([
      'sakurazaka46:99',
      'nogizaka46:10',
    ])
  })

  it('derives the newest valid generated stamp for a set of site months', () => {
    const feed = sanitizeNotablePayload(payload)
    const base = feed.months[0]
    expect(
      latestNotableGenerated([
        { ...base, generated_at: '2026-01-02T00:00:00Z' },
        { ...base, generated_at: '2026-03-04T00:00:00Z' },
        { ...base, generated_at: null },
        { ...base, generated_at: 'not-a-date' },
      ]),
    ).toBe('2026-03-04T00:00:00Z')
    expect(latestNotableGenerated([])).toBeNull()
    expect(latestNotableGenerated([{ ...base, generated_at: undefined }])).toBeNull()
  })

  it('derives related posts as posts outside the key perspectives', () => {
    const feed = sanitizeNotablePayload(payload)
    const hina = feed.months[0].storylines[0]
    expect(relatedNotablePosts(hina).map((p) => p.post_id)).toEqual(['72106'])
  })

  it('loads site-scoped feeds and surfaces HTTP errors', async () => {
    expect(notableFeedUrl()).toBe('/api/digests/notable')
    expect(notableFeedUrl('nogizaka46')).toBe('/api/digests/notable?site=nogizaka46')
    const urls: string[] = []
    const f = vi.fn(async (url: string) => {
      urls.push(url)
      return new Response(JSON.stringify(payload), { status: 200 })
    })
    const out = await loadNotableFeed('sakurazaka46', f as unknown as typeof fetch)
    expect(urls).toEqual(['/api/digests/notable?site=sakurazaka46'])
    expect(out.months).toHaveLength(2)
    expect(notableFeedStamp(out)).toBe('2026-12-31T00:00:00Z')
    // legacy fetch-only form still fetches the unscoped endpoint for callers/tests
    const legacy = await loadNotableFeed(f as unknown as typeof fetch)
    expect(urls[1]).toBe('/api/digests/notable')
    expect(legacy.months).toHaveLength(2)
    const bad = vi.fn(async () => new Response('{}', { status: 503 }))
    await expect(loadNotableFeed('nogizaka46', bad as unknown as typeof fetch)).rejects.toThrow(
      /HTTP 503/,
    )
  })
})
