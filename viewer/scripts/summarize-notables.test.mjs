// @vitest-environment node
/* Summary pass: prompt/shape cleanup, dry-run selection and idempotent payload
   update through the notable store. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { openDigestStore } from './db.mjs'
import {
  buildGroupSummaryMessages,
  canonicalMemberName,
  cleanGroupSummary,
  loadMemberNameMap,
  replaceMemberNames,
  runCli,
} from './summarize-notables.mjs'

let tmp = null
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  tmp = null
})

const group = {
  key: '16th single backs live',
  label: '16th Single BACKS LIVE!!',
  entries: [
    { member_key: 'a', member_name: 'A', blurb: 'A performed at the 16th Single BACKS LIVE!!' },
    { member_key: 'b', member_name: 'B', blurb: 'B promoted the upcoming 16th Single BACKS LIVE!!' },
  ],
}

describe('summary cleanup and prompt', () => {
  it('cleans fenced/labelled/quoted completions and rejects degenerate text', () => {
    expect(cleanGroupSummary('```text\nSummary: "Two members posted about the live."\n```')).toBe(
      'Two members posted about the live.',
    )
    expect(cleanGroupSummary('  Two members posted   about the live.  ')).toBe('Two members posted about the live.')
    expect(cleanGroupSummary('')).toBe('')
    expect(cleanGroupSummary('short')).toBe('')
    expect(cleanGroupSummary('x'.repeat(500))).toBe('')
  })
  it('builds the topic prompt from member blurbs', () => {
    const [sys, user] = buildGroupSummaryMessages(group)
    expect(sys.content).toContain('never invent names')
    expect(user.content).toContain('Topic: 16th Single BACKS LIVE!!')
    expect(user.content).toContain('- A: A performed at the 16th Single BACKS LIVE!!')
    expect(user.content).toContain('- B: B promoted the upcoming 16th Single BACKS LIVE!!')
  })

  it('uses canonical romanized member names and rewrites Japanese name forms', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-names-'))
    try {
      const cfg = path.join(tmp, 'config.json')
      const gens = path.join(tmp, 'gens.json')
      fs.writeFileSync(cfg, JSON.stringify({ members: {} }))
      fs.writeFileSync(
        gens,
        JSON.stringify({
          nogizaka46: {
            1: { name: '賀喜 遥香', roman: 'Haruka Kaki' },
            2: { name: '大越 ひなの', roman: 'Hinano Okoshi' },
          },
          hinatazaka46: {
            3: { name: '鶴崎仁香', roman: 'Niko Tsurusaki' },
            4: { name: '松尾桜', roman: 'Sakura Matsuo' },
          },
        }),
      )
      const map = loadMemberNameMap({ configFile: cfg, generationsFile: gens })
      expect(canonicalMemberName({ member_key: '賀喜_遥香' }, map)).toBe('Haruka Kaki')
      expect(canonicalMemberName({ member_key: '鶴崎_仁香' }, map)).toBe('Niko Tsurusaki')
      expect(replaceMemberNames('賀喜 遥香 and 大越 ひなの and 鶴崎 仁香', map)).toBe(
        'Haruka Kaki and Hinano Okoshi and Niko Tsurusaki',
      )
      const g = {
        label: 'NHK Kohaku',
        entries: [
          { member_key: '賀喜_遥香', member_name: '賀喜 遥香', blurb: 'Nogizaka46 was selected.' },
          { member_key: '大越_ひなの', member_name: '大越 ひなの', blurb: 'Nogizaka46 was selected.' },
        ],
      }
      const [, user] = buildGroupSummaryMessages(g, map)
      expect(user.content).toContain('- Haruka Kaki:')
      expect(user.content).toContain('- Hinano Okoshi:')
      expect(user.content).toContain('Haruka Kaki, Hinano Okoshi')
      expect(user.content).not.toContain('賀喜')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

async function seeded() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'summarize-notables-'))
  const p = path.join(tmp, 'index.sqlite')
  const db = new DatabaseSync(p)
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
  db.exec('CREATE TABLE member_digests (member_key TEXT NOT NULL, month TEXT NOT NULL, post_count INTEGER NOT NULL, title TEXT, summary TEXT, bullets TEXT, notable TEXT, src TEXT NOT NULL, prompt TEXT NOT NULL, input_hash TEXT NOT NULL, generated_at TEXT NOT NULL, PRIMARY KEY(member_key,month))')
  db.exec('CREATE TABLE member_cards (member_key TEXT PRIMARY KEY, card TEXT NOT NULL, src TEXT NOT NULL, prompt TEXT NOT NULL, input_hash TEXT NOT NULL, generated_at TEXT NOT NULL)')
  db.exec('CREATE TABLE member_facts (member_key TEXT PRIMARY KEY, site TEXT, facts TEXT NOT NULL, source TEXT NOT NULL, source_rev INTEGER, fetched_at TEXT NOT NULL, input_hash TEXT NOT NULL)')
  db.exec('CREATE TABLE notable_weeks (week TEXT PRIMARY KEY, payload TEXT NOT NULL, src TEXT, prompt TEXT, input_hash TEXT NOT NULL, generated_at TEXT NOT NULL)')
  db.close()
  return p
}

describe('runCli', () => {
  it('dry-runs and writes summaries into weekly payloads idempotently', async () => {
    const db = await seeded()
    const store = openDigestStore(db)
    const entries = [
      { member_key: 'a', member_name: 'A', site: 'sakurazaka46', post_id: '1', at: '2026/12/15 10:00:00', title: 'A', kind: 'milestone', blurb: 'A performed at the 16th Single BACKS LIVE!!', group: { key: '16th single backs live', label: '16th Single BACKS LIVE!!', count: 2 } },
      { member_key: 'b', member_name: 'B', site: 'sakurazaka46', post_id: '2', at: '2026/12/14 10:00:00', title: 'B', kind: 'promo', blurb: 'B promoted the upcoming 16th Single BACKS LIVE!!', group: { key: '16th single backs live', label: '16th Single BACKS LIVE!!', count: 2 } },
    ]
    store.upsertNotableWeek({ week: '2026-W51', payload: { entries }, input_hash: 'h1', src: null, prompt: null, generated_at: 't' })
    store.close()
    const logs = []
    const log = (...a) => logs.push(a.join(' '))
    const dry = await runCli(['--db', db, '--dry-run'], { log, error: log })
    expect(dry).toBe(0)
    expect(logs.join('\n')).toMatch(/1 group\(s\) missing summaries/)
    let calls = 0
    const res = await runCli(['--db', db, '--url', 'http://x'], {
      log,
      error: log,
      call: async () => {
        calls++
        return 'Two members posted about the 16th Single BACKS LIVE!!.'
      },
    })
    expect(res).toBe(0)
    expect(calls).toBe(1)
    const check = openDigestStore(db)
    const row = check.notableRows()[0]
    expect(row.payload.entries[0].group.summary).toBe('Two members posted about the 16th Single BACKS LIVE!!.')
    expect(row.input_hash).not.toBe('h1')
    const rowHash = row.input_hash
    check.close()
    const second = await runCli(['--db', db, '--url', 'http://x'], { log, error: log, call: async () => 'other' })
    expect(second).toBe(0)
    expect(calls).toBe(1)
    const again = openDigestStore(db)
    expect(again.notableRows()[0].input_hash).toBe(rowHash)
    again.close()
  })
})
