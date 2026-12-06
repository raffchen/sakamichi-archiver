/* Cross-encoder reranker for the routed EN search section
   (docs/search-db.md §7 item 5, E19). ms-marco-MiniLM-L-6-v2 q8 — 22 M,
   ~26 pairs/s on the server CPU with ~1500-char bodies, so a top-20 rerank
   adds ~0.75 s to an EN-routed query. English-only by design: the routed EN
   path is the only place it runs (CJK queries stay on the JA index — the
   multilingual bge reranker was measured worse there, E19).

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

/* Scoring batch size (E25). One pair at a time is both FASTER and better
   behaved than a single batch of 20 on this build: batching pads every pair to
   the longest body in the batch, and that padding is more expensive than the
   saved per-call overhead. Measured with 20 real 1500-char bodies, q8, on the
   server CPU: batch 1 = 525–612 ms, 2 = 640, 4 = 940, 5 = 827–1063,
   10 = 955–1070, 20 = 867–971. Batch 1 also makes the score for a pair
   independent of which other candidates share the batch (batch padding moved
   logits by up to 0.42), and the set/order of the served top-12 was identical
   for 12 real EN queries over real candidate pools either way.

   BATCH stays configurable for the case where a future ONNX build actually
   amortizes; the yield between batches is what keeps the event loop alive —
   at batch 1 the reranker blocks for ~28 ms at a time instead of ~900, so
   readers interleave with a search instead of waiting out the whole thing. */
const BATCH = Math.max(1, Number(process.env.RERANK_BATCH) || 1)
const yieldLoop = () => new Promise((r) => setImmediate(r))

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
      const res = []
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH)
        const out = await model(
          tok(Array(batch.length).fill(query), {
            text_pair: batch.map((t) => String(t ?? '').slice(0, MAX_CHARS)),
            padding: true,
            truncation: true,
          }),
        )
        const dims = out.logits.dims
        for (let j = 0; j < dims[0]; j++) res.push(dims[1] === 1 ? out.logits.data[j] : out.logits.data[j * 2 + 1] - out.logits.data[j * 2])
        if (i + BATCH < texts.length) await yieldLoop()
      }
      return res
    }
  } catch (e) {
    log(`! reranker unavailable (${e.message}) — the related section keeps its cosine order`)
    return null
  }
}
