<script lang="ts">
  /* Member-page digest surfaces: verbatim fan-wiki career facts, the
     generated profile card, the monthly digest timeline (chips select the
     month filter), and the selected month's digest panel above the feed.
     Pure renderer — the parent loads /api/digests/member/<key> and hides it
     when the endpoint is unavailable. All links are real <a href> routes:
     timeline chips select ?month=, citations open ?post= in the current
     listing context. */
  import type { MemberDigests } from '../lib/types'
  import { ui } from '../lib/store.svelte'
  import {
    cardMetaLabel,
    cardStatsLine,
    digestCitationHref,
    digestKindLabel,
    digestMetaLabel,
    digestMonthHref,
    factRows,
    findDigestForMonth,
    normalizeDigestMonth,
    visibleCardSections,
  } from '../lib/digests'
  import { fmtMonthKey, fmtMonthKeyLong } from '../lib/format'

  let { digest }: { digest: MemberDigests } = $props()

  const timeline = $derived(digest.months)
  const currentMonth = $derived(normalizeDigestMonth(ui.blogMonth))
  const monthDigest = $derived(findDigestForMonth(digest.months, ui.blogMonth))
  const facts = $derived(factRows(digest.facts))
  const cardSections = $derived(digest.card ? visibleCardSections(digest.card, digest.months) : [])
  const hasAnything = $derived(Boolean(digest.facts || digest.card || timeline.length))
</script>

<div class="member-digests">
  {#if digest.facts}
    <section class="facts-panel" aria-label="Career facts" data-digest-facts>
      <header class="digest-head">
        <h2 class="panel-title">Career facts</h2>
        <p class="digest-meta">Source: fan wiki</p>
      </header>
      {#if facts.length}
        <dl class="facts-list">
          {#each facts as row}
            <div class="fact-row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          {/each}
        </dl>
      {/if}
    </section>
  {/if}

  {#if digest.card}
    <section class="digest-card-slot card-panel" aria-label="Member profile card" data-digest-card>
      <header class="digest-head">
        <h2 class="panel-title">Profile</h2>
        <p class="digest-meta card-meta">{cardMetaLabel(digest.card, digest.months.length)}</p>
        {#if cardStatsLine(digest.card.stats)}
          <p class="card-stats">{cardStatsLine(digest.card.stats)}</p>
        {/if}
      </header>
      {#each cardSections as section (section.key)}
        <div class="card-section">
          <h3>{section.label}</h3>
          <ul class="digest-bullets">
            {#each section.items as item}
              <li>
                <span class="digest-bullet-text">{item.text}</span>
                {#if item.last_seen}<span class="card-item-seen">{fmtMonthKey(item.last_seen)}</span>{/if}
                {#if item.evidence.length}
                  <span class="digest-cites">
                    {#each item.evidence as id}
                      <a href={digestCitationHref(ui, id)} aria-label={`Open post ${id}`}>#{id}</a>
                    {/each}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/each}
    </section>
  {/if}

  {#if timeline.length}
    <nav class="digest-timeline" aria-label="Monthly digests">
      <span class="digest-timeline-label" aria-hidden="true">Digests</span>
      <div class="digest-timeline-chips">
        {#each timeline as m (m.month)}
          <a
            class="digest-month-chip"
            class:on={currentMonth === m.month}
            href={digestMonthHref(ui, m.month)}
            aria-label={`${fmtMonthKeyLong(m.month)} digest — ${fmtMonthKey(m.month)}`}
            aria-current={currentMonth === m.month ? 'true' : undefined}
            data-digest-month={m.month}
          >{fmtMonthKey(m.month)}</a>
        {/each}
      </div>
    </nav>
  {/if}

  {#if monthDigest}
    <article
      class="digest-panel"
      aria-label={`${fmtMonthKeyLong(monthDigest.month)} digest`}
      data-digest-panel={monthDigest.month}
    >
      <header class="digest-head">
        <span class="digest-month">{fmtMonthKeyLong(monthDigest.month)}</span>
        <h2 class="digest-title">
          {monthDigest.title || `${fmtMonthKeyLong(monthDigest.month)} digest`}
        </h2>
        <p class="digest-meta">{digestMetaLabel(monthDigest)}</p>
      </header>
      {#if monthDigest.summary}
        <p class="digest-summary">{monthDigest.summary}</p>
      {/if}
      {#if monthDigest.bullets.length}
        <ul class="digest-bullets">
          {#each monthDigest.bullets as b}
            <li>
              <span class="digest-bullet-text">{b.text}</span>
              {#if b.post_ids.length}
                <span class="digest-cites">
                  {#each b.post_ids as id}
                    <a href={digestCitationHref(ui, id)} aria-label={`Open post ${id}`}>#{id}</a>
                  {/each}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if monthDigest.notable.length}
        <ul class="digest-notable">
          {#each monthDigest.notable as n}
            <li>
              <span class="digest-kind">{digestKindLabel(n.kind)}</span>
              <span class="digest-blurb">{n.blurb}</span>
              <a class="digest-cite" href={digestCitationHref(ui, n.post_id)} aria-label={`Open post ${n.post_id}`}>#{n.post_id}</a>
            </li>
          {/each}
        </ul>
      {/if}
    </article>
  {/if}

  {#if !hasAnything}
    <p class="digest-empty">No digests or member card yet.</p>
  {/if}
</div>
