<script lang="ts">
  /* shared blog pager — ⏮ ‹ numbered window › ⏭, used by both the member
     post list and the cross-member feed. Every control is a real <a href>
     to the page's own address (hrefFor builds it from the caller's state)
     and a read-only `page` for the "you are here" marker: the URL owns the
     page, so the router restores it on Back/Forward and the pager never
     writes state. At an end there is no address to offer — an anchor can't
     be disabled — so those two slots render inert spans, which keeps them
     out of the tab order exactly like the disabled buttons did.
     The numbered window is derived from the measured column and the row's
     own control dimensions (first/prev/next/last + up to two dots + 36px
     circles with 12px gaps), capped at 3..7 odd so (win - 1) / 2 keeps the
     window centered. Below the width a default-spaced 5-number row needs,
     the row compacts (.blog-pager.compact in app.css). */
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

  /* Mirrors .blog-pager's CSS: 36px controls, 12px gaps, 18px dot slots;
     the column carries ~14px inline padding on each side. Worst case has
     4 arrow slots + 2 dots; solve for how many numbers fit, then clamp to an
     odd 3..7 window. */
  const CTRL = 36
  const GAP = 12
  const DOTS = 18
  const COL_PAD = 28
  const fixed = 4 * CTRL + 2 * DOTS + 8 * GAP
  const capacity = $derived(Math.floor((colW - COL_PAD - fixed) / (CTRL + GAP)))
  const win = $derived(Math.max(3, Math.min(7, capacity % 2 === 0 ? capacity - 1 : capacity)))
  /* default-spaced 5-number row: 9 circles + 2 dots + 10 gaps, plus the
     column's inline padding (508px → 32rem) */
  const compact = $derived(colW > 0 && colW < 32 * 16)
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
      <a class="pg-btn" data-page={1} href={hrefFor(1)} aria-label="first page">
        <i class="fa-solid fa-angles-left"></i>
      </a>
      <a class="pg-btn" data-page={page - 1} href={hrefFor(page - 1)} aria-label="previous page">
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
        <span class="pg-num cur" data-page={n} aria-current="page" tabindex="-1">{n}</span>
      {:else}
        <a class="pg-num" data-page={n} href={hrefFor(n)}>{n}</a>
      {/if}
    {/each}
    {#if page < pages}
      <a class="pg-btn" data-page={page + 1} href={hrefFor(page + 1)} aria-label="next page">
        <i class="fa-solid fa-chevron-right"></i>
      </a>
      <a class="pg-btn" data-page={pages} href={hrefFor(pages)} aria-label="last page">
        <i class="fa-solid fa-angles-right"></i>
      </a>
    {:else}
      <span class="pg-btn off" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
      <span class="pg-btn off" aria-hidden="true"><i class="fa-solid fa-angles-right"></i></span>
    {/if}
  </nav>
{/if}
