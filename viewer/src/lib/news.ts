/* The official news lists take the month as `dy=yyyyMM` in Japan time
   (the sites are JST, so the month boundary is not the viewer's local one).
   Config stores a `{dy}` template per site; the tab fills it at click time
   so a long-lived tab still opens the current month.

   The `ima` query parameter on those links is a cache/version tag that the
   news route ignores: 0000, 5330 and an absent value all return the same
   page and headers (the pages stamp their own fixed ima on their links). All
   three configured sites therefore use ima=0000 to keep the URLs alike. */
export function jstYearMonth(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now)
  const year = parts.find((p) => p.type === 'year')?.value ?? ''
  const month = parts.find((p) => p.type === 'month')?.value ?? ''
  return year + month
}

export function fillNewsMonth(template: string, now: Date = new Date()): string {
  return template.replace('{dy}', jstYearMonth(now))
}
