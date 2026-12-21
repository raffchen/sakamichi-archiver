// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { computeMemberStats, monthOf, normalizeMonth, shiftMonth } from './member-stats.mjs'

describe('month helpers', () => {
  it('normalizes YYYY/MM and YYYY-MM and rejects junk', () => {
    expect(normalizeMonth('2026/12')).toBe('2026-12')
    expect(normalizeMonth('2026-01')).toBe('2026-01')
    expect(normalizeMonth('2026/13')).toBeNull()
    expect(normalizeMonth('')).toBeNull()
    expect(monthOf('2026/11/02 10:00:00')).toBe('2026-11')
    expect(monthOf('nope')).toBeNull()
  })
  it('shifts across year boundaries', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftMonth('2025-12', 14)).toBe('2027-02')
    expect(shiftMonth('2026-12', -11)).toBe('2026-01')
    expect(shiftMonth('bad', -1)).toBeNull()
  })
})

const roster = [
  { slug: '上村_ひなの', roman: 'Hinano Kamimura', site: 'hinatazaka46' },
  { slug: '丹生_明里', roman: 'Akari Nibu', site: 'hinatazaka46' },
  { slug: '佐々木_美玲', roman: 'Mirei Sasaki', site: 'hinatazaka46' },
  { slug: '遠藤_光莉', roman: 'Hikari Endo', site: 'sakurazaka46' },
]

const post = (at, body = '', title = '') => ({ at, body, title, post_id: '1' })

describe('computeMemberStats', () => {
  const posts = [
    post('2019/05/01 10:00:00', '丹生明里ちゃんとごはん', 'おでかけ'),
    post('2019/06/01 10:00:00', '佐々木美玲ちゃんとお話し', ''),
    post('2019/06/15 10:00:00', '普通の日記', ''),
    post('2020/01/10 10:00:00', '新年の挨拶', ''),
    post('2020/02/01 10:00:00', '丹生 明里さんと映画を見た', ''),
    post('2020/02/10 10:00:00', '遠藤光莉ちゃんから連絡', ''),
    post('2020/02/20 10:00:00', 'ひなの自身について', ''),
  ]

  it('counts active span / cadence and anchors the recent window at as_of', () => {
    const s = computeMemberStats({
      posts,
      memberName: '上村 ひなの',
      memberKey: '上村_ひなの',
      site: 'hinatazaka46',
      roster,
      asOf: '2020-02',
      recentMonths: 12,
    })
    expect(s).toMatchObject({
      total_posts: 7,
      active_months: 4,
      first_month: '2019-05',
      last_month: '2020-02',
      posts_per_active_month_all_time: 1.8,
      as_of: '2020-02',
      recent_window: { months: 12, start: '2019-03', end: '2020-02' },
      recent_posts: 7,
      recent_active_months: 4,
      posts_per_active_month_recent: 1.8,
    })
  })

  it('limits co-mentioners to the recent window, same site, excluding self, top 5', () => {
    const s = computeMemberStats({
      posts,
      memberName: '上村 ひなの',
      memberKey: '上村_ひなの',
      site: 'hinatazaka46',
      roster,
      asOf: '2020-02',
      recentMonths: 2, // 2020-01..2020-02 → only Nibu/Endo/self in window
    })
    expect(s.recent_window).toEqual({ months: 2, start: '2020-01', end: '2020-02' })
    expect(s.recent_posts).toBe(4)
    expect(s.recent_active_months).toBe(2)
    expect(s.posts_per_active_month_recent).toBe(2)
    expect(s.top_co_mentioners).toEqual([
      { name: '丹生 明里', roman: 'Akari Nibu', posts: 1 },
    ])
    // Endo is another site -> filtered out; self mention not counted
    expect(s.top_co_mentioners.some((x) => x.name.includes('遠藤'))).toBe(false)
    expect(s.top_co_mentioners.some((x) => x.name.includes('上村'))).toBe(false)
  })

  it('counts whitespace-insensitive mentions per post and breaks ties by name', () => {
    const s = computeMemberStats({
      posts: [
        post('2026/01/01 00:00:00', '丹生明里 丹生明里 丹生明里'), // one post, not 3
        post('2026/01/02 00:00:00', '佐々木美玲'),
      ],
      memberName: '上村 ひなの',
      site: 'hinatazaka46',
      roster,
      asOf: '2026-01',
    })
    expect(s.top_co_mentioners).toEqual([
      { name: '丹生 明里', roman: 'Akari Nibu', posts: 1 },
      { name: '佐々木 美玲', roman: 'Mirei Sasaki', posts: 1 },
    ])
  })

  it('handles an empty corpus without NaN', () => {
    const s = computeMemberStats({ posts: [], roster, asOf: '2026-02' })
    expect(s.total_posts).toBe(0)
    expect(s.active_months).toBe(0)
    expect(s.first_month).toBeNull()
    expect(s.posts_per_active_month_all_time).toBe(0)
    expect(s.recent_posts).toBe(0)
    expect(s.posts_per_active_month_recent).toBe(0)
    expect(s.top_co_mentioners).toEqual([])
  })
})
