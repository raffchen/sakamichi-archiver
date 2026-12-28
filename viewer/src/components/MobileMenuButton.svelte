<script lang="ts">
  /* Phone-only top-right Menu / Profile trigger (2.1). Every mobile header
     uses this instead of a separate theme/gear icon; at ≥45rem it is hidden
     and the desktop rail + header controls take over. */
  import { auth } from '../lib/auth.svelte'
  import { mobileMenu } from '../lib/store.svelte'

  const displayName = $derived(auth.name ?? auth.user)
  const initial = $derived((displayName?.trim()[0] ?? 'G').toUpperCase())
</script>

<button
  class="ic mobile-menu-btn"
  type="button"
  aria-label="Menu"
  aria-haspopup="dialog"
  aria-expanded={mobileMenu.open}
  aria-controls="mobile-menu-sheet"
  onclick={() => (mobileMenu.open = true)}
>
  <span class="mobile-menu-ava" aria-hidden="true">{initial}</span>
</button>
