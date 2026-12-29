<script lang="ts">
  /* 4.3: cold-load placeholder cards matching the real .blog-post-row box
     (106px thumb + title/lead lines) so rows land at their final y. */
  let { count = 4 }: { count?: number } = $props()
  const items = $derived(Array.from({ length: count }, (_, i) => i))
</script>

{#each items as i (i)}
  <div class="blog-post-row is-skel" aria-hidden="true">
    <div class="row-thumb"><span class="skel skel-thumb"></span></div>
    <div class="row-text">
      <div class="tx">
        <span class="skel skel-line ttl-line"></span>
        <span class="skel skel-line lead-line"></span>
        <span class="skel skel-line lead-line short"></span>
      </div>
    </div>
  </div>
{/each}
