/* FuguMT filler translator (search-db.md §7.1): server-side ja→en for posts
   the Gemma backfill file doesn't cover — new posts and edited fugumt rows.
   Runs inside the boot build (which is the DB's single writer), a few posts a
   day at ~55 src chars/s (measured in-container; E4 measured 103 cps on this
   CPU batched). The model has no prompt, so the caller pre-romanizes known
   member names first (scripts/names.mjs): without that, `愛季` became "season"
   and `五百城茉央` "i'm in the castle"; with the romaji already in the source
   it copies "Airi" / "Mao Ioki". Sentences around a Latin name can still
   wobble — the filler is a stopgap, and opportunistic Gemma upgrades arrive
   through the translations file and win at sync time (src='fugumt' rows).

   Segmentation mirrors the GPU backfill harness (translate_all.py): title
   prepended with 。, split after 。！？!?, hard-split long sentences at the
   last 、 or space, greedy decode. The transformers import is lazy so test
   runs that only need segJa never touch onnxruntime. */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildNameForms, romanizeNames } from './names.mjs'
import { romanizeDetectedSongs } from './songs.mjs'
import { SHOW_TITLES, canonicalizeShowTitles, romanizeDetectedShows } from './shows.mjs'

const VIEWER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function segJa(text, maxlen = 160) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const out = []
  for (const raw of clean.split(/(?<=[。！？!?])/)) {
    let p = raw.trim()
    while (p.length > maxlen) {
      const cut = Math.max(p.lastIndexOf('、', maxlen), p.lastIndexOf(' ', maxlen))
      const at = cut >= maxlen / 2 ? cut : maxlen // python: cut < maxlen//2 ⇒ hard cut
      out.push(p.slice(0, at + 1).trim())
      p = p.slice(at + 1).trim()
    }
    if (p.length >= 2) out.push(p)
  }
  return out
}

export async function buildFuguMT(log = () => {}) {
  try {
    const { pipeline, env } = await import('@huggingface/transformers')
    env.cacheDir = process.env.MODEL_DIR || path.join(VIEWER, 'model-cache')
    const t0 = Date.now()
    const tr = await pipeline('translation', 'Kadonox/fugumt-ja-en-onnx', { dtype: 'q8' })
    log(`fugumt: translator ready — ${Date.now() - t0}ms`)
    return async (title, body) => {
      const sents = segJa(`${title ? `${title}。` : ''}${body ?? ''}`)
      const parts = []
      for (const s of sents) {
        const out = await tr(s, { max_new_tokens: 220 })
        const t = String(out?.[0]?.translation_text ?? '').trim()
        if (t) parts.push(t)
      }
      return parts.join(' ')
    }
  } catch (e) {
    log(`! fugumt translator unavailable (${e.message}) — uncovered posts stay untranslated until the next build`)
    return null
  }
}

/**
 * FuguMT behind the same post()/message() shape as scripts/translate-llm.mjs,
 * so build-index has one translation loop regardless of the filler. FuguMT has
 * no prompt and no context window: the only helpful move is pre-romanizing the
 * member names it would otherwise invent (see the header note).
 *
 * @param {{say: Function, members: Array}} o
 * @returns {Promise<{src: string, post: Function, message: Function} | null>}
 */
export async function buildFuguMTFiller({ say, members = [], songs = [], shows = SHOW_TITLES }) {
  const filler = await buildFuguMT(say)
  if (!filler) return null
  const formsFor = buildNameForms(members)
  const siteOf = new Map((members ?? []).map((m) => [String(m?.slug ?? ''), m?.site ?? null]))
  const prep = (text, forms, site) =>
    romanizeNames(romanizeDetectedShows(romanizeDetectedSongs(text, songs, { site }), shows), forms)
  return {
    src: 'fugumt',
    async post(p) {
      const slug = String(p.member_key ?? '')
      const forms = formsFor(slug)
      const site = siteOf.get(slug) ?? null
      const en = await filler(prep(p.title, forms, site), prep(p.body, forms, site)).catch(() => null)
      return en ? { en: canonicalizeShowTitles(en, shows), src: 'fugumt' } : null
    },
    async message(m) {
      const slug = String(m.slug ?? '')
      const forms = formsFor(slug)
      const site = siteOf.get(slug) ?? null
      const en = await filler('', prep(m.text, forms, site)).catch(() => null)
      return en ? { en: canonicalizeShowTitles(en, shows), src: 'fugumt' } : null
    },
  }
}
