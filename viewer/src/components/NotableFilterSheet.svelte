<script lang="ts">
  /* Digest filter sheet for widths below the three-pane breakpoint: bottom
     sheet on phones, right-side drawer on 2-pane desktop (the shared .sheet
     rules handle both). On ≥ 73.75rem the same controls live in the sticky
     right rail (NotableRail.svelte). Mounted from App outside .phone so the
     inert background and dialog focus trap cover the whole app. */
  import { fade, fly } from 'svelte/transition'
  import { ui } from '../lib/store.svelte'
  import { dialog } from '../lib/dialog'
  import { motionDuration, sheetFly } from '../lib/motion.svelte'
  import { icon } from '../lib/icons'
  import Scrollbar from './Scrollbar.svelte'
  import { notableKindLabel, notableMonthLabel } from '../lib/notables'
  import {
    activeNotableKindFilters,
    notableKindCounts,
    notableKindHidden,
    notableKindsFor,
    notableView,
    requestNotableMonthJump,
    resetNotableKinds,
    siteNotableMonths,
    toggleNotableKind,
    visibleNotableMonths,
  } from '../lib/notableView.svelte'

  let { onclose }: { onclose: () => void } = $props()
  let dfsScrollEl = $state<HTMLElement | null>(null)

  const siteMonths = $derived(siteNotableMonths(ui.site))
  const visibleMonths = $derived(visibleNotableMonths(siteMonths))
  const kinds = $derived(notableKindsFor(siteMonths))
  const counts = $derived(notableKindCounts(siteMonths))
  const totalAll = $derived(siteMonths.reduce((n, m) => n + m.storylines.length, 0))
  const totalVisible = $derived(visibleMonths.reduce((n, m) => n + m.storylines.length, 0))
  const activeFilters = $derived(activeNotableKindFilters())

  function jump(month: string) {
    requestNotableMonthJump(month)
    onclose()
  }
</script>

<!-- the backdrop closes on click; Esc is handled by use:dialog -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="sheet dfs"
  role="presentation"
  transition:fade={{ duration: motionDuration(120) }}
  onclick={onclose}
>
  <div
    id="digest-filter-sheet"
    class="card"
    role="dialog"
    aria-modal="true"
    aria-labelledby="digest-filter-title"
    tabindex="0"
    transition:fly={sheetFly()}
    onclick={(e) => e.stopPropagation()}
    use:dialog={{ onClose: onclose }}
  >
    <header class="dfs-head">
      <h2 id="digest-filter-title">Filter Digest</h2>
      <button class="dfs-close" type="button" aria-label="Close filters" onclick={onclose}>
        {@html icon('xmark')}
      </button>
    </header>

    <div class="dfs-scrollwrap">
    <div class="dfs-body" bind:this={dfsScrollEl}>
      <section class="dfs-section" aria-labelledby="dfs-kinds-title">
        <h3 id="dfs-kinds-title">Kinds</h3>
        {#if kinds.length}
          <div class="notable-kind-filters">
            {#each kinds as kind (kind)}
              <button
                class="notable-kind-filter"
                type="button"
                aria-pressed={!notableKindHidden(kind)}
                onclick={() => toggleNotableKind(kind)}
              >
                <span class="notable-kind-filter-dot" data-kind={kind} aria-hidden="true"></span>
                <span class="notable-kind-filter-label">{notableKindLabel(kind)}</span>
                <span class="notable-kind-filter-count">{counts[kind] ?? 0}</span>
                <span class="notable-kind-check" aria-hidden="true">{@html icon('check')}</span>
              </button>
            {/each}
          </div>
          <p class="notable-kind-summary" aria-live="polite" aria-atomic="true">
            {totalVisible === totalAll
              ? `Showing all ${totalAll} happenings`
              : `Showing ${totalVisible} of ${totalAll} happenings`}
          </p>
        {:else}
          <p class="notable-filter-note">No happenings yet.</p>
        {/if}
      </section>

      <section class="dfs-section" aria-labelledby="dfs-months-title">
        <h3 id="dfs-months-title">Jump to month</h3>
        {#if visibleMonths.length}
          <div class="notable-month-jumps">
            {#each visibleMonths as m (m.month)}
              <button
                class="notable-month-jump"
                class:on={notableView.activeMonth === m.month}
                type="button"
                data-month={m.month}
                aria-current={notableView.activeMonth === m.month ? 'true' : undefined}
                onclick={() => jump(m.month)}
              >
                <span class="notable-month-jump-label">{notableMonthLabel(m.month)}</span>
                <span class="notable-month-jump-count">{m.storylines.length}</span>
              </button>
            {/each}
          </div>
        {:else}
          <p class="notable-filter-note">No months shown.</p>
        {/if}
      </section>
    </div>
    <Scrollbar nested scroller={dfsScrollEl} />
    </div>

    <footer class="dfs-foot">
      <button
        class="notable-kind-reset dfs-reset"
        type="button"
        disabled={activeFilters === 0}
        onclick={resetNotableKinds}
      >Reset filters</button>
      <button class="dfs-done" type="button" onclick={onclose}>Done</button>
    </footer>
  </div>
</div>
