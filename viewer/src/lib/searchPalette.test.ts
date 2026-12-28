import { describe, expect, it } from 'vitest'
import {
  defaultPaletteScope,
  paletteMemberContext,
  paletteMemberLabel,
  readPaletteParams,
  resolvePaletteScope,
  stripPaletteParams,
  withPaletteParams,
  type PaletteScreenState,
} from './searchPalette'

const home: PaletteScreenState = { view: 'home', blogMember: null, slug: null }
const blogDir: PaletteScreenState = { view: 'blog', blogMember: null, slug: null }
const blogMember: PaletteScreenState = { view: 'blog', blogMember: 'masuda_rino', slug: null }
const thread: PaletteScreenState = { view: 'thread', blogMember: null, slug: 'masuda_rino' }
const gallery: PaletteScreenState = { view: 'gallery', blogMember: null, slug: 'masuda_rino' }
const digest: PaletteScreenState = { view: 'notable', blogMember: null, slug: null }

describe('palette member context & suffix', () => {
  it('names the member corpus on blog member/post screens and threads', () => {
    expect(paletteMemberContext(blogMember)).toEqual({
      member: 'masuda_rino',
      kind: 'posts',
      label: 'Current Member · Posts',
    })
    expect(paletteMemberContext(thread)).toEqual({
      member: 'masuda_rino',
      kind: 'messages',
      label: 'Current Member · Messages',
    })
    expect(paletteMemberContext(gallery)?.kind).toBe('messages')
    expect(paletteMemberContext(home)).toBeNull()
    expect(paletteMemberContext(blogDir)).toBeNull()
  })

  it('still suffixes the disabled pill label with the screen corpus', () => {
    expect(paletteMemberLabel(home)).toBe('Current Member · Messages')
    expect(paletteMemberLabel(blogDir)).toBe('Current Member · Posts')
    expect(paletteMemberLabel(digest)).toBe('Current Member · Posts')
    expect(paletteMemberLabel(blogMember)).toBe('Current Member · Posts')
    expect(paletteMemberLabel(thread)).toBe('Current Member · Messages')
  })

  it('picks the screen default and resolves invalid member scopes', () => {
    expect(defaultPaletteScope(home)).toBe('messages')
    expect(defaultPaletteScope(blogDir)).toBe('blogs')
    expect(defaultPaletteScope(blogMember)).toBe('member')
    expect(defaultPaletteScope(thread)).toBe('member')
    expect(defaultPaletteScope(digest)).toBe('blogs')
    expect(resolvePaletteScope('member', home)).toBe('messages')
    expect(resolvePaletteScope('member', blogDir)).toBe('blogs')
    expect(resolvePaletteScope('member', blogMember)).toBe('member')
    expect(resolvePaletteScope('member', thread)).toBe('member')
    expect(resolvePaletteScope('blogs', blogMember)).toBe('blogs')
    expect(resolvePaletteScope(null, thread)).toBe('member')
  })
})

describe('palette URL params', () => {
  it('reads q/scope and treats presence of either as open', () => {
    expect(readPaletteParams('#/talk/nogizaka46')).toEqual({
      open: false,
      query: '',
      scope: null,
    })
    expect(readPaletteParams('#/talk/nogizaka46?q=hello&scope=messages')).toEqual({
      open: true,
      query: 'hello',
      scope: 'messages',
    })
    expect(readPaletteParams('#/blog/nogizaka46/test?q=&scope=blogs')).toEqual({
      open: true,
      query: '',
      scope: 'blogs',
    })
    expect(readPaletteParams('#/talk/nogizaka46?scope=member')).toEqual({
      open: true,
      query: '',
      scope: 'member',
    })
    expect(readPaletteParams('#/talk/nogizaka46?q=x&scope=junk')).toEqual({
      open: true,
      query: 'x',
      scope: null,
    })
    expect(readPaletteParams('#/talk/nogizaka46?q=x&scope=bad&msg=4')).toMatchObject({
      open: true,
      query: 'x',
      scope: null,
    })
  })

  it('round-trips through existing route params in order and strips cleanly', () => {
    const route = '#/blog/nogizaka46/masuda_rino?sort=oldest&p=2&month=2026-11'
    const shared = withPaletteParams(route, { open: true, query: 'ライブ 2026', scope: 'member' })
    expect(shared).toBe(
      `#/blog/nogizaka46/masuda_rino?sort=oldest&p=2&month=2026-11&q=${encodeURIComponent('ライブ 2026').replace(/%20/g, '+')}&scope=member`,
    )
    expect(readPaletteParams(shared)).toEqual({
      open: true,
      query: 'ライブ 2026',
      scope: 'member',
    })
    expect(stripPaletteParams(shared)).toBe(route)
    expect(withPaletteParams(shared, { open: false, query: '', scope: 'member' })).toBe(route)
  })

  it('replaces an existing palette query without duplicating params', () => {
    const base = withPaletteParams('#/talk/nogizaka46?msg=4', {
      open: true,
      query: 'a',
      scope: 'messages',
    })
    const next = withPaletteParams(base, { open: true, query: 'b', scope: 'blogs' })
    expect(next.match(/[?&]q=/g)).toHaveLength(1)
    expect(next.match(/[?&]scope=/g)).toHaveLength(1)
    expect(next).toContain('msg=4')
    expect(readPaletteParams(next)).toMatchObject({ query: 'b', scope: 'blogs' })
  })
})
