import type { Archive, BlogEntry, Msg } from '../../src/lib/types'

/* A tiny, deterministic archive for the browser tests. It deliberately keeps
   one member with every media kind used by the thread/gallery/lightbox so the
   scans exercise those screens without the real 15 GB media tree. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII='

const messages: Msg[] = [
  {
    id: 1,
    type: 'text',
    at: '2026-11-01T10:00:00Z',
    updated: '2026-11-01T10:00:00Z',
    text: 'こんにちは、テストです。',
    silent: false,
    fav: false,
    mime: null,
    file: null,
    thumb: null,
    poster: null,
    ratio: null,
    dur: null,
    missing: false,
  },
  {
    id: 2,
    type: 'picture',
    at: '2026-11-02T10:00:00Z',
    updated: '2026-11-02T10:00:00Z',
    text: '写真です',
    silent: false,
    fav: false,
    mime: 'image/png',
    file: PNG,
    thumb: PNG,
    poster: null,
    ratio: 1,
    dur: null,
    missing: false,
  },
  {
    id: 3,
    type: 'text',
    at: '2026-11-03T10:00:00Z',
    updated: '2026-11-03T10:00:00Z',
    text: 'またね',
    silent: false,
    fav: false,
    mime: null,
    file: null,
    thumb: null,
    poster: null,
    ratio: null,
    dur: null,
    missing: false,
  },
]

export const archive: Archive = {
  generated_at: '2026-11-03T12:00:00Z',
  display_name: 'test',
  sites: {
    nogizaka46: {
      name: '乃木坂46',
      roman: 'Nogizaka46',
      official: 'https://www.nogizaka46.com/',
      news: 'https://www.nogizaka46.com/news/?dy={dy}',
    },
    sakurazaka46: {
      name: '櫻坂46',
      roman: 'Sakurazaka46',
      official: 'https://sakurazaka46.com/',
      news: 'https://sakurazaka46.com/news/?dy={dy}',
    },
  },
  totals: { messages: 3, media: 1 },
  members: [
    {
      slug: 'test-member',
      name: 'テスト 花',
      roman: 'Hana Test',
      site: 'nogizaka46',
      group_id: null,
      member_id: null,
      home: null,
      avatar: null,
      first: messages[0]!.at,
      last: messages[2]!.at,
      counts: { text: 2, picture: 1 },
      message_count: 3,
      media_count: 1,
      missing: 0,
      source: 'test',
      messages,
    },
  ],
  blogs: {
    members: [
      {
        key: 'test-member',
        site: 'nogizaka46',
        uuid: 'blog-test-member',
        name: 'テスト 花',
        kana: 'てすと はな',
        roman: 'Hana Test',
        gen: '1期生',
        gen_num: 1,
        relay: false,
        graduated: false,
        count: 2,
        first: '2026/11/01 10:00:00',
        last: '2026/11/02 10:00:00',
        thumb: null,
        home: null,
      },
      {
        key: 'sakura-member',
        site: 'sakurazaka46',
        uuid: 'blog-sakura-member',
        name: '桜 花',
        kana: null,
        roman: null,
        gen: '1期生',
        gen_num: 1,
        relay: false,
        graduated: false,
        count: 0,
        first: null,
        last: null,
        thumb: null,
        home: null,
      },
    ],
    /* the Info panel's timescale selector needs stats.recent; keep it tiny
       but internally consistent (two posts, both in every window) */
    stats: {
      years: { '2026': 2 },
      siteYears: { nogizaka46: { '2026': 2 }, sakurazaka46: {} },
      busiestDay: { date: '2026/11/02', count: 1 },
      siteBusiestDay: {
        nogizaka46: { date: '2026/11/02', count: 1 },
        sakurazaka46: null,
      },
      images: { files: 0, bytes: 0 },
      recent: {
        end: '2026/11/02',
        siteDays: { nogizaka46: [['2026/11/01', 1], ['2026/11/02', 1]] },
        members: { 'nogizaka46/blog-test-member': { m1: 2, m6: 2, y1: 2 } },
        images: {
          m1: { files: 0, bytes: 0 },
          m6: { files: 0, bytes: 0 },
          y1: { files: 0, bytes: 0 },
        },
      },
    },
  },
}

