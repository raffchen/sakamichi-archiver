// @vitest-environment node
/* translate-llm.mjs — the server-side Gemma filler (search-db.md §3.2/§7.1).

   Two things matter here and are pinned deliberately:

   1. **Prompt parity with the off-box tool.** tools/gemma-translate.py wrote
      the 36 k-post backfill with these exact instructions; the filler must not
      drift into a different prompt, or the same model starts producing a
      differently-styled corpus. The test reads the python source and compares.
   2. **The guards that keep a small model honest**: window-leak retry,
      pre-romanization retry, the %%% placeholder, untranslated echoes, and
      long-post chunking. Each is a measured failure mode (§7.1), not a guess. */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INSTR_MSG,
  INSTR_POST,
  buildLlmFiller,
  hasEchoedSeparator,
  hasTranslatableJapanese,
  looksInvented,
  looksLeaked,
  looksLikeThinking,
  looksUntranslated,
  messageMessages,
  nameGlossary,
  postMessages,
  probeTranslator,
  repairPlaceholder,
  splitSentences,
  trimWindow,
} from './translate-llm.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PY = path.resolve(HERE, '../../tools/gemma-translate.py')

const members = [
  { slug: '谷口_愛季', roman: 'Airi Taniguchi' },
  { slug: '川﨑_桜', roman: 'Sakura Kawasaki' },
  { slug: '山川_宇衣', roman: 'Ui Yamakawa' },
]

const songs = [
  { title: 'Ichido Suki ni Natta Hito', sites: ['nogizaka46'], jp: ['一度好きになった人'] },
  { title: 'Henshuu', sites: ['nogizaka46'], jp: ['編集'] },
]

