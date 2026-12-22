// @vitest-environment node
/* Song-repair exporter: finds translations missing a canonical song title,
   writes gemma-translate.py-compatible JSONL, and includes message context
   rows marked target:false. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from './export-song-repair.mjs'

let tmp = null
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  tmp = null
})

function setup() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'song-repair-'))
  const dbPath = path.join(tmp, 'index.sqlite')
  const songsPath = path.join(tmp, 'songs.json')
  fs.writeFileSync(
    songsPath,
    JSON.stringify({
      songs: [
        { title: 'Ichido Suki ni Natta Hito', sites: ['nogizaka46'], jp: ['一度好きになった人'] },
        { title: 'Henshuu', sites: ['nogizaka46'], jp: ['編集'] },
      ],
    }),
  )
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE posts (rowid INTEGER PRIMARY KEY, member_key TEXT, post_id TEXT, site TEXT, title TEXT, body TEXT, at TEXT)`)
  db.exec(`CREATE TABLE post_trans (post_rowid INTEGER PRIMARY KEY, src TEXT, body_en TEXT)`)
  db.exec(`CREATE TABLE messages (rowid INTEGER PRIMARY KEY, slug TEXT, site TEXT, msg_id INTEGER, at TEXT, type TEXT, text TEXT)`)
  db.exec(`CREATE TABLE message_trans (message_rowid INTEGER PRIMARY KEY, src TEXT, body_en TEXT)`)
  const insPost = db.prepare('INSERT INTO posts (member_key,post_id,site,title,body,at) VALUES (?,?,?,?,?,?)')
  const insPt = db.prepare('INSERT INTO post_trans (post_rowid,src,body_en) VALUES (?,?,?)')
  insPost.run('大越_ひなの', '1', 'nogizaka46', '', '「一度好きになった人」 MVが公開されました', '2026/12/01 10:00:00')
  insPt.run(1, 'gemma4', 'The "Once I Fell For You" MV is out!')
  insPost.run('大越_ひなの', '2', 'nogizaka46', '', '「一度好きになった人」 MVが公開されました', '2026/12/01 10:00:00')
  insPt.run(2, 'gemma4', 'The "Ichido Suki ni Natta Hito" MV is out!')
  insPost.run('大越_ひなの', '3', 'nogizaka46', '', '動画を編集しました', '2026/12/01 10:00:00')
  insPt.run(3, 'gemma4', 'I edited a video.')
  const insMsg = db.prepare('INSERT INTO messages (slug,site,msg_id,at,type,text) VALUES (?,?,?,?,?,?)')
  const insMt = db.prepare('INSERT INTO message_trans (message_rowid,src,body_en) VALUES (?,?,?)')
  insMsg.run('長嶋_凛桜', 'nogizaka46', 1, '2026/12/02 10:00:00', 'text', '前のメッセージ')
  insMt.run(1, 'gemma4', 'Earlier message')
  insMsg.run('長嶋_凛桜', 'nogizaka46', 2, '2026/12/02 10:01:00', 'text', '編集のMV観た?')
  insMt.run(2, 'gemma4', 'Did you watch the MV for Editing?')
  insMsg.run('長嶋_凛桜', 'nogizaka46', 3, '2026/12/02 10:02:00', 'text', '後のメッセージ')
  insMt.run(3, 'gemma4', 'Later message')
  db.close()
  return { dbPath, songsPath }
}

describe('export-song-repair', () => {
  it('dry-runs with counts and samples', () => {
    const { dbPath, songsPath } = setup()
    const logs = []
    const code = runCli(['--db', dbPath, '--songs', songsPath, '--dry-run'], {
      log: (...a) => logs.push(a.join(' ')),
      error: (...a) => logs.push(a.join(' ')),
    })
    expect(code).toBe(0)
    const text = logs.join('\n')
    expect(text).toMatch(/1 post\(s\), 1 message\(s\) need song re-translation/)
    expect(text).toContain('Ichido Suki ni Natta Hito')
    expect(text).toContain('Henshuu')
  })

  it('writes only affected rows plus targeted message context', () => {
    const { dbPath, songsPath } = setup()
    const out = path.join(tmp, 'repair.jsonl')
    const logs = []
    const code = runCli(['--db', dbPath, '--songs', songsPath, '--out', out], {
      log: (...a) => logs.push(a.join(' ')),
      error: (...a) => logs.push(a.join(' ')),
    })
    expect(code).toBe(0)
    const rows = fs
      .readFileSync(out, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(rows.filter((r) => r.kind === 'post')).toEqual([
      { k: '大越_ひなの/1', kind: 'post', title: '', text: '「一度好きになった人」 MVが公開されました' },
    ])
    const msgs = rows.filter((r) => r.kind === 'message')
    expect(msgs.map((r) => [r.k, r.target])).toEqual([
      ['長嶋_凛桜/1', false],
      ['長嶋_凛桜/2', true],
      ['長嶋_凛桜/3', false],
    ])
    expect(msgs.find((r) => r.target).text).toBe('編集のMV観た?')
    expect(logs.join('\n')).toContain('wrote JSONL')
  })
})