export const blogEntries: BlogEntry[] = [
  {
    id: '1',
    title: 'はじめまして',
    creator: 'テスト 花',
    at: '2026/11/01 10:00:00',
    link: null,
    thumbnail: null,
    thumb: null,
    content: '<p>こんにちは。ブログの本文です。</p>',
    lead: 'こんにちは。ブログの本文です。',
  },
  {
    id: '2',
    title: '今日の出来事',
    creator: 'テスト 花',
    at: '2026/11/02 10:00:00',
    link: null,
    thumbnail: null,
    thumb: null,
    content: '<p>今日も元気です。</p>',
    lead: '今日も元気です。',
  },
]

export const feedPosts = [
  {
    key: 'test-member',
    member: 'テスト 花',
    id: '1',
    title: blogEntries[0]!.title,
    at: blogEntries[0]!.at,
    thumbnail: null,
    thumb: null,
    lead: blogEntries[0]!.lead,
  },
  {
    key: 'test-member',
    member: 'テスト 花',
    id: '2',
    title: blogEntries[1]!.title,
    at: blogEntries[1]!.at,
    thumbnail: null,
    thumb: null,
    lead: blogEntries[1]!.lead,
  },
]

export const searchHits = [
  {
    type: 'message' as const,
    slug: 'test-member',
    id: 1,
    member: 'テスト 花',
    at: messages[0]!.at,
    mtype: 'text',
    site: 'nogizaka46',
    avatar: null,
    snippet: 'こんにちは、テストです。',
  },
]

/* the thread's per-message translation payload (/api/translations/<slug>) */
/* the member digest payload (/api/digests/member/<key>): one month with a
   bullet citation and a notable entry, matching the two fixture posts */
export const memberDigests = {
  card: {
    as_of: '2026-11',
    stats: {
      total_posts: 2,
      active_months: 2,
      first_month: '2026-10',
      last_month: '2026-11',
      posts_per_active_month_all_time: 1,
    },
    src: 'e4b',
    prompt: 'card-v2',
    generated_at: '2026-11-30T00:00:00Z',
    sections: {
      themes: [
        { text: 'Music and events', evidence: ['1'], class: 'current', first_seen: '2026-11', last_seen: '2026-11' },
        { text: 'Old hobby', evidence: ['2'], class: 'current', first_seen: '2024-03', last_seen: '2024-03' },
      ],
      milestones: [
        { text: 'Joined the group', evidence: ['2'], class: 'timeless', first_seen: '2024-03', last_seen: '2024-03' },
      ],
    },
  },
  facts: {
    birthdate: '2004-04-12',
    birthplace: 'Tokyo, Japan',
    height_cm: 160,
    blood_type: 'A',
    generation: '1st Generation',
    joined: '2024-01-01',
    groups: ['Nogizaka46'],
    agency: 'Test Agency',
    nicknames: ['Hana'],
    singles_a_sides: [
      { title: 'Test Single', role: 'Center' },
      { title: 'Second Single', role: null },
    ],
    source: 'akb48.fandom.com',
    source_rev: 12,
    fetched_at: '2026-12-01T00:00:00Z',
  },
  months: [
    {
      month: '2026-11',
      post_count: 2,
      title: 'November reflections',
      summary: 'Hana shared a greeting and a photo update.',
      bullets: [
        { text: 'Hana wrote a greeting.', post_ids: ['1'] },
        { text: 'She shared a photo update.', post_ids: ['2'] },
      ],
      notable: [{ post_id: '2', kind: 'announcement', blurb: 'Hana announced a photo update.' }],
      src: 'e4b',
      prompt: 'md-v1',
      generated_at: '2026-11-30T00:00:00Z',
    },
  ],
  generated: {
    count: 1,
    newest_month: '2026-11',
    oldest_month: '2026-11',
    latest_at: '2026-11-30T00:00:00Z',
  },
}

