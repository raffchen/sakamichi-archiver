<script lang="ts">
  import { noticeState } from '../lib/notice.svelte'
</script>

{#if noticeState()}
  <!-- the live region (#app-status) speaks this; the toast is the visible twin,
       so it stays out of the accessibility tree -->
  <div class="undo-toast notice-toast" aria-hidden="true">{noticeState()}</div>
{/if}
