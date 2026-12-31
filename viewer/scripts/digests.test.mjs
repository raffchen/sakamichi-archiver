// @vitest-environment node
/* digests.mjs — pending selection (hash/prompt/src tier), generator
   orchestration (direct + map-reduce), one corrective retry, and the
   member-name guard. The model is faked at the call() boundary; schema /
   request-shape behavior is pinned in digest-llm.test.mjs. */
import { describe, expect, it } from 'vitest'
import { DIGEST_PROMPT_ID, DIGEST_SCHEMA, INSTR_NOTES, INSTR_REDUCE, NOTES_SCHEMA } from './digest-llm.mjs'
import { digestInputHash } from './db.mjs'
import {
  DigestGenerationError,
  buildRoster,
  checkDigestNames,
  createDigestGenerator,
  isDigestPending,
  selectPendingDigests,
} from './digests.mjs'

const roster = [
  { slug: '谷口_愛季', roman: 'Airi Taniguchi', site: 'nogizaka46' },
  { slug: '菅原_咲月', roman: 'Satsuki Sugawara', site: 'nogizaka46' },
  { slug: '浅井_恋乃未', roman: 'Konomi Asai', site: 'sakurazaka46' },
]

const post = (id, at, en, extra = {}) => ({
  post_id: String(id),
  at,
  title: 'Title',
  body_md5: `md5-${id}`,
  en,
  ...extra,
})

const bucket = (posts) => ({
  member_key: '谷口_愛季',
  month: '2026/01',
  site: 'nogizaka46',
  member_name: '谷口 愛季',
  post_count: posts.length,
  posts,
})

const goodDigest = (ids = ['101']) =>
  JSON.stringify({
    title: 'Tea and talks',
    summary: 'A quiet month.',
    bullets: [{ text: 'Shared something', post_ids: ids }],
    notable: [],
  })

const compact = (key, month, ids = ['1']) => ({
  member_key: key,
  month,
  site: 'nogizaka46',
  post_count: ids.length,
  posts: ids.map((id) => ({ post_id: id, at: `${month}/01 10:00:00`, title: `T${id}`, body_md5: `m${id}` })),
})

