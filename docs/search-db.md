# Search DB — design, experiments, and tracker

> Design/decision/tracker doc for the semantic-search stack. Numbers here are
> measured unless marked *(est.)*. Hardware context: experiments ran on an RTX
> 3090 (24 GB) unless noted; the production server is a 6C/12T Zen 3+ vCPU
> (AVX2/FMA, no AVX-512) with 17.5 GiB RAM, so big models must run off-box.

## 0. Status / current decision

- Current production index: `granite-embedding-278m-multilingual` (768 d, CLS,
  q8), cleaned-title vector + ~280-char body chunks, sqlite-vec.
- Open question: does **translate-ja→en + monolingual English embedding** beat
  the current cross-lingual setup for English queries?
- **Answered (v3 eval, full corpus):** only partially. The translated English
  index improves English topical queries by ~50 % (MRR 0.142 → 0.208–0.213)
  and short English queries by ~29–53 % (0.075 → 0.097–0.114), but it regresses
  member-name queries (0.72 → 0.46–0.49) and collapses Japanese queries
  (0.34 → ~0.00). Overall MRR goes *down* because the query mix is half
  Japanese. See §5.5. **Script split (§5.6):** the member regression is
  entirely the kanji half — romaji name searches actually *improve* on the EN
  index (0.61 → 0.91); kanji name searches collapse (0.84 → 0.075).
- **Recommended direction:** keep the Japanese index and add a **routed/hybrid**
  layer — English topical queries → translated EN index; Japanese queries and
  member-name queries → JA index. Do not wholesale-replace the JA index.
- **Implemented (schema v7):** `post_trans` + `post_chunks_en` + `vec_posts_en`
  (384 d, bge-small-en-v1.5) and script-based routing in `server.mjs` (CJK →
  JA, latin → EN; messages routed too since schema v9 — §7 item 8; graceful
  fallback when the EN index is
  empty). **Wired in production (2026-11-30):** the Gemma backfill file feeds
  the viewer container via `TRANSLATIONS_EN`, the boot build embedded all
  374,640 EN chunks in ~2.6 h on the server CPU, and the routed search is
  verified live (E17).
- **E16 (Gemma backfill done):** the full corpus is translated with Gemma 4
  (36,112 posts, zero errors). The routed table on production-quality
  translations: **overall MRR 0.2371 → 0.3224 (+36 %)**, shortEn 0.075 →
  0.1615, member 0.72 → 0.89 — 91 % of the query-both oracle. See §5.7.
- **E19 (reranker live):** a whole-post cross-encoder rerank of the EN-routed
  top-20 (ms-marco-MiniLM-L-6 q8) adds **+35 % served MRR** (0.249 → 0.337 on
  the live indexes) at ~0.7 s/query; chunk-level and JA-side variants were
  measured and rejected (§6 E19).
- **Corrected methodology:** earlier headline numbers (E1–E3) were measured on
  a 238-post candidate pool; on the full 36k-post corpus the same v1 queries
  score 0.21, not 0.68. Treat those earlier A/Bs as directional only.
- Storage cost of a *separate* English index is a non-issue (~0.3–0.6 GB) —
  see §2.
- **Translation model:** FuguMT (61 M) translates the full corpus in ~49 min on
  the 3090 but mangles names. For quality, **Gemma 4 26B A4B** (UD-IQ4_XS GGUF
  on llama.cpp since E42 — 12.7 GB and 17.1 GB VRAM, judged level with the
  UD-Q4_K_M it replaced) is the best measured — correct names, no whole-post
  loops.
  **The Gemma backfill is complete** (one-off, ~430 src chars/s with 8 slots
  over whole-post segments — ~2× E15's sentence-level estimate; see §8).
  New posts fill with server-side FuguMT (§7.1).
- **Gemma 4 E-family measured (E30/E31):** the on-device tier (E2B 2.3 B / E4B
  4.5 B effective, QAT Q4_0) is a **large step above FuguMT** (chrF 58.6/65.5
  vs 42.1; blind fidelity 3.23/3.81 vs 1.36 out of 5) and — unlike every other
  model in §3.1 — **fits the server CPU**: as a llama.cpp sidecar, E2B runs
  ~57 src chars/s (3.2 GB RAM) and E4B ~25 cps (4.4 GB), i.e. a month's backlog
  in ~2–4 h. Still clearly behind the 26B backfill; see §3.2. **The NAS iGPU
  works too (E32)**: the Vulkan build with `-ngl 99` adds +16 % (E2B, 66.6 cps)
  to +40 % (E4B, 34.4 cps) and 3–4× the prompt-processing rate, off the 12 CPU
  threads.

## 1. Current stack (schema v16)

- `viewer/scripts/db.mjs`: `posts` + `messages` mirrored from `media/`, FTS5
  **trigram** index, kuromoji `reading` columns, embeddings in sqlite-vec.
  Schema v15/v16 also carry the derived digest stack (`member_facts`,
  `member_digests`, `member_cards`, and month-grouped `notable_months` from
  the group Digest Editor Pass; `notable_weeks` was dropped in v16). Those
  tables are described in `docs/runbook.md` §4; the search tables below are
  unchanged since v14 and nothing in v15/v16 re-embeds.
- `vec_posts`: cleaned-title vector (`idx=-1`) + ~280-char sentence-boundary
  body chunks (`chunkText(size=280, overlap=60)`), one vector per chunk.
  **v14: `site` is a vec0 PARTITION KEY** on `vec_posts` and `vec_posts_en`,
  so a site-scoped KNN scans one site's vectors instead of the corpus.
- `vec_messages`: whole-message vectors. Schema v9 adds the routed EN half:
  `message_trans` (FuguMT translations, one row per message, same gate shapes
  as `post_trans`) and `vec_messages_en` (one whole-message vector each,
  vec rowid mapped via `message_trans.vec_rowid`). Schema v10 adds
  `messages.site` for site-scoped search (`/api/search?site=`): the message
  corpus was slug-only, so the viewer's site filter had nothing to match.
  Added **in place** (rowids are load-bearing — `messages_fts` mirrors them,
  `message_trans.message_rowid` and `messages.vec_rowid` point at them) and
  backfilled from the index's member→site map (`openSearchDb`'s
  `memberSites`); `syncMessages` keeps it current and a re-open pass heals
  config re-attribution. The version bump only defeats `build_sig`'s skip —
  no translations or embeddings are re-run. Schema v11 adds the feed's
  indexes (`posts_at(at, post_id, member_key)`, `posts_site_at(site, at,
  post_id, member_key)`) — `/api/blog` pages and `siteNeighbors`' rank were
  full scans with a temp b-tree (44 ms / 73 ms per request) without them.
  Schema v12 adds `posts.content_html` + `content_md5`: the archived HTML the
  post-detail route serves, gated by its own digest so a markup/image edit
  refreshes the render copy without invalidating `post_trans` (which keys off
  `body_md5`). `posts.src_mtime` is the freshness stamp — the route serves the
  DB copy only when the member file is not newer than the index — and
  `build-index` gates the sync on a `blog_mtimes` fingerprint so a rewrite
  that changes no content still advances the stamp (§2).
- `viewer/scripts/embed.mjs`: local ONNX via transformers.js; model chosen by
  `EMBED_MODEL` (`granite` default, `e5`, `bge`). Pooling/prefixes are part of
  the contract (granite/bge = CLS, e5 = mean + `query:`/`passage:`).
- **v7 adds the routed EN index**: `post_trans` (one ja→en translation per
  post, `src` marks gemma4/fugumt, md5-gated), `post_chunks_en` +
  `vec_posts_en` (384 d, `Xenova/bge-small-en-v1.5`, English sentence
  chunking). The JA tables are untouched by the migration — nothing re-embeds.
  `TRANSLATIONS_EN` (JSONL) feeds `build-index.mjs`.
- Search API: `exact` (FTS5 bm25) + `related` (cosine groups), deduped.
  The related section routes by query script (§5.7): latin queries hit the EN
  index with EN cutoffs, CJK queries and all message search stay on JA.

## 2. Measured storage (server)

### 2026-12 (schema v12 — JA + routed EN + post HTML)

| Component | Value |
|---|---|
| DB file | **2.68 GB** (2,679,783,424 B) |
| `vec_posts` vectors (768 d JA) | 655 MB |
| `vec_posts_en` vectors (384 d EN) | 614 MB |
| `posts_fts_data` | 500 MB |
| `posts` table | 443 MB — incl. 172 MB stripped `body`, **260 MB `content_html`** (v12) |
| `posts_fts_content` | 165 MB |
| `post_trans` (ja→en) | 106 MB |
| `post_chunks_en` / `post_chunks` | 20 MB / 10 MB |
| `vec_messages` / `vec_messages_en` | 6 MB / 5 MB |
| Posts | 37,279 |
| Archived HTML (`content_html`) | **259.8 MB UTF-8** (94 % of the `_blogs.json` bytes, avg 6.8 KB/post, largest 143 KB) |

Storing the HTML a third time (the files, the stripped `body`, the FTS content
copy) is deliberate: it turns the post-detail route into one indexed row read
(0.03 ms typical, 0.2 ms for the largest post) instead of a 28 ms JSON parse
per view. If size ever matters, `posts_fts` could move to external-content
mode and reclaim ~165 MB.

### 2026-11 (schema v6 — JA index only)

| Metric | Value |
|---|---|
| DB file | 1,323,589,632 B = **1.32 GB** |
| Posts | 36,106 (36,112 rows) |
| Body text | **32,284,483 chars** (titles 388,980) |
| `post_chunks` / `vec_posts` | 196,790 vectors (~5.45 / post) |
| `vec_posts` (768 d fp32) | **579.8 MB** (44 %) |
| `posts_fts_data` + `posts_fts_content` | 342.6 MB + 153 MB ≈ **496 MB** (38 %) |
| `posts` base table | ~160 MB (12 %) |
| `post_chunks` table | 9.4 MB |
| `vec_messages` | 3.0 MB (837 messages) |

Server hardware: **QEMU/KVM guest on an AMD Ryzen 5 6600H (Zen 3+, 6C/12T) with
host CPU passthrough — 12 vCPU, 17.5 GiB RAM, no container CPU/memory limits**.
ISA: AVX/AVX2/FMA/F16C are present *and executable* (a compiled probe runs
`vfmadd132ps`/`vpaddd` on ymm); **AVX-512 is masked** (`vmulps %zmm` → SIGILL).
CPU steal is ~0.1 %, so the box isn't starved.

ONNX inference here is **serialized, not ISA-limited**: bge-small-en q8 measures
~50 vectors/s sequentially and ~44–55 vectors/s at 4–8-way concurrency, i.e. the
12 vCPUs buy nothing and the limit is single-inference latency + memory
bandwidth. That — not the instruction set — is the dominant constraint on any
re-index / translation job.

> **Hardware-claim correction (2026-12).** Earlier revisions of this doc called
> the server "QEMU Virtual CPU … SSE4.2 only — no AVX/AVX2/FMA". That is not
> this box: it reports the host Ryzen 5 6600H and executes AVX2/FMA. Either the
> VM shape changed after the line was written (the `qemu64` CPU model masks
> AVX) or the line was carried over from a different machine. Numbers measured
> before the change are directional only — the same caveat §5.4 already applies
> to E1–E3. The throughput figures in E17/E20 and the eval in E16 were measured
> in-container on the current box.

### Separate-index cost *(est.)*

| Component | 768 d fp32 | 384 d fp32 |
|---|---|---|
| EN embeddings, 280-char chunks (~191 k vec) | ~587 MB | ~293 MB |
| EN embeddings, whole-post + title (~72 k vec) | ~221 MB | ~111 MB |
| EN FTS (`unicode61` word tokenizer, ~45 MB text) | ~70–90 MB | ~70–90 MB |
| EN base/text table | ~50 MB | ~50 MB |
| **EN index total** | **~0.4–0.7 GB** | **~0.25–0.45 GB** |

Keeping the current JA index: ~1.3 GB. Rebuilding JA with a 384 d r2 model +
whole-post vectors: ~0.8–1.0 GB (trigram FTS then dominates). **Verdict:
storage is not the bottleneck.**

**Measured correction:** English text expands ~2.9× in characters, so the
280-char chunker produces **298,319 EN chunks** vs 195,638 JA chunks. At
384 d fp32 that is **~458 MB** of vectors; at 768 d, ~916 MB. The estimates
above assumed ~191 k chunks and understate the EN index by ~50 %.

## 3. Japanese→English translation options

| Model (HF id) | Params | fp32 | ONNX q8 | Notes |
|---|---|---|---|---|
| `staka/fugumt-ja-en` (ONNX `Kadonox/fugumt-ja-en-onnx`) | 61 M | 116 MB | ~138 MB | best-known small ja→en |
| `Helsinki-NLP/opus-mt-ja-en` (ONNX `Xenova/opus-mt-ja-en`) | 77 M | 289 MB | ~104 MB | classic; Tatoeba BLEU 41.7 |
| `Mitsua/elan-mt-bt-ja-en` | 61 M | 118 MB | none | openly-licensed only; FLORES+ BLEU 24.9 / chrF 55.0 |
| `Mitsua/elan-mt-tiny-ja-en` | 15 M | — | none | fastest, weakest |

**Throughput on the server CPU (batched, q8):** opus 103 src chars/s, FuguMT
118 src chars/s ⇒ full 32.3 M-char backfill **~76 h (FuguMT) – 116 h (opus)**.

**Quality (checked on real posts):** beam search made **no** difference;
fp32 only marginally better than q8. Proper nouns are routinely mangled
(`五百城茉央` → "Gohjo Iokimao"/"Five Hundred Castles"; `櫻坂46四期生` →
"464th season"; `カイロ靴下` → "Cairo socks"), with occasional repetition loops
and hallucination. Thematic retrieval tolerates it; **name queries do not.**

### 3.1 Larger models (GPU-only — measured on the 3090)

These are too big/slow for the server CPU; they are only viable as a one-off
batch on the RTX 3090. Two runtimes: AWQ via transformers + `gptqmodel`, and
**GGUF via `llama.cpp`** (`llama-server`, CUDA 12.8, `-ngl 99`). Quality and
throughput are measured — see §8.

