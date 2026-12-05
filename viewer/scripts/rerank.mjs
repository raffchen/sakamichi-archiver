/* Cross-encoder reranker for the routed EN search section
   (docs/search-db.md §7 item 5, E19). ms-marco-MiniLM-L-6-v2 q8 — 22 M,
   ~28 pairs/s on the server CPU with ~1500-char bodies (batch 30), so a
   top-20 rerank adds ~0.7 s to an EN-routed query. English-only by design:
   the routed EN path is the only place it runs (CJK queries stay on the JA
   index — the multilingual bge reranker was measured worse there, E19).

   The chunk-level variant was a measured dead end (280-char chunks starve
   the model: v1 MRR flat), while whole-post bodies gain +35 % MRR overall
   (v1 +66 %, shortEn +66 %, member −0.04 with hits 7 → 11). Truncation is
   the tokenizer's 512-token window; MAX_CHARS is the belt. */
import { AutoTokenizer, AutoModelForSequenceClassification, env } from '@huggingface/transformers'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const VIEWER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const RERANKER_ID = 'Xenova/ms-marco-MiniLM-L-6-v2'
const MAX_CHARS = 1500

export async function buildReranker(log = () => {}) {
  try {
    const t0 = Date.now()
    /* B6: set the cache dir HERE — this module shares the transformers env
       singleton with embed.mjs, and it only worked when buildEmbedder ran
       first (a rerank-only entry point would have downloaded into the
       default ~/.cache). Same rule as embed.mjs. */
    env.cacheDir = process.env.MODEL_DIR || path.join(VIEWER, 'model-cache')
    const tok = await AutoTokenizer.from_pretrained(RERANKER_ID)
    const model = await AutoModelForSequenceClassification.from_pretrained(RERANKER_ID, { dtype: 'q8' })
    log(`reranker: ${RERANKER_ID} (q8) ready — ${Date.now() - t0}ms`)
    /* returns relevance logits, one per (query, text) pair — higher is more
       relevant; the scale is unbounded (−11…+8 measured), so serving rules
       over these scores must be calibrated separately from cosines. */
    return async (query, texts) => {
      if (!texts.length) return []
      const out = await model(
        tok(Array(texts.length).fill(query), {
          text_pair: texts.map((t) => String(t ?? '').slice(0, MAX_CHARS)),
          padding: true,
          truncation: true,
        }),
      )
      const dims = out.logits.dims
      const res = []
      for (let i = 0; i < dims[0]; i++) res.push(dims[1] === 1 ? out.logits.data[i] : out.logits.data[i * 2 + 1] - out.logits.data[i * 2])
      return res
    }
  } catch (e) {
    log(`! reranker unavailable (${e.message}) — the related section keeps its cosine order`)
    return null
  }
}
