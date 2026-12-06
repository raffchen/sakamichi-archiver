import { describe, expect, it } from 'vitest'
import { blogPanel, blogMonth, blogRecent, rangeChart, sitePulse, stackedChart, BLOG_RANGES, type BlogSiteRow } from './blogStats'
import type { Archive, BlogMemberInfo, BlogStats } from './types'

/* BlogMemberInfo factory — most fields don't matter for the aggregation */
const bm = (o: Partial<BlogMemberInfo>): BlogMemberInfo => ({
  key: 'k',
  site: null,
  uuid: 'u',
  name: 'n',
  kana: null,
  roman: null,
  gen: null,
  gen_num: null,
  relay: false,
  graduated: false,
  count: 0,
  first: null,
  last: null,
  thumb: null,
  home: null,
  ...o,
})

const arch = (members: BlogMemberInfo[], stats?: BlogStats): Archive => ({
  generated_at: '2026-11-24T00:00:00Z',
  display_name: 't',
  sites: {
    nogizaka46: { name: '乃木坂46', roman: 'nogizaka46' },
    hinatazaka46: { name: '日向坂46', roman: 'hinatazaka46' },
  },
  totals: { messages: 0, media: 0 },
  members: [],
  blogs: { members, stats },
})

describe('blogMonth', () => {
  it('reads the site-local stamp digits as-is (Japan time, not converted)', () => {
    expect(blogMonth('2016/08/02 02:39:00')).toBe('Aug 2016')
    expect(blogMonth('2017/07/01 23:24:00')).toBe('Jul 2017')
    expect(blogMonth('garbage')).toBeNull()
    expect(blogMonth(null)).toBeNull()
  })
})

describe('stackedChart', () => {
  const row = (site: string, years: [string, number][]): BlogSiteRow => ({
    site,
    label: site,
    members: 1,
    graduated: 0,
    posts: years.reduce((a, [, n]) => a + n, 0),
    first: null,
    last: null,
    years,
  })

  it('stacks the per-site histograms into one bar per year, in row order', () => {
    const chart = stackedChart(
      [row('nogizaka46', [['2020', 10]]), row('sakurazaka46', [['2019', 4], ['2020', 6]]), row('hinatazaka46', [['2020', 30]])],
      null,
    )
    expect(chart).toEqual([
      { key: '2019', label: '2019', title: '2019', total: 4, segs: [{ site: 'sakurazaka46', n: 4 }] },
      { key: '2020', label: '2020', title: '2020', total: 46, segs: [{ site: 'nogizaka46', n: 10 }, { site: 'sakurazaka46', n: 6 }, { site: 'hinatazaka46', n: 30 }] },
    ])
  })

  it('a selected site yields single-segment bars in its own color scope', () => {
    const chart = stackedChart(
      [row('nogizaka46', [['2020', 10]]), row('hinatazaka46', [['2020', 30]])],
      'hinatazaka46',
    )
    expect(chart).toEqual([{ key: '2020', label: '2020', title: '2020', total: 30, segs: [{ site: 'hinatazaka46', n: 30 }] }])
  })

  it('a site with no posts that year contributes no segment', () => {
    const chart = stackedChart(
      [row('nogizaka46', [['2020', 0]]), row('hinatazaka46', [['2020', 5]])],
      null,
    )
    expect(chart[0].segs).toEqual([{ site: 'hinatazaka46', n: 5 }])
  })
})

