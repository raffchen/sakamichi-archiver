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
    expect(loadFilterPrefs()).toEqual({ grad: [], gens: [], relay: [], members: [] })
  })

  it('round-trips every toggle, per site', () => {
    saveFilterPrefs(['hinatazaka46'], ['nogizaka46:4', 'hinatazaka46:other'], ['nogizaka46'], ['hinatazaka46:山川_宇衣'])
    expect(loadFilterPrefs()).toEqual({
      grad: ['hinatazaka46'],
      gens: ['nogizaka46:4', 'hinatazaka46:other'],
      relay: ['nogizaka46'],
      members: ['hinatazaka46:山川_宇衣'],
    })
  })

  it('saving an empty everything drops the key, so a reload starts unfiltered', () => {
    saveFilterPrefs(['nogizaka46'], [], [], [])
    saveFilterPrefs([], [], [], [])
    expect(localStorage.getItem('sakamichi-viewer:blog-filters')).toBeNull()
    expect(loadFilterPrefs()).toEqual({ grad: [], gens: [], relay: [], members: [] })
  })

  it('a write for one site carries the others along (the store arrays are per-site)', () => {
    saveFilterPrefs(['nogizaka46', 'sakurazaka46'], ['sakurazaka46:1'], [], ['nogizaka46:m1'])
    // nogi's Reset: only its own entries leave
    saveFilterPrefs(['sakurazaka46'], ['sakurazaka46:1'], [], [])
    expect(loadFilterPrefs()).toEqual({
      grad: ['sakurazaka46'],
      gens: ['sakurazaka46:1'],
      relay: [],
      members: [],
    })
  })

  it('junk on disk falls back to defaults instead of throwing', () => {
    localStorage.setItem('sakamichi-viewer:blog-filters', 'not json')
    expect(loadFilterPrefs()).toEqual({ grad: [], gens: [], relay: [], members: [] })
    localStorage.setItem('sakamichi-viewer:blog-filters', JSON.stringify({ grad: 'nogizaka46' }))
    expect(loadFilterPrefs()).toEqual({ grad: [], gens: [], relay: [], members: [] })
    localStorage.setItem(
      'sakamichi-viewer:blog-filters',
      JSON.stringify({ grad: ['nogizaka46', 7, 'nogizaka46'], gens: [null, 'nogizaka46:3'] }),
    )
    expect(loadFilterPrefs()).toEqual({
      grad: ['nogizaka46'],
      gens: ['nogizaka46:3'],
      relay: [],
      members: [],
    })
    /* a blob from before the relay/member filters existed parses without the keys */
    localStorage.setItem(
      'sakamichi-viewer:blog-filters',
      JSON.stringify({ grad: ['nogizaka46'], gens: [] }),
    )
    expect(loadFilterPrefs()).toEqual({ grad: ['nogizaka46'], gens: [], relay: [], members: [] })
  })

  it('lives under the app prefix but NOT under the seen: one the store scans', () => {
    // store.svelte.ts loadSeen() iterates every 'sakamichi-viewer:seen:' key;
    // a filter blob in that namespace would be read as a read-marker.
    saveFilterPrefs(['nogizaka46'], [], [], [])
    expect(localStorage.getItem('sakamichi-viewer:seen:nogizaka46')).toBeNull()
  })
})
