<script lang="ts">
  /* The Blogs filter sheet — a bottom sheet in the info-sheet language
     (.sheet/.card), replacing the old settings dropdown now that filters
     go down to individual members. Design: one collapsed-by-default
     accordion per generation, each header a tri-state checkbox with a
     "shown/total" summary; expanded, it's a chip grid of that generation's
     members wearing the Talk tab's current-single artwork. The "Hide
     graduated members" / "Hide relay blogs" buttons are toggles over a
     bulk selection: on marks those members unselected (the same hide_m=
     state a hand-picked chip writes), off re-selects them — the filter
     does the hiding either way, and their chips read as the ordinary
     greyed-out off state while hidden. Whole-generation hides still ride
     hide=<gen>; member-level picks ride hide_m=<keys> — the click
     handlers below normalize between the two, so the state never carries
     both for the same generation (a gen hidden chip-by-chip collapses
     back to hide=<gen>, and picking a chip out of a hidden gen expands it
     into per-member keys). */
  import type { Archive, BlogMemberInfo } from '../lib/types'
  import { keynav } from '../lib/actions'
  import {
    activeFiltersFor,
    applyBlogFiltersFor,
    genSettingKey,
    resetFiltersFor,
    ui,
  } from '../lib/store.svelte'
  import { fade, fly } from 'svelte/transition'
  import { motionDuration, sheetFly } from '../lib/motion.svelte'
  import { icon } from '../lib/icons'
  import Scrollbar from './Scrollbar.svelte'

  let { archive, onclose }: { archive: Archive; onclose: () => void } = $props()

  /* the accordion scroller, handed to the rail (see the .bfs-scrollwrap
     markup: the rail is a sibling so it can't affect the region's scrolling) */
  let scrollEl = $state<HTMLElement>()

  /* dialog focus: the card itself takes focus on open (a screen reader
     announces the dialog; a phone keyboard doesn't pop open), and Tab is
     trapped inside the sheet while it's modal */
  const autoFocus = (node: HTMLElement) => node.focus({ preventScroll: true })
  let card = $state<HTMLElement>()
  function trapTab(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !card) return
    const items = Array.from(
      card.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(
      (el) =>
        !el.hidden &&
        el.offsetParent !== null &&
        !el.closest('[inert]') &&
        getComputedStyle(el).visibility !== 'hidden',
    )
    if (!items.length) {
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (!card.contains(active)) {
      e.preventDefault()
      first.focus()
    } else if (e.shiftKey && (active === first || active === card)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  /* the site's whole roster — the sheet's counts cover it all, so they
     always match what the directory can show under the current state */
  const roster = $derived(
    (archive.blogs?.members ?? []).filter((b) => b.site === ui.site),
  )

  /* one accordion per generation, oldest first + その他 last — a fixed
     order (not the directory's ⇅ sort) so sections don't jump while
     toggling inside the sheet */
  type Section = { gen: number | null; label: string; members: BlogMemberInfo[] }
  const sections = $derived.by(() => {
    const byNum = new Map<number, BlogMemberInfo[]>()
    const other: BlogMemberInfo[] = []
    for (const b of roster) {
      if (b.gen_num == null) {
        other.push(b)
        continue
      }
      const arr = byNum.get(b.gen_num) ?? []
      arr.push(b)
      byNum.set(b.gen_num, arr)
    }
    const out: Section[] = [...byNum.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([n, members]) => ({ gen: n as number | null, label: `${n}期生`, members }))
    if (other.length) out.push({ gen: null, label: 'その他', members: other })
    return out
  })

  /* this site's current hidden state, as plain sets of URL-side values
     (gen suffix strings: "4" / "other"; member keys) — the click handlers
     clone, mutate and commit them */
  const siteGens = $derived(
    new Set(
      ui.blogHiddenGens
        .filter((k) => k.startsWith(ui.site + ':'))
        .map((k) => k.slice(ui.site.length + 1)),
    ),
  )
  const siteMembers = $derived(
    new Set(
      ui.blogHiddenMembers
        .filter((k) => k.startsWith(ui.site + ':'))
        .map((k) => k.slice(ui.site.length + 1)),
    ),
  )

  const genKeyOf = (gen: number | null) => (gen === null ? 'other' : String(gen))
  const genHidden = (gen: number | null) => siteGens.has(genKeyOf(gen))
  const memberHidden = (b: BlogMemberInfo) => (b.key ? siteMembers.has(b.key) : false)

  /* per-generation open state — undefined falls back to collapsed (the
     summary + check carry the state; nothing auto-expands on open, not
     even partially-filtered generations). Keyed "<site>:<gen>" — 期生
     labels repeat across sites, and the sheet stays open through a site
     switch. */
  let genOpen = $state<Record<string, boolean>>({})
  const genOpenKey = (s: Section) => `${ui.site}:${genKeyOf(s.gen)}`
  const isOpen = (s: Section) => genOpen[genOpenKey(s)] ?? false
  function setOpen(s: Section, open: boolean) {
    if (isOpen(s) === open) return
    const next = { ...genOpen }
    next[genOpenKey(s)] = open
    genOpen = next
  }
  function syncOpen(e: Event, s: Section) {
    const el = e.currentTarget as HTMLDetailsElement
    if (searching) {
      /* the query drives every section open; keep the native toggle neutral */
      if (!el.open) el.open = true
      return
    }
    setOpen(s, el.open)
  }

  /* hand the whole desired state for this site to the store — it marks the
     URL replace and persists the saved default */
  function commit(f: { gens?: Set<string>; members?: Set<string> }) {
    const gens = f.gens ?? siteGens
    applyBlogFiltersFor(ui.site, {
      gens: [...gens].map((k) => (k === 'other' ? null : Number(k))),
      members: [...(f.members ?? siteMembers)],
    })
  }

  /* tri-state header: all visible → hide the whole generation (and drop any
     stale per-member keys); anything else → show everything (the standard
     partial-click-goes-to-checked rule). Gen and member keys never both
     carry the same generation. While searching the header describes the
     MATCHED subset and acts on exactly those chips — hiding matched
     members writes their member keys (a whole-gen hide would hide the
     unmatched too), showing them expands a whole-gen hide into per-member
     keys for whoever stays hidden, exactly like picking a chip out. */
  function clickGen(s: Section, scope: BlogMemberInfo[]) {
    const gens = new Set(siteGens)
    const members = new Set(siteMembers)
    const genKey = genKeyOf(s.gen)
    if (!searching) {
      const allVisible = scope.every((b) => !genHidden(s.gen) && !memberHidden(b))
      for (const b of s.members) if (b.key) members.delete(b.key)
      if (allVisible) gens.add(genKey)
      else gens.delete(genKey)
    } else if (scope.every((b) => !genHidden(s.gen) && !memberHidden(b))) {
      /* all matched visible → hide just them (their gen may already be
         wholly hidden, in which case there is nothing to write) */
      for (const b of scope) if (b.key && !genHidden(s.gen)) members.add(b.key)
      /* a generation hidden one chip at a time normalizes back to the
         whole-gen hide (the state never carries both forms for one gen) */
      for (const sec of sections) {
        if (!sec.members.length || !sec.members.every((m) => !m.key || members.has(m.key)))
          continue
        for (const m of sec.members) if (m.key) members.delete(m.key)
        gens.add(genKeyOf(sec.gen))
      }
    } else {
      /* some/all matched hidden → show them; if their generation is hidden
         whole, expand it into per-member keys so only they come back */
      if (gens.has(genKey)) {
        gens.delete(genKey)
        for (const m of s.members) if (m.key && !scope.includes(m)) members.add(m.key)
      }
      for (const b of scope) if (b.key) members.delete(b.key)
    }
    commit({ gens, members })
  }

  /* a chip toggles its own hidden key — unless its generation is hidden
     whole, in which case picking one member out expands the gen hide into
     per-member keys (everyone else stays hidden). A generation hidden one
     chip at a time normalizes back to the whole-gen hide. */
  function clickMember(s: Section, b: BlogMemberInfo) {
    if (!b.key) return
    const gens = new Set(siteGens)
    const members = new Set(siteMembers)
    const genKey = genKeyOf(s.gen)
    if (gens.has(genKey)) {
      gens.delete(genKey)
      for (const m of s.members) if (m.key && m.key !== b.key) members.add(m.key)
    } else {
      if (members.has(b.key)) members.delete(b.key)
      else members.add(b.key)
      if (s.members.every((m) => !m.key || members.has(m.key))) {
        for (const m of s.members) if (m.key) members.delete(m.key)
        gens.add(genKey)
      }
    }
    commit({ gens, members })
  }

  /* the apply buttons as toggles: on bulk-hides the site's graduated (or
     relay) members — the same hide_m= state a hand-picked chip writes,
     merged with whatever is already hidden — off un-hides them. The
     pressed state reads the member state back (every target hidden);
     Reset at the bottom clears it all. */
  function targetKeys(grad: boolean): string[] {
    return roster.filter((b) => b.key && (grad ? b.graduated : b.relay)).map((b) => b.key as string)
  }
  function allApplied(grad: boolean): boolean {
    const targets = roster.filter((b) => b.key && (grad ? b.graduated : b.relay))
    return (
      targets.length > 0 &&
      targets.every((b) => !b.key || siteMembers.has(b.key) || genHidden(b.gen_num))
    )
  }
  /* the off half of the toggle: the targets' keys leave the member list, and
     a whole-gen hide that covered any of them expands into per-member keys
     for whoever stays hidden — un-hiding one graduated member must not
     un-hide her whole generation. Expanded sections are NOT collapsed back
     (that would re-hide the targets); a section whose every keyed member is
     a target simply drops its gen hide and shows again. */
  function liftTargets(grad: boolean) {
    const members = new Set(siteMembers)
    for (const b of roster) {
      if (!b.key || !(grad ? b.graduated : b.relay)) continue
      members.delete(b.key)
    }
    const gens = new Set(siteGens)
    for (const sec of sections) {
      const genKey = genKeyOf(sec.gen)
      if (!gens.has(genKey)) continue
      if (!sec.members.some((b) => b.key && (grad ? b.graduated : b.relay))) continue
      gens.delete(genKey)
      for (const m of sec.members) {
        if (m.key && !(grad ? m.graduated : m.relay)) members.add(m.key)
      }
    }
    commit({ gens, members })
  }
  /* the on half: bulk-hide the targets, exactly like a chip click each */
  function applyTargets(grad: boolean) {
    const members = new Set(siteMembers)
    for (const b of roster) {
      if (!b.key || !(grad ? b.graduated : b.relay)) continue
      if (genHidden(b.gen_num)) continue // their generation already carries the hide
      members.add(b.key)
    }
    /* same normalization as a chip click: a generation whose every keyed
       member is now hidden collapses to the whole-gen hide (the state never
       carries both forms for one generation) */
    const gens = new Set(siteGens)
    for (const sec of sections) {
      if (!sec.members.length || !sec.members.every((m) => !m.key || members.has(m.key))) continue
      for (const m of sec.members) if (m.key) members.delete(m.key)
      gens.add(genKeyOf(sec.gen))
    }
    commit({ gens, members })
  }

  function toggleTargets(grad: boolean) {
    if (allApplied(grad)) liftTargets(grad)
    else applyTargets(grad)
  }

  /* member search — a view-only filter over the chip grid: it narrows what
     the sheet shows but never touches the selection state or the URL. A
     fresh sheet (it unmounts on close) starts from the full list. */
  let search = $state('')
  /* NFKC folds full-width latin (ＹＯＤＡ) and digits (４) onto their ascii
     forms, on both sides of the match; the katakana range then shifts down
     to hiragana (ヨダ → よだ), so either kana style finds a member whose
     reading is stored the other way. Runs after NFKC, which folds
     half-width katakana (ﾖﾀﾞ) into the full-width range first. Lowercase
     + strip every space (regular and full-width) so spacing never matters. */
  const normalizeQuery = (v: string) =>
    v
      .normalize('NFKC')
      .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
      .toLowerCase()
      .replace(/[\s\u3000]+/g, '')
  /* the kana reading (blog-generations.json — the sort key), the Japanese
     name, the romanized spelling and the generation label are all
     searchable — "yoda", "よだ", "与田", "４" all find the same member */
  const memberMatches = (b: BlogMemberInfo, q: string, label: string) =>
    !q || normalizeQuery(`${b.kana ?? ''}${b.name}${b.roman ?? ''}${label}`).includes(q)
  const query = $derived(normalizeQuery(search))
  const searching = $derived(query.length > 0)
  /* matched members per section; a section with none drops out of the sheet
     entirely, matching ones show only their matched chips */
  const matchedIn = (s: Section) =>
    searching ? s.members.filter((b) => memberMatches(b, query, s.label)) : s.members
  /* across the whole roster, for the status line and the empty state —
     summed over the sections so each member is matched with its own gen
     label (the label is searchable too: "4" finds everyone in 4期生) */
  const matchedTotal = $derived(
    searching ? sections.reduce((n, s) => n + matchedIn(s).length, 0) : roster.length,
  )
  function setSearch(v: string) {
    search = v
  }
  /* expand/collapse every section. Disabled while searching: the query
     drives the open state then. */
  function setAllOpen(open: boolean) {
    const next: Record<string, boolean> = {}
    for (const s of sections) next[genOpenKey(s)] = open
    genOpen = next
  }

  /* the sheet's summary: members the current state leaves visible, over the
     site's whole roster */
  const shownTotal = $derived(
    roster.filter((b) => !b.key || (!genHidden(b.gen_num) && !memberHidden(b))).length,
  )
  const hiddenCount = $derived(activeFiltersFor(ui.site))
</script>

<!-- the backdrop closes on click; Esc covers the keyboard path (the host
     view's Escape handler also closes it — both lead to onclose) -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div
  class="sheet bfs"
  role="presentation"
  transition:fade={{ duration: motionDuration(120) }}
  onclick={onclose}
  use:keynav={{ onEsc: onclose }}
>
  <div
    class="card"
    role="dialog"
    aria-modal="true"
    aria-label="blog filters"
    tabindex="0"
    bind:this={card}
    use:autoFocus
    transition:fly={sheetFly()}
    onclick={(e) => e.stopPropagation()}
    onkeydown={trapTab}
  >
    <header class="bfs-head">
      <h2>Filters</h2>
      <span class="bfs-count" aria-live="polite" aria-atomic="true">
        {shownTotal}/{roster.length} shown
      </span>
      <button class="bfs-done" onclick={onclose}>Done</button>
    </header>

    {#if !roster.length}
      <p class="bfs-note">
        Nothing archived for this site yet
      </p>
    {/if}

    <!-- member search — a view-only filter over the chip grid: matching
         generations open on their own, ones with no match drop out, and
         clearing restores the exact selection; the header check acts only
         on the matched chips while a query is active -->
    <div class="bfs-search">
      <div class="bfs-search-field">
        <span class="ic">{@html icon('search')}</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          class="bfs-search-input"
          type="text"
          placeholder="Search members"
          aria-label="search members"
          autocomplete="off"
          spellcheck="false"
          bind:value={search}
          onkeydown={(e) => {
            /* Esc clears the search first; stopPropagation keeps the sheet's
               window-level Esc (close) out of the way while a query shows */
            if (e.key === 'Escape' && search) {
              e.stopPropagation()
              setSearch('')
            }
          }}
        />
        {#if search}
          <button class="bfs-search-clear" aria-label="clear search" onclick={() => setSearch('')}>
            ×
          </button>
        {/if}
      </div>
      {#if searching}
        <p class="bfs-search-status" aria-live="polite">
          {matchedTotal === 0
            ? 'No members match'
            : matchedTotal === 1
              ? '1 member matches'
              : `${matchedTotal} members match`}
        </p>
      {/if}
    </div>

    <!-- bulk-select toggles, side by side: on marks the site's graduated
         (or relay) members unselected — the same hide_m= state a
         hand-picked chip writes — off un-hides them; the accent fill is
         the state. A site with no such members sits the button out. -->
    <div class="bfs-applies">
      <button
        class="bfs-apply"
        class:on={allApplied(true)}
        aria-pressed={allApplied(true)}
        aria-describedby={!targetKeys(true).length ? 'bfs-no-graduates' : undefined}
        disabled={!targetKeys(true).length}
        title={!targetKeys(true).length ? 'No graduated members here' : ''}
        onclick={() => toggleTargets(true)}
      >
        Hide graduates <span class="num">{targetKeys(true).length}</span>
      </button>
      <button
        class="bfs-apply"
        class:on={allApplied(false)}
        aria-pressed={allApplied(false)}
        aria-describedby={!targetKeys(false).length ? 'bfs-no-relays' : undefined}
        disabled={!targetKeys(false).length}
        title={!targetKeys(false).length ? 'No relay blogs here' : ''}
        onclick={() => toggleTargets(false)}
      >
        Hide relay <span class="num">{targetKeys(false).length}</span>
      </button>
      {#if !targetKeys(true).length}<span class="sr-only" id="bfs-no-graduates">No graduated members here</span>{/if}
      {#if !targetKeys(false).length}<span class="sr-only" id="bfs-no-relays">No relay blogs here</span>{/if}
    </div>

    <!-- the only scrolling part of the sheet: header, search, group toggles
         and Reset stay pinned; the accordions scroll under them -->
    <!-- accordion helpers: a hint that swaps for the search note while a
         query is active, and expand/collapse-all links that step out of
         the way while the query drives the open state -->
    <div class="bfs-aux">
      <span class="hint">
        {searching
          ? 'Searching — matching generations expand automatically'
          : 'Tap a generation to expand or collapse'}
      </span>
      <span class="links">
        <button class="bfs-aux-link" disabled={searching} onclick={() => setAllOpen(true)}>
          Expand all
        </button>
        <button class="bfs-aux-link" disabled={searching} onclick={() => setAllOpen(false)}>
          Collapse all
        </button>
      </span>
    </div>

    <!-- the accordion region and its rail: the rail is a SIBLING of the
         scroller, not a child — anything drawn inside the scroller joins its
         scrollable overflow, and a rail whose bottom (or grab band) reached
         past a near-fitting region handed the sheet a phantom few-pixel
         scroll. The wrapper is the rail's containing block; the scroller is
         handed to the component (see Scrollbar.svelte's `nested`). -->
    <div class="bfs-scrollwrap">
    <div class="bfs-scroll" bind:this={scrollEl}>
    <!-- one box around the scrollable content: the rail's ResizeObserver
         follows it to resize the thumb as accordions expand and collapse -->
    <div class="bfs-body">
    {#each sections as s (s.label)}
      {@const matched = matchedIn(s)}
      {#if matched.length}
        {@const shown = matched.filter((b) => !genHidden(s.gen) && !memberHidden(b)).length}
        {@const partial = shown > 0 && shown < matched.length}
        {@const open = searching ? true : isOpen(s)}
        <section class="bfs-gen">
          <details
            class="bfs-gen-details acc"
            open={open}
            ontoggle={(e) => syncOpen(e, s)}
          >
            <summary
              class="bfs-gen-title"
              onclick={(e) => {
                if (searching) e.preventDefault()
              }}
            >
              <span class="chev" aria-hidden="true">{@html icon('chevron')}</span>
              <span class="lbl" lang="ja">{s.label}</span>
              <span class="cnt">{shown}/{matched.length}</span>
            </summary>
            <div class="disc" inert={!open}>
              <div class="disc-inner">
                <div class="bfs-chips">
                  {#each matched as b (b.uuid)}
                    {@const chipHidden = genHidden(s.gen) || memberHidden(b)}
                    <button
                      class="bfs-chip"
                      class:off={chipHidden}
                      class:empty={!b.count}
                      title={b.count ? '' : 'not archived yet'}
                      onclick={() => clickMember(s, b)}
                    >
                      {#if b.home}
                        <img src={b.home} loading="lazy" alt="" />
                      {:else if b.thumb}
                        <img src={b.thumb} loading="lazy" alt="" />
                      {:else}
                        <div class="ph"></div>
                      {/if}
                      <span class="nm" lang="ja">
                          {b.name}{#if b.graduated}<span class="grad">(卒)</span>{/if}
                        </span>
                      {#if b.roman}<span class="sub">{b.roman}</span>{/if}
                      {#if !b.count}<span class="sr-only">not archived yet</span>{/if}
                    </button>
                  {/each}
                </div>
              </div>
            </div>
          </details>
          <button
            class="bfs-row bfs-gen-check"
            role="checkbox"
            aria-label={s.label}
            lang="ja"
            aria-checked={partial ? 'mixed' : shown > 0}
            aria-describedby={partial ? `bfs-partial-${s.gen ?? 'other'}` : undefined}
            class:on={shown === matched.length}
            class:off={shown === 0}
            class:mixed={partial}
            title={partial ? 'Some hidden — tap to show all' : ''}
            onclick={() => clickGen(s, matched)}
          >
            {@html icon(partial ? 'minus' : 'check')}
          </button>
          {#if partial}<span class="sr-only" id={`bfs-partial-${s.gen ?? 'other'}`}>Some hidden — tap to show all</span>{/if}
        </section>
      {/if}
    {/each}

    {#if searching && matchedTotal === 0}
      <div class="bfs-search-empty">
        <span class="q">No members match “{search.trim()}”</span>
        <span class="hint">
          Try a romanized name too — “yoda”, “kubo” — or a generation such as “4”.
        </span>
        <button class="bfs-search-empty-clear" onclick={() => setSearch('')}>Clear search</button>
      </div>
    {/if}
    </div>
    </div>
    <Scrollbar nested scroller={scrollEl} />
    </div>

    <!-- clears this site's filters AND its saved default (Reset means
         "stop filtering this site for me", so a reload stays clean) —
         other sites keep theirs. The sheet stays open: reset also clears
         the search and collapses the accordions, so the sheet reads back
         its boot layout with everyone visible. Disabled when nothing is
         hidden. -->
    <button
      class="bfs-reset"
      disabled={!hiddenCount && !searching}
      aria-describedby={!hiddenCount && !searching ? 'bfs-no-filters' : undefined}
      title={hiddenCount || searching ? '' : 'No filters on for this site'}
      onclick={() => {
        resetFiltersFor(ui.site)
        setSearch('')
        genOpen = {}
      }}
    >
      Reset filters{hiddenCount ? ` (${hiddenCount})` : ''}
    </button>
    {#if !hiddenCount && !searching}<span class="sr-only" id="bfs-no-filters">No filters on for this site</span>{/if}
  </div>
</div>
