import { beforeEach, describe, expect, it } from 'vitest'

import { loadFilterPrefs, saveFilterPrefs } from './blogFiltersPersist'

/* The ⚙ filters' saved defaults. The URL side of the feature lives in
   blog-hash.test.ts (filtersNamed); these pin the storage contract: what a
   fresh session seeds from, and what Reset/"no defaults" looks like on disk. */

beforeEach(() => {
  localStorage.clear()
})

describe('blogFilterPrefs', () => {
  it('nothing stored = no defaults for any site', () => {
    expect(loadFilterPrefs()).toEqual({ gens: [], members: [] })
  })

  it('round-trips every toggle, per site', () => {
    saveFilterPrefs(['nogizaka46:4', 'hinatazaka46:other'], ['hinatazaka46:山川_宇衣'])
    expect(loadFilterPrefs()).toEqual({
      gens: ['nogizaka46:4', 'hinatazaka46:other'],
      members: ['hinatazaka46:山川_宇衣'],
    })
  })

  it('saving an empty everything drops the key, so a reload starts unfiltered', () => {
    saveFilterPrefs(['nogizaka46:1'], [])
    saveFilterPrefs([], [])
    expect(localStorage.getItem('sakamichi-viewer:blog-filters')).toBeNull()
    expect(loadFilterPrefs()).toEqual({ gens: [], members: [] })
  })

  it('a write for one site carries the others along (the store arrays are per-site)', () => {
    saveFilterPrefs(['sakurazaka46:1'], ['nogizaka46:m1'])
    // nogi's Reset: only its own entries leave
    saveFilterPrefs(['sakurazaka46:1'], [])
    expect(loadFilterPrefs()).toEqual({
      gens: ['sakurazaka46:1'],
      members: [],
    })
  })

  it('junk on disk falls back to defaults instead of throwing', () => {
    localStorage.setItem('sakamichi-viewer:blog-filters', 'not json')
    expect(loadFilterPrefs()).toEqual({ gens: [], members: [] })
    localStorage.setItem('sakamichi-viewer:blog-filters', JSON.stringify({ grad: 'nogizaka46' }))
    expect(loadFilterPrefs()).toEqual({ gens: [], members: [] })
    localStorage.setItem(
      'sakamichi-viewer:blog-filters',
      JSON.stringify({ gens: ['nogizaka46', 7, 'nogizaka46'], members: [null, 'nogizaka46:m1'] }),
    )
    expect(loadFilterPrefs()).toEqual({
      gens: ['nogizaka46'],
      members: ['nogizaka46:m1'],
    })
    /* a blob from before the member filter existed parses without the key —
       and one carrying the retired grad/relay site lists loses those lists */
    localStorage.setItem(
      'sakamichi-viewer:blog-filters',
      JSON.stringify({ grad: ['nogizaka46'], gens: [] }),
    )
    expect(loadFilterPrefs()).toEqual({ gens: [], members: [] })
  })

  it('lives under the app prefix but NOT under the seen: one the store scans', () => {
    // store.svelte.ts loadSeen() iterates every 'sakamichi-viewer:seen:' key;
    // a filter blob in that namespace would be read as a read-marker.
    saveFilterPrefs(['nogizaka46:1'], [])
    expect(localStorage.getItem('sakamichi-viewer:seen:nogizaka46')).toBeNull()
  })
})
