<script lang="ts">
  /* Desktop right rail for a Talk thread: member profile + a compact media
     preview whose tiles open the viewer and whose "View gallery" link is the
     single desktop gallery entry. */
  import type { Archive, Member, Msg } from '../lib/types'
  import { showLightbox, ui } from '../lib/store.svelte'
  import { galleryHref, mediaHref } from '../lib/back-href'
  import { memberHash } from '../lib/blog-hash'
  import { fmtMediaStamp } from '../lib/format'
  import { disp } from '../lib/display'
  import { icon } from '../lib/icons'

  let { archive, member }: { archive: Archive; member: Member } = $props()

  const site = $derived(member.site ?? ui.site)
  const allMedia = $derived(member.messages.filter((m) => m.file))
  const media = $derived(allMedia.slice(-6).reverse())
  const mediaCount = $derived(allMedia.length)
  const mediaLabel = (m: Msg) => {
    const what =
      m.type === 'voice' ? 'Play voice message' : m.type === 'video' ? 'Play video' : 'Open photo'
    return `${what} — ${member.name} — ${fmtMediaStamp(m.at)}`
  }
  const openMedia = (e: MouseEvent, m: Msg) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
    e.preventDefault()
    const i = allMedia.findIndex((x) => x.id === m.id)
    if (i >= 0)
      showLightbox(allMedia, i, member.slug, (e.currentTarget as Element | null)?.querySelector('img'))
  }
  const blog = $derived.by(() => {
    const name = member.name.replace(/\s+/g, ' ').trim()
    return (
      archive.blogs?.members.find(
        (b) =>
          b.site === site &&
          (b.key === member.slug || b.name.replace(/\s+/g, ' ').trim() === name),
      ) ?? null
    )
  })
</script>

<div class="rail-card">
  <div class="rail-prof">
    {#if member.avatar || member.home}
      <img class="rail-pic" src={member.avatar ?? member.home ?? ''} alt="" loading="lazy" />
    {:else}
      <span class="rail-pic ph" aria-hidden="true"></span>
    {/if}
    <div>
      <div class="rail-name" lang="ja">{member.name}</div>
      {#if member.roman}<div class="rail-sub">{disp(member)}</div>{/if}
    </div>
  </div>
  {#if blog}
    <div class="rail-links one">
      <a class="rail-btn" href={memberHash(site, blog.key)}>Member blog</a>
    </div>
  {/if}
</div>

<div class="rail-card">
  <h3>Media · {mediaCount} items</h3>
  {#if media.length}
    <div class="rail-media-grid">
      {#each media as m (m.id)}
        <a
          class="rail-media-tile"
          href={mediaHref(ui, member.slug, m.id)}
          aria-label={mediaLabel(m)}
          onclick={(e) => openMedia(e, m)}
        >
          {#if m.type === 'voice'}
            <span class="rail-media-voice" aria-hidden="true">{@html icon('voice')}</span>
          {:else if m.type === 'video'}
            {#if m.poster ?? m.thumb}
              <img src={m.poster ?? m.thumb ?? ''} alt="" loading="lazy" />
            {:else}
              <span class="rail-media-ph" aria-hidden="true"></span>
            {/if}
            <span class="rail-media-play" aria-hidden="true"><i>{@html icon('play')}</i></span>
          {:else}
            {#if m.thumb ?? m.file}
              <img src={m.thumb ?? m.file ?? ''} alt="" loading="lazy" />
            {:else}
              <span class="rail-media-ph" aria-hidden="true"></span>
            {/if}
          {/if}
        </a>
      {/each}
    </div>
  {:else}
    <p class="rail-note">No media archived.</p>
  {/if}
  <a class="rail-link" href={galleryHref(ui, member.slug)}>View gallery →</a>
</div>
