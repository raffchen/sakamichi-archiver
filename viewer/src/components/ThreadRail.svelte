<script lang="ts">
  /* Desktop right rail for a Talk thread: member profile + a compact media
     preview whose "View gallery" link is the single desktop gallery entry. */
  import type { Archive, Member } from '../lib/types'
  import { ui } from '../lib/store.svelte'
  import { galleryHref } from '../lib/back-href'
  import { memberHash } from '../lib/blog-hash'
  import { disp } from '../lib/display'

  let { archive, member }: { archive: Archive; member: Member } = $props()

  const site = $derived(member.site ?? ui.site)
  const media = $derived(
    member.messages
      .filter((m) => m.file)
      .slice(-6)
      .reverse(),
  )
  const mediaCount = $derived(member.messages.filter((m) => m.file).length)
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
        <span class="rail-media-tile">
          <img src={m.thumb ?? m.file ?? ''} alt="" loading="lazy" />
        </span>
      {/each}
    </div>
  {:else}
    <p class="rail-note">No media archived.</p>
  {/if}
  <a class="rail-link" href={galleryHref(ui, member.slug)}>View gallery →</a>
</div>
