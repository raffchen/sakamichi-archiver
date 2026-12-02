#!/usr/bin/env python3
"""Off-box Gemma translation client for the search EN index (docs/search-db.md §7).

Translates an exported corpus ({k, title?, text} JSONL) with Gemma 4 26B A4B
(UD-Q4_K_M GGUF) served by llama.cpp on the desktop RTX 3090, writing
{k, en} JSONL that can be appended to the translations file the viewer
mirrors at boot:

  posts     ./translations/en.jsonl       (TRANSLATIONS_EN; k = "<member_key>/<post_id>")
  messages  ./translations/messages.jsonl (TRANSLATIONS_MSG; k = "<slug>/<msg_id>")

End-to-end recipe (as run for the 2026-12 incremental fill, ~550 posts +
5 messages in ~1 h at ~390 src chars/s):

  1. Export the corpus. Posts: query the viewer DB for uncovered rows
     (posts with no post_trans row) and write {k: "<member_key>/<post_id>",
     title, text} JSONL; messages: `node viewer/scripts/export-messages.mjs`.
  2. Serve the model (8 slots; --jinja + --reasoning-budget 0 — without the
     latter the thinking phase eats the token budget on casual texts):

       ~/llama.cpp/llama-b11552/llama-server \
         -m ~/models/gguf/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf \
         -ngl 99 -c 131072 -fa on -np 8 --jinja --reasoning-budget 0 \
         --port 8099 --host 127.0.0.1

  3. Run this client (stdlib only; resumable — re-run skips keys already in
     the output file, so an interrupted pass continues where it stopped):

       python3 tools/gemma-translate.py corpus.jsonl out.jsonl \
         [--endpoint http://127.0.0.1:8099/v1/chat/completions] [--workers 8]

  4. Sanity-check coverage (every input k has an output, no empty `en`),
     then append the result to the translations file:

       cat out.jsonl >> translations/en.jsonl

     and scp the file to the server's translations dir (the trans_sig /
     msg_file_sig gate is stat-based, so any change triggers the next
     boot build to mirror + embed it).

Prompt conventions (matching the original 36,112-post backfill): title
translated first, then a blank line, then the body, no "Title:" label,
member names romanized, emoji/kaomoji preserved, greedy decoding.

CAUTION: append to translations/*.jsonl only when the local file is the
complete current copy — `>>` on a partial local file silently truncates the
server-side file tier (the DB keeps the rows, but the file must be rebuilt
from message_trans/post_trans).
"""
import argparse
import concurrent.futures as cf
import json
import os
import sys
import threading
import time
import urllib.request

INSTR = ("Translate the following Japanese idol blog post into natural English. "
         "Translate the title first, then a blank line, then the body — without any "
         "labels like 'Title:'. Keep member names romanized, keep emoji and "
         "kaomoji as-is, keep the casual tone and the line breaks. Output only "
         "the translation.")

def load_done(out_file):
    done = set()
    if os.path.exists(out_file):
        with open(out_file, encoding="utf-8") as f:
            for line in f:
                try:
                    done.add(json.loads(line)["k"])
                except Exception:
                    pass  # tolerate a torn final line
    return done

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("in_file", help="input JSONL: {k, title?, text}")
    ap.add_argument("out_file", help="output JSONL: {k, en} (appended, resumable)")
    ap.add_argument("--endpoint", default="http://127.0.0.1:8099/v1/chat/completions")
    ap.add_argument("--workers", type=int, default=8, help="concurrent requests (match llama-server slots)")
    ap.add_argument("--max-tokens", type=int, default=8192)
    ap.add_argument("--retries", type=int, default=3)
    args = ap.parse_args()

    with open(args.in_file, encoding="utf-8") as f:
        items = [json.loads(line) for line in f if line.strip()]
    done = load_done(args.out_file)
    todo = [r for r in items if r["k"] not in done]
    print(f"{len(items)} items, {len(done)} already done, {len(todo)} to translate", flush=True)

    lock = threading.Lock()
    count = [0]
    t0 = time.time()

    def work(r):
        title = (r.get("title") or "").strip()
        text = (r.get("text") or "").strip()
        user = f"{INSTR}\n\n---\nTitle: {title}\n\n{text}" if title else f"{INSTR}\n\n---\n{text}"
        body = json.dumps({"messages": [{"role": "user", "content": user}],
                           "temperature": 0.0, "max_tokens": args.max_tokens,
                           "cache_prompt": False}).encode()
        for attempt in range(args.retries):
            try:
                req = urllib.request.Request(args.endpoint, data=body,
                                             headers={"Content-Type": "application/json"})
                resp = json.loads(urllib.request.urlopen(req, timeout=1800).read())
                en = resp["choices"][0]["message"]["content"].strip()
                if not en:
                    raise ValueError("empty translation")
                with lock:
                    with open(args.out_file, "a", encoding="utf-8") as f:
                        f.write(json.dumps({"k": r["k"], "en": en}, ensure_ascii=False) + "\n")
                    count[0] += 1
                    if count[0] % 10 == 0 or count[0] == len(todo):
                        chars = sum(len(x.get("text") or "") for x in todo[:count[0]])
                        print(f"{count[0]}/{len(todo)} done, ~{chars / max(time.time() - t0, 1):.0f} src chars/s",
                              flush=True)
                return
            except Exception as e:
                if attempt == args.retries - 1:
                    with lock:
                        print(f"FAIL {r['k']}: {str(e)[:100]}", flush=True)
                time.sleep(5 * (attempt + 1))

    with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
        list(ex.map(work, todo))
    print("DONE", flush=True)

if __name__ == "__main__":
    sys.exit(main())