/** --- prompt parity ------------------------------------------------------ */
const pyConst = (name) => {
  const src = fs.readFileSync(PY, 'utf8')
  const m = src.match(new RegExp(`${name} = \\(([\\s\\S]*?)\\)\\n`))
  if (!m) throw new Error(`could not find ${name} in ${PY}`)
  return m[1]
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('"') || l.startsWith("'"))
    .map((l) => l.replace(/^[("']+/, '').replace(/["')]+$/, ''))
    .join('')
}

describe('prompt parity with tools/gemma-translate.py', () => {
  it('post instructions are byte-identical', () => {
    expect(INSTR_POST).toBe(pyConst('INSTR_POST'))
  })
  it('message instructions are byte-identical', () => {
    expect(INSTR_MSG).toBe(pyConst('INSTR_MSG'))
  })
})

/** --- prompt shape ------------------------------------------------------- */
describe('postMessages / messageMessages', () => {
  it('puts the title first, then a blank line, then the body, with no label other than Title:', () => {
    const [m] = postMessages({ title: 'ドキドキ', text: '本文です', slug: '谷口_愛季', members })
    expect(m.role).toBe('user')
    expect(m.content).toContain('---\nTitle: ドキドキ\n\n本文です')
    expect(m.content.startsWith(INSTR_POST)).toBe(true)
  })

  it('omits the Title line when the post has no title', () => {
    const [m] = postMessages({ title: '  ', text: '本文', slug: '谷口_愛季', members })
    expect(m.content).toContain('---\n本文')
    // (the instructions themselves mention the label they must not emit)
    expect(m.content.split('---\n')[1]).not.toContain('Title:')
  })

  it('carries the per-author glossary (author line + every member)', () => {
    const g = nameGlossary(members, '谷口_愛季')
    expect(g).toContain('The author is 谷口 愛季 = Airi Taniguchi')
    expect(g).toContain('川﨑 桜 = Sakura Kawasaki')
    expect(g).toContain('山川 宇衣 = Ui Yamakawa')
    // the author's own parts are named explicitly, others only in full
    expect(g).toContain('谷口 = Taniguchi, 愛季 = Airi')
    expect(g).not.toContain('川﨑 = Kawasaki')
  })

  it('scopes the glossary to the author’s site when members carry one', () => {
    const roster = [
      { slug: '菅原_咲月', roman: 'Satsuki Sugawara', site: 'nogizaka46' },
      { slug: '五百城_茉央', roman: 'Mao Ioki', site: 'nogizaka46' },
      { slug: '浅井_恋乃未', roman: 'Konomi Asai', site: 'sakurazaka46' },
    ]
    const g = nameGlossary(roster, '菅原_咲月')
    expect(g).toContain('The author is 菅原 咲月 = Satsuki Sugawara')
    expect(g).toContain('五百城 茉央 = Mao Ioki')
    expect(g).not.toContain('浅井 恋乃未')
    expect(g).not.toContain('Konomi Asai')
    const [sys] = messageMessages({ text: 'こんにちは', slug: '菅原_咲月', members: roster })
    expect(sys.content).not.toContain('Konomi Asai')
  })

  it('splits the message prompt into system instructions and a user window', () => {
    const msgs = messageMessages({
      text: 'たこ焼きもおいしかった',
      slug: '谷口_愛季',
      members,
      before: [{ text: '昨日も楽しかった' }],
      after: [{ type: 'picture', text: null }, { text: 'また行こうね' }],
    })
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user'])
    expect(msgs[0].content.startsWith(INSTR_MSG)).toBe(true)
    expect(msgs[1].content).toContain('[earlier] 昨日も楽しかった')
    expect(msgs[1].content).toContain('[later] [picture]')
    expect(msgs[1].content).toContain('[later] また行こうね')
    expect(msgs[1].content.endsWith('---\nたこ焼きもおいしかった')).toBe(true)
  })

  it('drops the role boundary when there is no window', () => {
    const msgs = messageMessages({ text: 'おつかれ〜', slug: '谷口_愛季', members })
    expect(msgs[1]).toEqual({ role: 'user', content: 'おつかれ〜' })
  })

  it('adds a canonical song-title glossary for detected Japanese titles only', () => {
    const [m] = postMessages({
      title: '',
      text: '「一度好きになった人」 MVが公開されました',
      slug: '谷口_愛季',
      members,
      songs,
    })
    expect(m.content).toContain('一度好きになった人 = Ichido Suki ni Natta Hito')
    expect(m.content).toContain('never translate or rephrase them')
    const [plain] = postMessages({ title: '', text: '動画を編集しました', slug: '谷口_愛季', members, songs })
    expect(plain.content).not.toContain('Song titles')
    const [msg] = messageMessages({ text: '編集のMV観た?', slug: '谷口_愛季', members, songs })
    expect(msg.content).toContain('編集 = Henshuu')
  })

  it('adds a canonical show-title glossary when Japanese show names appear', () => {
    const [m] = postMessages({
      title: 'お知らせ',
      text: 'TBSチャンネル1「乃木坂お試し中」の3代目MCになりました。',
      slug: '谷口_愛季',
      members,
    })
    expect(m.content).toContain('乃木坂お試し中 = Nogizaka Otameshichuu')
    expect(m.content).toContain('never translate, abbreviate or rephrase them')
    const [plain] = postMessages({ title: '', text: '今日は楽しかったです', slug: '谷口_愛季', members })
    expect(plain.content).not.toContain('Show titles')
  })
})

/** --- guards ------------------------------------------------------------- */
describe('guards', () => {
  it('flags a completion that swallowed the window', () => {
    expect(looksLeaked('a\nb\nc\nd', 'x')).toBe(true) // 4 lines vs 1 target line
    expect(looksLeaked('a\nb', 'x')).toBe(false) // one extra line is Gemma's licence
  })

  it('flags an echoed }---{ separator even when the line count looks fine', () => {
    /* the shape E2B produced on 2 of 19 production messages: the previous
       message's sentence, the prompt marker, then the real translation */
    expect(looksLeaked('What about the sailor uniform?\n\n---\nRadio with Mitsuki!', 'ラジオだー')).toBe(true)
    expect(looksLeaked('a\n----\nb', 'x')).toBe(true)
    expect(looksLeaked('a — b --- c', 'x')).toBe(false) // inline dashes are prose
    expect(hasEchoedSeparator('a\n---\nb')).toBe(true)
    expect(hasEchoedSeparator('a — b --- c')).toBe(false)
  })

  it('skips sources with no Japanese text, but keeps halfwidth katakana words', () => {
    expect(hasTranslatableJapanese('https://www.nhk.or.jp/kouhaku/?cid=x')).toBe(false)
    expect(hasTranslatableJapanese('156')).toBe(false)
    expect(hasTranslatableJapanese('✨✨✨')).toBe(false)
    expect(hasTranslatableJapanese('こんにちは')).toBe(true)
    expect(hasTranslatableJapanese('ｸﾋﾞｶﾞﾅｲ')).toBe(true)
    expect(hasTranslatableJapanese('(՞˶･֊･˶՞)')).toBe(false)
  })

  it('flags invented output for a non-Japanese source', () => {
    const url = 'https://www.nhk.or.jp/kouhaku/?cid=x'
    expect(looksInvented(url, url)).toBe(false)
    expect(looksInvented('---\n嘘\n---\nA lie', url)).toBe(true)
    expect(looksInvented('No neck', 'ｸﾋﾞｶﾞﾅｲ')).toBe(false) // has Japanese source
  })

  it('flags a thinking trace even though it is English', () => {
    expect(looksLikeThinking('The user wants me to translate a Japanese message…')).toBe(true)
    expect(looksLikeThinking('Analysis:\n- 青ねぎ = green onions')).toBe(true)
    expect(looksLikeThinking('Drafting the translation:\n"Green onions…"')).toBe(true)
    expect(looksLikeThinking('Green onions, white sesame, and kelp broth. This is it.')).toBe(false)
  })

  it('flags untranslated echoes but not names kept in kanji', () => {
    expect(looksUntranslated('昨日は楽しかったです', '昨日は楽しかったです')).toBe(true)
    expect(looksUntranslated('Yesterday was fun 昨日', '昨日は楽しかったです')).toBe(false)
    expect(looksUntranslated('♡', '♡')).toBe(false) // nothing Japanese to translate
  })

  it('restores an unambiguous leading/trailing %%% and refuses a mid-message one', () => {
    expect(repairPlaceholder('%%%ありがとう', 'Thanks')).toBe('%%% Thanks')
    expect(repairPlaceholder('ありがとう%%%', 'Thanks')).toBe('Thanks %%%')
    expect(repairPlaceholder('%%%ありがとう%%%', 'Thanks')).toBeNull()
    expect(repairPlaceholder('今日は%%%と', 'with %% today')).toBeNull()
    expect(repairPlaceholder('no placeholder', 'x')).toBe('x')
  })

  it('splits long posts at sentence boundaries and keeps every char', () => {
    const text = 'あ'.repeat(40) + '。' + 'い'.repeat(40) + '。' + 'う'.repeat(40) + '。'
    const parts = splitSentences(text, 50)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join('')).toBe(text)
    parts.forEach((p) => expect(p.length).toBeLessThanOrEqual(50))
  })

  it('trims the window nearest-first to the char budget', () => {
    const w = {
      before: [{ text: 'b1' }, { text: 'b2' }],
      after: [{ text: 'a1' }, { text: 'a2' }],
    }
    expect(trimWindow(w, 4)).toEqual({ before: [{ text: 'b2' }], after: [{ text: 'a1' }] })
    expect(trimWindow(w, 0)).toEqual({ before: [], after: [] })
  })
})

/** --- retry behaviour ---------------------------------------------------- */
const ok = (content) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })

