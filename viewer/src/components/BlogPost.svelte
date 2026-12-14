<script lang="ts">
  /* one blog post — the app's article view: pink title, gray stamp, then the
     post HTML with locally archived images. Tapping an image opens the shared
     global lightbox (same viewer as message media). */
  import type { Archive, BlogEntry } from '../lib/types'
  import { postBackHref } from '../lib/back-href'
  import {
    genSettingKey,
    memberSettingKey,
    POST_SCALES,
    postScaleLabel,
    setPostScale,
    showBlogLightbox,
    toggleTheme,
    ui,
    type PostScale,
  } from '../lib/store.svelte'
  import { announce } from '../lib/announce.svelte'
  import { tick, untrack } from 'svelte'
  import { blogHash, memberHash } from '../lib/blog-hash'
  import { fmtFull } from '../lib/format'
  import { normalizeBlogContent, sanitizeBlogContent } from '../lib/blog-html'
  import {
    blogProgress,
    isBlogRead,
    markBlogRead,
    setBlogProgress,
    READ_PCT,
  } from '../lib/blogRead.svelte'
  import { icon } from '../lib/icons'
  import { fitGap, screenFocus } from '../lib/actions'
  import Scrollbar from './Scrollbar.svelte'

  let { archive }: { archive: Archive } = $props()

  const key = $derived(ui.blogMember!)
  const postId = $derived(ui.blogPost!)

  let entry = $state<BlogEntry | null>(null)
  let error = $state('')
  const loadStatus = $derived(!entry && !error ? 'Loading post' : '')
  let body = $state<HTMLElement | null>(null)
  let screen = $state<HTMLElement | null>(null)

  /* read/unread + scroll-depth tracking (lib/blogRead.svelte)
     An unread post reads when its scroll depth reaches READ_PCT (95%) — or
     immediately when the whole article is already on screen (short posts,
     metadata-only backfill entries with empty bodies). Below that, the depth
     is recorded so reopening resumes where you left off. Manual marking lives
     in the member list (long-press selection bar). Read posts stop tracking. */
  const isRead = $derived(isBlogRead(key, postId))
  let barPct = $state<number | null>(null) // live progress-bar width, null = hidden
  let resumePct: number | null = null // the depth this open is resuming to
  let restoring = false // a programmatic (resume) scroll is in flight
  let userMoved = false // any real scroll since the resume landed
  let scrollRaf = 0
  let endMark = $state<HTMLElement | null>(null) // the "— end —" line, i.e. where reading stops

  /* the post's own reading range, in layout px: how far the reader has to
     scroll before the article (everything up to the "— end —" line) is
     fully on screen. The column's bottom padding and the prev/next footer
     live BELOW the end line and are chrome, not content — on a short post
     they are the only overflow, so measuring scrollHeight − clientHeight
     left a scrollbar (and ~33px of scroll) over a post that already fit,
     and READ_PCT could only be reached by scrolling nothing.
     <= 0 means the whole article is visible as it stands. Null when there's
     no end line yet (no entry / still loading) — callers fall back to the
     plain scroll range. Zoom-safe: rects are rendered px, scrollTop and
     clientHeight are layout px, so the two are reconciled through the
     rendered/ layout height ratio (the custom scrollbar's layoutZoom idea). */
  function postMax(el: HTMLElement): number | null {
    if (!endMark) return null
    const r = el.getBoundingClientRect()
    const zoom = el.clientHeight > 0 && r.height > 0 ? r.height / el.clientHeight : 1
    const endBottom = (endMark.getBoundingClientRect().bottom - r.top) / zoom + el.scrollTop
    return endBottom - el.clientHeight
  }

  /* images with no intrinsic size yet report zero height, so a post whose
     pictures haven't loaded can look like it already fits — don't call that
     one read until they're in */
  const imagesSettled = () =>
    [...(body?.querySelectorAll('img') ?? [])].every((img) => img.complete)

  const maxScroll = (el: HTMLElement) => postMax(el) ?? el.scrollHeight - el.clientHeight

  /* text size (the Aa menu). A scale flip re-flows the whole post, so px
     scrollTop would land the reader somewhere else: before the change we
     record the first block still fully visible at the top of the viewport
     and its offset from the viewport top, then put it back in place after
     the new layout has settled. Same idea as the resume logic below. */
  let sizeOpen = $state(false)
  let sizeBtn = $state<HTMLButtonElement>()

  function anchorTop(): { el: HTMLElement; offset: number } | null {
    if (!screen || !body) return null
    const top = screen.getBoundingClientRect().top
    const el = [...body.children].find(
      (c) => c.getBoundingClientRect().bottom > top,
    ) as HTMLElement | undefined
    return el ? { el, offset: el.getBoundingClientRect().top - top } : null
  }

  function pickScale(s: PostScale) {
    if (s !== ui.postScale) {
      const anchor = anchorTop()
      setPostScale(s)
      announce(`Text size ${postScaleLabel(s)}`)
      void tick().then(() => {
        if (!anchor || !screen) return
        const top = screen.getBoundingClientRect().top
        screen.scrollTop +=
          anchor.el.getBoundingClientRect().top - top - anchor.offset
      })
    }
    sizeOpen = false
    sizeBtn?.focus({ preventScroll: true })
  }

  function onScroll() {
    if (restoring) return // our own resume scroll isn't reading progress
    userMoved = true
    if (!entry || !screen || isBlogRead(key, postId)) return
    if (scrollRaf) return // one measurement per frame
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0
      if (!screen) return
      const max = maxScroll(screen)
      if (max <= 0) {
        /* the whole article is on screen and the reader moved anyway (the
           column's chrome still scrolls): nothing left to deepen */
        barPct = 100
        setBlogProgress(key, postId, 100)
        return
      }
      const pct = Math.min(100, (screen.scrollTop / max) * 100)
      barPct = pct
      /* >= READ_PCT marks the post read inside lib/blogRead */
      setBlogProgress(key, postId, pct)
    })
  }

  /* resume + the short-post case, once the fetched HTML is laid out. Images
     load lazily and grow scrollHeight, so while the user hasn't scrolled
     yet, each image landing re-applies the saved FRACTION — the position
     stays put in relative terms instead of drifting up as content grows. */
  $effect(() => {
    if (!entry || !screen) return
    const k = key
    const id = postId
    userMoved = false
    barPct = null
    resumePct = null
    const frame = requestAnimationFrame(() => {
      if (key !== k || postId !== id || !screen) return // raced
      const range = postMax(screen) // null: no end line laid out yet
      const max = range ?? screen.scrollHeight - screen.clientHeight
      const saved = blogProgress(k, id)
      const unread = !isBlogRead(k, id)
      /* nothing left to read (short post / empty backfill body): the whole
         article is on screen, so it reads on open */
      if (range != null ? range <= 0 : max <= 4) {
        if (!imagesSettled()) {
          /* lazy images with no size yet can still grow the post under this
             measurement — keep any saved fraction for onImgLoad to apply if
             they do, and decide the read after they land */
          if (saved != null && unread) resumePct = saved
          return
        }
        if (unread) markBlogRead(k, id)
        return
      }
      if (saved == null || !unread) return // fresh open: start at top
      resumePct = saved
      restoring = true
      screen.scrollTop = (saved / 100) * max
      requestAnimationFrame(() => (restoring = false))
    })
    /* lazy images landing under a not-yet-moved reader: keep the fraction
       (and re-check the fits-on-screen case the not-yet-loaded images may
       have been hiding) */
    const onImgLoad = () => {
      if (userMoved || !screen || isBlogRead(k, id)) return
      const range = postMax(screen)
      if (range != null && range <= 0) {
        if (imagesSettled()) markBlogRead(k, id)
        return
      }
      if (resumePct == null) return
      const max = range ?? screen.scrollHeight - screen.clientHeight
      if (max <= 0) return
      restoring = true
      screen.scrollTop = (resumePct / 100) * max
      requestAnimationFrame(() => (restoring = false))
    }
    screen.addEventListener('scroll', onScroll, { passive: true })
    screen.addEventListener('load', onImgLoad, true) // img load doesn't bubble
    screen.addEventListener('error', onImgLoad, true) // a broken image settles too
    return () => {
      cancelAnimationFrame(frame)
      if (scrollRaf) cancelAnimationFrame(scrollRaf)
      screen?.removeEventListener('scroll', onScroll)
      screen?.removeEventListener('load', onImgLoad, true)
      screen?.removeEventListener('error', onImgLoad, true)
      scrollRaf = 0
    }
  })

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

  /* one load at a time: a chained post (or a from=/sort change) can start a
     new fetch while the old one is still in flight — only the newest may
     write entry/nav/error, or a slow response would paint the wrong post */
  let loadSeq = 0

  $effect(() => {
    const k = key
    const id = postId
    const inFeed = ui.blogPostFrom === 'feed'
    const order = inFeed ? ui.blogSort : ui.blogMemberSort
    /* the filter state is user action, not sync traffic — read it here so a
       filter change still rebuilds the chain, then snapshot it below */
    const hiddenGens = ui.blogHiddenGens
    const hiddenMembers = ui.blogHiddenMembers
    /* the archive-derived half of the request is frozen at open time. A
       reindex swaps the archive under the running app on every sync; the
       post being read doesn't change when messages land elsewhere, so a
       reactive archive read here would blank it (entry = null) and refetch
       on each swap. The prev/next chain keeps the directory as it was when
       the post opened, which is exactly the listing the URL spells out. */
    const { site, exclude } = untrack(() => {
      const site = archive.blogs?.members.find((b) => b.key === k)?.site
      /* the grad/relay filters grey members rather than remove them, so the
         feed chain excludes gen-hidden AND individually hidden members — the
         filter sheet writes both into blogHiddenMembers ("Hide graduates"/
         "Hide relay" bulk-write member hides with no state of their own),
         and the feed list fetch already excludes both (hiddenFeedKeys in
         Blog.svelte). Without the member half, prev/next walked into posts
         the feed itself excluded (B2). */
      const exclude =
        inFeed && site
          ? (archive.blogs?.members ?? [])
              .filter(
                (b) =>
                  b.site === site &&
                  b.key &&
                  (hiddenGens.includes(genSettingKey(site, b.gen_num)) ||
                    hiddenMembers.includes(memberSettingKey(site, b.key))),
              )
              .map((b) => b.key as string)
          : []
      return { site, exclude }
    })

    entry = null
    nav = null
    error = ''
    screen?.scrollTo(0, 0) // a chained post opens at the top, like a fresh tap
    const seq = ++loadSeq
    const qp = new URLSearchParams()
    if (order === 'oldest') qp.set('order', 'asc')
    if (inFeed && site) qp.set('scope', 'site')
    if (exclude.length) qp.set('exclude', exclude.join(','))
    const qs = qp.toString()
    fetch(`/api/blog/${encodeURIComponent(k)}/${id}${qs ? '?' + qs : ''}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { entry: BlogEntry; prev: NavStub | null; next: NavStub | null }) => {
        if (seq !== loadSeq) return // a newer post/context took over
        entry = d.entry
        nav = d
      })
      .catch((e) => {
        if (seq !== loadSeq) return
        error = String(e)
      })
  })

  /* wire up image activation once the HTML lands — the shared lightbox shows
     the post's images as one swipeable set, captioned by the post title.
     A wrapper <button> (not role=button on the image) keeps the archived
     markup's block layout and gives every picture a real focusable control,
     so Enter/Space work for free. The rare upstream image-only link (dead
     hosts are already unwrapped by the normalizer) keeps its href for
     ctrl/meta-click, but a plain click/Enter opens the archived viewer. */
  $effect(() => {
    if (!entry || !body) return
    const items = [...body.querySelectorAll<HTMLImageElement>('img')]
      .map((el) => ({ el, src: el.getAttribute('src') }))
      .filter((x): x is { el: HTMLImageElement; src: string } => !!x.src)
    if (!items.length) return
    const srcs = items.map((x) => x.src)
    const openAt = (i: number, source?: Element | null) =>
      showBlogLightbox(srcs, i, entry!.at, entry!.title || null, source)
    const cleanups: (() => void)[] = []
    const wiredLinks = new Set<HTMLAnchorElement>()

    items.forEach(({ el: img }, i) => {
      const label = `Open image ${i + 1} of ${items.length}`
      const link = img.closest('a')
      if (link) {
        /* one handler per link; multiple images in one anchor would
           otherwise stack handlers (none in this archive) */
        if (wiredLinks.has(link)) return
        wiredLinks.add(link)
        const oldLabel = link.getAttribute('aria-label')
        link.setAttribute('aria-label', label)
        link.setAttribute('data-bp-img', '')
        const onClick = (e: MouseEvent) => {
          /* ctrl/meta/shift/middle-click keeps the original link */
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return
          e.preventDefault()
          openAt(i, img)
        }
        link.addEventListener('click', onClick)
        cleanups.push(() => {
          link.removeEventListener('click', onClick)
          link.removeAttribute('data-bp-img')
          if (oldLabel == null) link.removeAttribute('aria-label')
          else link.setAttribute('aria-label', oldLabel)
        })
        return
      }

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'bp-img-btn'
      btn.setAttribute('aria-label', label)
      img.replaceWith(btn)
      btn.appendChild(img)
      const onClick = () => openAt(i, img)
      btn.addEventListener('click', onClick)
      cleanups.push(() => {
        btn.removeEventListener('click', onClick)
        btn.replaceWith(img) // no-op when the body was already replaced
      })
    })
    return () => cleanups.forEach((fn) => fn())
  })
</script>

<svelte:window
  onkeydown={(e) => {
    /* the Aa popover is a disclosure, not a dialog: Escape closes it and
       hands focus back to the trigger (the ⇅ menu's contract) */
    if (e.key !== 'Escape' || !sizeOpen) return
    sizeOpen = false
    sizeBtn?.focus({ preventScroll: true })
  }}
/>

<header class="head">
  <!-- the chevron is a real <a href>: its target is the listing the post URL
       itself names in from= (the member's list, the feed, or the search that
       surfaced it) — see lib/back-href.ts -->
  <a class="ic back" aria-label="back" href={postBackHref(ui)}>
    <i class="fa-solid fa-chevron-left"></i>
  </a>
  <!-- the name links the member's list page 1 — real anchor, so middle-/
       ctrl-click opens the list in a new tab too -->
  <h1>
    <a class="head-name" lang="ja" href={memberHash(ui.site, key)}>{entry?.creator ?? ''}</a>
  </h1>
  <!-- read/unread marking lives in the member list's long-press selection
       bar — the post header carries only the text size and theme toggles -->
  <button
    class="ic bp-aa"
    aria-label={`text size (${postScaleLabel(ui.postScale)})`}
    aria-expanded={sizeOpen}
    aria-controls="bp-textsize"
    bind:this={sizeBtn}
    onclick={() => (sizeOpen = !sizeOpen)}
  >
    <span aria-hidden="true">Aa</span>
  </button>
  <button
    class="ic"
    aria-label={ui.theme === 'dark' ? 'Light mode' : 'Dark mode'}
    onclick={toggleTheme}
  >
    {@html icon(ui.theme === 'dark' ? 'sun' : 'moon')}
  </button>
  {#if sizeOpen}
    <button
      class="menu-backdrop"
      aria-label="close menu"
      tabindex="-1"
      onclick={() => (sizeOpen = false)}
    ></button>
    <!-- pressed pills (role=group + aria-pressed), the same control the Info
         sheet's timescale selector uses — one tap, and the current size is
         announced as pressed rather than hidden behind a check mark -->
    <div class="bp-textsize" id="bp-textsize" role="group" aria-label="text size">
      {#each POST_SCALES as s (s)}
        <button
          class="ts-pill"
          aria-pressed={ui.postScale === s}
          onclick={() => pickScale(s)}
        >{postScaleLabel(s)}</button>
      {/each}
    </div>
  {/if}
</header>

<!-- reading progress: thin accent bar under the header. It stays after the
     post reads — read posts render it full-width in the same accent color
     (the unread dot / % chip in the lists carries the state; the bar
     carries the depth) -->
<div class="bp-progress" aria-hidden="true">
  <div class="bp-progress-fill" style:width={`${isRead ? 100 : (barPct ?? 0)}%`}></div>
</div>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div id="main" class="screen" role="main" tabindex="0" use:screenFocus use:fitGap bind:this={screen}>
  <div class="col blog-post">
    <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{loadStatus}</p>
    <Scrollbar />
  {#if error}
    <div class="muted-note" role="alert">Could not load — {error}</div>
  {:else if !entry}
    <div class="muted-note">Loading…</div>
  {:else}
    <h2 class="bp-title" lang="ja">{entry.title || '(Untitled)'}</h2>
    <div class="bp-date">{fmtFull(entry.at)}</div>
    <div bind:this={body} class="bp-body" lang="ja">{@html sanitizeBlogContent(normalizeBlogContent(entry.content ?? ''))}</div>
    <div class="bp-end" bind:this={endMark}>— end —</div>
    {#if nav && (nav.prev || nav.next)}
      <nav class="bp-nav" aria-label="post navigation">
        {#if nav.prev}
          <a class="bp-nav-btn" href={navHref(nav.prev)}>
            <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
            <span class="txt">
              <span class="lbl">Previous post</span>
              <span class="ttl" lang="ja">{nav.prev.title || '(Untitled)'}</span>
            </span>
          </a>
        {:else}
          <span></span>
        {/if}
        {#if nav.next}
          <a class="bp-nav-btn right" href={navHref(nav.next)}>
            <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
            <span class="txt">
              <span class="lbl">Next post</span>
              <span class="ttl" lang="ja">{nav.next.title || '(Untitled)'}</span>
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