| Model (HF id) | Params | Weights | Notes |
|---|---|---|---|
| `facebook/nllb-200-distilled-600M` | 615 M | 2.46 GB fp32 | better syntax than Marian; still mangles names. 184 src chars/s |
| `facebook/nllb-200-distilled-1.3B` | 1.3 B | 5.48 GB fp32 | marginal gain over 600M for 2× size; 24 src chars/s |
| `Qwen/Qwen2.5-7B-Instruct-AWQ` | 7.6 B | 5.57 GB (4-bit AWQ) | strong; 43 src chars/s sequential |
| `QuantTrio/Qwen3.5-9B-AWQ` | 9.7 B | 12.4 GB (4-bit AWQ) | reasoning model — emits a visible "Thinking Process:" preamble; 2 src chars/s, unusable as-is |
| `Qwen/Qwen3.8-27B` (GGUF `unsloth/Qwen3.8-27B-GGUF`) | 27 B | 16.56 GB (UD-Q4_K_M) | **excellent content quality**; still slips on names (`五百城茉央`→"Igo Moe"); 43 cps single / **77 cps batched** (16 slots) |
| `google/gemma-4-26B-A4B-it` (GGUF `unsloth/gemma-4-26B-A4B-it-GGUF`) | 26 B / 4 B active | 16.95 GB (UD-Q4_K_M) | **best measured: names correct** (`五百城茉央`→"Mao Ioki", `川﨑桜`→"Sakura Kawasaki") and **~3.3× faster** than Qwen3.8; 124 cps single / **258 cps batched** (16 slots) |
| `google/gemma-4-E4B-it-qat-q4_0-gguf` (also `-E4B-it-qat-mobile-transformers`) | 4.5 B eff (8 B with embeddings) | 5.15 GB Q4_0 QAT (3.53 GB wNa8o8) | **the small-model sweet spot**: names/terms right, 65.5 chrF, 3.81/5 blind fidelity; **24.5 cps on the server CPU** at 4 slots (4.4 GB RAM) — see §3.2 |
| `google/gemma-4-E2B-it-qat-q4_0-gguf` (also `-E2B-it-qat-mobile-transformers`) | 2.3 B eff (5.1 B with embeddings) | 3.35 GB Q4_0 QAT (2.46 GB wNa8o8) | one tier below E4B (58.6 chrF, 3.23/5, some name misses and message loops) but **57.4 cps on the server CPU** with 3.2 GB RAM — the cheapest big jump over FuguMT (§3.2) |

No ONNX build was used for NLLB here. The GGUF Q4_K_M quants fit the 24 GB
3090 with an 8 k context (`-c 8192`, 4 server slots) and are the reason the
26–27 B class is usable at all.

**Practical read:** the 3090 turns a small Marian backfill into ~1–2 h, and
makes the 26–27 B class a viable *one-off* (~29 h batched for Gemma). Quality
vs speed: FuguMT < NLLB-600M ≈ NLLB-1.3B < Qwen2.5-7B < Qwen3.8-27B ≈ Gemma4-26B
(Gemma wins on names and speed). None of the big models is fast enough to
iterate on or to re-index frequently — see the batching numbers in §8.

**Model availability:** with Gemma 4 selected, the other translation models
were dropped from the working machine (opus-mt-ja-en, fugumt-ja-en,
NLLB-600M/1.3B, Qwen2.5-7B-AWQ, Qwen3.5-9B/27B-AWQ, the two Gemma-4 AWQ
quants, and the Qwen3.8-27B GGUF). The four E-family checkpoints of §3.2 are
kept on the desktop (`~/models/gguf/gemma4-E{2,4}B-gguf/`,
`~/models/gemma4-E{2,4}B-mobile/`). All are listed above with exact HF repo ids
and quants, so re-downloading for a re-test is straightforward.

### 3.2 Gemma 4 E-family (2.3 B / 4.5 B QAT) — measured

The on-device tier of the family, in two packagings of the same
quantisation-aware-trained weights (QAT, so the 4-bit models behave like the
bf16 one, not like a post-hoc quant):

| Checkpoint | Runtime | Weights | Notes |
|---|---|---|---|
| `google/gemma-4-E4B-it-qat-q4_0-gguf` | llama.cpp | 5.15 GB | plain Q4_0 GGUF; text-only use needs no mmproj |
| `google/gemma-4-E2B-it-qat-q4_0-gguf` | llama.cpp | 3.35 GB | ditto |
| `google/gemma-4-E4B-it-qat-mobile-transformers` | transformers | 3.53 GB | wNa8o8 mobile schema — 2-bit MLPs, 4-bit attention, per-layer-block embedding scales |
| `google/gemma-4-E2B-it-qat-mobile-transformers` | transformers | 2.46 GB | ditto |

**Evaluation (E30):** 53 items from the local archive — 8 short / 10 medium /
10 long posts, 6 name-dense, 6 term-dense, one 7.4 k-char post, 12 real
messages — with the production prompt (`tools/gemma-translate.py`), greedy
decoding, thinking disabled. Three independent readings: **chrF** against the
production Gemma 4 26B translation, deterministic **name/placeholder/loop**
checks, and a **blind reference-free judge** (Qwen3.8-27B: source + anonymous
candidate only, no reference in the prompt, 1–5 fidelity/fluency).

| Model | chrF | fidelity | fluency | names | `%%%` kept | 3090 cps |
|---|---|---|---|---|---|---|
| Gemma 4 26B A4B (production backfill) | 81.3 | 4.26 | 4.30 | 95 % | 100 % | 123 |
| **E4B q4_0 GGUF** | **65.5** | **3.81** | 4.25 | **100 %** | 100 % | 179 |
| E4B mobile-transformers | 64.7 | 3.72 | 4.28 | 100 % | 100 % | 9.7 |
| **E2B q4_0 GGUF** | **58.6** | **3.23** | 4.00 | 86 % | 100 % | 285 |
| E2B mobile-transformers | 54.9 | 2.96 | 3.72 | 95 % | 50 % | 12.5 |
| FuguMT q8 (production filler) | 42.1 | 1.36 | 1.57 | 91 %* | 0 % | — |

\* FuguMT's name score is by construction — the filler pre-romanises the
member glossary before the model sees the text (§7.1). Everything *around* the
names is still wrong, which is what the judge and chrF punish: `乃木坂46
6期生` → "Kizaka 46 … a sixth-year student", `オンラインミート&グリート` →
"the online meat and greetings", `日向坂四期生` → "the fourth year student of
Hyugazaka", `おひさま` (the fan name) → "my favorite ladies", `カイロ` →
"the cairo I put on", and a negation flip — `痛みがひかなかった` ("the pain
didn't go away") became "the next day I did not feel any pain", i.e. the
post's central fact inverted.

**What the E models actually fix** (verified on the same sentences):
`櫻坂46四期生` → "4th generation of Sakurazaka46"; `松葉杖` → "crutches"
(all four); `貼るカイロ` → "heating pads" / "warming patches"; member names
romanised correctly (`川﨑桜` → "Sakura Kawasaki", `山川宇衣` → "Ui Yamakawa");
`たこ焼き` → "takoyaki"; the 7.4 k-char post stays coherent end-to-end in all
four (every model also reproduces its closing line; that item's chrF is
excluded from the table because its stored reference is FuguMT's own output,
so only the deterministic checks apply to it).

**Failure modes to design around:**

- **E2B loops on messages.** With the production ±6-message context window,
  E2B translated the *whole window* for 5 of 12 messages (one 62-char target
  became a 9,030-char essay). With the target alone it is clean (58.6 chrF
  overall). The client's line-count retry guard (§7.1) is mandatory for E2B.
  E4B leaked 0/12; the mobile E2B 3/12.
- **E2B names slip** more often than E4B's (86 % vs 100 % recall on the 22
  expected mentions; e.g. `瑶季` → "Yoko" where E4B wrote "Yōki").
- **E2B mobile drops the `%%%` placeholder** in one of two placeholder items;
  the other three models keep it (FuguMT never keeps it — it has no notion of
  placeholders).
- **E4B leaves rare Japanese in place**: one leftover line in the long post
  (`以上、れんたんでした！`) and a title half-translated (`Unhappy birthday構文`).
  Cosmetic for retrieval, but it is the kind of thing the 26B does not do.

**Serving gotcha (cost us a bad off-box run):** llama-server's `--jinja` leaves
gemma-4's chat template in **thinking mode**, and `--reasoning-budget 0` — the
flag the 26B recipe relies on — only *bounds* it. The completion then opens
with "The user wants me to translate…" / "Analysis: …" / "Drafting the
translation" instead of English; 135 of the first 159 rows of one off-box run
were traces. Both clients now send `chat_template_kwargs:
{"enable_thinking": false}` per request *and* reject a completion that opens
like a trace (the CJK-ratio guard cannot see it — it is English prose).

**The mobile-transformers packagings are a runtime science project, not a
shortcut.** Under transformers 5.24 the wNa8o8 checkpoints fail to load at all:
`QuantizedEmbedding` allocates **one** dequant scale per embedding row
(`[vocab, 1]`) while the checkpoint stores one per 256-dim block
(`embed_tokens_per_layer` → `[vocab, 35]`), so the load raises a size mismatch
(or, with `ignore_mismatched_sizes=True`, silently re-initialises the scale to
ones and the per-layer embeddings come out garbage). `_dequantize_weights`
already supports block scales, so a ten-line patch that resizes the parameter
at quant-layer-swap time is enough (research harness
`gemma_quant_mobilescale.py`, not committed). Throughput is then **9.7–12.5
src chars/s** — 23×/30× slower than the same weights in llama.cpp, because the
quant layers unpack their weights inside every forward (caching the
dequantised weights per dtype recovers only part of it). The VRAM story is
only half right either: the file is smaller (2.46/3.53 GB vs 3.35/5.15 GB) and
the model sits at 2.2/3.2 GiB after load, but the dequantised-weight cache that
makes it usable at all pushes the process to **~23.8 GB reserved** for E2B —
nearly the whole 3090 — so it is also the *more* memory-hungry runtime in
practice. Verdict: use the GGUF for these weights. wNa8o8 targets phone
runtimes (2-bit decode, int8 static activations, KV/slot tricks) and neither
llama.cpp (no such format) nor a torch path on the NAS (no GPU stack, and the
iGPU is gfx1033, which PyTorch/ROCm does not support) can exploit it; it also
needs torchvision-free text-only plumbing to boot.

**Server CPU (E31):** llama.cpp `server` container
(`ghcr.io/ggml-org/llama.cpp:server`, no GPU), 10 threads, `-np 4`, the same
8 prompts (5,953 src chars) run twice with 4 concurrent requests:

| Model | src chars/s | tok/s aggregate | RSS | month's backlog (~385 k chars) | full 32.3 M chars |
|---|---|---|---|---|---|
| **E2B q4_0** | **57.4** | 9.8 | **3.2 GB** | **~1.9 h** | ~6.5 days |
| **E4B q4_0** | **24.5** | 4.5 | 4.4 GB | **~4.4 h** | ~15 days |

E2B is the one that clears the FuguMT filler's in-container 55 src chars/s
(57.4 vs 55) at a quality two judged tiers better; E4B is ~2× slower than the
filler but never mangles a name, inverts a negation or leaks a message window.
The cost is an extra container and ~3–5 GB of RAM, and throughput is
prompt+decode bound: `-np 1` gives E2B 28.9 cps (24 s for a 650-char post), so
4 slots is the right shape (2× aggregate at the same latency the current
filler already has on its worst posts). The server's remaining headroom
(~9 GB free, 12 threads) fits either; E4B's prompt processing (52 tok/s vs
E2B's 193) is what costs it the extra time.

**Server iGPU (E32) — the Radeon 660M is usable, via Vulkan.** The box is a KVM
guest with the host APU passed through: `amdgpu` is loaded, `/dev/dri/card1` +
`renderD128` exist, and the host already ships Debian's `mesa-vulkan-drivers`
(RADV) — **nothing had to be installed or configured**. What a container needs
is `--device /dev/dri --group-add 105` (the host's `render` gid; the `raff`
user is only in `video`) and the **Vulkan** llama.cpp image, which bundles its
own RADV ICD:

```
docker run -d --device /dev/dri --group-add 105 \
  ghcr.io/ggml-org/llama.cpp:server-vulkan \
  -m gemma-4-E2B_q4_0-it.gguf -ngl 99 -np 4 -t 10 -c 16384 --jinja --reasoning-budget 0
```

`--list-devices` then reports `Vulkan0: AMD Radeon 660M (RADV REMBRANDT)
(9213 MiB, 9198 MiB free)` — i.e. it allocates through GTT, so the 3 GB BIOS
carve-out is not the limit and both E models fit. Sampled with the same 16
requests, `-np 4`, `-t 10`:

| Model | CPU-only | iGPU (`-ngl 99`) | gain | prompt tok/s | decode tok/s |
|---|---|---|---|---|---|
| E2B q4_0 | 57.4 cps | **66.6 cps** | +16 % | 193 → **531** | 9.8 → 11.1 |
| E4B q4_0 | 24.5 cps | **34.4 cps** | **+40 %** | 52 → **190** | 4.5 → 5.8 |

At `-np 1` (one 650-char post) E2B goes 25.6–28.9 → **32.7 cps**, decode
14.4–16.8 → 18.1 tok/s. Generated text is near-identical to the CPU run
(single-token floating-point differences, same quality), so this is free
speed. Three caveats: the model still lives in **system RAM** (GTT shares the
17.5 GB pool — `docker stats` under-reports it as ~250–540 MB); with `-ngl 99`
the CPU threads are idle during decode, so `-t` only sizes the prefill and
should stay modest; and the iGPU is the guest's only real GPU, so anything else
needing it (none today — the box is headless via QEMU stdvga) would contend.
Vulkan is the only sensible path here: the APU is gfx1033, which ROCm does not
support officially, and it would need a ROCm userspace for a smaller win.

**Per-item latency (E32, np=1, greedy, one item per request).** Two
representative sizes, taken from the corpus itself: the **average message**
(39.9 chars, mean over the 1,381 text-bearing messages) and the **average
post** (941-char body, mean over 37,322 posts). Three real items per class ×2
reps, production prompts (the message carries its ±6-message window, so 545
prompt tokens; the post is 699):

