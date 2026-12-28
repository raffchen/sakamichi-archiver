<script lang="ts">
  /* Shared compact month/year archive calendar (post rail + member list).
     Renders the rail's existing .rail-cal-* markup so both surfaces share one
     grid/ARIA contract; the parent supplies the popover or sheet wrapper. */
  import { fmtMonthKeyLong } from '../lib/format'
  import { icon } from '../lib/icons'

  let {
    months,
    year,
    selected,
    onpick,
    onyear,
    allLabel = 'All months',
  }: {
    months: { month: string; count: number }[]
    year: string
    selected: string | null
    onpick: (month: string | null) => void
    onyear: (year: string) => void
    allLabel?: string
  } = $props()

  const MONTH_CELLS = [
    { mm: '01', short: 'Jan' },
    { mm: '02', short: 'Feb' },
    { mm: '03', short: 'Mar' },
    { mm: '04', short: 'Apr' },
    { mm: '05', short: 'May' },
    { mm: '06', short: 'Jun' },
    { mm: '07', short: 'Jul' },
    { mm: '08', short: 'Aug' },
    { mm: '09', short: 'Sep' },
    { mm: '10', short: 'Oct' },
    { mm: '11', short: 'Nov' },
    { mm: '12', short: 'Dec' },
  ] as const

  const postCount = (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}`
  const monthCounts = $derived(new Map(months.map((m) => [m.month, m.count])))
  const years = $derived(
    [...new Set(months.map((m) => m.month.slice(0, 4)))].sort((a, b) => b.localeCompare(a)),
  )
  const calIdx = $derived(years.indexOf(year))
  function stepYear(y: string | undefined) {
    if (y && years.includes(y)) onyear(y)
  }
</script>

<div class="rail-cal-head">
  <button
    type="button"
    class="rail-cal-step"
    aria-label="Older year"
    title="Older year"
    disabled={calIdx < 0 || calIdx >= years.length - 1}
    onclick={() => stepYear(years[calIdx + 1])}
  >{@html icon('back')}</button>
  <span class="rail-cal-year-wrap">
    <select
      class="rail-cal-year"
      aria-label={`Calendar year ${year}`}
      value={year}
      onchange={(e) => onyear(e.currentTarget.value)}
    >
      {#each years as y (y)}
        <option value={y}>{y}</option>
      {/each}
    </select>
    <span class="rail-cal-year-chev" aria-hidden="true">{@html icon('chevron')}</span>
  </span>
  <button
    type="button"
    class="rail-cal-step"
    aria-label="Newer year"
    title="Newer year"
    disabled={calIdx <= 0}
    onclick={() => stepYear(years[calIdx - 1])}
  >{@html icon('forward')}</button>
</div>
<div class="rail-cal-grid" role="group" aria-label={`Months in ${year}`}>
  {#each MONTH_CELLS as cell (cell.mm)}
    {@const mk = `${year}-${cell.mm}`}
    {@const count = monthCounts.get(mk) ?? 0}
    <button
      type="button"
      class:on={selected === mk}
      disabled={count === 0}
      aria-pressed={selected === mk}
      aria-label={`${cell.short}${count ? ` ${count}` : ''} — ${fmtMonthKeyLong(mk)}${count ? `, ${postCount(count)}` : ', no posts'}`}
      title={count
        ? `${fmtMonthKeyLong(mk)} · ${postCount(count)}`
        : `${fmtMonthKeyLong(mk)} · no posts`}
      onclick={() => onpick(mk)}
    >
      <span class="rail-cal-m">{cell.short}</span>
      {#if count > 0}<span class="rail-cal-n">{count}</span>{/if}
    </button>
  {/each}
</div>
<button
  type="button"
  class="rail-cal-latest"
  class:on={!selected}
  aria-pressed={!selected}
  onclick={() => onpick(null)}
>{allLabel}</button>
