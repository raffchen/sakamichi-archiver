/* message_trans.src → the model name shown beside "Machine translation".
   gemma4 is the off-box 26B backfill (correct names, better long-form text),
   e2b/e4b the server's on-device-tier sidecar (docs/search-db.md §3.2/§7.1),
   fugumt the legacy always-on filler — naming the model lets the reader weigh
   an awkward sentence instead of assuming the member wrote it. Unknown/unset
   sources fall back to the raw value, so a new filler shows up honestly rather
   than as a blank label. */
const SOURCE_LABELS: Record<string, string> = {
  /* name the actual checkpoint, not just the family: the reader can then tell
     the off-box 26B backfill (37 k posts, 1.3 k messages) from the sidecar the
     build uses for new rows (E2B until 2026-12-10, E4B since — old rows keep
     the label they were made with, so both appear). */
  gemma4: 'Gemma 4 26B A4B',
  e2b: 'Gemma 4 E2B',
  e4b: 'Gemma 4 E4B',
  'glm-5.3-flash': 'GLM-5.3-Flash',
  fugumt: 'FuguMT',
}

export function translationSourceLabel(src: string | null | undefined): string | null {
  const s = String(src ?? '').trim()
  if (!s) return null
  return SOURCE_LABELS[s] ?? s
}
