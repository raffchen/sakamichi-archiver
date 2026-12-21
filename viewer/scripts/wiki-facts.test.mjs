// @vitest-environment node
/* Fan-wiki facts bridge: parser tests (invoking the Python parser tests with
   saved wikitext fixtures) + the JS cache loader/mapping/signature rules. */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { factsInputHash } from './db.mjs'
import { WIKI_SOURCE, loadWikiFacts, normalizeFactName, wikiCacheSig } from './wiki-facts.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
let tmp = null
afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  tmp = null
})

/* The Python parser tests run under the Linux CI runner; on a Windows-hosted
   node (this dev checkout) the Windows python3 stub is not usable, so run
   `python3 tools/test_grab_blog_wiki.py` directly instead. */
it.skipIf(process.platform === 'win32')('parses wiki fixtures (Python parser unit tests)', () => {
  const r = spawnSync('python3', [path.join(ROOT, 'tools', 'test_grab_blog_wiki.py')], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0)
})

const mk = () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-facts-'))
  return tmp
}
const writeCache = (dir, site, obj) => {
  fs.writeFileSync(path.join(dir, `wiki-members-${site}.json`), JSON.stringify(obj, null, 1))
}
const facts = (extra = {}) => ({
  birthdate: '1999-04-17',
  birthplace: 'Kanagawa, Japan',
  height_cm: 163.3,
  ...extra,
})

describe('normalizeFactName', () => {
  it('folds spaces/underscores and the 崎 variant', () => {
    expect(normalizeFactName('遠藤_光莉')).toBe('遠藤光莉')
    expect(normalizeFactName('遠藤 光莉')).toBe('遠藤光莉')
    expect(normalizeFactName('川﨑 桜')).toBe(normalizeFactName('川崎桜'))
  })
})

describe('loadWikiFacts', () => {
  const members = [
    { member_key: '遠藤_光莉', name: '遠藤 光莉', site: 'sakurazaka46', roman: 'Hikari Endo' },
    { member_key: '池田_瑛紗', name: '池田 瑛紗', site: 'nogizaka46', roman: 'Teresa Ikeda' },
  ]

  it('mirrors v2 facts, maps jp names to member keys and stamps hashes/metadata', () => {
    const dir = mk()
    writeCache(dir, 'sakurazaka46', {
      _meta: { v: 2, refreshed_at: '2026-12-21T00:00:00Z' },
      'Endo Hikari': {
        jp: '遠藤光莉',
        img: 'x.jpg',
        group_img: 'y.jpg',
        rev: 431751,
        facts: facts(),
      },
    })
    const out = loadWikiFacts(dir, members)
    expect(out.files).toBe(1)
    expect(out.unmatched).toBe(0)
    expect(out.skipped).toBe(0)
    expect(out.entries).toHaveLength(1)
    expect(out.entries[0]).toMatchObject({
      member_key: '遠藤_光莉',
      site: 'sakurazaka46',
      source: WIKI_SOURCE,
      source_rev: 431751,
      fetched_at: '2026-12-21T00:00:00Z',
    })
    expect(out.entries[0].facts.birthdate).toBe('1999-04-17')
    expect(out.entries[0].input_hash).toBe(
      factsInputHash({ source: WIKI_SOURCE, sourceRev: 431751, facts: facts() }),
    )
  })

  it('handles missing files, old v1 caches, partial coverage and bad JSON gracefully', () => {
    const dir = mk()
    writeCache(dir, 'nogizaka46', {
      'Ikuta Erika': { jp: '生田絵梨花', img: 'x.jpg' }, // v1: no facts
    })
    writeCache(dir, 'sakurazaka46', { _meta: { v: 2, refreshed_at: 't' }, 'Endo Hikari': { jp: '遠藤光莉', facts: facts() } })
    fs.writeFileSync(path.join(dir, 'wiki-members-hinatazaka46.json'), '{broken')
    const out = loadWikiFacts(dir, members)
    expect(out.entries.map((e) => e.member_key)).toEqual(['遠藤_光莉'])
    expect(out.skipped).toBeGreaterThanOrEqual(2) // v1 entry + broken file
    expect(out.files).toBe(1)
    // a completely missing directory still returns an empty result
    const empty = loadWikiFacts(path.join(dir, 'nope'), members)
    expect(empty).toMatchObject({ entries: [], files: 0, skipped: 0, unmatched: 0 })
  })

  it('counts unmatched wiki entries without dropping matched ones', () => {
    const dir = mk()
    writeCache(dir, 'sakurazaka46', {
      _meta: { v: 2, refreshed_at: 't' },
      'Unknown Member': { jp: '無名_花', rev: 1, facts: facts() },
      'Endo Hikari': { jp: '遠藤光莉', rev: 2, facts: facts({ height_cm: 164 }) },
    })
    const out = loadWikiFacts(dir, members)
    expect(out.entries).toHaveLength(1)
    expect(out.unmatched).toBe(1)
    expect(out.entries[0].facts.height_cm).toBe(164)
  })

  it('falls back to file mtime for fetched_at and null for a missing revision', () => {
    const dir = mk()
    writeCache(dir, 'sakurazaka46', {
      _meta: { v: 2 },
      'Endo Hikari': { jp: '遠藤光莉', facts: facts() },
    })
    const out = loadWikiFacts(dir, members)
    expect(out.entries[0].source_rev).toBeNull()
    expect(out.entries[0].fetched_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})

describe('wikiCacheSig', () => {
  it('changes with file presence/size and is stable otherwise', () => {
    const dir = mk()
    const a = wikiCacheSig(dir)
    expect(a).toContain('nogizaka46:missing')
    writeCache(dir, 'nogizaka46', { _meta: { v: 2 }, 'A': { jp: 'A', facts: {} } })
    const b = wikiCacheSig(dir)
    expect(b).not.toBe(a)
    expect(wikiCacheSig(dir)).toBe(b)
  })
})
