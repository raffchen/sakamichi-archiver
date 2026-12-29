<script lang="ts">
  import type { Archive } from '../lib/types'
  import { dialog } from '../lib/dialog'
  import {
    fmtDateTime,
    fmtBlogStamp,
    fmtDayShort,
    fmtDur,
    fmtMonth,
    fmtStamp,
    sizeOf,
  } from '../lib/format'
  import { disp } from '../lib/display'
  import { blogPanel, blogMonth, stackedChart, blogRecent, sitePulse, BLOG_RANGES } from '../lib/blogStats'
  import type { BlogRange } from '../lib/blogStats'
  import { talkPanel, rosterGroups, memberPulse, TYPE_EMOJI } from '../lib/talkStats'
  import { ui } from '../lib/store.svelte'
  import { motionDuration, sheetFly } from '../lib/motion.svelte'
  import Scrollbar from './Scrollbar.svelte'
  import { onDestroy } from 'svelte'
  import { fade, fly } from 'svelte/transition'
  import { cubicOut } from 'svelte/easing'

  let {
    archive,
    blog,
    talkView,
    onclose,
    returnFocus = null,
    onclosed,
  }: {
    archive: Archive
    blog: boolean
    talkView: boolean
    onclose: () => void
    returnFocus?: HTMLElement | null
    onclosed?: () => void
  } = $props()
  let scrollEl = $state<HTMLElement | null>(null)
  onDestroy(() => onclosed?.())

  /* the panel mirrors whichever archive you opened it from: the blog tab gets
     the blog corpus, every talk view the message one (falling back to the
     bare member sheet when the archive is empty) */
  const panel = $derived(blog ? blogPanel(archive) : null)
  const talk = $derived(talkView && !blog ? talkPanel(archive) : null)
  /* timescale: the activity stats + chart re-scope to a trailing window that
     ends at the newest post. The selector only appears when the index carries
     stats.recent (an old index keeps the all-time panel). */
  const hasRanges = $derived(!!archive.blogs?.stats?.recent)
  /* the panel opens on the last month — the recent view is the reason to
     look at the info panel day to day; 'all' stays one tap away */
  let range = $state<BlogRange>('1m')
  /* the chart shows one site (its table row was clicked) or all sites; the
     selection is panel-local — it doesn't move the app's site switcher */
  let chartSite = $state<string | null>(null)
  const chartLabel = $derived(
    chartSite ? (archive.sites[chartSite]?.name ?? chartSite) : 'all sites',
  )
  const toggleChart = (site: string) => (chartSite = chartSite === site ? null : site)
  /* the range view of every activity stat; null in the all-time mode */
  const recent = $derived(
    panel && hasRanges && range !== 'all' ? blogRecent(archive, range, chartSite) : null,
  )
  /* one bar per year (all time) or per day/week/month (ranges), segmented by
     site in all-sites mode; a selected site is that site alone, in its color */
  const chart = $derived(!panel ? [] : recent ? recent.chart : stackedChart(panel.rows, chartSite))
  /* the pulse's busiest-day / most-active / newest-post lines follow the
     chart's site filter: range views already scope them in blogRecent,
     all-time swaps in the selected site's own values */
  const allBest = $derived(chartSite ? sitePulse(archive, chartSite) : null)
  const bestDay = $derived(
    recent ? recent.busiestDay : allBest ? allBest.busiestDay : (panel?.busiestDay ?? null),
  )
  const bestTop = $derived(recent ? recent.top : allBest ? allBest.top : (panel?.top ?? null))
  const newest = $derived(recent ? recent.newest : allBest ? allBest.last : (panel?.last ?? null))
  const postedMembers = $derived(
    recent ? recent.pulseMembers : allBest ? allBest.posted : (panel?.posted ?? 0),
  )
  /* pulse lines assembled as strings so separators only render when both
     sides exist (Svelte trims the whitespace between blocks) */
  const talkMedia = $derived(
    talk
      ? `${talk.mediaFiles.toLocaleString()} media files${talk.disk ? ` · ${sizeOf(talk.disk.bytes)}` : ''}`
      : '',
  )
  const fmtListen = (s: number) => (s >= 3600 ? `${Math.round(s / 360) / 10} h` : fmtDur(s))
  const talkPulse1 = $derived.by(() => {
    if (!talk) return ''
    const parts: string[] = []
    if (talk.last) parts.push(`newest message ${fmtStamp(talk.last)}`)
    return parts.join(' · ')
  })
  const talkBusiest = $derived(talk?.busiestDay ?? null)
  const talkPulse2 = $derived.by(() => {
    if (!talk) return ''
    const parts: string[] = []
    if (talk.last7 != null) parts.push(`${talk.last7} in the last 7 days`)
    if (talk.listen) parts.push(`listen/watch time ${fmtListen(talk.listen)}`)
    return parts.join(' · ')
  })
  /* compact member roster: chips by message count (desc, kana order on
     ties), grouped under small site headings when more than one site has
     members. The old row detail — media mix and date span — opens on tap or
     hover: hover via the title tooltip (desktop), tap via the expandable
     detail block (touch has no hover). One chip open at a time. */
  let chipOpen = $state<string | null>(null)
  const rankedMembers = $derived(
    archive.members
      .filter((m) => m.message_count > 0)
      .sort((a, b) => b.message_count - a.message_count),
  )
  const roster = $derived(rosterGroups(rankedMembers, archive.sites))
  /* the open chip fills with the member's own site color — matching the
     heading dot — rather than the tab's accent, which can contradict it;
     the count badge picks the same color up, white once open. Siteless
     members keep the tab accent. */
  const chipAccent = (m: (typeof rankedMembers)[number]) =>
    m.site ? `var(--site-${m.site}, var(--accent))` : 'var(--accent)'
  const memberTip = (m: (typeof rankedMembers)[number]) =>
    [
      `${m.message_count} messages`,
      `📷 ${m.counts.picture ?? 0} · 🎬 ${m.counts.video ?? 0} · 🔊 ${m.counts.voice ?? 0}`,
      m.first && m.last ? `${fmtDateTime(m.first)} → ${fmtDateTime(m.last)}` : null,
    ]
      .filter(Boolean)
      .join('\n')
  /* expanded-chip stats (memberPulse): subscription-age rate, most active
     day, last-7-days volume, listen/watch time — computed only for the one
     chip that's open, since each call walks the member's message rows */
  const openPulse = $derived.by(() => {
    if (!talk || !chipOpen) return null
    const m = archive.members.find((x) => x.slug === chipOpen)
    return m ? memberPulse(m, archive.generated_at) : null
  })
  /* the pulse lines render as separate rows — one stat per line reads far
     better in a chip-sized box than a joined ' · ' run */
  /* svelte's slide animates height only; the chip detail is wider than the
     header, so it also needs the horizontal axis — slide both at once */
  function slideChip(node: HTMLElement, { duration = motionDuration(180) }: { duration?: number } = {}) {
    const s = getComputedStyle(node)
    const w = node.offsetWidth
    const h = node.offsetHeight
    const px = (t: number, v: number) => `${t * v}px`
    return {
      duration,
      easing: cubicOut,
      css: (t: number) =>
        `overflow: hidden; width: ${px(t, w)}; height: ${px(t, h)};` +
        ` padding-top: ${px(t, parseFloat(s.paddingTop))};` +
        ` margin-top: ${px(t, parseFloat(s.marginTop))};` +
        ` border-top-width: ${px(t, parseFloat(s.borderTopWidth))}; min-height: 0;`,
    }
  }
  const chartMax = $derived(Math.max(...chart.map((y) => y.total), 1))
  /* y-axis gridlines: a nice round step (1/2/5 × 10^k) near a third of the
     peak, thinned so at most five lines — recomputed when the site filter
     changes the scale */
  const ticks = $derived.by(() => {
    if (!chart.length) return []
    const raw = chartMax / 3
    const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1)))
    let step = mag
    for (const m of [2, 5, 10]) if (m * mag <= raw) step = m * mag
    while (chartMax / step > 5) step *= 2
    step = Math.max(step, 1)
    const out: number[] = []
    for (let t = step; t <= chartMax; t += step) out.push(Math.round(t))
    return out
  })
  /* the pill shows the total; the tooltip breaks the bar into its sites */
  const chartTitle = (b: (typeof chart)[number]) =>
    [
      `${b.title}: ${b.total.toLocaleString()} posts`,
      ...b.segs.map((s) => `${archive.sites[s.site]?.roman ?? archive.sites[s.site]?.name ?? s.site} ${s.n.toLocaleString()}`),
    ].join('\n')
  /* dense charts (1M days, 6M weeks) thin their x labels from the right so
     the newest bucket always keeps one */
  const labelEvery = $derived(recent?.labelEvery ?? 1)
  const showLabel = (i: number) => (chart.length - 1 - i) % labelEvery === 0
