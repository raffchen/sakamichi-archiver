/* Message text keeps the app's `%%%` / `％％％` placeholder in index.json and
   the search DB; it is expanded at render time with the signed-in reader's
   preferred name. That makes a name change instant and per-account, and keeps
   preferred names out of the searchable corpus. */

import { auth } from './auth.svelte'
import { getArchive } from './store.svelte'

const PLACEHOLDER = /[%％]{3}/g

/** current reader's name, with the archive's configured default as fallback */
export function currentReaderName(): string {
  return auth.name ?? getArchive()?.display_name ?? ''
}

/** replace the app's display-name placeholder; safe for `$` in the name */
export function expandReaderName(
  text: string | null | undefined,
  name: string = currentReaderName(),
): string {
  const s = text ?? ''
  if (!s || !name) return s
  return s.replace(PLACEHOLDER, () => name)
}
