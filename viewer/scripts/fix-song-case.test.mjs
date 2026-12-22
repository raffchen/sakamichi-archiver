// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { canonicalizeTitleCase, caseFixEligibleTitle, runCli } from './fix-song-case.mjs'

let tmp = null
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  tmp = null
})

describe('canonicalizeTitleCase', () => {
  it('rewrites case-only occurrences with word boundaries and skips common single words', () => {
    expect(canonicalizeTitleCase('I sang "Suki ni naru Crescendo" today.', 'Suki ni Naru Crescendo')).toEqual({
      text: 'I sang "Suki ni Naru Crescendo" today.',
      n: 1,
    })
    expect(canonicalizeTitleCase('Kimi wa 0 kara 1 ni nare!', 'Kimi wa 0 kara 1 ni Nare').n).toBe(1)
    expect(caseFixEligibleTitle('Under')).toBe(false)
    expect(caseFixEligibleTitle('Intro')).toBe(false)
    expect(caseFixEligibleTitle('Shoninyokkyu')).toBe(true)
    expect(canonicalizeTitleCase('under everything', 'Under').n).toBe(0)
  })
})

describe('runCli', () => {
  it('only fixes songs detected in the source and writes file-tier rows', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'song-case-'))
    const dbPath = path.join(tmp, 'index.sqlite')
    const songsPath = path.join(tmp, 'songs.json')
    fs.writeFileSync(
      songsPath,
      JSON.stringify({
        songs: [
          { title: 'Suki ni Naru Crescendo', sites: ['hinatazaka46'], jp: ['好きになるクレッシェンド'] },
          { title: 'Shoninyokkyu', sites: ['sakurazaka46'], jp: ['承認欲求'] },
        ],
      }),
    )
    const db = new DatabaseSync(dbPath)
    db.exec(`CREATE TABLE posts (rowid INTEGER PRIMARY KEY, member_key TEXT, post_id TEXT, site TEXT, title TEXT, body TEXT)`)
    db.exec(`CREATE TABLE post_trans (post_rowid INTEGER PRIMARY KEY, src TEXT, body_en TEXT)`)
    db.exec(`CREATE TABLE messages (rowid INTEGER PRIMARY KEY, slug TEXT, msg_id INTEGER, site TEXT, text TEXT)`)
    db.exec(`CREATE TABLE message_trans (message_rowid INTEGER PRIMARY KEY, src TEXT, body_en TEXT)`)
    db.prepare('INSERT INTO posts VALUES (1,?,?,?,?,?)').run('大田_美月', '1', 'hinatazaka46', '', '「好きになるクレッシェンド」のMV')
    db.prepare('INSERT INTO post_trans VALUES (1,?,?)').run('gemma4', 'The MV for "Suki ni naru Crescendo" is out.')
    db.prepare('INSERT INTO posts VALUES (2,?,?,?,?,?)').run('大田_美月', '2', 'hinatazaka46', '', '日常の話です')
    db.prepare('INSERT INTO post_trans VALUES (2,?,?)').run('gemma4', 'Random Suki ni naru Crescendo mention.')
    db.prepare('INSERT INTO messages VALUES (1,?,?,?,?)').run('中嶋_優月', 5, 'sakurazaka46', '『承認欲求』よろしく')
    db.prepare('INSERT INTO message_trans VALUES (1,?,?)').run('gemma4', 'Please check shoninyokkyu.')
    db.close()
    const postsOut = path.join(tmp, 'p.jsonl')
    const msgsOut = path.join(tmp, 'm.jsonl')
    const logs = []
    const code = runCli(['--db', dbPath, '--songs', songsPath, '--posts-out', postsOut, '--messages-out', msgsOut], {
      log: (...a) => logs.push(a.join(' ')),
      error: (...a) => logs.push(a.join(' ')),
    })
    expect(code).toBe(0)
    const rows = fs.readFileSync(postsOut, 'utf8').trim().split('\n').map(JSON.parse)
    expect(rows).toEqual([
      { k: '大田_美月/1', en: 'The MV for "Suki ni Naru Crescendo" is out.', src: 'gemma4' },
    ])
    const msgs = fs.readFileSync(msgsOut, 'utf8').trim().split('\n').map(JSON.parse)
    expect(msgs).toEqual([{ k: '中嶋_優月/5', en: 'Please check Shoninyokkyu.', src: 'gemma4' }])
    expect(logs.join('\n')).toMatch(/1 post\(s\), 1 message\(s\) need case-only normalization/)
  })
})
