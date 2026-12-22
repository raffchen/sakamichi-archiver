// @vitest-environment node
/* Canonical song roster + contextual detection/guards. */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  canonicalSongsInText,
  canonicalizeJapaneseSongTitles,
  findSongSpans,
  findSongsInJapanese,
  loadSongRoster,
  missingSongTitles,
  normalizeSongRoster,
  romanizeDetectedSongs,
  songGlossary,
  songTitlesHint,
} from './songs.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const songs = loadSongRoster()

describe('committed wiki song roster', () => {
  it('has canonical page titles without (Song), Japanese aliases and examples', () => {
    expect(songs.length).toBeGreaterThan(600)
    expect(songs.some((s) => s.title.endsWith('(Song)'))).toBe(false)
    const ichido = songs.find((s) => s.title === 'Ichido Suki ni Natta Hito')
    expect(ichido).toMatchObject({ sites: ['nogizaka46'], jp: ['一度好きになった人'] })
    const henshuu = songs.find((s) => s.title === 'Henshuu')
    expect(henshuu).toMatchObject({ sites: ['nogizaka46'], jp: ['編集'] })
    // Page title is the canonical romanization, not the English wiki title.
    expect(henshuu.title).toBe('Henshuu')
    expect(songs.some((s) => s.title === 'Compilation')).toBe(false)
    // page with (Song) disambiguator resolves to the bare title
    expect(songs.find((s) => s.title === 'Kimi Loss')).toBeTruthy()
    expect(songs.find((s) => s.title === 'Actually...')).toBeTruthy()
  })

  it('normalizes/dedupes a roster', () => {
    expect(
      normalizeSongRoster({
        songs: [
          { title: 'B', sites: ['sakurazaka46'], jp: ['びー', 'びー'] },
          { title: 'a', sites: ['nogizaka46'], jp: [] },
          { title: 'a', sites: ['sakurazaka46'], jp: ['えー'] },
          { title: '' },
        ],
      }),
    ).toEqual([
      { title: 'B', sites: ['sakurazaka46'], jp: ['びー'] },
      { title: 'a', sites: ['nogizaka46'], jp: [] },
    ])
  })

  it('ships Python parser tests (Linux CI / direct invocation; skipped on win32)', () => {
    if (process.platform === 'win32') return
    const r = spawnSync('python3', [path.join(ROOT, 'tools', 'test_fetch_wiki_songs.py')], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0)
  })
})

describe('contextual Japanese song detection', () => {
  it('detects quoted titles and concrete song context, but not ordinary words', () => {
    expect(findSongsInJapanese('「一度好きになった人」 MVが公開されました', songs).map((h) => h.song.title)).toEqual([
      'Ichido Suki ni Natta Hito',
    ])
    expect(findSongsInJapanese('｢ 一度好きになった人 ｣のミュージックビデオが公開', songs).map((h) => h.song.title)).toEqual([
      'Ichido Suki ni Natta Hito',
    ])
    expect(findSongsInJapanese('編集のMV観た?', songs).map((h) => h.song.title)).toEqual(['Henshuu'])
    expect(findSongsInJapanese('43枚目シングルのアンダー楽曲「編集」のMVが公開', songs).map((h) => h.song.title)).toEqual([
      'Henshuu',
    ])
    expect(findSongsInJapanese('映像編集って待ちの時間があまりにもストレス', songs)).toEqual([])
    expect(findSongsInJapanese('これから観てくださる皆さんも', songs)).toEqual([])
    expect(findSongsInJapanese('日常の私やメンバーをたくさんお届けします', songs)).toEqual([])
    expect(findSongsInJapanese('初めてこのイントロを聞いた瞬間から', songs)).toEqual([])
    expect(findSongsInJapanese('今日はこれからミーグリです', songs)).toEqual([])
    expect(findSongsInJapanese('これから歌う時は同じ曲でも', songs)).toEqual([])
    expect(findSongsInJapanese('アンダー楽曲『編集』のMV', songs).map((h) => h.song.title)).toEqual(['Henshuu'])
  })

  it('handles quoted song lists and unquoted title+を歌', () => {
    expect(findSongsInJapanese('『僕は僕を好きになる』、『君ロス』', songs).map((h) => h.song.title)).toEqual([
      'Boku wa Boku wo Suki ni Naru',
      'Kimi Loss',
    ])
    expect(findSongsInJapanese('僕は僕を好きになるを歌わせていただきました', songs).map((h) => h.song.title)).toEqual([
      'Boku wa Boku wo Suki ni Naru',
    ])
  })

  it('spans can pre-romanize only contextual occurrences', () => {
    const text = '動画を編集しました。編集のMV観た?'
    expect(findSongSpans(text, songs)).toHaveLength(1)
    expect(romanizeDetectedSongs(text, songs)).toBe('動画を編集しました。HenshuuのMV観た?')
    expect(romanizeDetectedSongs('編集者さんと話した', songs)).toBe('編集者さんと話した')
  })
})

describe('glossary and translation guard', () => {
  const src = '「一度好きになった人」 MVが公開されました'
  it('adds a canonical glossary line for detected songs', () => {
    const hits = findSongsInJapanese(src, songs)
    expect(songGlossary(hits)).toContain('一度好きになった人 = Ichido Suki ni Natta Hito')
    expect(songGlossary([])).toBe('')
  })
  it('flags a translated song variant and accepts the canonical title', () => {
    expect(missingSongTitles(src, 'The "Once I Fell For You" MV is out!', songs)).toEqual([
      {
        title: 'Ichido Suki ni Natta Hito',
        alias: '一度好きになった人',
        message: 'song title "一度好きになった人" should be rendered as Ichido Suki ni Natta Hito',
      },
    ])
    expect(missingSongTitles(src, 'The "Ichido Suki ni Natta Hito" MV is out!', songs)).toEqual([])
  })
})

describe('English/source canonical detection + cleanup', () => {
  it('finds canonical titles with word boundaries and ignores lowercase inside words', () => {
    const text = 'I watched the Kimi Loss MV and listened to Ichido Suki ni Natta Hito. Under everything; understand.'
    const found = canonicalSongsInText(text, songs).map((s) => s.title)
    expect(found).toContain('Kimi Loss')
    expect(found).toContain('Ichido Suki ni Natta Hito')
    expect(found).toContain('Under')
    expect(found).not.toContain('Understand')
  })
  it('makes a song-titles hint and cleans leftover Japanese aliases', () => {
    expect(songTitlesHint(['Henshuu', 'Ichido Suki ni Natta Hito'])).toContain('never translate, shorten, or rephrase')
    expect(canonicalizeJapaneseSongTitles('I heard 編集 then 一度好きになった人.', songs)).toBe(
      'I heard Henshuu then Ichido Suki ni Natta Hito.',
    )
  })
})
