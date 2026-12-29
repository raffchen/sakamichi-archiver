<script lang="ts">
  /* 4.3: placeholder pager matching the real footer height. */
  let { compact = false }: { compact?: boolean } = $props()
</script>

<div class="blog-pager skel-pager" class:compact aria-hidden="true">
  <span class="skel skel-pg"></span>
  <span class="skel skel-pg"></span>
  <span class="skel skel-pg"></span>
  <span class="skel skel-pg"></span>
  <span class="skel skel-pg"></span>
</div>
