<script lang="ts">
  /* Desktop right rail for Digest (≥ 73.75rem): kind filters on top of the
     month jump, both collapsible cards. The feed itself lives in
     Notable.svelte; both read the shared state in lib/notableView.svelte.ts.
     Below the three-pane threshold the same controls move into the
     header-triggered filter sheet. */
  import { ui } from '../lib/store.svelte'
  import { fmtFull } from '../lib/format'
  import { latestNotableGenerated, notableKindLabel, notableMonthLabel } from '../lib/notables'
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
  import { icon } from '../lib/icons'

  let kindsOpen = $state(true)
  let monthsOpen = $state(true)
  function syncOpen(which: 'kinds' | 'months', e: Event) {
    const open = (e.currentTarget as HTMLDetailsElement).open
    if (which === 'kinds') kindsOpen = open
    else monthsOpen = open
  }

  const siteMonths = $derived(siteNotableMonths(ui.site))
  const visibleMonths = $derived(visibleNotableMonths(siteMonths))
  const kinds = $derived(notableKindsFor(siteMonths))
  const counts = $derived(notableKindCounts(siteMonths))
  const totalAll = $derived(siteMonths.reduce((n, m) => n + m.storylines.length, 0))
  const totalVisible = $derived(visibleMonths.reduce((n, m) => n + m.storylines.length, 0))
  const activeFilters = $derived(activeNotableKindFilters())
  /* per-site newest month generation stamp (not the global payload max,
     which can come from another site's more recent regeneration) */
  const generatedAt = $derived(latestNotableGenerated(siteMonths))
</script>

<section class="rail-card notable-rail-card">
  <details
    class="acc notable-rail-details"
    open={kindsOpen}
    ontoggle={(e) => syncOpen('kinds', e)}
  >
    <summary class="panel-toggle notable-rail-toggle">
      <h3>Kinds</h3>
      <span class="panel-chev" aria-hidden="true">{@html icon('chevron')}</span>
    </summary>
    <div class="disc" inert={!kindsOpen}>
      <div id="digest-rail-kinds" class="disc-inner">
        <div class="notable-rail-body">
          {#if !notableView.payload}
            <p class="notable-filter-note">{notableView.error ? 'Could not load.' : 'Loading…'}</p>
          {:else if kinds.length}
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
            <button
              class="notable-kind-reset"
              type="button"
              disabled={activeFilters === 0}
              onclick={resetNotableKinds}
            >Reset filters</button>
          {:else}
            <p class="notable-filter-note">No happenings yet.</p>
          {/if}
        </div>
      </div>
    </div>
  </details>
</section>

<section class="rail-card notable-rail-card">
  <details
    class="acc notable-rail-details"
    open={monthsOpen}
    ontoggle={(e) => syncOpen('months', e)}
  >
    <summary class="panel-toggle notable-rail-toggle">
      <h3>Months</h3>
      <span class="panel-chev" aria-hidden="true">{@html icon('chevron')}</span>
    </summary>
    <div class="disc" inert={!monthsOpen}>
      <div id="digest-rail-months" class="disc-inner">
        <div class="notable-rail-body">
          {#if !notableView.payload}
            <p class="notable-filter-note">{notableView.error ? 'Could not load.' : 'Loading…'}</p>
          {:else if visibleMonths.length}
            <nav class="notable-month-jumps" aria-label="Jump to month">
              {#each visibleMonths as m (m.month)}
                <button
                  class="notable-month-jump"
                  class:on={notableView.activeMonth === m.month}
                  type="button"
                  data-month={m.month}
                  aria-current={notableView.activeMonth === m.month ? 'true' : undefined}
                  aria-controls={`notable-month-${m.month}`}
                  onclick={() => requestNotableMonthJump(m.month)}
                >
                  <span class="notable-month-jump-label">{notableMonthLabel(m.month)}</span>
                  <span class="notable-month-jump-count">{m.storylines.length}</span>
                </button>
              {/each}
            </nav>
          {:else}
            <p class="notable-filter-note">No months shown.</p>
          {/if}
        </div>
      </div>
    </div>
  </details>
</section>

{#if notableView.payload && generatedAt}
  <p class="notable-rail-updated">
    <span>Digest generated</span>
    <time datetime={generatedAt}>{fmtFull(generatedAt)}</time>
  </p>
{/if}