describe('blogPanel', () => {
  it('returns null for an archive with no blog directory', () => {
    expect(blogPanel(arch([]))).toBeNull()
  })

  it('aggregates totals, the graduated split and kept posts', () => {
    const p = blogPanel(
      arch(
        [
          bm({ key: 'a', site: 'nogizaka46', count: 100, graduated: false, first: '2020/01/01 10:00:00', last: '2026/11/20 21:00:00' }),
          bm({ key: 'b', site: 'nogizaka46', count: 5, graduated: true, first: '2017/07/01 00:00:00', last: '2021/12/31 23:00:00' }),
          bm({ key: 'c', site: 'hinatazaka46', count: 200, graduated: true, first: '2016/08/02 00:00:00', last: '2024/04/05 10:00:00' }),
        ],
        { years: { '2020': 10, '2016': 20 }, siteYears: { nogizaka46: { '2020': 10 } }, busiestDay: { date: '2025/12/31', count: 74 }, images: { files: 11, bytes: 2_000_000_000 } },
      ),
    )!
    expect(p.posts).toBe(305)
    expect(p.members).toBe(3)
    expect(p.graduated).toBe(2)
    expect(p.graduatedPosts).toBe(205)
    expect(p.first).toBe('2016/08/02 00:00:00')
    expect(p.last).toBe('2026/11/20 21:00:00')
    expect(p.top?.key).toBe('c')
    /* years sort oldest → newest */
    expect(p.years).toEqual([['2016', 20], ['2020', 10]])
    /* rows carry their own per-site histogram (missing site → empty) */
    expect(p.rows.find((r) => r.site === 'nogizaka46')!.years).toEqual([['2020', 10]])
    expect(p.rows.find((r) => r.site === 'hinatazaka46')!.years).toEqual([])
    expect(p.busiestDay).toEqual({ date: '2025/12/31', count: 74 })
    expect(p.images).toEqual({ files: 11, bytes: 2_000_000_000 })
  })

  it('builds one row per site with that site\'s span', () => {
    const p = blogPanel(
      arch(
        [
          bm({ key: 'a', site: 'nogizaka46', count: 10, first: '2017/07/01 00:00:00', last: '2026/11/20 21:00:00' }),
          bm({ key: 'b', site: 'nogizaka46', count: 20, first: '2018/01/01 00:00:00', last: '2026/11/01 00:00:00' }),
          bm({ key: 'c', site: 'hinatazaka46', count: 30, first: '2016/08/02 00:00:00', last: '2026/11/21 13:00:00' }),
        ],
      ),
    )!
    expect(p.rows.map((r) => [r.site, r.members, r.posts, r.first, r.last])).toEqual([
      ['nogizaka46', 2, 30, '2017/07/01 00:00:00', '2026/11/20 21:00:00'],
      ['hinatazaka46', 1, 30, '2016/08/02 00:00:00', '2026/11/21 13:00:00'],
    ])
    expect(p.rows[0].label).toBe('乃木坂46')
  })

  it('counts members active within 30 days of the index build (JST offsets pinned)', () => {
    const members = [
      /* 2026/11/23 23:00 UTC — 1h before generated_at: active */
      bm({ key: 'a', site: 'nogizaka46', count: 1, last: '2026/11/24 08:00:00' }),
      /* 2026/10/31 23:00 UTC — 24 days: still active */
      bm({ key: 'b', site: 'nogizaka46', count: 1, last: '2026/11/01 08:00:00' }),
      /* ~54 days before generated_at: outside the window */
      bm({ key: 'c', site: 'hinatazaka46', count: 1, last: '2026/10/01 08:00:00' }),
      /* never posted */
      bm({ key: 'd', site: 'hinatazaka46', count: 0 }),
    ]
    expect(blogPanel(arch(members))!.active30).toBe(2)
  })

  it('degrades gracefully when the index predates blogs.stats', () => {
    const p = blogPanel(arch([bm({ key: 'a', site: 'nogizaka46', count: 7 })]))!
    expect(p.posts).toBe(7)
    expect(p.years).toEqual([])
    expect(p.busiestDay).toBeNull()
    expect(p.images).toBeNull()
  })
})

/* one fixture for every range assertion: the windows end at 2026/12/05, so
   1M starts 2026/11/06, 6M 2026/06/07 and 1Y 2025/12/06 (30/182/365 days,
   inclusive). The '' keys are legacy flat-tree members/posts — counted in the
   global numbers, never in a site row or chart segment. */