</script>

<!-- the backdrop closes on click; Esc and ✕ cover the keyboard paths -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="sheet"
  role="presentation"
  transition:fade={{ duration: motionDuration(120) }}
  onclick={onclose}
>
  <div
    class="card sheet-scrollcard"
    role="dialog"
    aria-modal="true"
    aria-label={blog ? 'blog archive info' : 'archive info'}
    tabindex="0"
    transition:fly={sheetFly()}
    onclick={(e) => e.stopPropagation()}
    use:dialog={{ onClose: onclose, returnFocus }}
  >
    <div class="sheet-scrollwrap">
    <div class="sheet-scroll" bind:this={scrollEl}>
    {#if blog && panel}
      {@const v = recent ?? panel}
      <h2>Blog archive</h2>
      <button class="close" aria-label="close" onclick={onclose}>✕</button>
      {#if hasRanges}
        <!-- timescale: every activity stat and the chart re-scope to the
             trailing window; 'all' keeps the archive-wide view -->
        <div class="ranges" role="group" aria-label="timescale">
          {#each BLOG_RANGES as r (r.id)}
            <button
              class="range"
              aria-pressed={range === r.id}
              title={r.title}
              onclick={() => (range = r.id)}
            >{r.label}</button>
          {/each}
        </div>
      {/if}
      <p class="big">
        {v.posts.toLocaleString()} posts · {v.members}{recent ? ' members posted' : ' members'} ({v.members - v.graduated} current / {v.graduated} graduated)
      </p>
      <p>
        {blogMonth(v.first) ?? '—'} → {blogMonth(v.last) ?? '—'}<br />
        {#if v.images}
          {v.images.files.toLocaleString()} images · {sizeOf(v.images.bytes)}
        {/if}
      </p>
      <p>
        {v.graduatedPosts.toLocaleString()} posts ({Math.round((v.graduatedPosts / Math.max(v.posts, 1)) * 100)}%)
        were written by members who have since graduated
      </p>

      <table class="site-table">
        <thead>
          <tr>
            <th></th>
            <th class="r" title={recent ? 'members who posted in this range' : undefined}>{recent ? 'active' : 'members'}</th>
            <th class="r">posts</th>
            <th class="r">first → last</th>
          </tr>
        </thead>
        <tbody>
          {#each v.rows as r (r.site)}
            <!-- clicking anywhere on the row filters the chart to that site;
                 the site-name button is the keyboard/AT path (the row click is
                 a pointer convenience only) -->
            <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
            <tr
              class:cur={r.site === ui.site}
              class:sel={r.site === chartSite}
              onclick={() => toggleChart(r.site)}
            >
              <td>
                <i class="dot" style="background: var(--site-{r.site})"></i>
                <button
                  class="row-filter"
                  aria-pressed={r.site === chartSite}
                  aria-label={`${r.label}${archive.sites[r.site]?.roman ? ` (${archive.sites[r.site]?.roman})` : ''} — show posts per ${recent?.unit ?? 'year'}`}
                  title={`show this site's posts per ${recent?.unit ?? 'year'}`}
                  onclick={(e) => {
                    e.stopPropagation()
                    toggleChart(r.site)
                  }}><span lang="ja">{r.label}</span></button><br />
                <span style="color:var(--muted);font-size:12px">{r.graduated} graduated</span>
              </td>
              <td class="r">{r.members}</td>
              <td class="r">{r.posts.toLocaleString()}</td>
              <td class="r">
                {blogMonth(r.first) ?? '—'}<br />
                <span style="color:var(--muted);font-size:12px">→ {blogMonth(r.last) ?? '—'}</span>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>

      {#if chart.length}
        <p class="chartcap">
          posts per {recent?.unit ?? 'year'} — <span lang={chartSite ? 'ja' : undefined}>{chartLabel}</span>{#if recent}
            <span class="period">{' · '}{recent.period}</span>{/if}{#if chartSite}
            <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
            <button class="clear" onclick={() => (chartSite = null)}>· show all sites</button>{/if}
        </p>
        <div class="chart" role="group" aria-label={`posts per ${recent?.unit ?? 'year'}`}>
          <!-- the visual bars/axis are decorative; this list is the chart's
               text alternative (the .ycol titles are pointer-only) -->
          <ul class="sr-only">
            {#each chart as y (y.key)}
              <li>{chartTitle(y).replaceAll('\n', ' · ')}</li>
            {/each}
          </ul>
          <div class="grid" aria-hidden="true">
            {#each ticks as t (t)}
              <div class="tick" style="bottom: {(t / chartMax) * 100}%">
                <span class="tlabel">{t.toLocaleString()}</span>
                <i class="tline"></i>
              </div>
            {/each}
          </div>
          <div class="years" class:dense={labelEvery > 1} aria-hidden="true">
            {#each chart as y (y.key)}
              <div
                class="ycol"
                style="--h: {Math.max((y.total / chartMax) * 100, 2)}%"
                title={chartTitle(y)}
              >
                <span class="ycount">{y.total.toLocaleString()}</span>
                <div class="ybar">
                  {#each y.segs as s (s.site)}
                    <i
                      class="seg"
                      style="height: {(s.n / y.total) * 100}%; background: var(--site-{s.site})"
                    ></i>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
        </div>
        <div class="xlabels" class:dense={labelEvery > 1} aria-hidden="true">
          {#each chart as y, i (y.key)}
            <span class="xslot">{#if showLabel(i)}<span class="xlab">{y.label}</span>{/if}</span>
          {/each}
        </div>
      {/if}

      <p class="pulse">
        {newest
          ? `newest post ${fmtBlogStamp(newest)} · `
          : ''}{postedMembers}
        {postedMembers === 1 ? 'member' : 'members'} posted{#if recent}{' '}in the {recent.title}{/if}
      </p>
      <p class="pulse">
        {#if bestDay}busiest day: {bestDay.date} — {bestDay.count} posts<br />{/if}
        {#if bestTop}most {recent ? 'active' : 'prolific'}: <span lang="ja">{bestTop.name}</span> — {bestTop.count.toLocaleString()} posts{bestTop.graduated
          ? ' · graduated'
          : ''}{/if}{#if !bestDay && !bestTop}{recent ? 'no posts in this range' : 'no posts archived for this site'}{/if}
      </p>

      <p class="note">
        blog stamps are Japan time (JST)<br />
        index: {fmtDateTime(archive.generated_at)}<br />
      </p>
    {:else if talkView && talk}
      <h2>Message archive</h2>
      <button class="close" aria-label="close" onclick={onclose}>✕</button>
      <p class="big">
        {talk.msgs.toLocaleString()} messages · {talk.members} members ({talk.sites}
        {talk.sites === 1 ? 'site' : 'sites'})
      </p>
      <p>
        {talk.first ? fmtMonth(talk.first) : '—'} → {talk.last ? fmtMonth(talk.last) : '—'}<br />
        {talkMedia}
      </p>

      <!-- message-type mix: one proportion bar + the counts as a legend -->
      {#if talk.msgs}
        <div class="mix" role="img" aria-label="message type mix">
          {#each talk.types as t (t.type)}
            {#if t.n}
              <i
                class="mixseg"
                style="width: {(t.n / talk.msgs) * 100}%; background: var(--mix-{t.type})"
                title={`${TYPE_EMOJI[t.type]} ${t.type} — ${t.n.toLocaleString()} (${Math.round((t.n / talk.msgs) * 100)}%)`}
              ></i>
            {/if}
          {/each}
        </div>
        <p class="mixlegend">
          {#each talk.types as t, i (t.type)}{#if t.n}{i ? ' · ' : ''}{TYPE_EMOJI[t.type]}
            {t.n.toLocaleString()}{/if}{/each}
        </p>
      {/if}

      {#each roster as g (g.key)}
        {#if roster.length > 1 && g.name}
          <div class="chiph">
            <i class="dot" style="background: var(--site-{g.key}, var(--accent))"></i><span lang="ja">{g.name}</span>
          </div>
        {/if}
        <div class="chips">
          {#each g.members as m (m.slug)}
            <button
              class="chip"
              class:open={chipOpen === m.slug}
              aria-expanded={chipOpen === m.slug}
              style={`--chip-accent: ${chipAccent(m)}`}
              title={memberTip(m)}
              onclick={() => (chipOpen = chipOpen === m.slug ? null : m.slug)}
            >
              <span class="ch">
                <span class="cn" lang={m.roman ? undefined : 'ja'}>{m.roman ?? m.name}</span>
                <span class="cc">{m.message_count}</span>
              </span>
              {#if chipOpen === m.slug}
                <span class="cd" transition:slideChip>
                  <span class="cdrow">
                    {m.message_count} messages{#if openPulse?.perDay != null}
                      · {openPulse.perDay.toFixed(1)}/day over {openPulse.days}
                      {openPulse.days === 1 ? 'day' : 'days'}{/if}
                  </span>
                  <span class="cdrow">📷 {m.counts.picture ?? 0} · 🎬 {m.counts.video ?? 0} · 🔊 {m.counts.voice ?? 0}</span>
                  {#if m.first && m.last}<span class="cdrow">{fmtDateTime(m.first)} → {fmtDateTime(m.last)}</span>{/if}
                  {#if openPulse?.busiestDay}<span class="cdrow">most active <span lang="ja">{fmtDayShort(openPulse.busiestDay.day)}</span> — {openPulse.busiestDay.count}</span>{/if}
                  {#if openPulse?.last7 != null}<span class="cdrow">{openPulse.last7} in the last 7 days</span>{/if}
                  {#if openPulse?.listen}<span class="cdrow">{fmtListen(openPulse.listen)} listen/watch</span>{/if}
                </span>
              {/if}
            </button>
          {/each}
        </div>
      {/each}

      <p class="pulse">{talkPulse1}{#if talkBusiest}{talkPulse1 ? ' · ' : ''}busiest day <span lang="ja">{fmtDayShort(talkBusiest.day)}</span> — {talkBusiest.count} messages{/if}</p>
      <p class="pulse">{talkPulse2}</p>
      <p class="pulse">
        {#if talk.topRate}top talker: <span lang="ja">{talk.topRate.member.name}</span> —
          {talk.topRate.perDay.toFixed(1)} msgs/day ({talk.topRate.msgs.toLocaleString()} in
          {talk.topRate.days}
          {talk.topRate.days === 1 ? 'day' : 'days'}){/if}
      </p>
      {#if talk.missing}
        <p class="pulse">⚠ {talk.missing} messages were never archived (files missing upstream)</p>
      {/if}

      <p class="note">
        index: {fmtDateTime(archive.generated_at)}<br />
        timestamps shown in your browser's timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone})<br />
        <br />
        new messages appear here automatically after each sync<br />
      </p>
    {:else}
      <h2>Archive</h2>
      <button class="close" aria-label="close" onclick={onclose}>✕</button>
      <table>
        <tbody>
          {#each archive.members as m (m.slug)}
            <tr>
              <td>
                <span lang={m.roman ? undefined : 'ja'}>{m.roman ?? m.name}</span><br />
                <span style="color:var(--muted);font-size:12px"><span lang="ja">{m.name}</span> · group {m.group_id} · {m.site}</span>
              </td>
              <td class="r">
                {m.message_count} msgs<br />
                <span style="color:var(--muted);font-size:12px"
                  >📷{m.counts.picture ?? 0} 🎬{m.counts.video ?? 0} 🔊{m.counts.voice ?? 0}</span
                >
              </td>
              <td class="r">
                {fmtDateTime(m.first ?? '')}<br />
                <span style="color:var(--muted);font-size:12px">→ {fmtDateTime(m.last ?? '')}</span>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      <p class="note">
        {archive.totals.messages} messages · {archive.totals.media} media files<br />
        index: {fmtDateTime(archive.generated_at)}<br />
        timestamps shown in your browser's timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone})<br />
        <br />
        new messages appear here automatically after each sync<br />
      </p>
    {/if}
    </div>
    <Scrollbar nested scroller={scrollEl} />
    </div>
  </div>
</div>

<style>
  .close {
    position: absolute;
    top: 17px;
    right: 2px;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    font-size: 20px;
    color: var(--muted);
    transition: background-color var(--t-state), color var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    .close:hover {
      background: var(--press);
      color: var(--ink);
    }
  }
  .close:active {
    background: var(--press);
    color: var(--ink);
    transform: scale(var(--tap));
  }
  .card {
    position: relative;
  }
  .sheet-scroll {
    padding: 16px 16px calc(20px + env(safe-area-inset-bottom));
  }
  .big {
    font-size: 15px;
  }
  /* timescale selector: the filter sheet's secondary-pill language, so the
     panel's stat scope reads as a control, not as another stat line */
  .ranges {
    display: flex;
    gap: 6px;
    margin: 0 0 12px;
  }
  .range {
    min-height: 32px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--raise);
    color: var(--filter-ink, var(--muted));
    font-weight: 600;
    font-size: 12.5px;
    cursor: pointer;
    transition: border-color var(--t-state), background-color var(--t-state), color var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    .range:not([aria-pressed='true']):hover {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 6%, var(--raise));
    }
  }
  .range:active {
    transform: scale(var(--chip));
  }
  .range[aria-pressed='true'] {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent, #fff);
  }
  .range:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  .period {
    color: var(--muted);
  }
  /* posts-per-year chart: a fixed-height plot area so the bars, gridlines
     and the year-label row below all share one scale. The left gutter holds
     the tick labels; the top margin leaves room for the count pill of the
     tallest bar. */
  /* the site table sits above the chart: the chart caption follows it */
  table {
    margin: 4px 0 10px;
  }
  .row-filter {
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    text-align: left;
    cursor: pointer;
    /* no hover/press of its own: the label and the row are one destination, and
       the row's wash is the cue for both. Underline on hover is the one thing
       the vocabulary forbids (underlines mark the quiet text buttons), so this
       label has no hover tell at all — the row it lives in has the wash. */
  }
  .row-filter:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
    border-radius: 3px;
  }
  .chart {
    position: relative;
    margin: 22px 0 0 48px;
  }
  .grid {
    position: absolute;
    left: -48px;
    right: 0;
    top: 0;
    bottom: 0;
    pointer-events: none;
  }
  /* a zero-height anchor at the tick's exact height; line and label both
     center on it (label via translateY) so gridlines match the bar scale */
  .tick {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
  }
  .tlabel {
    position: absolute;
    left: 0;
    width: 44px;
    text-align: right;
    font-size: 11px;
    line-height: 1;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    /* the label's box top starts at the anchor (a 0-height element), so
       centering on the line means shifting UP half the box, not down */
    transform: translateY(-50%);
  }
  .tline {
    position: absolute;
    left: 48px;
    right: 0;
    top: 0;
    border-top: 1px solid var(--line);
  }
  .years {
    display: flex;
    align-items: stretch;
    gap: 6px;
    height: 72px;
  }
  /* dense ranges (1M days, 6M weeks): thin the gaps so 26–30 bars still fit
     the phone-width card; labels thin out via labelEvery */
  .years.dense {
    gap: 2px;
  }
  .ycol {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    min-width: 0;
    position: relative;
    height: 100%;
  }
  .ybar {
    width: 100%;
    max-width: 22px;
    border-radius: 3px 3px 0 0;
    background: var(--accent, var(--ink));
    opacity: 0.75;
    height: var(--h);
    /* segments stack bottom-up in the table's site order */
    display: flex;
    flex-direction: column-reverse;
    overflow: hidden;
  }
  .seg {
    display: block;
    width: 100%;
    flex: none;
  }
  /* legend: each table row carries its site's chart color */
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-right: 5px;
    vertical-align: 1px;
  }
  /* exact count on hover — a pill floating just above the bar top; the year
     span keeps its layout slot so the row never shifts. Touch devices have no
     hover, so the counts stay visible there instead. */
  .ycount {
    position: absolute;
    bottom: calc(var(--h) + 4px);
    left: 50%;
    transform: translateX(-50%);
    font-size: 11px;
    line-height: 1;
    padding: 3px 6px;
    font-variant-numeric: tabular-nums;
    border-radius: 8px;
    background: var(--raise, #fff);
    border: 1px solid var(--line);
    color: var(--ink);
    white-space: nowrap;
    opacity: 0;
    /* a reveal, not a press: state timing like every other hover fade */
    transition: opacity var(--t-state);
    pointer-events: none;
    z-index: 1;
  }
  .ycol:hover .ycount {
    opacity: 1;
  }
  @media (hover: none) {
    .ycount {
      opacity: 1;
    }
    /* 30 daily counts don't fit as pills — the axis + text alternative carry
       the values on touch, the report stays readable */
    .years.dense .ycount {
      display: none;
    }
  }
  /* year labels live in their own row under the plot so the gridlines line
     up with the bar tops exactly. Each slot is empty unless it carries a
     label (dense ranges thin theirs); the label itself is absolutely
     positioned so sparse text can overflow its 12px slot without wrapping,
     while the edge slots clamp to the plot so nothing clips at the card */
  .xlabels {
    display: flex;
    gap: 6px;
    margin: 3px 0 12px 48px;
    height: 16px;
  }
  .xslot {
    flex: 1;
    min-width: 0;
    position: relative;
  }
  .xlab {
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    font-size: 11px;
    line-height: 1.4;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* Only the dense ranges need the edge clamp: their labels are date strings
     wider than the ~12px slots, so a centred edge label would run off the
     card. Year/month labels are short enough to centre over their bar —
     clamping them would visibly detach the first/last label from the bar. */
  .xlabels.dense .xslot:last-child .xlab {
    left: auto;
    right: 0;
    transform: none;
  }
  .xlabels.dense {
    gap: 2px;
  }
  tr.cur td {
    font-weight: 600;
  }
  /* the charted site is a persistent state, so it wears the accent tint the
     rest of the app gives a selection (.pg-num.cur, .ts-pill[aria-pressed],
     .sites a.on) — not the grey --press, which is what a hover is. 8% is the
     ceiling the muted 12px labels allow: it keeps --muted at 4.69:1 on
     nogi's accent, where 12% dropped it to 4.4:1 (AA needs 4.5). */
  tr.sel td {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  tbody tr {
    cursor: pointer;
  }
  .site-table td {
    transition: background-color var(--t-state);
  }
  @media (hover: hover) {
    .site-table tbody tr:not(.sel):hover td {
      background: var(--press);
    }
  }
  /* press: the label and the row it sits in are one destination — both toggle
     this site's chart — so the press belongs to the whole row rather than to
     the label. One step clearly deeper than the hover wash: the row is wide, so
     the same 8% the narrow .hit rows take reads as almost nothing here.
     :active reaches the tr while the pointer is down anywhere in it. */
  .site-table tbody tr:not(.sel):active td {
    background: color-mix(in srgb, var(--ink) 14%, transparent);
  }
  /* the charted row presses too — clicking it is how you turn it off — and it
     keeps its accent hue while deepening, so a press never looks like a
     different row's state. Both press rules sit after the hover at the same
     weight, so the deeper wash wins while the pointer is still on the row. */
  .site-table tbody tr.sel:active td {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .chartcap {
    color: var(--muted);
    font-size: 13px;
    margin-bottom: 4px;
  }
  .clear {
    color: var(--accent-ink, var(--ink));
    font-size: 13px;
    margin-left: 6px;
    transition: color var(--t-state), opacity var(--t-state);
  }
  @media (hover: hover) {
    .clear:hover {
      color: var(--ink);
    }
  }
  .clear:active {
    color: var(--ink);
    opacity: 0.7;
  }
  .pulse {
    color: var(--muted);
    font-size: 13px;
  }
  /* message-type mix: neutral + theme colors, legend line under the bar */
  .mix {
    --mix-text: var(--muted);
    --mix-picture: var(--accent);
    --mix-video: var(--accent-2);
    --mix-voice: var(--ink);
    display: flex;
    height: 10px;
    border-radius: 5px;
    overflow: hidden;
    margin: 10px 0 4px;
  }
  .mixseg {
    display: block;
    height: 100%;
  }
  .mixlegend {
    color: var(--muted);
    font-size: 13px;
    margin-bottom: 10px;
  }
  /* compact member roster — pill chips wrapping 2–3 per row instead of a
     three-line table row per member, grouped under site headings */
  .chiph {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 6px 0 2px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .chiph .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start; /* a taller expanded chip must not stretch its neighbours */
    gap: 6px;
    margin: 4px 0 12px;
  }
  .chip {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 12px;
    background: var(--pill-bg);
    max-width: 100%;
    /* the chips are real buttons (tap-to-expand) — strip the UA chrome */
    border: 0;
    font: inherit;
    text-align: left;
    cursor: pointer;
    /* background eases between pill and accent while the detail slides */
    transition: background-color var(--t-state), filter var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    .chip:not(.open):hover {
      background: color-mix(in srgb, var(--ink) 8%, var(--pill-bg));
    }
    .chip.open:hover {
      filter: brightness(1.06);
    }
  }
  .chip:active {
    transform: scale(var(--chip));
  }
  /* always a column: the header span holds name + count on one line, the
     detail block slots underneath when open */
  .chip {
    flex-direction: column;
    align-items: flex-start;
  }
  .chip.open {
    background: var(--chip-accent, var(--accent));
    border-radius: 12px;
  }
  /* accent container: white on top like the site headers do (the pale pink
     saka accent included) */
  .chip.open .cn,
  .chip.open .cc {
    color: #fff;
  }
  .chip.open .cd {
    color: rgba(255, 255, 255, 0.85);
    border-top-color: rgba(255, 255, 255, 0.35);
  }
  .ch {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
  }
  .cd {
    display: flex;
    flex-direction: column;
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  .cdrow {
    display: block;
  }
  .cn {
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cc {
    font-size: 12px;
    font-weight: 600;
    /* the member's site color (--chip-accent on the chip); falls back to
       the tab accent — white once the chip is open (rule above) */
    color: var(--chip-accent, var(--accent));
  }
</style>
