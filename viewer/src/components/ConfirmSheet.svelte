<script lang="ts">
  import { confirmState, resolveConfirm } from '../lib/confirm.svelte'
  import { dialog } from '../lib/dialog'
  import { motionDuration } from '../lib/motion.svelte'
  import { fade, slide } from 'svelte/transition'

  const c = $derived(confirmState())
</script>

{#if c}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div
    class="sheet confirm"
    role="presentation"
    transition:fade={{ duration: motionDuration(120) }}
    onclick={() => resolveConfirm(false)}
  >
    <div
      class="card"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-body"
      tabindex="0"
      transition:slide={{ duration: motionDuration(200) }}
      onclick={(e) => e.stopPropagation()}
      use:dialog={{ onClose: () => resolveConfirm(false), focus: 'first' }}
    >
      <h2 id="confirm-title">{c.title}</h2>
      <p class="confirm-body" id="confirm-body">{c.body}</p>
      <div class="confirm-actions">
        <button class="confirm-cancel" onclick={() => resolveConfirm(false)}>Cancel</button>
        <button class="confirm-ok" onclick={() => resolveConfirm(true)}>
          {c.confirmLabel ?? 'Mark all read'}
        </button>
      </div>
    </div>
  </div>
{/if}