const recentArch = (): Archive => {
  const members = [
    bm({ key: 'u1', uuid: 'u1', site: 'nogizaka46', name: 'Yamada', count: 5, first: '2025/12/15 10:00:00', last: '2026/11/20 10:00:00' }),
    bm({ key: 'u2', uuid: 'u2', site: 'nogizaka46', name: 'Sato', count: 2, graduated: true, first: '2026/10/01 10:00:00', last: '2026/10/01 12:00:00' }),
    bm({ key: 'u3', uuid: 'u3', site: 'hinatazaka46', name: 'Kato', count: 6, first: '2026/12/01 10:00:00', last: '2026/12/01 12:00:00' }),
  ]
  return arch(members, {
    years: { '2025': 1, '2026': 15 },
    siteYears: { nogizaka46: { '2025': 1, '2026': 6 }, hinatazaka46: { '2026': 6 } },
    busiestDay: { date: '2026/12/01', count: 6 },
    siteBusiestDay: {
      nogizaka46: { date: '2026/11/20', count: 4 },
      hinatazaka46: { date: '2026/12/01', count: 6 },
    },
    images: { files: 99, bytes: 999 },
    recent: {
      end: '2026/12/05',
      siteDays: {
        nogizaka46: [['2025/12/15', 1], ['2026/10/01', 2], ['2026/11/20', 4]],
        hinatazaka46: [['2026/12/01', 6]],
        '': [['2026/11/25', 3]],
      },
      members: {
        'nogizaka46/u1': { m1: 4, m6: 4, y1: 5 },
        'nogizaka46/u2': { m6: 2, y1: 2 },
        'hinatazaka46/u3': { m1: 6, m6: 6, y1: 6 },
        '/u9': { m6: 3, y1: 3 },
      },
      images: {
        m1: { files: 3, bytes: 300 },
        m6: { files: 12, bytes: 1200 },
        y1: { files: 20, bytes: 2000 },
      },
    },
  })
}

describe('blogRecent', () => {
  it('scopes every stat to the 1M window and keeps legacy posts global-only', () => {
    const r = blogRecent(recentArch(), '1m', null)!
    expect(r.posts).toBe(13) // 4 + 6 + 3 legacy
    expect(r.members).toBe(2)
    expect(r.graduated).toBe(0)
    expect(r.graduatedPosts).toBe(0)
    expect(r.first).toBe('2026/11/20')
    expect(r.last).toBe('2026/12/01')
    expect(r.busiestDay).toEqual({ date: '2026/12/01', count: 6 })
    expect(r.top).toEqual({ name: 'Kato', count: 6, graduated: false })
    expect(r.images).toEqual({ files: 3, bytes: 300 })
    expect(r.period).toBe('6 Nov – 5 Dec 2026')
    expect(r.title).toBe('last 30 days')
    /* the pulse's newest-post line: the archive's newest stamp, in-window */
    expect(r.newest).toBe('2026/12/01 12:00:00')
    expect(r.pulseMembers).toBe(2)
    expect(r.unit).toBe('day')
    expect(r.labelEvery).toBe(7)
    expect(r.rows.map((x) => [x.site, x.members, x.posts, x.first])).toEqual([
      ['nogizaka46', 1, 4, '2026/11/20'],
      ['hinatazaka46', 1, 6, '2026/12/01'],
    ])
    /* the chart omits the legacy '' site (no row/color) but keeps 30 days */
    expect(r.chart).toHaveLength(30)
    expect(r.chart.reduce((a, b) => a + b.total, 0)).toBe(10)
    expect(r.chart[14]).toMatchObject({ key: '2026/11/20', label: '20 Nov', total: 4 })
    expect(r.chart[25]).toMatchObject({ total: 6, segs: [{ site: 'hinatazaka46', n: 6 }] })
    expect(r.chart[29]).toMatchObject({ key: '2026/12/05', total: 0, segs: [] })
  })

  it('rolls up 6M as weeks and keeps the graduated split', () => {
    const r = blogRecent(recentArch(), '6m', null)!
    expect(r.posts).toBe(15) // adds u2's two posts
    expect(r.members).toBe(4) // both sites + the legacy member
    expect(r.graduated).toBe(1)
    expect(r.graduatedPosts).toBe(2)
    expect(r.top).toEqual({ name: 'Kato', count: 6, graduated: false })
    expect(r.period).toBe('7 Jun – 5 Dec 2026')
    expect(r.unit).toBe('week')
    expect(r.chart).toHaveLength(26)
    expect(r.chart.reduce((a, b) => a + b.total, 0)).toBe(12)
  })

  it('rolls up 1Y as calendar months, with partial edge months', () => {
    const r = blogRecent(recentArch(), '1y', null)!
    expect(r.posts).toBe(16)
    expect(r.first).toBe('2025/12/15')
    expect(r.period).toBe('6 Dec 2025 – 5 Dec 2026')
    expect(r.unit).toBe('month')
    expect(r.chart).toHaveLength(13) // partial Dec '25 … partial Dec '26
    expect(r.chart[0]).toMatchObject({ key: '2025-12', label: 'Dec', title: '6 Dec – 31 Dec 2025' })
    expect(r.chart.at(-1)).toMatchObject({ key: '2026-12', label: 'Dec', title: '1 Dec – 5 Dec 2026', total: 6 })
    expect(r.chart.reduce((a, b) => a + b.total, 0)).toBe(13)
    /* nogi's 2025/12/15 post sits in the first partial month */
    expect(r.chart[0].total).toBe(1)
  })

  it('filters the chart and the pulse stats to one site', () => {
    const r = blogRecent(recentArch(), '1m', 'hinatazaka46')!
    expect(r.chart.every((b) => b.segs.every((s) => s.site === 'hinatazaka46'))).toBe(true)
    expect(r.chart.reduce((a, b) => a + b.total, 0)).toBe(6)
    /* header totals stay archive-wide; only busiest day + most active move */
    expect(r.posts).toBe(13)
    expect(r.busiestDay).toEqual({ date: '2026/12/01', count: 6 })
    expect(r.top).toEqual({ name: 'Kato', count: 6, graduated: false })
    expect(r.newest).toBe('2026/12/01 12:00:00')
    expect(r.pulseMembers).toBe(1)

    const n = blogRecent(recentArch(), '1m', 'nogizaka46')!
    expect(n.busiestDay).toEqual({ date: '2026/11/20', count: 4 })
    expect(n.top).toEqual({ name: 'Yamada', count: 4, graduated: false })
    expect(n.newest).toBe('2026/11/20 10:00:00')
    expect(n.pulseMembers).toBe(1)

    /* a site with no posts in the window has no pulse stats at all */
    const none = blogRecent(recentArch(), '1m', 'sakurazaka46')!
    expect(none.busiestDay).toBeNull()
    expect(none.top).toBeNull()
    expect(none.newest).toBeNull()
    expect(none.pulseMembers).toBe(0)
  })

  it('has no view for all time or an index without recent stats', () => {
    expect(blogRecent(recentArch(), 'all', null)).toBeNull()
    expect(blogRecent(arch([bm({ site: 'nogizaka46', count: 1 })]), '1m', null)).toBeNull()
  })

  it('exposes the selector metadata and empty windows as zero bars', () => {
    expect(BLOG_RANGES.map((r) => r.id)).toEqual(['1m', '6m', '1y', 'all'])
    const empty = arch([bm({ site: 'nogizaka46', count: 1 })], {
      years: {},
      siteYears: {},
      busiestDay: null,
      images: { files: 0, bytes: 0 },
      recent: { end: '2026/12/05', siteDays: {}, members: {}, images: { m1: { files: 0, bytes: 0 }, m6: { files: 0, bytes: 0 }, y1: { files: 0, bytes: 0 } } },
    })
    const r = blogRecent(empty, '1m', null)!
    expect(r.posts).toBe(0)
    expect(r.top).toBeNull()
    expect(r.newest).toBeNull()
    expect(r.pulseMembers).toBe(0)
    expect(r.chart).toHaveLength(30)
    expect(r.chart.every((b) => b.total === 0)).toBe(true)
  })
})

