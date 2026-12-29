<script lang="ts">
  /* Phone month/year filter bottom sheet (3.3). Mounted from App outside
     .phone so the modal dialog contract/inert background covers the shell;
     selecting a month updates the member-list ?month= filter in place. */
  import { fade, fly } from 'svelte/transition'
  import MonthCalendar from './MonthCalendar.svelte'
  import { dialog } from '../lib/dialog'
  import { icon } from '../lib/icons'
  import { motionDuration, sheetFly } from '../lib/motion.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import {
    closeMonthSheet,
    monthSheet,
    monthSheetReturnFocus,
    ui,
  } from '../lib/store.svelte'

  const years = [...new Set(monthSheet.months.map((m) => m.month.slice(0, 4)))].sort((a, b) =>
    b.localeCompare(a),
  )
  let year = $state(monthSheet.selected?.slice(0, 4) ?? years[0] ?? '')
  let scrollEl = $state<HTMLElement | null>(null)

  function pick(month: string | null) {
    if (ui.blogMonth !== month) {
      ui.blogMonth = month
      ui.blogPage = 1
    }
    closeMonthSheet()
  }
  function setYear(y: string) {
    if (years.includes(y)) year = y
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="sheet month-sheet"
  role="presentation"
  transition:fade={{ duration: motionDuration(120) }}
  onclick={closeMonthSheet}
>
  <div
    id="blog-month-sheet"
    class="card sheet-scrollcard"
    role="dialog"
    aria-modal="true"
    aria-label="Filter posts by month"
    tabindex="-1"
    transition:fly={sheetFly()}
    use:dialog={{ onClose: closeMonthSheet, returnFocus: monthSheetReturnFocus() }}
    onclick={(e) => e.stopPropagation()}
  >
    <div class="sheet-scrollwrap">
    <div class="sheet-scroll" bind:this={scrollEl}>
    <header class="mbm-head">
      <h2>Filter by month</h2>
      <button type="button" class="mbm-close" aria-label="Close" onclick={closeMonthSheet}>
        {@html icon('xmark')}
      </button>
    </header>
    <MonthCalendar
      months={monthSheet.months}
      year={year}
      selected={monthSheet.selected}
      onpick={pick}
      onyear={setYear}
      allLabel="All months"
    />
    </div>
    <Scrollbar nested scroller={scrollEl} />
    </div>
  </div>
</div>

<style>
  .mbm-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  .mbm-head h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
  }
  .mbm-close {
    width: 44px;
    height: 44px;
    margin-right: -8px;
    display: grid;
    place-items: center;
    border-radius: 10px;
    color: var(--muted);
    transition: background-color var(--t-state), color var(--t-state);
  }
  .mbm-close :global(svg) {
    width: 18px;
    height: 18px;
    display: block;
  }
  @media (hover: hover) {
    .mbm-close:hover {
      background: var(--press);
      color: var(--ink);
    }
  }
  .mbm-close:active {
    background: var(--press);
    color: var(--ink);
  }
</style>