export const translations = {
  slug: 'test-member',
  translations: {
    '1': { en: 'Hello, this is a test.', src: 'gemma4' },
    '2': { en: 'It is a photo.', src: 'fugumt' },
    '3': { en: 'See you.', src: 'gemma4' },
  } as Record<string, { en: string; src: string }>,
}

/* global group Digest feed (/api/digests/notable): one December Nogizaka
   storyline (key post + related post) and one November Sakurazaka storyline
   (site filter coverage) */
export const notableFeed = {
  months: [
    {
      month: '2026-12',
      start: '2026-12-01',
      end: '2026-12-31',
      generated_at: '2026-12-07T00:00:00Z',
      storylines: [
        {
          id: 'nogizaka46:1',
          site: 'nogizaka46',
          month: '2026-12',
          kind: 'live',
          title: 'Nogizaka46 Selected for Kohaku Uta Gassen',
          summary: 'Nogizaka46 was selected to perform at the Kohaku Uta Gassen.',
          significance: 'Kohaku selection',
          anchor_post_id: '1',
          anchor_at: '2026/12/01 10:00:00',
          first_at: '2026/12/01 10:00:00',
          last_at: '2026/12/02 10:00:00',
          date_range: { start: '2026/12/01 10:00:00', end: '2026/12/02 10:00:00' },
          post_count: 2,
          post_ids: ['1', '2'],
          key_posts: [
            {
              post_id: '1',
              member_key: 'test-member',
              member_name: 'Hana Test',
              angle: 'Shared the news',
              site: 'nogizaka46',
              at: '2026/12/01 10:00:00',
              title: 'はじめまして',
            },
          ],
          posts: [
            {
              post_id: '1',
              member_key: 'test-member',
              member_name: 'Hana Test',
              site: 'nogizaka46',
              at: '2026/12/01 10:00:00',
              title: 'はじめまして',
              angle: 'Shared the news',
              attached: false,
            },
            {
              post_id: '2',
              member_key: 'test-member',
              member_name: 'Hana Test',
              site: 'nogizaka46',
              at: '2026/12/02 10:00:00',
              title: '今日の出来事',
              angle: 'Reacted',
              attached: true,
            },
          ],
        },
      ],
    },
    {
      month: '2026-11',
      start: '2026-11-01',
      end: '2026-11-30',
      generated_at: '2026-11-30T00:00:00Z',
      storylines: [
        {
          id: 'sakurazaka46:99',
          site: 'sakurazaka46',
          month: '2026-11',
          kind: 'milestone',
          title: 'Sakurazaka46 6th Anniversary Live',
          summary: 'Sakurazaka46 celebrated its 6th anniversary live.',
          significance: 'Group anniversary',
          anchor_post_id: '99',
          anchor_at: '2026/11/25 10:00:00',
          first_at: '2026/11/25 10:00:00',
          last_at: '2026/11/25 10:00:00',
          date_range: { start: '2026/11/25 10:00:00', end: '2026/11/25 10:00:00' },
          post_count: 1,
          post_ids: ['99'],
          key_posts: [
            {
              post_id: '99',
              member_key: 'sakura-member',
              member_name: 'Sakura Test',
              angle: 'Performed',
              site: 'sakurazaka46',
              at: '2026/11/25 10:00:00',
              title: 'Sakura post',
            },
          ],
          posts: [
            {
              post_id: '99',
              member_key: 'sakura-member',
              member_name: 'Sakura Test',
              site: 'sakurazaka46',
              at: '2026/11/25 10:00:00',
              title: 'Sakura post',
              angle: 'Performed',
              attached: false,
            },
          ],
        },
      ],
    },
  ],
  generated: { months: 2, storylines: 2, entries: 3, latest_at: '2026-12-07T00:00:00Z' },
}