| Model / device | avg message (40 chars) | avg post (940 chars) |
|---|---|---|
| E2B, 3090 | **0.3 s** (TTFT 0.10 s) | **2.9 s** (0.12 s) |
| E4B, 3090 | 0.5 s (0.14 s) | 4.4 s (0.17 s) |
| E2B, NAS iGPU | **2.0 s** (0.54 s) | **28 s** (0.70 s) |
| E4B, NAS iGPU | 5.0 s (1.78 s) | 59 s (2.2 s) |
| E2B, NAS CPU | 3.4 s (1.78 s) | 32 s (2.2 s) |
| E4B, NAS CPU | 9.8 s (6.3 s) | 66 s (7.9 s) |
| FuguMT q8 in-container (today's filler) | 0.3–0.5 s | 8–14 s (median 8.3) |

Reading: a **message is prefill-bound** (545 prompt tokens of window + glossary
vs ~30 output tokens), which is exactly what the iGPU accelerates — E4B's
9.8 s → 5.0 s is almost all prefill (6.2 s → 1.7 s). A **post is decode-bound**
(~500 output tokens), so the iGPU buys it only ~13–15 %. FuguMT remains ~3×
faster per post than E2B and ~8× faster than E4B — the price of the quality
tier in E30. At the filler's real volume (~10 posts/day, ~9.2 k chars) a
4-slot sidecar spends **~2.3 min (E2B, iGPU) / ~2.7 min (E2B, CPU) /
~4.5 min (E4B, iGPU) / ~6.3 min (E4B, CPU)** of wall time, against ~1.3 min
for FuguMT; messages are seconds either way.

**Residency — the model does not have to be loaded at all times.** The filler
runs inside **every index rebuild**, not just the boot one: `server.mjs` keeps
a debounced `fs.watch` on the media volume and rebuilds as the syncer lands
files (6 h interval fallback where watching is unavailable), so the real
cadence is **120 builds in 72 h, 30 of them with filler work** (~10/day) — and
a build only loads the translator when `enFillerTargets()`/`msgFillerTargets()`
returns rows, which is why today's FuguMT pays its 0.7 s model load on maybe a
third of the builds and nothing on the rest. Measured on the NAS (E2B, Vulkan,
`-np 1`, one 650-char post):

| Shape | Idle footprint | Cost of the first request |
|---|---|---|
| One-shot `docker run --rm` per *filler-engaging* build | **0** (only reclaimable page cache) | **4.3 s** from `docker run` to healthy + the request; the cold request equals the warm one (18.4 s vs 18.2 s after). ~10 starts/day at this cadence |
| Resident + `--sleep-idle-seconds 120` | GTT **18 MB** vs 3,570 MB awake (sleep releases the weights) | **+2.9 s** on the first request after idle (21.1 s vs 18.2 s), i.e. the 3.4 GB re-upload; a sync burst pays it once |
| Resident, always awake | **3.4 GB** GTT (E2B) / ~5.4 GB (E4B), pinned until stop | none |

So residency is a latency/memory trade, not a requirement: one-shot per
filler-engaging build (~10 container starts a day) costs 4.3 s of startup and
zero idle memory, and a resident server with `--sleep-idle-seconds 120` is the
smoother shape because builds arrive in bursts minutes apart (it wakes once per
burst instead of restarting). Neither pins RAM the way an always-awake E4B
would. Do **not** use `--mlock`. After `docker rm` the GTT allocation drops to
~12 MB and the leftover GGUF pages are ordinary page cache (`MemAvailable`
recovers).

**Harness (not committed, §5.1 convention):** `~/sakamichi-mt-eval` —
`build-corpus.py` (samples the 53 items + references from `index.sqlite` and
`translations/messages.jsonl`), `run-llamacpp.py`, `run-transformers.py`,
`run-fugumt.mjs` (production filler path), `score.py` (chrF + failure modes),
`judge.py` (blind Qwen3.8-27B scoring), `bench.py` + `server-bench.sh` /
`server-bench-vk.sh` (the server CPU and iGPU runs in the llama.cpp
containers), `gemma_quant_mobilescale.py` (the
wNa8o8 loader patch). Re-running the whole thing is ~2 h of 3090 time
(mobile-transformers ~1.7 h of it) plus ~20 min of NAS time.

## 4. English embedding options

MTEB retrieval means (published results; directional only — task counts
differ):

| Model | Params | Dim | ONNX q8 | Retr mean |
|---|---|---|---|---|
| `ibm-granite/granite-embedding-english-r2` | 149 M | 768 | 150 MB | **0.6044** |
| `ibm-granite/granite-embedding-small-english-r2` | 47 M | 384 | **50 MB** | **0.5786** |
| `BAAI/bge-base-en-v1.5` | 110 M | 768 | 105 MB | 0.5397 |
| `intfloat/e5-base-v2` | 110 M | 768 | 105 MB | 0.5136 |
| `intfloat/e5-small-v2` | 33 M | 384 | 32 MB | 0.4989 |
| `Snowflake/snowflake-arctic-embed-s` | 33 M | 384 | 32 MB | 0.4685 |
| `BAAI/bge-small-en-v1.5` | 33 M | 384 | 32 MB | 0.4619 |
| `sentence-transformers/all-MiniLM-L6-v2` | 22 M | 384 | 22 MB | 0.4540 |

`granite-embedding-small-english-r2` is much stronger than `bge-small-en-v1.5`
on long-document retrieval (CoIR 53.4 vs 45.8, MLDR 40.1 vs 31.4), which suits
long blog posts. ONNX: `onnx-community/granite-embedding-small-english-r2-ONNX`.

**Multilingual r2 family** (the no-translation alternative):

| Model | Params | Dim | ONNX q8 | MTEB retr |
|---|---|---|---|---|
| `yuiseki/granite-embedding-278m-multilingual-ONNX` (current) | 278 M | 768 | ~280 MB | 0.3547 (8) |
| `granite-embedding-97m-multilingual-r2` | 97 M | 384 | 94 MB | 0.6105 (8) / 60.3 (18) |
| `granite-embedding-311m-multilingual-r2` | 311 M | 1024 | 299 MB | 0.6705 (8) |

Both r2 models have **32 k context** (vs 512 for the current model), so they
can embed whole posts without chunking — fewer vectors, much less storage.

## 5. Evaluation

### 5.1 Harnesses
- **Server harness** `viewer/scripts/eval-semantic.mjs`: title / excerpt /
  labeled query sets, in-memory ONNX, small candidate pools.
- **GPU harness** (Python, not in the repo): mirrors production 280/60
  chunking, embeds with sentence-transformers on the RTX 3090, and scores MRR /
  R@k over the **full 36,112-post corpus**. Flags: `--text ja|en` (EN reads the
  FuguMT translation), `--variant chunk|whole`, `--maxchars` cap, per-group
  breakdowns. This is the harness all §5.3–5.5 numbers come from.

### 5.2 Query sets
- **v1** (`viewer/scripts/eval-queries.json`): 33 hand-written queries (26 EN, 7 JA),
  all **long and descriptive** ("a member apologizing after breaking a bone in
  her foot…"). This biases toward models that handle long queries and is a
  likely reason MTEB gains didn't show up in real use.
- **v2** (`viewer/scripts/eval-queries-v2.json`): 247 queries = v1 + 160 curated short
  English queries + 54 member/group name queries (JA + romaji).
- **v3** (`viewer/scripts/eval-queries-v3.json`, *current*): 277 queries = v2 +
  explicit `group` labels (`v1`, `shortEn`, `member`) + 30 short **Japanese**
  mirrors of the curated EN queries (`shortJa`). The shortJa set exists to
  separate "short query" from "cross-lingual query" as the failure mode.

### 5.3 Results

Full-corpus runs on the RTX 3090 (fp32 PyTorch, production 280/60 chunking,
clean-title vectors + body chunks = 195,638 vectors for 36,112 posts).
`overall` is all 247 v2 queries; `EN`/`JA` split by query language. The v3
group breakdown is in §5.4.

| Model | Corpus | overall MRR | R@5 | R@10 | EN-only MRR | JA-only MRR |
|---|---|---|---|---|---|---|
| **granite-278m-multilingual** (current) | JA | **0.2244** | 0.2672 | 0.3077 | **0.1415** | **0.7434** |
| granite-97m-multilingual-r2 | JA | 0.1436 | 0.1700 | 0.2105 | 0.0525 | 0.7144 |
| granite-311m-multilingual-r2 | JA | 0.1863 | 0.2348 | 0.2672 | 0.1025 | 0.7111 |

*(v2 = 247 queries. The v2 `lang_ja` figure is inflated by 27 easy
member-name queries; v3 below breaks it down.)*

### 5.4 By query group (v3, 277 queries, granite-278m, full corpus)

| Group | n | MRR | R@1 | R@5 | R@10 | mean rank |
|---|---|---|---|---|---|---|
| `v1` — original long descriptive | 33 | 0.2106 | 0.152 | 0.242 | 0.364 | 450 |
| `shortEn` — curated short English | 164 | **0.0750** | 0.049 | 0.079 | 0.116 | 2375 |
| `shortJa` — short Japanese mirrors | 30 | **0.3415** | 0.233 | 0.500 | 0.567 | 467 |
| `member` — member/group names | 50 | 0.7234 | 0.600 | 0.900 | 0.900 | 22 |
| **overall** | 277 | 0.2371 | 0.181 | 0.292 | 0.336 | 1514 |

**Three findings from the JA baseline:**

1. **Short cross-lingual queries are the real weak spot.** The same model on
the same corpus scores **0.075** for short English queries vs **0.342** for
near-identical short Japanese queries — a 4.6× gap. The multilingual model is
not effectively cross-lingual for short queries.
2. **The previous session's headline numbers were pool-inflated.** v1's long
queries scored 0.6835 on a 238-post candidate pool; on the full 36k-post
corpus they score **0.2106**. Every earlier A/B (E1–E3) used a small pool and
should be re-read with that in mind.
3. **Member-name queries are easy** (0.72) and were masking the topical
weakness in aggregate numbers.

### 5.5 English index vs Japanese index (same 277 queries, full corpus)

JA corpus = original text; EN corpus = FuguMT translation of the same 36,108
posts (§8 for quality). Chunk = 280-char chunks: 298,319 EN chunks vs 195,638
JA chunks (English expands ~2.9× in characters).

| Corpus / model | overall | **EN queries** | shortEn | member | v1 long | shortJa |
|---|---|---|---|---|---|---|
| **JA + granite-278m** (current) | **0.2371** | 0.1415 | 0.0750 | **0.7234** | 0.2106 | **0.3415** |
| EN + granite-small-english-r2 (chunk) | 0.1709 | **0.2130** | 0.0968 | 0.4903 | 0.2089 | 0.0023 |
| EN + granite-small-english-r2 (whole) | 0.1644 | 0.1977 | 0.1073 | 0.4659 | 0.1241 | 0.0181 |
| EN + granite-english-r2 149M (chunk) | 0.1692 | 0.2077 | 0.0967 | 0.4595 | 0.2419 | 0.0018 |
| EN + bge-small-en-v1.5 (chunk) | 0.1736 | 0.2081 | **0.1144** | 0.4884 | 0.1487 | 0.0003 |

**Verdict:** the translated English index is **~50% better on English queries**
(0.1415 → 0.208–0.213) and **29–53% better on short English queries**
(0.0750 → 0.097–0.114). But it **regresses member-name queries** (0.72 → 0.46–0.49)
and, as expected, **collapses Japanese queries** (0.34 → ~0.00). Overall MRR
goes *down* because the query mix is half Japanese.

### 5.6 Member queries split by script (post-hoc, from eval_results.json)

The `member` group is 50 queries = the same 25 members queried in **romaji**
(`en`, "Suzuka Tomita") and **Japanese** (`ja`, `富田 鈴花`), each targeting every
post by that member. The blend above hides opposite behaviors:

| member queries (n=25 each) | JA index (278m) | EN index (small-r2) | EN (149m-r2) | EN (bge-small) |
|---|---|---|---|---|
| **romaji** | 0.607 (R@10 80%) | **0.906** (R@10 96%) | 0.816 | 0.827 |
| **Japanese script** | **0.840** (R@10 100%) | 0.075 (R@10 12%) | 0.103 | 0.150 |

**Read:** the member "regression" is entirely the Japanese-script half. A
romaji name search ("Kyoko Saito") is the **best-case query for the EN index**
(0.82–0.91 MRR — the translation writes names in romaji, so romaji queries
match romaji text; targeting *all* posts by a member also makes R@10 easy).
What breaks on the EN index is searching a name in kanji: FuguMT replaces the
kanji with (often wrong) romaji, so the kanji query has nothing to match
(0.075–0.15). Conversely the JA index handles kanji perfectly (0.840) but is
mediocre on romaji (0.607) — cross-lingual romaji↔kanji matching is the gap.

So script-based routing fixes member queries too, with no re-translation:
romaji member query → EN index, kanji member query → JA index.

So the answer to "does translate→EN win?" is **only for English topical
queries** — by ~0.03–0.04 absolute MRR, not the step change MTEB suggested.
The gap is capped by translation quality: FuguMT's name/artifact errors are
exactly what the EN index then has to retrieve. The evidence supports a
**routed/hybrid** index (JA index for JA queries and names, EN index for
English topical queries), not a wholesale replacement.

### 5.7 Script-based routing (offline, post-hoc over E14 runs)

Routing rule: any CJK char (kana/kanji) in the query → JA index, else → EN
index. Computed offline from the saved per-query ranks of the two full-corpus
runs (route_eval.py, preserved in the research dir) — no re-embedding needed:

| group (n) | JA-only | EN-only | **ROUTED** | oracle (best-of) |
|---|---|---|---|---|
| **overall (277)** | 0.2371 | 0.1727 | **0.2938** | 0.3242 |
| member (50) | 0.7234 | 0.4903 | **0.8730** | 0.8913 |
| shortEn (164) | 0.0750 | 0.0997 | **0.1117** | 0.1436 |
| shortJa (30) | 0.3415 | 0.0023 | 0.3415 | 0.3425 |
| v1 long (33) | 0.2106 | 0.2089 | **0.2777** | 0.3454 |

(EN index = FuguMT + granite-small-english-r2 chunk; with bge-small the routed
overall is 0.2883 — same story.)

**E16 rerun with the Gemma translations** (EN index = Gemma 4 + bge-small-en,
chunk, 373 k texts): the routed table reaches its final form —

| group (n) | JA-only | EN-only | **ROUTED** | oracle (best-of) |
|---|---|---|---|---|
| **overall (277)** | 0.2371 | 0.2052 | **0.3224** | 0.3525 |
| member (50) | 0.7234 | 0.5310 | **0.8900** | 0.9000 |
| shortEn (164) | 0.0750 | 0.1494 | **0.1615** | 0.1968 |
| shortJa (30) | 0.3415 | 0.0003 | 0.3415 | 0.3415 |
| v1 long (33) | 0.2106 | 0.1753 | **0.2442** | 0.3069 |

**Reading (E16, the deploy number):** Gemma's corrected names lift the EN
index itself (overall 0.174 → 0.205; EN-language queries 0.213 → 0.251;
shortEn 0.100 → 0.149; EN-index member 0.49 → 0.53) and routing compounds it:
**overall MRR 0.2371 → 0.3224 (+36 % over today's JA-only stack)**, shortEn
**+115 %**, member +23 %, shortJa and JA queries untouched. The routed result
captures **91 %** of the query-both oracle (0.3525). A hard route (not a
score merge) is the *right* mechanism here: scores from different embedding
models don't share a scale, so merged ranking would need per-model
calibration. The remaining oracle gap lives in queries where the non-routed
index happened to win — a reranker over both indexes' top-k could capture
some of it later.

## 6. Experiments log

| # | What | Setup | Result |
|---|---|---|---|
| E1 | current vs 97m-r2 | server, 1538 posts, 280-char chunks, 33 queries | cur MRR 0.4931 / R@5 0.6364; r2-97m MRR 0.3134 / R@5 0.3939 (**r2 worse in-domain**) |
| E2 | whole-post vs chunked | server, 1538 posts | cur whole MRR 0.5731 / R@5 0.6667 (r2 whole not captured) |
| E3 | translate→EN end-to-end | server, 238 posts, FuguMT→bge-small-en-v1.5 | EN MRR 0.6680 / R@5 0.6970 vs JA granite-278m MRR 0.6835 / R@5 0.8485 (**EN not better; confounded by mismatched chunking + weak EN model**) |
| E4 | translation quality | server, 6 posts, FuguMT/opus × greedy/beam/q8/fp32 | beam no-op; fp32 ≈ q8; names mangled; loops |
| E5 | GPU env | RTX 3090 (WSL2) | torch 2.15.0+cu132, transformers 5.24, CUDA ok |
| E6 | eval v2 built | 247 queries: 213 EN + 34 JA; 190 single-target, 50 member/group | `viewer/scripts/eval-queries-v2.json` |
| E7 | full-corpus JA baseline | 3090, 36,112 posts, 195,638 vectors, granite-278m | overall MRR 0.2244 / R@5 0.2672; **EN 0.1415**, JA 0.7434 |
| E8 | 97m-r2 in-domain | same setup | overall MRR 0.1436 / R@5 0.1700; **EN 0.0525**, JA 0.7144 — worse than 278m despite better MTEB |
| E9 | 311m-r2 in-domain | same setup | overall MRR 0.1863 / R@5 0.2348; **EN 0.1025**, JA 0.7111 — still worse than 278m despite MTEB 0.6705 vs 0.3547 |
| E10 | translation quality (larger models) | 3090, 40 real sentences / 30 posts, greedy | FuguMT(61M) names mangled/loops; NLLB-600M "pine wand"/"mafra towel"; NLLB-1.3B "pine stick"/"maffra towel"; Qwen2.5-7B-AWQ strong; Qwen3.5-9B-AWQ emits a visible "Thinking Process:" preamble; **Qwen3.8-27B and Gemma4-26B-A4B are the leaders — Gemma corrects names** ("Mao Ioki", "Sakura Kawasaki") and has no whole-post loops |
| E11 | translation throughput (3090) | sequential, greedy | FuguMT ~4,400–6,000 src chars/s ⇒ full 32.3M corpus ≈ **1.5–2 h**; NLLB-600M 184; NLLB-1.3B 24; Qwen-7B-AWQ 43; Qwen3.5-9B 2; Qwen3.8-27B 43; **Gemma4-26B-A4B 106–124 cps** ⇒ full corpus ~60–70 h sequential (GGUF Q4_K_M on llama.cpp); batched numbers in E15 |
| E12 | eval v3 group breakdown | 277 queries, granite-278m, full corpus | shortEn **0.075** vs shortJa **0.342** (4.6× language gap); v1 long 0.211 (vs 0.684 on the old 238-post pool); member 0.723 |
| E13 | full-corpus translation | 3090, FuguMT, batch 256, greedy | 36,108 posts / 26.8M chars in **49 min** at ~9,000 cps (26.8M chars, resumable) |
| E14 | EN index vs JA index | same 277 queries, full corpus | EN index: EN queries **0.1415→0.208–0.213** (+50%), shortEn **0.075→0.097–0.114** (+29–53%), but member **0.72→0.46–0.49** and JA queries ~0.00; overall MRR *down* (0.237→0.169–0.174) |
| E15 | GGUF batching throughput | llama-server `-np 16 -c 32768 -fa on`, 400 sentences, concurrency 1/4/8/16 | Gemma4-26B-A4B: 124→200→230→**258** cps ⇒ full corpus **~29 h**; Qwen3.8-27B: 43→66→70→**77** cps ⇒ ~97 h. Sublinear past ~8 slots (memory-bandwidth-bound) |
| E16 | **Gemma backfill + final routed table** | 36,112 posts / 32.2 M chars translated with Gemma 4 (UD-Q4_K_M, 8 slots, whole-post segments) — **zero errors**, ~430 cps (~2× E15: whole-post requests amortize prompt processing) ⇒ ~20 h of compute across two resumable sessions; EN index rebuilt with bge-small-en (373 k texts); v3 eval + routing re-run | EN index (Gemma) overall **0.2052** vs FuguMT 0.1736 (+18 %); EN-lang 0.213→**0.2514**; shortEn 0.100→**0.1494**; member 0.49→**0.5310**. **ROUTED overall 0.2371→0.3224 (+36 % vs JA-only)**, member 0.890, shortEn 0.1615, oracle 0.3525 (routed captures 91 %) — table in §5.7 |
| E17 | **Production wiring + live check** | the Gemma JSONL (36,112 posts) mounted into the viewer container, `TRANSLATIONS_EN` set; boot build mirrors `post_trans` and embeds `vec_posts_en` (a `trans_sig` gate in build-index.mjs triggers the EN sync even when index content is unchanged, and re-triggers when the file changes) | server CPU sustains ~40 vectors/s (bge-small q8; 65/s idle bench) ⇒ **374,640 EN chunks in ~2.6 h one-off** — no 3090 pre-embed needed; DB 1.32 → **2.03 GB** (+0.71 GB for the EN half; the §2 est. of 0.25–0.45 GB undershot — vec0/chunk-row overhead ≈ +25 %). All 36,112 translations matched (0 orphans), 0 failed. Live checks: `crutches` → EN route (top cos 0.725), long EN query 0.765, romaji member 0.857 (all target-member posts); kanji member + `松葉杖` stay on the JA index (0.868 / 0.840); message search stays JA. `SEMANTIC_LOG=1` distributions flowing |
| E18 | **EN cutoff calibration** | the 213 EN-routed v3 queries replayed against the live EN index inside the container (exact production embedder + server.mjs candidate path: KNN 150, per-post max-cos dedupe; harness in the research dir, not committed) | the bge-small score band is compressed: top-150 pool floor never below **0.610** (p5 0.637), worst labeled-target cosine **0.620** — no floor inside 0.61–0.62 can separate targets from junk, and served MRR is flat across the whole F×G grid. Junk persists at every cutoff (v1/shortEn served lists are ~90 % non-target — the reranker, not cutoffs, is the lever there). Set **EN_MIN_COS 0.60 / EN_GAP 0.06**: floor inert today (behavior bit-identical) but positioned to bite when the FuguMT filler drags scores down (re-check then); gap matches the JA side (junk −15 %, hits −0.15/query, MRR −0.004). Live check: `crutches` 14 → 4 related, member query keeps 6/7 target posts |
| E19 | **Cross-encoder reranker** | all 213 EN-routed + 64 JA-routed v3 queries replayed against the live indexes in-container, production candidate path; three rerankers (ms-marco-MiniLM-L-6/L-12, bge-reranker-base) × two contexts (matched 280-char chunk vs whole translated body), serving rules swept | **chunk-level: dead end** — served MRR flat (0.304 → 0.309 best), R@1 *down* for v1 (0.31 → 0.15): the 280-char chunk starves the cross-encoder of the narrative the query describes. **whole-body: real gain** — ms-marco-L-6 over the translated body: served MRR **0.249 → 0.337 (+35 %)**, v1 0.218 → 0.363, shortEn 0.148 → 0.245, member 0.940 → 0.900 with target hits 7 → 11. K=20 loses nothing vs 50; best serving rule is plain top-12 by rerank score (floor/gap on logits only cost MRR). bge-reranker-base: worse quality at 8× cost (7.5 pairs/s in situ) and it *hurt* JA (shortJa R@1 0.30 → 0.13) — JA queries keep the cosine path. Shipped: EN-routed top-20 reranked with ms-marco-L-6 q8 (~0.7 s/query), fallback to cosine order on any failure |
| E20 | **Live-index eval + FuguMT band check** | all 277 v3 queries replayed against the production stack in-container (q8 CLS embedders, live vec tables, script routing, KNN 4000 ≈ full-corpus rank); retrieved candidates marked by `post_trans.src` | **production parity with the offline eval confirmed** — routed chunk-MRR 0.328 vs E16's offline 0.3224 (v1 0.245/0.2442, shortEn 0.165/0.1615, member 0.884/0.8900, shortJa 0.385/0.3415): the mean-vs-CLS pooling mismatch and q8 quantization cost nothing. Post-level serving ranks match chunk-level. **FuguMT: no score-band drift** — 506 fugumt chunks retrieved across 164 query pools at cos 0.588–0.778, inside the gemma band; `EN_MIN_COS 0.60` unchanged (re-run this check as filler volume grows — ~900 posts by 3 months) |
| E23 | **Message EN index** | the full message corpus through the posts’ filler machinery (schema v9): FuguMT q8 in-container, whole-message bge-small vectors, routed message search; verified with live API checks | 1,080/1,080 text-bearing messages translated (6 boot-failures were all single-character texts —「ん」「♡」「む」— now excluded from targets; 3 capped boots × ~3.5 min boot build). EN `takoyaki` → target message rank 1 (cos 0.777), EN thank-you query → 7 relevant hits, JA/blog paths unregressed. Messages are 401-gated (private), so verification ran with an authenticated cookie |
| E21 | **Cross-lingual query probe** | 16 EN-anchored v3 queries (baseline ≥ 0.15) hand-translated into ko/zh/th/ru/es/id, every variant run against BOTH live indexes (KNN 4000, chunk-MRR); harness + query set in the research dir, not committed | today's routing is broken for foreign scripts: ko/th/ru/id queries land on the EN index and score **0.000–0.019** — pure noise. As-is on the JA index (granite is multilingual) they reach 0.146–0.261 for free. Hand-translation ceilings: EN-target 0.578 vs JA-target 0.722 — but the hand JA translations are domain-aware, an oracle |
| E22 | **Real-MT query translation** | the same 96 foreign queries run through nllb-200-distilled-600M (q8, in-container, ~4.4 s/translation on server CPU) into both targets, then scored like E21 | **translate → EN wins decisively**: nllb→EN beats nllb→JA for every language (ko 0.407/0.284, zh 0.301/0.262, th 0.356/0.236, ru 0.555/0.307, es 0.667/0.407, id 0.603/0.470) — nllb's Japanese is weak (バルコン, 靴子) while its EN output lands in the register bge likes, sometimes *above* the original EN queries (0.555–0.667 vs baseline 0.578). And the EN target flows through the existing reranker/cutoff pipeline. Decision: query-side translation routes to EN; granite cross-lingual on the JA index is the zero-cost fallback when translation is unavailable |
| E24 | **Server ISA + ONNX threading audit** | in-container on the production box: `/proc/cpuinfo`, `lscpu`, a compiled probe (`vfmadd132ps`/`vpaddd` on ymm, `vmulps %zmm`), CPU-steal sampling, then bge-small-en q8 throughput sequential vs 4/8-way concurrency | the doc's "SSE4.2 only" claim was **wrong**: the KVM guest gets the host CPU passed through (AMD Ryzen 5 6600H, Zen 3+, 6C/12T) and **AVX2/FMA execute**; only **AVX-512 faults**. 12 vCPU / 17.5 GiB confirmed, no container limits, steal ~0.1 %. bge-small q8 = 49–56 vec/s sequential and 44–55 at 4–8-way ⇒ **inference is serialized, not ISA-limited** (§2). All prior in-container throughput numbers (E17/E20) stand; only their stated cause changes |
| E25 | **Serve-path profile + concurrent-searcher stall** | in-container on prod: stage-by-stage timing of a site-scoped search (`EXPLAIN QUERY PLAN`, 211k chunk rows), then 1/2/4 continuous searchers with a plain `curl` probe of `/api/health`, the feed and `/api/index` | **a missing index was most of the search**: resolving 450 KNN hits through `post_chunks` by `vec_rowid` scanned the whole 211k-row table — **1785 ms → 16 ms** with `post_chunks_vec_rowid` (schema v13; `post_chunks_en` likewise, 405k rows). A site-scoped search went **1.19 s → 0.53 s** (CJK) and **2.0 s → 1.4 s** (EN, rerank-dominated); remaining CJK cost is the 427 ms brute-force `vec_posts` scan (211k × 768 floats). **But search still blocks the single Node thread**: 1 continuous searcher pushed `/api/health` to 0.7–2.0 s, 2 searchers to 1.6–2.4 s, and 4 concurrent searchers made the feed take 4.8 s, `/api/index` 10.2 s and two *reader* VUs complete zero iterations in 20 s — a handful of simultaneous searches is a site-wide outage, so search needs a concurrency gate + singleflight/lru + yield-chunked rerank (see §7) |
| E26 | **Search gate + rerank batching** (Tier 1) | in-container on prod: cross-encoder scoring at batch sizes 1/2/4/5/10/20 over 20 real 1500-char bodies (twice each), then 12 real EN queries over real candidate pools comparing the served top-12 per batch size; gate behaviour exercised end to end (coalescing, cache, queue refusal) | **batching was pure cost**: batch 1 = **525–612 ms**, 2 = 640, 4 = 940, 5 = 827–1063, 10 = 955–1070, 20 = 867–971 — padding to the batch max costs more than the saved per-call overhead, so the old 20-at-once call was the slow option *and* made a pair's score depend on its batch-mates (`\|Δlogit\|` up to 0.42). The served top-12 was nevertheless identical for all 12 queries at every size (score gaps dwarf the padding noise), so batch 1 ships: ~40 % faster, deterministic per pair, and it yields to the event loop between pairs (~28 ms blocks instead of ~900 ms). With the gate (1 concurrent + queue 4 + 10-min LRU + singleflight) a 20-query EN burst produced 9×200 / 11×429 with `/api/health` at 4–72 ms and the feed at 5–35 ms, where the same burst previously held every reader for seconds. Note the CJK path has no yield point: its floor is one uninterrupted KNN scan (~430 ms), which is what idea §4.8 (per-site vector partition) would halve |
| E27 | **Site-partitioned KNN** | a copy of the production vectors rebuilt with `site text partition key` (211,138 JA rows), then KNN 450 timed filtered vs unfiltered and the served post-level top-20 compared on four query vectors; the shipped migration re-measured in place | **the scan was the floor of every search**: JA KNN 424 ms unpartitioned → **115 ms** for `nogizaka46` (58k rows), 64 ms for `sakurazaka46` (33k), 228 ms for `hinatazaka46` (120k, i.e. 57 % of the corpus — the win is proportional to the partition). EN (`vec_posts_en`, 405k rows) 476 → 139 ms. Served top-20 **identical in content and order** in the copy test, and all six live queries compared before/after the migration returned byte-identical payloads (partitioning changes no distances). End to end: CJK 0.53 s → **0.26 s** (nogi) / 0.21 s (sakura), EN 1.05 s → **0.80 s**; with four concurrent searchers the reader probes dropped again, from a 0.62 s worst case to **≤0.23 s** (`/api/health`), feed and `/api/index` 5–40 ms. Migration notes: vec0 tables cannot be ALTERed and `ALTER TABLE RENAME` leaves the shadow tables behind (verified — it corrupts the table), so v14 stages the vectors in a plain table, drops, recreates partitioned and copies back row for row — **rowids preserved, zero re-embeds** (41298/83745 vectors locally, 211138/405238 on prod; 132 s + 116 s there, inside one transaction so readers stay on the old snapshot until commit) |
| E28 | **Search on a worker thread** (Tier 2) | the computation moved to `scripts/search-worker.mjs` behind `scripts/search-pool.mjs`; measured on prod: reader latency during a 4-searcher burst, single-search latency, four concurrent searches individually timed, then the same with 2 workers | **readers are decoupled**: `/api/health` 0.6–6.9 ms, feed 6–14 ms, `/api/index` 1–16 ms during a 4-searcher burst — versus 6.9 s/4.8 s/10.2 s before the gate and 0.6–232 ms with the gate alone; the 700 KB media path is unaffected. Single-search latency unchanged (CJK 0.23–0.25 s, EN 0.72–0.86 s) — the work moved, it did not shrink. **Two workers made things worse**: 4 concurrent EN searches 0.78/1.70/2.40/3.11 s (1 worker) vs 3.60/3.85/6.38/6.59 s (2 workers), because onnxruntime's intra-op threads already spread one rerank across every core, so a second session oversubscribes them; CJK did improve slightly (1.69 → 1.36 s total) and RSS grew 1.03 → 1.92 GiB. Pool default therefore stays 1 (SEARCH_WORKERS/SEARCH_CONCURRENCY), with per-session thread caps the only way to make >1 sensible — which would slow a single search to buy parallel ones |
| E29 | **`EN_RERANK_K` sweep** | all 213 EN-routed v3 queries replayed against the live index in-container, mirroring serving: bge-small query embedding → site-scoped KNN 450 → dedupe per post → `EN_MIN_COS` 0.6 → top-K reranked (ms-marco, batch 1, real model) → served in logit order. Scores computed once for 20 candidates and re-sliced per K (exact: a pair's score is batch-independent). K in {4,6,8,10,12,15,20}, plus a *partial rerank* variant that appends the un-reranked remainder in cosine order so the list stays 20 | **K=10 is a real quality loss, not a free 360 ms.** Truncating the served list to the reranked top-10 drops the only target for **10/213 queries (4.7 %)** — a paired difference (10 lost, 0 gained, McNemar p≈0.002) — with served MRR@10 **0.3570 vs 0.3634** (−1.8 %) and hits@10 0.437 vs 0.479. The candidate pool never binds (median and p90 are exactly 20 posts above the cutoff), so K is purely a rerank budget: ~36 ms per pair, i.e. K=10 saves ~360 ms of a ~720 ms rerank (EN search 0.72–0.86 s → ~0.40–0.50 s). Group deltas: v1 −0.017, shortEn −0.006, member +0.002 (noise). **Partial rerank is the better knob**: with top-K reranked and the rest appended by cosine, recall stays at the K=20 value (0.361) for every K — no answer leaves the page — while MRR@10/hits@10 sit at the truncation values (K=10: 0.3570/0.437; K=15: 0.3624/0.469). K=15 truncation costs only 3 queries and −0.3 % MRR. Reranking is still worth its cost: cosine-only serving is MRR@10 0.2885, i.e. −21 % vs K=20 |
| E30 | **Gemma 4 E-family translation quality** | 3090, 53-item corpus from the local archive (8 short / 10 medium / 10 long posts, 6 name-dense, 6 term-dense, 1 7.4 k-char post, 12 real messages), production prompt (`tools/gemma-translate.py`), greedy, thinking off; four E checkpoints in both packagings (Q4_0 GGUF via llama-server, wNa8o8 mobile via transformers) plus FuguMT q8 (production filler path, names pre-romanised) and a fresh Gemma 4 26B A4B run as the anchor; scored by chrF vs the 26B translation, deterministic name/placeholder/loop checks, and a blind reference-free Qwen3.8-27B 1–5 judge | **all four beat FuguMT by a wide margin** — chrF 54.9–65.5 vs 42.1, blind fidelity 2.96–3.81 vs **1.36** (49/53 items judged ≤ 2 for FuguMT, its negations and names are simply wrong). Ranking E4B (3.81) > E2B (3.23) ≈ E4B mobile (3.72) > E2B mobile (2.96); the 26B anchor stays ahead (4.26). E4B: 100 % name recall, `松葉杖`→"crutches", `貼るカイロ`→"warming patches", no loops. E2B: 86 % names and it translates the *whole* ±6-message context window on 5/12 messages (a 62-char target became 9,030 chars), so the client's line-count retry guard is mandatory; alone it is clean. Mobile wNa8o8 packagings needed a harness patch to load (per-block embedding scales) and run 9.7–12.5 cps vs 179–285 cps for the same weights as GGUF — use the GGUF |
| E31 | **E-family on the server CPU** | `ghcr.io/ggml-org/llama.cpp:server` container on the production box (Ryzen 5 6600H, 6C/12T, 17.5 GiB), `-t 10 -np 4`, 8 frozen prompts (5,953 src chars = 2 short / 3 medium / 3 long posts) ×2, 4 concurrent clients; RSS from `docker stats` | **the first Gemma models that fit the server**: E2B q4_0 **57.4 src chars/s** (9.8 tok/s aggregate, 193 tok/s prompt processing, **3.2 GB RSS**) and E4B **24.5 cps** (4.5 tok/s, 52 tok/s pp, 4.4 GB) ⇒ a month's backlog (~385 k chars) in **~1.9 h / ~4.4 h**, full 32.3 M-char corpus in ~6.5 / ~15 days. `-np 1` is 28.9 cps (24 s for a 650-char post) — 4 slots doubles aggregate throughput at the same latency budget the FuguMT filler already has. E2B clears the FuguMT filler's in-container 55 cps at a far better quality (E30); E4B pays ~2× the filler's time for the quality tier that keeps names right |
| E32 | **E-family on the NAS iGPU** | `ghcr.io/ggml-org/llama.cpp:server-vulkan` with `--device /dev/dri --group-add 105 -ngl 99`, the same 16-request bench as E31, plus an `-np 1` one-post run and a text comparison against the CPU run; host/driver state audited (`lspci`, `lsmod`, `/dev/dri`, Mesa ICDs) | **works out of the box and is worth taking.** The guest has the host APU passed through (`amdgpu` bound, `card1` + `renderD128`, Debian's `mesa-vulkan-drivers`/RADV already installed — nothing to install, no ROCm needed) and the Vulkan image bundles its own ICD; `--list-devices` reports `Vulkan0: Radeon 660M (RADV REMBRANDT) (9213 MiB, 9198 MiB free)` via GTT, so the 3 GB BIOS carve-out is not the limit and E4B fits. E2B 57.4 → **66.6 src chars/s** (+16 %), E4B 24.5 → **34.4** (+40 %); prefill 2.8–3.6× (E2B 531 tok/s, E4B 190), decode +13 %/+30 %; at `-np 1` E2B is 32.7 cps (vs 25.6–28.9). Output near-identical to the CPU run (fp-only differences). Costs: the model memory still comes out of the 17.5 GB system pool (GTT — `docker stats` under-reports it as ~250–540 MB), `-t` only sizes prefill once layers are offloaded, and ROCm is a dead end for gfx1033 |
| E33 | **E2B filler rollout** | switched the build's filler to the E2B sidecar (`translate-llm.mjs`, `TRANSLATE_SRC=e2b`), which re-translated the 134 FuguMT-era posts + 60 messages through `upgradeFrom` ranking; 103 posts on the NAS sidecar, the rest off-box on the 3090 via `tools/gemma-translate.py`; EN re-embed by the same build | **the FuguMT tier is gone** — `post_trans` fugumt 134 → **0**, `message_trans` fugumt 60 → **0**, everything now `e2b` (37,188 rows stay `gemma4`); EN index re-embedded 600 chunks + 60 message vectors; search serves normally throughout. Quality jump on identical posts: `3期生リレー/35979` went from "Kizaki 46 … it was reasonable" to "Ryou Ito, Nogizaka46, Omitate-kai…". Two operational findings: (a) the off-box client was emitting gemma-4 **thinking traces** as translations (135/159 rows) because `--reasoning-budget 0` does not disable the template's thinking mode — fixed by per-request `chat_template_kwargs {enable_thinking:false}` plus a trace guard in both clients; (b) the NAS sidecar costs ~35–55 s per long relay post, so a backlog is best finished on the 3090 (~440 src chars/s, 10×) and appended to the translation file. Sidecar idle: GTT 3.86 GB awake → ~45 MB asleep |## 7. Open items / next steps
| E34 | **Message context window for E2B** | 60 real production messages (`src='e2b'`), three arms — no window, ±2, ±6 neighbours — through `tools/gemma-translate.py` at temperature 0, blind-judged by Qwen3.8-27B (source + anonymised candidate only); paired per message | **±6 hurts E2B, ±2 is level.** fidelity/fluency 3.85/4.45 (none) vs **3.92/4.42 (±2)** vs 3.67/4.38 (±6); rows judged ≤2: 13 / 13 / 17. Paired vs none: ±2 +0.02 (15 wins, 15 losses), ±6 −0.12 (13 / 16). The ±6 failure mode is **content bleed** — a neighbour's fact grafted into the target as one line, invisible to the line-count leak guard (which did fire 204× over the batch, so the model also translates windows outright). ±2 keeps the referential win (bare pronoun + neighbour 「果物」: 1 → 5) with a fifth of the bleed. Shipped `TRANSLATE_CONTEXT=2` |
| E35 | **E2B vs E4B on one day's messages** | all Nogizaka46 messages of JST 2026-12-10 that carry an `e2b` translation (19 of the day's 23), re-run through the **production** module (`viewer/scripts/translate-llm.mjs`, ±2 window, glossary + pre-romanisation retry, same guards) against E2B and E4B (Q4_0 GGUF, `-ngl 99`, `-np 4`); live `e2b` text (produced at ±6) kept as a third arm; blind Qwen3.8-27B judging, plus a deterministic leak check | **E4B is clearly better on this slice**: fidelity/fluency **4.68/4.68** vs 4.00/4.32 (E2B), rows judged ≤2: 2 vs 4; paired per message E4B wins 9, E2B wins 2, ties 8 (mean +0.53). E2B's four failures are systematic, not noise: **two context leaks** (the neighbour's sentence plus the prompt's `---` separator, which the old line-count guard allowed because it only rejected `+2` lines) and two meaning inversions (`りお担しかいない` → "since Rio-tan isn't here", `髪伸びるのははやい` → "my hair doesn't grow fast"). E4B still misses `いろはにライン` and one leak-shaped row, but never inverts or grafts. Where E2B won: `スクールオブロック` → "School of Rock" (E4B: "School of Block"), `ちびビオランテ` capitalisation, `1枚目` → "1st picture". Latency is a wash on messages (0.29 vs 0.31 s on the 3090; the window is short), so the E4B cost is throughput on posts, not messages |
| E36 | **Filler concurrency** | 12 real production messages (336 src chars) re-translated through the deployed filler module + the new pool, at 1 and 4 requests in flight against the live `translate` sidecar (E2B Q4_0, iGPU, `-np 4`); 2 runs each, nothing written to the DB | **~2× exactly as predicted**: warm 1.45 s/message at concurrency 1 vs **0.74 s** at 4 (17.4 s → 8.9 s for the batch, 19 → 38 src chars/s); the first run of each pair also pays the sidecar's wake-up (~6.6 s) once. Before this the filler awaited one request at a time, leaving 3 of 4 slots idle — the wall-clock of the 134-post backlog on the NAS (103 posts, ~90 min) would have been ~45 min. `mapPool` yields results as they settle so the chunked commits still work; concurrency is `TRANSLATE_CONCURRENCY`, clamped to `TRANSLATE_SLOTS` and forced to 1 for FuguMT (single onnxruntime session) |
| E37 | **E4B quantisation level** | Unsloth re-quants of `google/gemma-4-E4B-it` (`gemma-4-E4B-it-qat-GGUF`: `UD-Q4_K_XL` 4.0 GB, `UD-Q2_K_XL` 3.1 GB; `gemma-4-E4B-it-GGUF`: `UD-Q3_K_XL` 4.4 GB, `IQ4_XS` 4.5 GB) against the E30 `q4_0` anchor, 53-item corpus / 40,822 src chars, identical binary and flags, blind Qwen3.8-27B judge | **4-bit QAT wins, 2-bit QAT collapses**: `UD-Q4_K_XL` is 18 % smaller and 10 % faster than the official Q4_0 with equal-or-better quality (chrF 64.02 vs 63.50, fidelity 3.79 vs 3.75, 43/53 paired ties) — the vanilla Q3/IQ4 files are *larger* and score lower (62.20 / 61.74), so QAT shifts the quality-per-byte curve. `UD-Q2_K_XL` is unusable: repetition loops (repMax 2019, a 34-char message → 13,672 chars), 23 % names, 0 % `%%%`, chrF 18.74, fidelity 1.23, and 10.8× slower in wall time. Scale caveat: re-scoring E30's files today gives 63.50/54.23 where E30 recorded 65.5/58.6 (scorer drift), so use E37's anchor as the current scale |
| E38 | **E4B QAT 4-bit on the NAS iGPU** | `gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` (md5 `4aa3d4de…`, 4.0 GB) copied into the server's `models/`, same Vulkan container and 16-request bench as E32 (`server-vulkan`, `--device /dev/dri --group-add 105 -ngl 99 -np 4 -t 10 -c 16384`), with E4B `q4_0` and E2B `q4_0` re-run in the *same session* for scale, plus an `-np 1` arm | **the E37 win carries over to the iGPU, so swapping the E4B file costs nothing**: UD-Q4_K_XL 32.4 vs q4_0 **29.6** src chars/s (+9 %), decode 5.89 vs 5.50 tok/s, prefill 211 vs 169 tok/s, on 18 % fewer bytes. Same-session ladder: E2B q4_0 **42.0** > E4B UD-Q4_K_XL **32.4** > E4B q4_0 **29.6** cps. `-np 1` collapses E4B to **9.4** cps (5.33 tok/s) — batching, not single-stream speed, is what makes E4B usable on this APU. E4B sits in GTT at 16.0 GB used of 17.9 (1.9 GB available) vs 13.4 for E2B, so it leaves ~2 GB for the viewer/search. Caveat: E2B measured 42.0 today against E32's 66.6 on the same bench — session-to-session drift on a box that also serves the site is ±30 %, so trust the within-session ratios and re-measure before quoting month-scale numbers |
| E39 | **E4B rolls out to production** | flipped the server to `TRANSLATE_SRC=e4b` + `gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf`, then upgraded the 146 `e2b` posts and 112 `e2b` messages: 33 posts on the NAS sidecar, the other 113 posts + 112 messages off-box on the 3090 (`tools/gemma-translate.py`, E4B, `--workers 8`, ±2 window for messages) appended to `translations/{en,messages}.jsonl` as `src='e4b'`; memory/duration sampled throughout | **works, but it is a different operating point.** (a) Throughput: the NAS burst ran at **27 src chars/s** (4.0–4.3 tok/s per slot, ~17 tok/s aggregate) against E2B's 42 on the same bench, so the same work is ~2.5× longer. (b) **The 240 s client timeout is too short for E4B**: long relay posts need up to ~13 min at 4 tok/s per slot and were failing with `operation was aborted due to timeout` — `TRANSLATE_TIMEOUT_MS=900000` is now required, E2B never hit it. (c) **Memory is the real cost**: 5.0 GB GTT awake (available 4.2 GB idle) but **~0.9 GB available and the 1 GB swap full** while a build translates and the EN embedder is loaded on a box that also runs Immich/MariaDB/Affine (this box has since been given **3 GB more RAM by the operator** — `MemTotal` was 17.5 GiB during the burst and is ~20.5 GiB now, so the headroom figures above describe the smaller box: the same burst would leave ~3 GiB more available than reported). (d) Off-box is still the backlog tool: the 3090 did the 113 posts at **~684 cps** in ~3 min, against ~2.5 h for the same posts on the NAS. DB after: `post_trans` e4b 146 / gemma4 37,188 / **e2b 0**; `message_trans` e4b 112 / gemma4 1,334 / **e2b 0**. Reverting is three `.env` lines (`TRANSLATE_SRC=e2b` + E2B `TRANSLATE_MODEL_FILE`/`TRANSLATE_MODEL`), but `upgradeFrom` ranks e4b above e2b, so the e4b rows stay as they are |
| E40 | **Message context window for E4B** | 60 real production messages (30 picked for referential markers — それ/あれ/昨日/写真… — and 30 plain, 10 slugs, 2,903 src chars, all with a 26B `gemma4` reference), each translated at ±0/±1/±2/±4/±6 through the **production** filler module (`buildLlmFiller`, prompts byte-identical to the build) against the deployed E4B UD-Q4_K_XL on the 3090 (300 requests, shuffled), blind Qwen3.8-27B judge | **±0 wins for E4B — the E2B ±2 result (E34) does not transfer.** Fidelity/fluency: ±0 **4.75/4.80**, ±1 4.62/4.70, ±2 4.52/4.67, ±4 4.65/4.73, ±6 4.62/4.72; paired against ±0 every window loses (±1 4W/9L, ±2 4W/9L, ±4 3W/5L, ±6 5W/6L). The damage is concentrated where context has nothing to disambiguate — plain messages 4.80 → 4.37 at ±2, and **tiny targets collapse**: on emoji-only messages (3 of 60) ±0 scores 5.00 and ±2/±6 score 2.33, because the model turns neighbours into invented content (`🫧🫧` at ±2 became "Good night 🫧 have sweet dreams~" *plus a second line lifted from the next message*) — prose, so the `---` leak guard cannot see it. Context pays off only on the referential subset, and only barely (±4 fidelity 4.80 vs ±0 4.70, giving back fluency 4.63 vs 4.73). It costs almost nothing to run (median 1.17 → 1.23 s, median window 0 → 429 chars), so this is a pure quality call. Metric conflict worth remembering: chrF against the 26B reference prefers ±1 (64.02) to ±0 (62.70) because those 26B rows were themselves made at ±6 — chrF rewards imitating a context-using wording; trust the reference-free judge. Shipped `TRANSLATE_CONTEXT=0` |
| E41 | **Do attachments need a prompt marker?** | the filler tells the model about media only through `ctxLine`, which falls back to the row's `type` when the text is empty — so a *media-only* neighbour shows `[picture]` while a message that has both text and a photo shows only its text — and the target itself is always bare text. 472 of 1,686 messages are text+photo (28 %), 105 of those deictic. Two arms on the 3090 with the production prompt builder: (a) 45 photo + 15 text-only controls, (b) the 60 most deictic photo messages; each at four settings — bare, a factual system sentence only for photo rows (`sys`), a hypothetical system sentence for every row (`hypo`), and an in-band `[picture]` line (`tag`) — blind Qwen3.8-27B judge | **suggestive, not enough to change the prompt.** Photo rows: base 4.29/4.78, `sys` 4.47/4.64 (3W/0L), `hypo` 4.42/4.69 (3W/1L), `tag` 4.51/4.76 (4W/1L) — but `tag` **echoed `[picture]` into the output on 2 of 60**, i.e. it needs a guard. Deictic subset (the population that can actually use the hint): base 4.67/4.82, `sys` 4.67/4.78 (3W/4L — a wash), `hypo` **4.78**/4.77 (3W/0L), `tag` **4.82**/4.83 (5W/2L, no echoes). Pooled, `hypo` is +5W/−1L over 105 items and `tag` +8W/−3L, but 42–57 of 45–60 items tie at temperature 0, so the confidence interval includes zero; the one observed harm is `hypo` inventing a photo on a text-only control, which is the failure class we penalise elsewhere. Not shipped — the production prompt is unchanged, and the cheap safe candidate if it is ever revisited is the single `hypo` sentence |
| E42 | **26B A4B quant ladder** | Unsloth re-quants of `unsloth/gemma-4-26B-A4B-it-GGUF` (`UD-IQ4_XS` 12.7 GB, `UD-Q3_K_XL` 12.0 GB, `UD-IQ3_XXS` 10.6 GB) against the deployed `UD-Q4_K_M` (16.2 GB), 53-item corpus / 40,822 src chars, same binary and flags as the E30 anchor (`-ngl 99 -t 8 -c 16384 -np 1`, greedy, thinking off), 3090; chrF against `corpus.ref_en` (the production 26B backfill wording) plus blind Qwen3.8-27B judging and sampled VRAM | **memory, yes; speed, no — and quality is a wash down to IQ4.** `UD-Q4_K_M` 153 src chars/s / 20.2 GB VRAM / chrF 82.17 / 4.26-4.32; `UD-IQ4_XS` **157 cps / 17.1 GB / 80.98 / 4.26-4.40** (paired 6W/7L, i.e. identical); `UD-Q3_K_XL` 160 cps / 16.1 GB / 79.46 / 4.28-4.34 (6W/6L); `UD-IQ3_XXS` 158 cps / 15.1 GB / 78.88 / **4.21-4.26** (7W/8L — the first real dip). Throughput is flat because the model is MoE with 4 B active parameters: decode cost tracks the active experts, not the file size, so **there is no faster 26B here** — the only lever is VRAM (20.2 → 17.1 → 15.1 GB). The chrF drop is agreement with the current wording, not quality: the blind judge ties IQ4/Q3 with the incumbent and the sampled divergences are stylistic ("Hello. It's Poka." vs "Hey there. It's Poka."). Name recall did not degrade (IQ4/IQ3 100 % of the 22 expected romanisations, the incumbent 95 %). Recommendation: `UD-IQ4_XS` for backfill runs — it frees ~3 GB of VRAM, which is exactly the headroom a vision mmproj needs |
| E43 | **Vision backfill (26B + images)** | `UD-IQ4_XS` + `mmproj-F16` (1.2 GB) on the 3090, 19.1 GB VRAM, production message prompt; the 60 most deictic picture messages, each run text-only and with the actual photo attached (base64 `image_url`), 4 slots, blind Qwen3.8-27B judge; photos pulled from the server archive because the local `media/` only has 569 of 696 message pictures | **the photo does not pay for itself.** Fidelity 4.77 (text) vs 4.72 (image), paired **3W/3L/54T** — a wash; fluency slightly *worse* (4.85 → 4.80, 2W/6L); +343 prompt tokens and +0.95 s per message. It does halve untranslated leftovers (6/60 → 3/60 outputs with Japanese left in, e.g. 「ぼやぁ」 → "It looks all blurry") and it fixes a person error text-only got wrong (私の顔 → "Your face" becomes "my face"), but it introduces two new failure shapes at the top of the quality range: an invented `%%%` placeholder where the source had none, and a proper-noun expansion (のぎおび → "my Nogizaka video", judged 1). Zero outputs described the photo itself, so the leak risk is low — the problem is that at 4.77/5 fidelity there is no headroom left to buy. Not wired into the backfill |

### Settled (evidence in §5–§8)

- [x] Eval v2/v3 built — 277 queries with `v1` / `shortEn` / `shortJa` /
      `member` groups. The key diagnostic: short EN **0.075** vs short JA
      **0.342** on the same corpus/model (§5.4).
- [x] Full-corpus JA baseline + multilingual r2 models: current 278m beats both
      97m-r2 and 311m-r2 in-domain despite the r2 models' better MTEB (§5.3).
- [x] Fair EN-index A/B on the full corpus: EN topical **+50 %**, short EN
      **+29–53 %**, but member **−32 %** and JA ~0; overall MRR down (§5.5).
- [x] Translation model selected: **Gemma 4 26B A4B** (Q4_K_M GGUF) — best
      quality, correct names, no long-input loops; Qwen3.8-27B equal on content
      but worse names and ~3.3× slower; FuguMT only for speed (§8).
- [x] Batching measured (§8 / E15): 258 cps ⇒ full corpus **~29 h** one-off.
- [x] Working machine cleared of superseded translation models; only the
      Gemma 4 GGUF is kept locally (§3.1).
- [x] Architecture direction: **routed/hybrid** index, not a wholesale switch
      — EN index for English topical queries, JA index for JA + name queries
      (§0, §5.5).
- [x] **Gemma 4 backfill complete** (36,112 posts, zero errors, ~430 cps with
      whole-post segments) and **E16 confirms the routing design end-to-end**:
      routed overall MRR **0.3224** (+36 % over JA-only), 91 % of oracle (§5.7,
      E16).
- [x] Routing implemented in the app (schema v7): `post_trans` /
      `post_chunks_en` / `vec_posts_en`, script-based hard route in
      `server.mjs`, smoke-tested; wired in production (E17).

### Next

1. [x] **Wire the server**: `gemma_translated.jsonl` copied into the
   container via a compose bind mount with `TRANSLATIONS_EN` set, boot build
   embedded all 374,640 EN chunks (~2.6 h server CPU — E17; no 3090
   pre-embed needed), deployed, routed search verified live with
   `SEMANTIC_LOG=1`. Follow-up: new posts have no translation yet until
   item 4 (the FuguMT filler) lands.
2. [x] **Routing rule decided and implemented**: query-script detection
   (CJK → JA, latin → EN), hard route per §5.7 — validated offline (E16) and
   shipped behind a graceful fallback (EN index empty ⇒ JA behavior).
3. [x] **Calibrate the EN cutoffs.** Done from measured distributions (E18):
   `EN_MIN_COS` 0.4 → **0.60** (inert on the Gemma-only index — pool floor
   0.610, worst target 0.620 — but guards the score drop the FuguMT filler
   will bring; re-check after item 4 lands), `EN_GAP` 0.1 → **0.06** (JA
   parity). Residual junk in EN served lists (~90 % non-target for topical
   queries) is not cutoff-fixable — that's item 5 (reranker) territory.
4. [x] **FuguMT filler for new posts** (§7.1): live — every index rebuild
   translates posts with no `post_trans` row (and edited fugumt rows) with
   FuguMT q8 via transformers.js, marks them `src='fugumt'`, and the same
   build's EN embed pass picks them up. Opportunistic Gemma upgrades ride
   the existing translations-file flow (gemma4 wins at sync; re-embed via
   the `en_md5` gate). First production run: 34 posts, 0 failed, 303
   chunks embedded.
5. [x] **Cross-encoder reranker over top-k** — tested end-to-end (E19).
   Chunk-level reranking was a measured dead end; whole-body context gains
   +35 % served MRR and is live on the EN-routed path (ms-marco-MiniLM-L-6
   q8, top-20, ~0.7 s). It did not close the oracle gap the doc hoped for —
   that gap is index-selection (routing), not within-pool ranking — and the
   JA path is measurably better served by leaving it alone. Realized gain:
   the top of the EN related list is now genuinely relevance-ordered.
6. [ ] **Query-side translation for other languages** — decided by E21/E22:
   translate → **EN** and use the existing EN pipeline (nllb-600M beats its
   own JA output for every source language; MT'd-EN queries score at parity
   with original EN queries). Two stages measured, not yet shipped:
   (a) **shipped** — route hangul/Cyrillic/Thai/Arabic/Indic/Greek/Hebrew/
   Georgian/Khmer scripts to the JA index as-is (`NON_EN_SCRIPT_RE` in
   server.mjs; live check: Korean queries put their E21 targets at rank 1);
   (b) not yet built — nllb-200-distilled-600M q8 query translation
   (~4.4 s/query on server CPU) + language detection for latin-script queries
   (es/id are indistinguishable from EN by script). **On hold:** tinyld and
   fasttext-style langid both fire on 20 % of genuine EN queries (member-name
   queries are indistinguishable from foreign latin text), so the safe gate
   is embedding-based (EN-pool max-cos retry) — parked until the E21 free
   lunch (stage a) proves insufficient.
8. [x] **Message EN index (FuguMT)** — live (schema v9). The 1,080
   text-bearing messages (avg ~40 chars, ~48 KB total) are translated by the
   same FuguMT filler machinery as posts (one model load serves both; full
   corpus ≈ 8 min spread over three capped boots at MSG_FILLER_MAX=400),
   embedded as whole-message EN vectors, and routed: EN-routed queries
   search `vec_messages_en` with bge + EN cutoffs, CJK/other scripts keep
   the JA vectors + granite cutoffs. Gates mirror posts: body_md5
   staleness, en_md5 re-embed, orphan sweep, plus a `msg_en_done` meta gate
   so unchanged-content boots don't skip pending filler. Single-character
   messages (「ん」,「♡」) are excluded — FuguMT returns empty for them and
   they carry no retrieval value. **File tier (2026-12-01):** the same two-tier
   structure as posts — `export-messages.mjs` writes the corpus as
   {k: slug/msg_id, kind, at, type, text} JSONL for the off-box Gemma pass
   (`export-posts.mjs` is the sibling for the post backlog, querying the DB
   for missing/non-`gemma4`/stale rows)
   (~2 min on the 3090); the result lands at ./translations/messages.jsonl
   (TRANSLATIONS_MSG) and wins over the filler, with a msg_file_sig gate like
   trans_sig. Motive:
   FuguMT drops content nouns on casual texts (a「とうもろこし」message
   translated without any corn-like word, unfindable by EN `corn`).
   **Live (2026-12-01):** 1,077/1,077 exported messages translated with Gemma
   4 off-box (llama-server, --reasoning-budget 0 — the thinking phase
   otherwise eats the token budget on casual texts; 8 slots, ~47 s for the
   corpus) and mirrored in: 1,077 gemma4 + 11 fugumt rows (post-export
   arrivals), all embedded. EN `corn` now surfaces the target message at
   rank 2 (cos 0.680). Live checks: EN `takoyaki` → the takoyaki
   message at rank 1 (cos 0.777); EN `thank you for always supporting me`
   → 7 genuinely-thankful messages; JA path + EN blog path unregressed.
   **Reader toggle (2026-12):** the same `message_trans` rows now back a
   per-bubble 文A button in the thread — `GET /api/translations/<slug>`
   (auth-gated, stale `body_md5` rows withheld) returns
   `{msg_id: {en, src}}` once per member, the client shows the English under
   the original on tap, and `src` is surfaced in the label so the reader can
   tell Gemma 4 backfill from FuguMT filler.
   No new translation work: the reader and the search index read the same
   rows.
7. [ ] **Whole-post variants for 97m/311m-r2** — started, aborted on GPU
   memory (long posts pad huge); the GPU harness's `--maxchars` cap addresses
   it. Re-run if the multilingual line is revisited.
8. [x] **E-tier filler sidecar (E30/E31/E32)** — live (2026-12-09) as E2B.
   `viewer/scripts/translate-llm.mjs` is the server-side sibling of
   `tools/gemma-translate.py` (same prompt/glossary/guards, parity-pinned by
   `translate-llm.test.mjs`), selected by `TRANSLATE_URL` and labelled
   `src='e2b'`; the sidecar is the compose `translate` service (Vulkan image,
   `--sleep-idle-seconds 120`). Post-reading note: (b) is still open — re-run
   the v3 EN-routed eval (E20 harness) with
   E-tier filler rows to check the retrieval gain — translation quality is
   not the metric that matters for search, and the FuguMT chunks currently
   sit *inside* the gemma cosine band (E20), so the expected win is
   shortEn/topical serving quality, not the score band. Do (b) before
   re-translating history: the whole-corpus E2B pass is ~6.5 days on the NAS
   (~5.6 with the iGPU). Deploy as the **Vulkan** container (E32: `--device
   /dev/dri --group-add 105 -ngl 99`, `:server-vulkan` image) — it is 16–40 %
   faster and takes the work off the 12 threads the viewer needs, at the cost
   of the model sitting in the same RAM pool. It does **not** need to be
   resident, so the shipped service sleeps: `--sleep-idle-seconds 120` drops
   the GTT allocation 3.4 GB → 18 MB between builds and pays ~3 s to wake on
   the first request of the next one.

**Cheap rebuilds on the 3090 (for planning):** FuguMT at batch 256 runs
~9,000 src chars/s, so a full JA re-translation is ~1 h; Gemma 4 batched is
~29 h. Re-embedding the 195 k JA chunks with a r2 model is ~2–4 min. So
embedding/chunking changes are cheap to iterate; full-corpus translation with
a big model is the only multi-hour step.

### Known caveats to carry forward

- Absolute MRR on the full corpus is low (~0.24 overall for the current
  model); the eval is deliberately pessimistic (only listed targets count).
- Short EN queries remain hard even for the EN index (best shortEn ~0.15 with
  Gemma translations).
- **Pooling mismatch between eval and production for bge-small**: resolved
  by E20 — the live production stack (q8, CLS pooling, script routing)
  replays the v3 set at parity with E16's offline numbers (routed 0.328 vs
  0.3224; every group within ±0.02). The absolute live numbers to beat in
  future regressions: routed chunk-MRR 0.328, EN side 0.262, JA side 0.550.
- Any EN index stores ~1.9× more chunk vectors than JA (English expansion,
  373 k vs 196 k texts), so plan ~0.5 GB of extra vectors at 384 d.
- **The E-tier numbers (E30) are translation quality only.** No EN-index
  retrieval eval has been re-run on E-tier translations, and retrieval is the
  metric the stack is tuned for — FuguMT's filler chunks already land inside
  the gemma cosine band (E20), so better wording is expected to help
  *ranking* (shortEn, topical) rather than the cutoff. Measure before
  switching the filler (§7 item 8).

### 7.1 Incremental operation (new posts after a one-off backfill)

The 3090 is a personal desktop, not 24/7 — a Gemma 4 backfill is a one-off, so
new posts need a filler translation path on the always-on server. Measured
volume: **~300 posts / ~330 k body chars per month** (278 posts / 277 k chars
in the last 30 days), i.e. ~10 posts / ~11 k chars per day.

| Option | Cost | Assessment |
|---|---|---|
| FuguMT on the server CPU (q8) | 103 cps ⇒ **~11 s/post, < 1 h/month** | current filler — offline, no extra container, measured on this box (E4). **Quality is the problem**: blind fidelity 1.36/5 (E30) |
| **Gemma 4 E2B q4_0 GGUF sidecar** | 57.4 cps CPU / **66.6 cps on the iGPU** at 4 slots ⇒ **~1.6–1.9 h/month**, 3.2 GB RAM (E31/E32) | **recommended upgrade** — same order of cost as the boot build already spends, no desktop dependency, and a two-tier quality jump (fidelity 3.23/5). Needs a line-count/length guard: E2B translates the whole context window on messages |
| Gemma 4 E4B q4_0 GGUF sidecar | 24.5 cps CPU / **34.4 cps on the iGPU** ⇒ **~3.1–4.4 h/month**, 4.4 GB RAM (E31/E32) | the quality pick if the NAS has the headroom (fidelity 3.81/5, 100 % names, no window leaks) — 2× the E2B time for ~0.6 more fidelity |
| Gemma 4 upgrade on the 3090 | 258 cps ⇒ a month's backlog is **~21 min** | optional upgrade job whenever the desktop happens to be on; store `src` per translation so upgrades are targeted |
| `googletrans` | free, but unofficial | **avoid** — scrapes Google's web endpoint (breaks on token changes / 429s), needs outbound internet + a runtime dep, and its name romanization is no better than FuguMT's |
| Official Google Translate API | ~$4/month at this volume | viable fallback if server-side FuguMT proves painful |

Design: keep translations as first-class rows (`post_chunks_en` or a
translations table with a `src` column: `gemma4` / `fugumt`), backfill once
with Gemma on the 3090 (resumable across desktop sessions), fill incrementally
with FuguMT server-side, and upgrade opportunistically. Mixed-source quality
is acceptable because names — FuguMT's weak spot — are handled by routing
(§5.6): romaji name queries hit the EN index, kanji name queries hit the JA
index.

**Filler ladder (2026-12, E30/E31).** FuguMT is the floor, not the ceiling.
The E-family closes most of the quality gap at a cost the NAS can pay: E2B
q4_0 as a llama.cpp sidecar is ~1.9 h of build time per month for
translations the blind judge rates 3.23/5 instead of 1.36/5, and E4B buys
100 % name recall and no context-window leaks for ~4.4 h/month. Either is a
much better use of the same wall-clock than the current ~1 h of FuguMT — the
only reason FuguMT is still in the build path is that it needs no second
container.

**Shipped (2026-12-09, E4B since 2026-12-10):** the sidecar is wired in as
`viewer/scripts/translate-llm.mjs` (the server-side sibling of
`tools/gemma-translate.py` — same instructions, glossary and guards, asserted
byte-identical by a test) and selected by `TRANSLATE_URL`. Running:
`gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` (E37/E38 — smaller, faster and no worse
than the official Q4_0), Vulkan, `-np 4`, `--sleep-idle-seconds 120`,
`TRANSLATE_SRC=e4b`, **`TRANSLATE_CONTEXT=0`** (E40: with E4B every window is a
wash or worse, and it makes emoji-only messages invent content) and
**`TRANSLATE_TIMEOUT_MS=900000`** (E39: at ~4 tok/s per slot a long relay post
needs more than the 240 s default). E2B remains the
lighter option — the `.env` swap is three lines, and E4B costs ~2.7 GB more GTT
(E39: available RAM falls to ~0.9 GB during a build's filler run). Two operational differences from the off-box
tool: posts longer than `TRANSLATE_MAX_CHARS` (5 k) are translated in
sentence-boundary parts, and an unreachable/asleep sidecar makes the build skip
translation entirely (rows stay targets for the next rebuild, minutes later)
rather than downgrade them to FuguMT. Changing `TRANSLATE_SRC`/`TRANSLATE_MODEL_FILE`
to `e4b` upgrades the `fugumt`/`e2b` rows a few per build through the same
`upgradeFrom` ranking — the 134 FuguMT-era posts and the message rows are
re-translated on the first build after the switch. The `en_md5` gate re-embeds
automatically, exactly like the gemma4-upgrade flow.

**Rollout (2026-12-09, E33).** The switch re-translated the FuguMT-era backlog:
134 posts (70 k chars of old relay blogs) + 60 messages, `fugumt` rows now 0.
The NAS sidecar did 103 of the posts at ~35–55 s each (long relay posts are
decode-bound), so the remainder — and every message — was finished **off-box on
the 3090**: export the targets from the DB, run `tools/gemma-translate.py`
against an 8-slot server (~440 src chars/s, ~5 min for 70 k chars), append the
rows to `translations/en.jsonl` / `messages.jsonl` with `"src": "e2b"` and let
the next build mirror them (the file tier and the sidecar share a rank, so
nothing is re-translated). Useful when a backlog appears: the 3090 is ~10× the
NAS. Guard telemetry from that run: 0 thinking traces after the fix, 204
window-leak retries, 11 `%%%` restorations, 5 name repairs — i.e. the guards
earn their keep on roughly a third of messages. EN re-embed afterwards: 600
post chunks + 60 message vectors; the sidecar slept back to ~45 MB GTT.

**Hosted-model backfill path (2026-12).** `viewer/scripts/translate-hosted.mjs`
is the off-box client for a hosted OpenAI-compatible chat-completions API
(model + bearer key + optional headers, via `--endpoint/--model/--api-key/
--header`; `--no-temperature`/`--extra-body` cover provider quirks). It imports
the production prompts/guards from `translate-llm.mjs` through
`buildLlmFiller`'s injected `call` transport, reads the same export JSONL
(`export-posts.mjs`/`export-messages.mjs`), and writes `{k, en, src}` rows
directly for `translations/en.jsonl` or `messages.jsonl`. A runbook recipe is
in §6. Source labels outside the server fillers (`fugumt`/`e2b`/`e4b`) are
treated as file tier by `viewer/scripts/translation-src.mjs`: preserved in
`post_trans`/`message_trans`, never stale-retargeted or downgraded by the build
filler, and skipped by `export-posts.mjs` while current (stale rows are still
re-exported for the next file refresh).

**Message window, re-measured for E2B (E34).** The ±6 neighbour window came
from the 26B client and was ported to `translate-llm.mjs` unchanged, so it ran
on the 60 backlog messages. On real production messages, blind-judged
(Qwen3.8-27B, same protocol as E30):

| window | fidelity | fluency | rows judged ≤2 | vs no window (paired) |
|---|---|---|---|---|
| none | 3.85 | 4.45 | 13/60 | — |
| **±2** | **3.92** | 4.42 | 13/60 | +0.02 (15 wins / 15 losses) |
| ±6 | 3.67 | 4.38 | 17/60 | **−0.12** (13 wins / 16 losses) |

±6 is a net negative for E2B because its failure mode is not "translates the
window" (the line-count guard catches that — 204 retries over the batch) but
**content bleed**: it grafts a neighbour's fact into the target as one line,
which no line guard can see (`また明日〜おやすみ！` → "I'm getting hungry for hot
pot again. I want to eat Mapo Tofu", `舞茸` → "king oyster mushroom", a
member's `エク大衆` → "EX big audience"). ±2 is level with no window but keeps
the case the window exists for — a bare pronoun disambiguated by the previous
message (`手に取るだけで可愛いつもりになる` + neighbour 「果物」: fidelity 1 → 5).
Shipped default: **±2** (`TRANSLATE_CONTEXT=2`), `0` disables.

**Filler concurrency (E36).** The build used to await one request at a time
while the sidecar serves `-np 4` slots; it now runs `TRANSLATE_CONCURRENCY`
(default = slot count, `1` for FuguMT) through `scripts/pool.mjs`, which yields
each result as it settles so the chunked commits still work. Measured on the
live sidecar: 1.45 → **0.74 s per message** (12 messages, 336 src chars), i.e.
the expected 2×. Posts gain the same way, and the build now logs progress every
25 posts / 100 messages instead of going silent for half an hour.

**Leak guard tightened (E35).** Re-running one day's messages through E2B and
E4B showed the second shape of a leak: the model answers with the prompt's own
`---` separator plus a neighbour's sentence, which adds only one line and so
passed the `> nonBlank(src) + 1` test (2/19 rows for E2B, 0/19 for E4B). The
guard now rejects any completion containing a `---` line outright and retries
on the target alone; both affected production rows were re-translated with it
(clean on the first retry) and replaced through the message file.

**Status:** live (2026-11-30). The filler runs inside every index rebuild —
the boot build is just the first: the viewer's debounced `fs.watch` on the
media volume rebuilds as the syncer lands files (measured 120 builds in 72 h,
30 of them with filler work), and a build only loads a translator when there
are uncovered rows — FuguMT q8 via transformers.js (`Kadonox/fugumt-ja-en-onnx`,
~55 src chars/s sequential), segmentation mirroring the backfill harness (title
prepended, sentence split, 160-char cap). Rows are marked `src='fugumt'`; gemma4 file
rows always win at sync time, so an opportunistic 3090 upgrade is just a
refreshed translations file — the `en_md5` gate re-embeds the upgraded
posts automatically. `post_trans.body_md5` (schema v8) gates staleness:
edited fugumt posts re-translate on the next build; edited gemma4 posts
wait for the next file refresh. Both syncs re-confirm a row whose
recorded EN is byte-identical to the incoming translation but whose
digest moved (title/thumbnail-only edits): the digest is re-stamped
instead of re-translating — without that, the filler re-translated the
same posts every build and blessed nothing (a forever-stale treadmill,
hit live 2026-12-02 when the thumbnail repair moved 161 relay digests).
`FILLER_MAX` (200 posts/build) caps the
work so a missing file degrades to a gradual bootstrap instead of hanging
a build. Work commits in chunks (25 posts / 5 min, 100 messages /
2 min) so an interrupted build keeps finished translations. First
production build: 34 posts translated, 0 failed,
303 chunks embedded. (The 2026-12-02 incremental fill used the committed
off-box client, `tools/gemma-translate.py`, for 550 relay-tree posts +
5 messages — ~1 h at ~390 src chars/s on the 3090.)

**Message context windows (2026-12-02).** Messages arrive in bursts seconds
apart and lean on each other (「昨日も」, 「たこ焼きも」, a caption that only
parses next to the photo it followed), so the client translates a message with
its ±`--context` neighbours in the prompt as reference material: instructions +
context go in the `system`/`user` roles, only the target is decoded, and
`message_trans` still gets one row per message since nothing else is emitted.
The export (`export-messages.mjs`) now carries every message with
`kind`/`at`/`type` — media-only and sub-2-char rows are context, never targets.
A completion with two more non-blank lines than its target is treated as the
context leaking into the translation and retried on the target alone (Gemma
preserves line counts: all 1,142 measured rows match, and the guard scored 0
false positives on 237 re-checked messages), so the window can never make a
message untranslatable.

**Window width (2026-12-02).** Measured over the whole archive (11 slugs,
1,534 messages; median 4 messages per day per slug, p90 8, p99 11 — gaps are
bimodal, p50 3 min inside a burst, p90 ~22 h between them). Coverage of the
target's same-day messages / of the 「昨日」-style references that need the day
before / context cost per request:

| ±N | same-day | yesterday refs | ctx chars mean / max |
|---|---|---|---|
| 2 | 66 % | 66 % | 141 / 961 |
| 4 | 90 % | 97 % | 280 / 1,105 |
| 6 | 98 % | 100 % | 414 / 1,315 |
| 8 | 100 % | 100 % | 549 / 1,474 |

Default is `--context 6` — near-complete referential coverage for ~300 prompt
tokens per message. A whole-day window would be cheaper still (>all< of it,
mean 174 chars, because it never crosses a day boundary) but it is a second
grouping rule to maintain for ~150 chars, so the count rule stays. Token
headroom is not the binding constraint: `llama-server -c 131072 -np 8` gives
each slot 16k tokens, and `--max-tokens 8192` caps the *completion*, not the
prompt; `--context-chars` (default 2,500) only exists so a pathological slug
can never crowd a slot, trimming the farthest neighbours first (never observed
to trigger on the current archive, where the widest ±6 window is 1,315 chars).

**Member names (2026-12).** Gemma romanizes names mostly correctly, but had a
persistent failure on **谷口 愛季**: within her own thread it produced "Manaka
Taniguchi", "Aiki" and "Aki" — three different wrong names. The prompt now
carries a glossary derived from `viewer/archive.config.json`
(`tools/gemma-translate.py --names`, default): the canonical romanization of
every member of the author's own site, plus the thread author's own
surname/given forms (a bare 愛季 in her thread is her). The glossary is
site-scoped after E4B put "Konomi Asai" (Sakurazaka46) into a Nogizaka46
message whose source had no name at all — the roster-wide list gave it a
cross-group name to invent. Both instructions also forbid introducing a
member name absent from the source/context and tell the model to translate
implicit subjects as I/we/they instead of naming someone. Pre-romanization
forms stay roster-wide because they only rewrite kanji that is actually
present in the source. After each completion the client checks the names that
actually occur in the source; a missing expected romanization retries with
those forms **pre-romanized in the source** (longest first, only names ≥ 2
characters so 桜-as-cherry-blossom is never rewritten), leaving nothing for the
model to romanize. A second guard rejects completions that are still mostly
Japanese: the re-run exposed that llama.cpp at temperature 0 can occasionally
echo the user turn, and the pre-romanization retry made that visible. The
re-run of all 1,330 message targets (8 slots, ~12.5 min at ~70 src chars/s)
finished with **0 untranslated outputs, 0 missing expected names**; the merged
`messages.jsonl` (1,330 rows, last wins) was mirrored into `message_trans` and
re-embedded, taking the message corpus from mixed gemma4/fugumt to gemma4. The
same glossary applies to posts on the next Gemma pass (`--names`), but the 37 k
post corpus was not re-translated for this fix.

**FuguMT filler (2026-12).** Of the two Gemma-pipeline ideas, only one
transfers:

- **Windowing: no.** FuguMT is a 61 M Marian encoder-decoder with no
  instruction channel and a 512-token encoder. Neighbours cannot be marked
  "reference only", so concatenating them either overflows the window or
  produces a merged translation; the filler already segments to 160 chars for
  exactly this reason. Context-dependent disambiguation is a Gemma-only lever.
- **Pre-romanizing: yes.** The filler now substitutes the same conservative
  name forms before `segJa` (`viewer/scripts/names.mjs`: every member's full
  name in all spacing variants, plus the author's own surname/given when
  ≥ 2 chars). Measured with the in-container q8 model: `今日の愛季は…` went from
  "today's season is about 10 cm higher…" to "Airi is about 10 centimeters
  taller…"; `谷口愛季` from "taniguchi aki" to "airi taniguchi"; `五百城茉央`
  from "i'm in the castle" to "Mao Ioki". The small model still wobbles on the
  grammar around a Latin name (`山川宇衣ちゃんと写真撮ったよ` → "Ui Yamakawa
  Takes Photos"), which is acceptable for the handful of filler rows in flight
  — the next Gemma pass replaces them, and the pre-romanized names already
  improve romaji name queries against the EN index in the meantime. The
  untranslated/echo guard does not apply (Marian always decodes something), so
  pre-romanization is the only name lever the filler has.


## 8. Translation quality — models measured on the 3090

Two sample sets, all greedy decoding, on the 3090. Q-set models = 40 real
sentences from 4 posts (incl. the two whose names broke under small Marian
models). Post-set models = 30 whole posts.

- AWQ rows: transformers + `gptqmodel` (fp16/AWQ).
- GGUF rows: `llama-server` (CUDA 12.8, `-ngl 99`, `-c 8192`, `--jinja`,
  thinking disabled).

Throughput is per-run src chars/s, **sequential** (batch 1) unless noted, so
it is comparable within the table. The GGUF server was launched with 4 slots,
so concurrent requests would raise its effective throughput above these
numbers.

| Model | Params | Sample quality | Throughput |
|---|---|---|---|
| `staka/fugumt-ja-en` | 61 M | usable; names mangled (`五百城茉央`→"Gohjo Iokimao"); loops badly on whole-post/beam settings | 854 cps (post set); 6,044 cps at batch 128 |
| `Helsinki-NLP/opus-mt-ja-en` | 77 M | classic Marian; worse than FuguMT on this corpus (more hallucination/loops) — only measured on the server CPU (E4); the 3090 run produced no saved output | — (server q8: 103 cps) |
| `facebook/nllb-200-distilled-600M` | 600 M | better syntax than Marian, still name errors: `松葉杖`→"pine wand", `マフラータオル`→"mafra towel", `五百城茉央`→"the 500th" | 184 cps |
| `facebook/nllb-200-distilled-1.3B` | 1.3 B | better syntax; still `松葉杖`→"pine stick", `マフラータオル`→"maffra towel" | 24 cps |
| `Qwen/Qwen2.5-7B-Instruct-AWQ` | 7 B | strong: "5th generation group's song", "walking cane", "Meiji Jingu Baseball Stadium"; minor slips ("heat continues to subside") | 43 cps |
| `QuantTrio/Qwen3.5-9B-AWQ` | 9 B | reasoning model — emits a visible "Thinking Process:" preamble; needs thinking-stripping | 2 cps |
| **`Qwen/Qwen3.8-27B`** (Q4_K_M GGUF) | 27 B | **excellent content**: "transitions between attack and defense… momentum shifting every second"; `松葉杖`→"crutches"; **but names slip** (`五百城茉央`→"Igo Moe", `川﨑桜`→"Kawasakizakura") | 43–44 cps single (whole-post 537 chars: 8.6 s) |
| **`google/gemma-4-26B-A4B-it`** (Q4_K_M GGUF) | 26 B / 4 B active | **best measured**: same content quality, and **names correct** (`五百城茉央`→"Mao Ioki", `川﨑桜`→"Sakura Kawasaki", `松葉杖`→"crutches"); clean whole-post, no loops; blind fidelity **4.26/5** on the 53-item set (E30) | 106 cps (Q set) / 124 cps (400-sentence bench); whole-post 537 chars: 3.3 s |
| **`google/gemma-4-E4B-it-qat-q4_0-gguf`** | 4.5 B eff (8 B) | one tier down from the 26B and clearly above FuguMT: **all 22 expected member names right**, `松葉杖`→"crutches", `貼るカイロ`→"warming patches", no loops, chrF 65.5 / blind fidelity **3.81** (E30). Slips: occasional leftover Japanese line, half-translated titles | **179 cps** (3090) / **24.5 cps on the server CPU** at 4 slots, 4.4 GB RSS (E31) |
| **`google/gemma-4-E2B-it-qat-q4_0-gguf`** | 2.3 B eff (5.1 B) | the cheapest big jump: chrF 58.6, blind fidelity **3.23**, names 86 %. Fails like a small model when the prompt is hard: translates a ±6-message context window wholesale (5/12) and loops (9 k chars from a 62-char target), so a length/line guard is mandatory | **285 cps** (3090) / **57.4 cps on the server CPU** at 4 slots, 3.2 GB RSS (E31) |

**Reading:** quality is a real, monotonic axis up to the 26–27 B class, and
the two GGUF 4-bit models are the clear leaders — a step above Qwen2.5-7B,
which is itself a step above NLLB/Marian. **Gemma 4 26B A4B is the pick**: same
content quality as Qwen3.8-27B, correct names, and ~2.4× faster (its 4 B active
params). The whole-post test (537 chars) came back coherent with no repetition
loops — the failure mode that plagued FuguMT on long inputs. It is ~2.4×
faster than Qwen3.8-27B on the small set and ~3.3× faster batched.

**Batching (measured):** `llama-server -np 16 -c 32768 -fa on`, 400 real
sentences, concurrency swept 1→16:

| Model | c1 | c4 | c8 | c16 | full 26.8 M chars (c16) |
|---|---|---|---|---|---|
| Gemma 4 26B A4B | 124 cps | 200 | 230 | **258** | **~29 h** |
| Qwen3.8-27B | 43 cps | 66 | 70 | 77 | ~97 h |

Batching gives ~2.1× (Gemma) / ~1.8× (Qwen) but saturates by ~8 slots — decode
is memory-bandwidth-bound, so extra slots buy little. Gemma stays ~3.3× faster
than Qwen thanks to its 4 B active params.

**Throughput reality check:** even Gemma's batched 258 cps is ~35× slower than
FuguMT (9,016 cps on the full corpus). So a full backfill is a **one-off ~29 h**
job for Gemma (vs ~1 h for FuguMT), and incremental updates (new posts only)
are cheap because they translate a few hundred sentences. **E16 actual:**
whole-post segments at 8 slots ran ~430 src chars/s (prompt processing
amortizes across a post instead of per sentence), so the real one-off was
**~20 h of compute** — done, 36,112 posts, zero errors. The big models are
for **quality** — or for targeted use (query-time translation,
re-translating only name-heavy posts) — not for frequent re-indexing.

**Cost/benefit:** FuguMT's errors are proper nouns and occasional loops —
hurting *name* queries but leaving thematic retrieval intact. Gemma 4 fixes
names and long-input looping; use it if name queries matter, accepting the
**~29 h batched one-off** (16 slots) — or ~1 h with FuguMT if names don't.

**The E-tier (E30/E31, 2026-12) fills the gap in between:** 4.5 B/2.3 B
QAT-Q4 models that are *big enough to translate* (correct names, negations,
cultural terms, no loops on whole posts) and *small enough for the server CPU*
— 24.5 / 57.4 src chars/s in a llama.cpp sidecar (34.4 / 66.6 on the NAS
iGPU, E32). They do not replace the 26B
backfill (chrF 65.5/58.6 vs 81.3, fidelity 3.81/3.23 vs 4.26) and they are
~1.5–2 orders of magnitude slower than FuguMT on the 3090, but they are the
right tool for the **incremental** path: E2B costs ~1.9 h/month on the NAS for
translations the blind judge rates far above the current filler's, and E4B
trades 2× that time for name recall and clean message windows. Both are
pre-quantised QAT builds, so there is no quality cliff from quantising them
yourself. The wNa8o8 "mobile" packagings of the same weights are **not** a
cheaper route on this hardware: they need a transformers patch to load and
run at 9.7–12.5 cps on the 3090 (≈23–30× slower than the GGUF).

**Quantisation level (E37).** QAT survives 4-bit and dies at 2-bit, so the
"pre-quantised, no cliff" claim above has a floor. Same 53-item corpus, same
binary and flags as E30 (`-ngl 99 -t 8 -c 16384 -np 1`, production prompt,
greedy, thinking off), Unsloth builds of `google/gemma-4-E4B-it`:

| E4B file | size | 3090 cps | peak VRAM | chrF | judge fid/fln | paired vs Q4_0 |
|---|---|---|---|---|---|---|
| `google …qat-q4_0` (current) | 4.9 GB | 211 | 7.3 GB | 63.50 | 3.75 / 4.28 | — |
| `unsloth …qat-UD-Q4_K_XL` | **4.0 GB** | **232** | 7.0 GB | **64.02** | **3.79 / 4.32** | 6W/4L/43T |
| `unsloth …IQ4_XS` (vanilla) | 4.5 GB | 225 | 7.2 GB | 61.74 | 3.75 / 4.19 | 11W/11L/31T |
| `unsloth …UD-Q3_K_XL` (vanilla) | 4.4 GB | 199 | 7.4 GB | 62.20 | 3.75 / 4.13 | 9W/10L/33T |
| `unsloth …qat-UD-Q2_K_XL` | **3.1 GB** | 19 | 7.3 GB | **18.74** | **1.23 / 1.79** | 0W/51L/2T |

Read it as: **QAT at 4 bit beats every vanilla quant at the same file size** —
UD-Q4_K_XL is 18 % smaller and ~10 % faster than the official Q4_0 with quality
that is equal-to-marginally-better (43/53 items tie; the +0.5 chrF and +0.04
fidelity are inside single-judge noise), while the vanilla Q3/IQ4 files are
*larger* than it and score lower. That is QAT doing its job: it moves the
quality-per-byte curve, so the right comparison is at equal bytes, and there
4-bit QAT wins outright. **2-bit is where it breaks**: `UD-Q2_K_XL` degenerates
into repetition loops (repMax 2019 n-grams, `len×` 33.9 — a 34-char message
became 13,672 chars of "I will try to grow."), 23 % name recall, 0 % `%%%`
survival, judged 1.23 — and it is 10.8× *slower* in wall time (2094 s vs 194 s)
because it fills the 4 k-token budget with the loop. There is no usable ~3 GB
E4B on this evidence; the 4-bit floor is where the E-tier starts.

**Which E4B file to deploy (E38).** `gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf` — on the
NAS iGPU it is 32.4 src chars/s against the official `q4_0`'s 29.6 in the same
session (+9 %), 18 % smaller, and its quality is at worst equal (E37), so the
swap needs no quality or speed argument. The catch is the *E2B vs E4B* decision,
not the quantisation: E2B is 42.0 cps on the same bench, so E4B costs ~1.45× the
filler wall time (a 385 k-char month: ~2.5 h → ~3.3 h) and ~2.7 GB more GTT
headroom for the +0.53 paired-fidelity gain E35 measured.

**What the model is told about attachments (E41).** Nothing, for the common case.
`ctxLine`/`ctx_line` emit `[picture]`/`[video]`/`[voice]` only when a message has
*no* text, so a neighbour that carries a photo plus text reads as plain text; the
target is always sent as bare text. Since E40 turned the window off, no media
marker reaches the model at all — the 472 text+photo messages (28 % of the corpus)
are translated from their text alone, which the reader's own view of the image
usually covers. A prompt marker was measured (E41) and is not worth the risk yet.

*Scale note:* chrF here is sacrebleu 2.6.0 against today's `corpus.ref_en`;
re-scoring E30's own output files reproduces them byte-for-byte but gives
63.50/54.23 where E30 recorded 65.5/58.6, so scorer drift is worth ~2–4 points
and only within-E37 comparisons are like-for-like.
