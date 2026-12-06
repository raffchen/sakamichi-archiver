<script lang="ts">
  /* shared blog pager — ⏮ ‹ numbered window › ⏭, used by both the member
     post list and the cross-member feed. Every control is a real <a href>
     to the page's own address (hrefFor builds it from the caller's state)
     and a read-only `page` for the "you are here" marker: the URL owns the
     page, so the router restores it on Back/Forward and the pager never
     writes state. At an end there is no address to offer — an anchor can't
     be disabled — so those two slots render inert spans, which keeps them
     out of the tab order exactly like the disabled buttons did.
     The numbered window tracks the column the way the card grids pick their
     column count: 3 numbers at the 430px floor, 5 up to tablet-wide, 7 beyond
     — all three steps are odd so (win - 1) / 2 keeps the window centered;
     below ~560px the row also compacts (.blog-pager.compact in app.css). */
  let {
    page,
    pages,
    colW,
    label = 'pagination',
    hrefFor,
  }: {
    page: number
    pages: number
    colW: number
    label?: string
    /* the address of page n in the caller's own route — the pager is shared by
       the member list and the feed, so only the caller knows the shape */
    hrefFor: (page: number) => string
  } = $props()

  const win = $derived(colW < 460 ? 3 : colW < 660 ? 5 : 7)
  const compact = $derived(colW > 0 && colW < 560)
  /* the clickable page numbers: win numbers centered on the current page,
     '…' where the window is detached from an end (edges are the ⏮/⏭ job) */
  const nums = $derived.by<(number | '…')[]>(() => {
    if (pages <= win) return Array.from({ length: pages }, (_, i) => i + 1)
    const half = (win - 1) / 2
    let lo = Math.max(1, page - half)
    const hi = Math.min(pages, lo + win - 1)
    lo = Math.max(1, hi - win + 1) // pin the window to the last page
    const out: (number | '…')[] = []
    if (lo > 1) out.push('…')
    for (let n = lo; n <= hi; n++) out.push(n)
    if (hi < pages) out.push('…')
    return out
  })
</script>

{#if pages > 1}
  <nav class="blog-pager" class:compact aria-label={label}>
    {#if page > 1}
      <a class="pg-btn" href={hrefFor(1)} aria-label="first page">
        <i class="fa-solid fa-angles-left"></i>
      </a>
      <a class="pg-btn" href={hrefFor(page - 1)} aria-label="previous page">
        <i class="fa-solid fa-chevron-left"></i>
      </a>
    {:else}
      <span class="pg-btn off" aria-hidden="true"><i class="fa-solid fa-angles-left"></i></span>
      <span class="pg-btn off" aria-hidden="true"><i class="fa-solid fa-chevron-left"></i></span>
    {/if}
    <!-- index-keyed: nums can hold TWO '…' markers (window strictly
         interior), and duplicate string keys break the keyed diff —
         with 9 pages, page 5 was the only page that hit it -->
    {#each nums as n, i (i)}
      {#if n === '…'}
        <span class="pg-dots">…</span>
      {:else if n === page}
        <span class="pg-num cur" aria-current="page">{n}</span>
      {:else}
        <a class="pg-num" href={hrefFor(n)}>{n}</a>
      {/if}
    {/each}
    {#if page < pages}
      <a class="pg-btn" href={hrefFor(page + 1)} aria-label="next page">
        <i class="fa-solid fa-chevron-right"></i>
      </a>
      <a class="pg-btn" href={hrefFor(pages)} aria-label="last page">
        <i class="fa-solid fa-angles-right"></i>
      </a>
    {:else}
      <span class="pg-btn off" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
      <span class="pg-btn off" aria-hidden="true"><i class="fa-solid fa-angles-right"></i></span>
    {/if}
  </nav>
{/if}