describe('selectPendingDigests', () => {
  const buckets = [compact('member_a', '2024/05'), compact('member_b', '2026/01'), compact('member_a', '2026/01'), compact('member_a', '2025/12')]

  it('returns all buckets when empty, open month first then newest closed months', () => {
    const out = selectPendingDigests({ buckets, src: 'e4b' })
    expect(out.map((j) => `${j.bucket.member_key}/${j.bucket.month}`)).toEqual([
      'member_a/2026/01',
      'member_b/2026/01',
      'member_a/2025/12',
      'member_a/2024/05',
    ])
    expect(out[0].hash).toBe(digestInputHash(buckets[2].posts))
  })

  it('skips satisfied rows, but reopens on prompt/hash/tier/force', () => {
    const b = buckets[2]
    const hash = digestInputHash(b.posts)
    const existing = [{ member_key: b.member_key, month: b.month, src: 'e4b', prompt: DIGEST_PROMPT_ID, input_hash: hash }]
    expect(selectPendingDigests({ buckets: [b], existing, src: 'e4b' })).toHaveLength(0)
    expect(selectPendingDigests({ buckets: [b], existing, src: 'e4b', force: true })).toHaveLength(1)
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], prompt: 'md-v0' }],
        src: 'e4b',
      }),
    ).toHaveLength(1)
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], src: 'e2b' }],
        src: 'e4b',
      }),
    ).toHaveLength(1)
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], src: 'e4b' }],
        src: 'e2b',
      }),
    ).toHaveLength(0)
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], src: 'gemma4' }],
        src: 'e4b',
      }),
    ).toHaveLength(0)
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], input_hash: 'old' }],
        src: 'e4b',
      }),
    ).toHaveLength(1)
    // Hosted fallback rows rank above gemma4 so a later gemma4 pass leaves them alone.
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], src: 'glm-5.3-flash' }],
        src: 'gemma4',
      }),
    ).toHaveLength(0)
    expect(
      selectPendingDigests({
        buckets: [b],
        existing: [{ ...existing[0], src: 'glm-5.3-flash' }],
        src: 'glm-5.3-flash',
      }),
    ).toHaveLength(0)
  })

  it('applies member/site/month filters and limit', () => {
    const all = selectPendingDigests({ buckets, src: 'e4b' })
    expect(selectPendingDigests({ buckets, src: 'e4b', member: ['member_a'] }).map((j) => j.bucket.member_key)).toEqual([
      'member_a',
      'member_a',
      'member_a',
    ])
    expect(selectPendingDigests({ buckets, src: 'e4b', site: 'nogizaka46' })).toHaveLength(4)
    expect(selectPendingDigests({ buckets, src: 'e4b', site: 'sakurazaka46' })).toHaveLength(0)
    const ranged = selectPendingDigests({ buckets, src: 'e4b', from: '2025/01', to: '2026-01' })
    expect(ranged.map((j) => `${j.bucket.member_key}/${j.bucket.month}`)).toEqual([
      'member_a/2026/01',
      'member_b/2026/01',
      'member_a/2025/12',
    ])
    expect(all).toHaveLength(4)
    expect(selectPendingDigests({ buckets, src: 'e4b', limit: 1 }).map((j) => j.bucket.month)).toEqual(['2026/01'])
  })

  it('reopens on partial-month churn: add, edit or remove a post', () => {
    const b = compact('member_a', '2026/01', ['1', '2'])
    const hash = digestInputHash(b.posts)
    const existing = [{ member_key: b.member_key, month: b.month, src: 'e4b', prompt: DIGEST_PROMPT_ID, input_hash: hash }]
    expect(selectPendingDigests({ buckets: [b], existing, src: 'e4b' })).toHaveLength(0)
    const added = { ...b, posts: [...b.posts, { post_id: '3', at: '2026/01/03 10:00:00', title: 'T3', body_md5: 'm3' }] }
    expect(selectPendingDigests({ buckets: [added], existing, src: 'e4b' })).toHaveLength(1)
    const edited = { ...b, posts: [{ ...b.posts[0], body_md5: 'changed' }, b.posts[1]] }
    expect(selectPendingDigests({ buckets: [edited], existing, src: 'e4b' })).toHaveLength(1)
    const removed = { ...b, posts: [b.posts[0]] }
    expect(selectPendingDigests({ buckets: [removed], existing, src: 'e4b' })).toHaveLength(1)
    // removing the whole bucket leaves no work (orphan row is ignored)
    expect(selectPendingDigests({ buckets: [], existing, src: 'e4b' })).toHaveLength(0)
  })

  it('isDigestPending exposes the same rule', () => {
    const row = { src: 'e4b', prompt: DIGEST_PROMPT_ID, input_hash: 'h' }
    expect(isDigestPending(null, 'h', { src: 'e4b' })).toBe(true)
    expect(isDigestPending(row, 'h', { src: 'e4b' })).toBe(false)
    expect(isDigestPending(row, 'h2', { src: 'e4b' })).toBe(true)
    expect(isDigestPending({ ...row, src: 'e2b' }, 'h', { src: 'e4b' })).toBe(true)
  })
})