describe('sitePulse', () => {
  it('scopes the all-time pulse stats to one site', () => {
    expect(sitePulse(recentArch(), 'hinatazaka46')).toEqual({
      busiestDay: { date: '2026/12/01', count: 6 },
      top: expect.objectContaining({ uuid: 'u3', name: 'Kato', count: 6 }),
      last: '2026/12/01 12:00:00',
      active30: 1,
    })
    expect(sitePulse(recentArch(), 'nogizaka46')).toEqual({
      busiestDay: { date: '2026/11/20', count: 4 },
      top: expect.objectContaining({ uuid: 'u1', name: 'Yamada', count: 5 }),
      last: '2026/11/20 10:00:00',
      /* u2's newest post is ~54 days before generated_at */
      active30: 1,
    })
    expect(sitePulse(recentArch(), 'sakurazaka46')).toEqual({
      busiestDay: null,
      top: null,
      last: null,
      active30: 0,
    })
  })

  it('tolerates an index without per-site busiest days', () => {
    const a = arch([bm({ site: 'nogizaka46', uuid: 'u1', count: 3, last: '2026/11/20 10:00:00' })])
    expect(sitePulse(a, 'nogizaka46')).toEqual({
      busiestDay: null,
      top: expect.objectContaining({ uuid: 'u1' }),
      last: '2026/11/20 10:00:00',
      active30: 1,
    })
  })
})

describe('rangeChart', () => {
  it('returns nothing without recent stats', () => {
    expect(rangeChart(undefined, [], null, '1m')).toEqual([])
  })
})