describe('buildLlmFiller retries', () => {
  let calls
  let replies
  beforeEach(() => {
    calls = []
    replies = []
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push(JSON.parse(init.body))
      const next = replies.shift()
      if (next instanceof Error) throw next
      return next ?? ok('fallback')
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const mk = () => buildLlmFiller({ endpoint: 'http://x/v1/chat/completions', src: 'e2b', members })
  const post = { member_key: '谷口_愛季', post_id: '1', title: '題', body: '本文' }

  it('retries on the target alone when the window leaks into the completion', async () => {
    replies = [ok('one\ntwo\nthree\nfour'), ok('target only')]
    const f = mk()
    const r = await f.message(
      { slug: '谷口_愛季', msg_id: 7, text: 'ひとこと' },
      { before: [{ text: 'まえ' }], after: [] },
    )
    expect(r).toEqual({ en: 'target only', src: 'e2b' })
    expect(calls).toHaveLength(2)
    expect(calls[0].messages[1].content).toContain('[earlier] まえ')
    expect(calls[1].messages[1].content).not.toContain('[earlier]')
  })

  it('retries with the source pre-romanized when a name is missing', async () => {
    replies = [ok('The author writes.'), ok('Airi Taniguchi writes.')]
    const f = mk()
    const r = await f.post({ ...post, body: '谷口愛季が書きました' })
    expect(r.en).toBe('Airi Taniguchi writes.')
    expect(calls[1].messages[0].content).toContain('Airi Taniguchiが書きました')
    expect(calls[1].messages[0].content).not.toContain('谷口愛季が書きました')
  })

  it('retries with the source song title pre-romanized when a variant was translated', async () => {
    replies = [ok('The "Once I Fell For You" MV is out.'), ok('The "Ichido Suki ni Natta Hito" MV is out.')]
    const f = buildLlmFiller({ endpoint: 'http://x/v1/chat/completions', src: 'e2b', members, songs })
    const r = await f.post({ ...post, title: '', body: '「一度好きになった人」 MVが公開されました' })
    expect(r).toEqual({ en: 'The "Ichido Suki ni Natta Hito" MV is out.', src: 'e2b' })
    expect(calls).toHaveLength(2)
    expect(calls[0].messages.at(-1).content).toContain('一度好きになった人 = Ichido Suki ni Natta Hito')
    expect(calls[1].messages.at(-1).content).toContain('「Ichido Suki ni Natta Hito」 MVが公開されました')
    expect(calls[1].messages.at(-1).content).not.toContain('「一度好きになった人」')
  })

  it('only pre-romanizes contextual song occurrences, not ordinary words', async () => {
    replies = [ok('I edited the video.'), ok('I edited the video. The Henshuu MV is out.')]
    const f = buildLlmFiller({ endpoint: 'http://x/v1/chat/completions', src: 'e2b', members, songs })
    const r = await f.post({ ...post, title: '', body: '動画を編集しました。編集のMV観た?' })
    expect(r).not.toBeNull()
    expect(calls[1].messages.at(-1).content).toContain('動画を編集しました。HenshuuのMV観た?')
  })

  it('keeps a repaired placeholder row and refuses an unrecoverable one', async () => {
    replies = [ok('Thanks for today')]
    const f = mk()
    const r = await f.message({ slug: '谷口_愛季', msg_id: 8, text: '%%%ありがとう' }, {})
    expect(r.en).toBe('%%% Thanks for today')

    replies = [ok('today was fun'), ok('today was fun'), ok('today was fun')]
    const f2 = mk()
    expect(await f2.message({ slug: '谷口_愛季', msg_id: 9, text: '今日は%%%と' }, {})).toBeNull()
  })

  it('chunks a long post, title on the first part only', async () => {
    replies = [ok('part one'), ok('part two')]
    const f = buildLlmFiller({ endpoint: 'http://x/v1/chat/completions', src: 'e2b', members, maxChars: 40 })
    const body = 'あ'.repeat(30) + '。' + 'い'.repeat(30) + '。'
    const r = await f.post({ ...post, body })
    expect(r.en).toBe('part one\n\npart two')
    expect(calls).toHaveLength(2)
    expect(calls[0].messages[0].content.split('---\n')[1]).toContain('Title: 題')
    expect(calls[1].messages[0].content.split('---\n')[1]).not.toContain('Title:')
  })

  it('returns null instead of throwing when the endpoint is down', async () => {
    replies = [new Error('fetch failed'), new Error('fetch failed'), new Error('fetch failed')]
    const f = mk()
    expect(await f.post(post)).toBeNull()
    expect(f.stat.failed).toBe(1)
  })

  it('never sends thinking or sampling noise', async () => {
    replies = [ok('fine')]
    const f = mk()
    await f.post({ ...post, body: '本文' })
    expect(calls[0].temperature).toBe(0)
    expect(calls[0].chat_template_kwargs).toEqual({ enable_thinking: false })
  })

  it('rejects an echoed --- separator even with no context window', async () => {
    replies = [ok('---\n嘘の文\n---\nA made-up line')]
    const f = buildLlmFiller({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members,
      retries: 1,
    })
    expect(await f.message({ slug: '菅原_咲月', msg_id: 183503, text: 'こんにちは' }, {})).toBeNull()
    expect(f.stat.failed).toBe(1)
  })

  it('rejects an invented translation for a source with no Japanese', async () => {
    replies = [ok("I'm so happy I could watch the live stream! 😊")]
    const f = buildLlmFiller({
      endpoint: 'http://x/v1/chat/completions',
      src: 'e4b',
      members,
      retries: 1,
    })
    expect(
      await f.message(
        { slug: '大越_ひなの', msg_id: 183159, text: 'https://youtube.com/live/da-MhGLougA' },
        {},
      ),
    ).toBeNull()
    expect(f.stat.failed).toBe(1)
  })
})

describe('buildLlmFiller injected call transport', () => {
  it('routes completions through call instead of fetch and keeps the guards', async () => {
    const calls = []
    const f = buildLlmFiller({
      endpoint: 'http://unused/v1/chat/completions',
      src: 'glm-5.3-flash',
      members,
      retries: 1,
      call: async (messages, opts) => {
        calls.push({ messages, opts })
        return 'Airi Taniguchi writes.'
      },
    })
    const r = await f.post({ member_key: '谷口_愛季', post_id: '1', title: '', body: '谷口愛季が書きました' })
    expect(r).toEqual({ en: 'Airi Taniguchi writes.', src: 'glm-5.3-flash' })
    expect(calls).toHaveLength(1)
    expect(calls[0].opts).toMatchObject({ maxTokens: 3000, timeoutMs: 240000 })
    expect(calls[0].messages[0].content).toContain('Airi Taniguchi')
  })
})


describe('probeTranslator', () => {
  it('gives up quickly when nothing is listening', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const log = vi.fn()
    const t0 = Date.now()
    const ready = await probeTranslator('http://127.0.0.1:9/v1/chat/completions', log, {
      budgetMs: 300,
      everyMs: 50,
    })
    expect(ready).toBe(false)
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('not reachable'))
    vi.restoreAllMocks()
  })

  it('reports ready as soon as /health answers', async () => {
    const urls = []
    globalThis.fetch = vi.fn(async (url) => {
      urls.push(url)
      return new Response('{"status":"ok"}', { status: 200 })
    })
    expect(await probeTranslator('http://translate:8080/v1/chat/completions')).toBe(true)
    expect(urls[0]).toBe('http://translate:8080/health')
    vi.restoreAllMocks()
  })
})