describe('checkDigestNames', () => {
  it('flags ungrounded another-site names and allows source-grounded cross-site names', () => {
    expect(checkDigestNames('Konomi Asai stopped by', { sourceText: 'nothing', members: roster, site: 'nogizaka46' })).toEqual([
      { name: 'Konomi Asai', message: 'mentioned Konomi Asai from another site (sakurazaka46)' },
    ])
    // a post by a Nogizaka member may legitimately mention a Sakurazaka member
    expect(
      checkDigestNames('Kira Masumoto joined the trip', {
        sourceText: "Went to Ishigaki with Sakurazaka46's Kira Masumoto-chan",
        members: [...roster, { slug: 'sato_rika', roman: 'Kira Masumoto', site: 'sakurazaka46' }],
        site: 'nogizaka46',
      }),
    ).toEqual([])
    expect(
      checkDigestNames('Satsuki Sugawara wrote in', { sourceText: 'Airi Taniguchi wrote', members: roster, site: 'nogizaka46' }),
    ).toEqual([{ name: 'Satsuki Sugawara', message: 'mentioned Satsuki Sugawara, which does not appear in the posts' }])
    expect(
      checkDigestNames('Airi Taniguchi wrote in', { sourceText: 'airi  taniguchi wrote', members: roster, site: 'nogizaka46' }),
    ).toEqual([])
    expect(checkDigestNames('No names here', { sourceText: '', members: roster, site: 'nogizaka46' })).toEqual([])
  })
})

describe('buildRoster', () => {
  it('merges config members and the blog generation map, deduped by site+roman', () => {
    const roster = buildRoster({
      config: { members: { a: { site: 'nogizaka46', roman: 'Airi Taniguchi' }, b: { site: 'nogizaka46', roman: '' } } },
      generations: {
        nogizaka46: {
          1: { name: '谷口 愛季', roman: 'Airi Taniguchi' },
          2: { name: '生田 絵梨花', roman: 'Erika Ikuta' },
        },
        sakurazaka46: { 3: { name: '浅井 恋乃未', roman: 'Konomi Asai' } },
        nogizaka46relay: { 5: { name: '3期生', roman: '3rd Generation', relay: true } },
        hinatazaka46: { 4: { name: 'Relay', roman: '' } },
      },
    })
    expect(roster).toEqual([
      { slug: 'a', roman: 'Airi Taniguchi', site: 'nogizaka46' },
      { slug: '生田 絵梨花', roman: 'Erika Ikuta', site: 'nogizaka46' },
      { slug: '浅井 恋乃未', roman: 'Konomi Asai', site: 'sakurazaka46' },
    ])
  })
})

