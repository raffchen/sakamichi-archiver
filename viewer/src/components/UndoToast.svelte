<script lang="ts">
  import { dismissUndo, runUndo, undoState } from '../lib/undo.svelte'

  const u = $derived(undoState())
</script>

{#if u}
  <div class="undo-toast">
    <span class="undo-msg" role="status" aria-live="polite" aria-atomic="true">{u.message}</span>
    <button class="undo-btn" onclick={runUndo}>Undo</button>
    <button class="undo-close" aria-label="dismiss" onclick={dismissUndo}>✕</button>
  </div>
{/if}
