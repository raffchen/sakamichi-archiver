<script lang="ts">
  /* one blog post — the app's article view: pink title, gray stamp, then the
     post HTML with locally archived images. Tapping an image opens the shared
     global lightbox (same viewer as message media). */
  import type { Archive, BlogEntry } from '../lib/types'
  import { back, genSettingKey, showBlogLightbox, toggleTheme, ui } from '../lib/store.svelte'
  import { blogHash } from '../lib/blog-hash'
  import { fmtFull } from '../lib/format'
  import { normalizeBlogContent } from '../lib/blog-html'
  import { icon } from '../lib/icons'
  import Scrollbar from './Scrollbar.svelte'

  let { archive }: { archive: Archive } = $props()

  const key = $derived(ui.blogMember!)
  const postId = $derived(ui.blogPost!)

  let entry = $state<BlogEntry | null>(null)
  let error = $state('')
  let body = $state<HTMLElement | null>(null)
  let screen = $state<HTMLElement | null>(null)

  /* the post footer's prev/next come from the detail response itself —
     the member list is paginated (25/page), so a post view can't chain
     from it across page boundaries (ids are strings on the wire,
     ui.blogPost is a number — openBlog accepts both) */
  type NavStub = { id: string; title: string | null; key?: string }
  let nav = $state<{ prev: NavStub | null; next: NavStub | null } | null>(null)

  /* the footer's prev/next carry the SAME context the post itself was
     opened with — blogHash re-serializes the state with the target post
     id, so a chained link keeps its listing (from= and everything it
     implies) and the chain's back target stays put */
  /* Site-scope stubs also carry the owning member's key — a chained post
     URL must name the TARGET post's member, or the detail route would
     look for its id in the current member's file and 404. */
  const navHref = (stub: NavStub) =>
    blogHash({ ...ui, blogMember: stub.key ?? key, blogPost: Number(stub.id) })

  $effect(() => {
    entry = null
    nav = null
    error = ''
    screen?.scrollTo(0, 0) // a chained post opens at the top, like a fresh tap
    /* the URL's from= (mirrored in ui.blogPostFrom) picks the chain context: a
       feed-origin post asks the site-scope route — prev/next walk the
       whole site's feed chronologically (prev = older, next = newer, the
       same convention the member scope follows) with the ⚙ filters
       riding as exclude= (the same mapping the feed list fetch uses).
       Member/search origins keep the author-scoped chain in the member
       list's order. */
    const inFeed = ui.blogPostFrom === 'feed'
    const site = archive.blogs?.members.find((b) => b.key === key)?.site
    const gradHidden = inFeed && site ? ui.blogGradHiddenSites.includes(site) : false
    const exclude =
      inFeed && site
        ? (archive.blogs?.members ?? [])
            .filter(
              (b) =>
                b.site === site &&
                b.key &&
                ((gradHidden && b.graduated) ||
                  ui.blogHiddenGens.includes(genSettingKey(site, b.gen_num))),
            )
            .map((b) => b.key as string)
        : []
    const qp = new URLSearchParams()
    if ((inFeed ? ui.blogSort : ui.blogMemberSort) === 'oldest') qp.set('order', 'asc')
    if (inFeed && site) qp.set('scope', 'site')
    if (exclude.length) qp.set('exclude', exclude.join(','))
    const qs = qp.toString()
    fetch(`/api/blog/${encodeURIComponent(key)}/${postId}${qs ? '?' + qs : ''}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entry: BlogEntry; prev: NavStub | null; next: NavStub | null }) => {
        entry = d.entry
        nav = d
      })
      .catch((e) => (error = String(e)))
  })

  /* wire up image taps once the HTML lands — the shared lightbox shows the
     post's images as one swipeable set, captioned by the post title */
  $effect(() => {
    if (!entry || !body) return
    const imgs = [...body.querySelectorAll('img')]
      .map((el) => (el as HTMLImageElement).getAttribute('src'))
      .filter((s): s is string => !!s)
    if (!imgs.length) return
    const handlers = imgs.map((src, i) => {
      const el = [...body!.querySelectorAll('img')].find((x) => x.getAttribute('src') === src)
      const fn = () => showBlogLightbox(imgs, i, entry!.at, entry!.title || null)
      el?.addEventListener('click', fn)
      return { el, fn }
    })
    return () => handlers.forEach(({ el, fn }) => el?.removeEventListener('click', fn))
  })
</script>

<header class="head">
  <button class="ic back" aria-label="back" onclick={() => back(null)}>
    <i class="fa-solid fa-chevron-left"></i>
  </button>
  <!-- the name links the member's list page 1 — real anchor, so middle-/
       ctrl-click opens the list in a new tab too -->
  <h1>
    <a class="head-name" href={`#/blog/${encodeURIComponent(key)}`}>{entry?.creator ?? ''}</a>
  </h1>
  <!-- dark-mode toggle in the trailing slot — keeps the title centered, and
       the theme is reachable on every blog screen -->
  <button
    class="ic"
    aria-label={ui.theme === 'dark' ? 'ライトモード / light mode' : 'ダークモード / dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
</header>

<div class="screen" bind:this={screen}>
  <div class="col blog-post">
    <Scrollbar />
  {#if error}
    <div class="muted-note">読み込み失敗 / {error}</div>
  {:else if !entry}
    <div class="muted-note">読み込み中…</div>
  {:else}
    <h2 class="bp-title">{entry.title || '(無題)'}</h2>
    <div class="bp-date">{fmtFull(entry.at)}</div>
    <div bind:this={body}>{@html normalizeBlogContent(entry.content ?? '')}</div>
    <div class="bp-end">— end —</div>
    {#if nav && (nav.prev || nav.next)}
      <nav class="bp-nav" aria-label="post navigation">
        {#if nav.prev}
          <a class="bp-nav-btn" href={navHref(nav.prev)}>
            <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
            <span class="txt">
              <span class="lbl">前の投稿</span>
              <span class="ttl">{nav.prev.title || '(無題)'}</span>
            </span>
          </a>
        {:else}
          <span></span>
        {/if}
        {#if nav.next}
          <a class="bp-nav-btn right" href={navHref(nav.next)}>
            <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
            <span class="txt">
              <span class="lbl">次の投稿</span>
              <span class="ttl">{nav.next.title || '(無題)'}</span>
            </span>
          </a>
        {:else}
          <span></span>
        {/if}
      </nav>
    {/if}
  {/if}
  </div>
</div>