describe('createDigestGenerator', () => {
  it('generates a direct digest and returns the DB row fields', async () => {
    const calls = []
    const gen = createDigestGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members: roster,
      now: () => '2026-02-01T00:00:00.000Z',
      call: async (endpoint, messages, opts) => {
        calls.push({ endpoint, messages, opts })
        return goodDigest()
      },
    })
    const posts = [
      post('101', '2026/01/02 10:00:00', 'Airi Taniguchi wrote about tea.'),
      post('102', '2026/01/03 10:00:00', 'She talked to Satsuki Sugawara.'),
    ]
    const row = await gen.digestBucket(bucket(posts))
    expect(calls).toHaveLength(1)
    expect(calls[0].endpoint).toBe('http://x/v1/chat/completions')
    expect(calls[0].opts.schema).toBe(DIGEST_SCHEMA)
    expect(calls[0].opts.maxTokens).toBe(1800)
    expect(calls[0].messages[1].content).toContain('### post_id=101 | 2026/01/02 10:00:00')
    expect(row).toMatchObject({
      member_key: '谷口_愛季',
      month: '2026/01',
      post_count: 2,
      title: 'Tea and talks',
      summary: 'A quiet month.',
      bullets: [{ text: 'Shared something', post_ids: ['101'] }],
      notable: [],
      src: 'e4b',
      prompt: DIGEST_PROMPT_ID,
      input_hash: digestInputHash(posts),
      generated_at: '2026-02-01T00:00:00.000Z',
    })
  })

  it('retries once with corrective feedback on a bad citation', async () => {
    const calls = []
    const logs = []
    const gen = createDigestGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members: roster,
      log: (m) => logs.push(m),
      call: async (_e, messages, opts) => {
        calls.push({ messages, opts })
        return calls.length === 1 ? goodDigest(['999']) : goodDigest(['101'])
      },
    })
    const row = await gen.digestBucket(bucket([post('101', '2026/01/02 10:00:00', 'Airi Taniguchi wrote.')]))
    expect(calls).toHaveLength(2)
    expect(calls[1].opts.schema).toBe(DIGEST_SCHEMA)
    expect(calls[1].messages.at(-2)).toMatchObject({ role: 'assistant' })
    expect(calls[1].messages.at(-1).content).toMatch(/previous output was rejected/i)
    expect(calls[1].messages.at(-1).content).toMatch(/unknown post_id "999"/)
    expect(logs[0]).toMatch(/retrying once/)
    expect(row.bullets[0].post_ids).toEqual(['101'])
  })

  it('retries once on a wrong-site member name', async () => {
    const calls = []
    const gen = createDigestGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members: roster,
      call: async () => {
        calls.push(1)
        return calls.length === 1
          ? JSON.stringify({
              title: 'Tea',
              summary: 'Konomi Asai visited.',
              bullets: [{ text: 'x', post_ids: ['101'] }],
              notable: [],
            })
          : goodDigest(['101'])
      },
    })
    const row = await gen.digestBucket(bucket([post('101', '2026/01/02 10:00:00', 'Airi Taniguchi wrote.')]))
    expect(calls).toHaveLength(2)
    expect(row.summary).toBe('A quiet month.')
  })

  it('rejects after the single retry', async () => {
    let calls = 0
    const gen = createDigestGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members: roster,
      call: async () => {
        calls++
        return goodDigest(['nope'])
      },
    })
    await expect(
      gen.digestBucket(bucket([post('101', '2026/01/02 10:00:00', 'Airi Taniguchi wrote.')])),
    ).rejects.toBeInstanceOf(DigestGenerationError)
    expect(calls).toBe(2)
  })

  it('rejects an empty bucket', async () => {
    const gen = createDigestGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      call: async () => goodDigest(),
    })
    await expect(gen.digestBucket({ ...bucket([]), posts: [] })).rejects.toThrow(/no posts/)
  })

  it('runs the map-reduce plan for oversized buckets', async () => {
    const calls = []
    const noteIds = new Set()
    const gen = createDigestGenerator({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members: roster,
      chunkChars: 200,
      concurrency: 2,
      call: async (_endpoint, messages, opts) => {
        calls.push({ messages, opts })
        if (messages[0].content === INSTR_NOTES) {
          const ids = [...messages[1].content.matchAll(/### post_id=(\d+) \|/g)].map((m) => m[1])
          for (const id of ids) noteIds.add(id)
          expect(opts.schema).toBe(NOTES_SCHEMA)
          expect(opts.maxTokens).toBe(1400)
          return JSON.stringify({
            points: [{ text: `Notes for ${ids.join(',')}`, post_ids: ids }],
            notable: [],
          })
        }
        expect(messages[0].content).toBe(INSTR_REDUCE)
        expect(opts.schema).toBe(DIGEST_SCHEMA)
        const first = [...noteIds][0]
        return JSON.stringify({
          title: 'Big month',
          summary: 'Busy.',
          bullets: [{ text: 'Many things', post_ids: [first] }],
          notable: [],
        })
      },
    })
    const posts = [
      post('101', '2026/01/02 10:00:00', 'Airi Taniguchi wrote. ' + 'a'.repeat(160)),
      post('102', '2026/01/03 10:00:00', 'She wrote more. ' + 'b'.repeat(160)),
      post('103', '2026/01/04 10:00:00', 'And more. ' + 'c'.repeat(160)),
    ]
    const row = await gen.digestBucket(bucket(posts))
    expect(calls.length).toBeGreaterThan(2) // >=2 map chunks + reduce
    expect(calls.at(-1).messages[0].content).toBe(INSTR_REDUCE)
    expect(calls.at(-1).messages[1].content).toMatch(/## Part 1/)
    expect([...noteIds].length).toBeGreaterThan(1)
    expect(row.title).toBe('Big month')
    expect(row.post_count).toBe(3)
    expect(row.input_hash).toBe(digestInputHash(posts))
  })
})
