<!-- the selection action bar: floats over the list's bottom edge (mail-app
     style), shared by the member post list and the cross-member feed. Esc
     or ✕ leaves selection without touching anything — the view owns the
     Esc key and the token -> (member, post) mapping for marking. -->
<script lang="ts">
  import { icon } from '../lib/icons'

  let {
    count,
    pageAllSelected,
    onTogglePage,
    onMark,
    onClear,
  }: {
    count: number
    pageAllSelected: boolean
    onTogglePage: () => void
    onMark: (read: boolean) => void
    onClear: () => void
  } = $props()
</script>

<div class="sel-bar" role="toolbar" aria-label="selection actions">
  <span class="sel-count">{count} selected</span>
  <button class="sel-btn" onclick={onTogglePage}>
    {pageAllSelected ? 'Unselect page' : 'Select page'}
  </button>
  <button class="sel-btn primary" onclick={() => onMark(true)}>Mark read</button>
  <button class="sel-btn" onclick={() => onMark(false)}>Mark unread</button>
  <button class="sel-x" aria-label="cancel selection" onclick={onClear}>
    {@html icon('xmark')}
  </button>
</div>
