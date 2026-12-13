import { afterEach, describe, expect, it } from 'vitest'

import { rowLinkAt } from './rowSelection.svelte'

/* The Gecko tap fallback's hit test. Firefox for Android's prevented
   touchstart costs the row its synthesized click, so the engine re-clicks the
   anchor under the finger on pointerup. EVERY link inside a row must win that
   lookup — the feed row's member name (.nm) is its own anchor to the member's
   list, and the old a.row-thumb/a.row-text-only match left it dead on Fenix
   while Chrome (native click intact) navigated fine. */

function row() {
  const r = document.createElement('div')
  r.className = 'blog-post-row'
  const text = document.createElement('a')
  text.className = 'row-text'
  text.href = '#/blog/site/member?post=1&from=feed'
  const by = document.createElement('span')
  by.className = 'by'
  const nm = document.createElement('a')
  nm.className = 'nm'
  nm.href = '#/blog/site/member'
  nm.textContent = 'Member'
  by.append(nm)
  r.append(text, by)
  document.body.append(r)
  return { r, text, nm, by }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('rowLinkAt', () => {
  it('finds the member name link inside a feed row', () => {
    const { r, nm, by } = row()
    /* the finger lands on the anchor itself, or on a child/text node of it */
    expect(rowLinkAt([nm])).toBe(nm)
    expect(rowLinkAt([nm, by, r])).toBe(nm)
  })

  it('still finds the row’s post link', () => {
    const { r, text } = row()
    expect(rowLinkAt([text, r])).toBe(text)
  })

  it('ignores row padding and anything outside a row', () => {
    const { r } = row()
    expect(rowLinkAt([r])).toBeNull()
    const outside = document.createElement('a')
    outside.href = '#/blog/site'
    document.body.append(outside)
    /* a pager/header link under a gap tap must not be re-clicked */
    expect(rowLinkAt([outside])).toBeNull()
  })

  it('skips past a topmost non-link to the row link above the padding', () => {
    const { nm, r } = row()
    /* hit-test stacking: a decorative span can sit over the link */
    expect(rowLinkAt([r, nm])).toBe(nm)
  })
})
