<script lang="ts">
  /* Member-page digest surfaces: the reserved member-card slot (Phase 3), the
     monthly digest timeline (chips that select the month filter), and the
     selected month's digest panel above the post feed. Pure renderer — the
     parent loads /api/digests/member/<key> and hides it when the endpoint is
     unavailable/gated. All links are real <a href> hash routes: the timeline
     chip selects ?month=, each citation opens ?post= in the current listing
     context. */
  import type { MemberDigests } from '../lib/types'
  import { ui } from '../lib/store.svelte'
  import {
    digestCitationHref,
    digestKindLabel,
    digestMetaLabel,
    digestMonthHref,
    findDigestForMonth,
    normalizeDigestMonth,
  } from '../lib/digests'
  import { fmtMonthKey, fmtMonthKeyLong } from '../lib/format'

  let { digest }: { digest: MemberDigests } = $props()

  const timeline = $derived(digest.months)
  const currentMonth = $derived(normalizeDigestMonth(ui.blogMonth))
  const monthDigest = $derived(findDigestForMonth(digest.months, ui.blogMonth))
</script>

{#if digest.card}
  <!-- Phase 3: the member card (reference facts + recency-weighted sections)
       mounts in this slot. -->
  <section class="digest-card-slot" aria-label="Member summary"></section>
{/if}

<div class="member-digests">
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
</div>
