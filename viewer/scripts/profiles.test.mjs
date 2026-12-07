import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanDisplayName,
  emptyProfiles,
  loadProfiles,
  profileName,
  sanitizeProfiles,
  saveProfiles,
  setProfileName,
} from './profiles.mjs'

const dirs = []
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true })
})

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakamichi-profiles-'))
  dirs.push(dir)
  return path.join(dir, 'reader-profiles.json')
}

describe('preferred names', () => {
  it('trims, bounds and rejects control characters', () => {
    expect(cleanDisplayName('  Mio  ')).toBe('Mio')
    expect(cleanDisplayName('')).toBeNull()
    expect(cleanDisplayName('   ')).toBeNull()
    expect(cleanDisplayName('a'.repeat(40))).toBe('a'.repeat(40))
    expect(cleanDisplayName('a'.repeat(41))).toBeNull()
    expect(cleanDisplayName('bad\nname')).toBeNull()
    expect(cleanDisplayName(7)).toBeNull()
  })

  it('sets one account name without touching the others', () => {
    const p = emptyProfiles()
    expect(setProfileName(p, 'raff', ' Raff ')).toBe('Raff')
    expect(setProfileName(p, 'friend', 'Mio')).toBe('Mio')
    expect(profileName(p, 'raff')).toBe('Raff')
    expect(profileName(p, 'friend')).toBe('Mio')
    expect(setProfileName(p, 'friend', 'bad\nname')).toBeNull()
    expect(profileName(p, 'friend')).toBe('Mio')
  })

  it('round-trips through an atomic file and ignores junk entries', () => {
    const file = tempFile()
    const p = emptyProfiles()
    setProfileName(p, 'raff', 'Raff')
    saveProfiles(file, p)
    expect(profileName(loadProfiles(file), 'raff')).toBe('Raff')

    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        users: {
          raff: { name: 'Raff' },
          __proto__: { name: 'polluted' },
          'bad name': { name: 'nope' },
          friend: { name: '' },
        },
      }),
    )
    const clean = loadProfiles(file)
    expect(profileName(clean, 'raff')).toBe('Raff')
    expect(profileName(clean, 'friend')).toBeNull()
    expect(Object.keys(clean.users)).toEqual(['raff'])
  })

  it('returns an empty profile map for missing/corrupt files', () => {
    expect(sanitizeProfiles(null)).toEqual(emptyProfiles())
    expect(sanitizeProfiles({ v: 1, users: [] })).toEqual(emptyProfiles())
    expect(loadProfiles(tempFile())).toEqual(emptyProfiles())
  })
})
