#!/usr/bin/env python3
"""Off-box Gemma translation client for the search EN index (docs/search-db.md §7).

Translates an exported corpus (JSONL) with Gemma 4 26B A4B (UD-Q4_K_M GGUF)
served by llama.cpp on the desktop RTX 3090, writing {k, en} JSONL that can be
appended to the translations file the viewer mirrors at boot:

  posts     ./translations/en.jsonl       (TRANSLATIONS_EN; k = "<member_key>/<post_id>")
  messages  ./translations/messages.jsonl (TRANSLATIONS_MSG; k = "<slug>/<msg_id>")

Input shapes — `kind` decides the prompt, and is inferred when absent (a row
with `at`/`type` is a message, a row with a `title` is a post):

  post     {k, title, text}                      one request, whole post
  message  {k, kind: "message", at, type, text}  one request per target, with the
                                                 neighbouring messages of the same
                                                 conversation as context

Messages are sent in bursts seconds apart and lean on each other (「昨日も」,
「たこ焼きも」, a caption that only parses next to the photo it was posted with),
so a message is translated with its ±N neighbours in the prompt as reference
material — only the target is decoded, nothing else is produced or stored
(message_trans is keyed per message_rowid). Media-only neighbours ride along as
`[picture]` / `[video]` markers. A target whose completion looks like the
context was translated too is retried on the target alone, so the window can
never make a message untranslatable; --context 0 disables it up front.

Why ±6 (--context): measured over the whole archive (11 slugs, 1,534 messages,
median 4 messages/day/slug, p90 8) a ±N window covers this much of the target's
same-day messages and of the 「昨日」-style references that need the day before:

  N    same-day covered   yesterday refs reach   context chars (mean/max)
  2    66 %               66 %                   141 / 961
  4    90 %               97 %                   280 / 1105
  6    98 %               100 %                  414 / 1315
  8    100 %              100 %                  549 / 1474

±6 buys ~all of the referential coverage for ~300 prompt tokens; --context-chars
(default 2500) trims the farthest neighbours if a slug ever posts more than that
without losing the near ones.

End-to-end recipe (as run for the 2026-12 incremental fill, ~550 posts +
5 messages in ~1 h at ~390 src chars/s):

  1. Export the corpus. Posts: query the viewer DB for uncovered rows
     (posts with no post_trans row) and write {k: "<member_key>/<post_id>",
     title, text} JSONL; messages: `node viewer/scripts/export-messages.mjs`
     (every message, chronologically per slug — media-only and sub-2-char rows
     included, they are context but never targets).
  2. Serve the model (8 slots; --jinja + --reasoning-budget 0 — without the
     latter the thinking phase eats the token budget on casual texts):

       ~/llama.cpp/llama-b11552/llama-server \
         -m ~/models/gguf/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf \
         -ngl 99 -c 131072 -fa on -np 8 --jinja --reasoning-budget 0 \
         --port 8099 --host 127.0.0.1

  3. Run this client (stdlib only; resumable — re-run skips keys already in
     the output file, so an interrupted pass continues where it stopped;
     `--dump-prompts` prints what would be sent and exits):

       python3 tools/gemma-translate.py corpus.jsonl out.jsonl \
         [--endpoint http://127.0.0.1:8099/v1/chat/completions] [--workers 8] \
         [--context 6] [--context-chars 2500]

     Todo is processed grouped by slug in file order so llama-server's prefix
     cache (cache_prompt) is reused across neighbouring windows.

  4. Sanity-check coverage (every input k has an output, no empty `en`),
     then append the result to the translations file:

       cat out.jsonl >> translations/en.jsonl

     and scp the file to the server's translations dir (the trans_sig /
     msg_file_sig gate is stat-based, so any change triggers the next
     boot build to mirror + embed it). Re-translating a corpus (e.g. a second
     Gemma pass now that messages carry their context window) is the same
     move: write a fresh output file and append it — loadTranslations keeps
     the LAST row per key, so the newer pass wins without deduping.

Prompt conventions (matching the original 36,112-post backfill): title
translated first, then a blank line, then the body, no "Title:" label,
member names romanized, emoji/kaomoji preserved, %%% kept as-is (the app's
reader-name placeholder), greedy decoding. The client enforces the placeholder:
a dropped %%% triggers a context-free retry, and an unambiguous leading/trailing
placeholder is restored automatically if the retry still drops it.

CAUTION: append to translations/*.jsonl only when the local file is the
complete current copy — `>>` on a partial local file silently truncates the
server-side file tier (the DB keeps the rows, but the file must be rebuilt
from message_trans/post_trans).
"""
import argparse
import concurrent.futures as cf
import json
import os
import re
import sys
import threading
import time
import urllib.request

INSTR_POST = ("Translate the following Japanese idol blog post into natural English. "
              "Translate the title first, then a blank line, then the body — without any "
              "labels like 'Title:'. Keep member names romanized, keep emoji and "
              "kaomoji as-is, keep the casual tone and the line breaks. Output only "
              "the translation.")

INSTR_MSG = ("Translate ONE message from a Japanese idol fan-message app into natural "
             "English. Anything above the --- line is other messages from the same "
             "conversation: reference material only, do not translate it, use it solely "
             "to work out what the target message refers to. Translate only the message "
             "after the --- line. Keep member names romanized, keep emoji and kaomoji "
             "as-is, keep %%% exactly as-is (it is the reader's name), keep the casual "
             "tone and the line breaks. Output only the translation.")

def kind_of(r):
    """message vs post: explicit `kind` wins, else infer from the row's shape."""
    kind = r.get("kind")
    if kind:
        return kind
    return "message" if (r.get("at") or r.get("type")) else "post"

def slug_of(k):
    return k.rsplit("/", 1)[0]

def ctx_line(r):
    """One context line: the text, or a media marker for a text-less message."""
    text = (r.get("text") or "").strip()
    return text if text else f"[{r.get('type') or 'media'}]"

def post_prompt(r):
    title = (r.get("title") or "").strip()
    text = (r.get("text") or "").strip()
    return (f"{INSTR_POST}\n\n---\nTitle: {title}\n\n{text}" if title
            else f"{INSTR_POST}\n\n---\n{text}")

def msg_messages(r, before, after):
    """Messages always travel as [system = instructions, user = context + target]:
    the role boundary is what keeps a window from being translated along with the
    target (a flat prompt relies on the model obeying a '---' marker)."""
    text = (r.get("text") or "").strip()
    if not (before or after):
        return [{"role": "system", "content": INSTR_MSG},
                {"role": "user", "content": text}]
    block = "\n".join([f"[earlier] {ctx_line(x)}" for x in before]
                      + [f"[later] {ctx_line(x)}" for x in after])
    return [{"role": "system", "content": INSTR_MSG},
            {"role": "user", "content": f"Context — other messages from the same "
                                         f"conversation, in chronological order "
                                         f"(reference only, do not translate):\n"
                                         f"{block}\n\n---\n{text}"}]

def request_messages(r, ctx):
    """chat-completions `messages` for one target; ctx = (before, after) neighbours."""
    if kind_of(r) != "message":
        return [{"role": "user", "content": post_prompt(r)}]
    return msg_messages(r, *ctx)

def trim_window(before, after, cap):
    """Keep the nearest neighbours inside a character budget: drop the farthest
    one repeatedly, from whichever side is currently bigger (ties drop a later
    neighbour, backwards references being the commoner need)."""
    if not cap:
        return before, after
    before, after = list(before), list(after)
    cost = lambda xs: sum(len(ctx_line(x)) for x in xs)
    while before or after:
        if cost(before) + cost(after) <= cap:
            break
        if after and (not before or cost(after) >= cost(before)):
            after.pop()  # farthest later neighbour
        else:
            before.pop(0)  # farthest earlier neighbour
    return before, after

def msg_groups(items):
    """slug -> message rows in chronological order, and k -> (slug, position)."""
    groups = {}
    for i, r in enumerate(items):
        if kind_of(r) != "message":
            continue
        groups.setdefault(slug_of(r["k"]), []).append((r.get("at") or "", i, r))
    pos = {}
    for slug, rows in groups.items():
        rows.sort(key=lambda t: (t[0], t[1]))  # `at` order; file order breaks ties
        groups[slug] = [r for _, _, r in rows]
        for j, r in enumerate(groups[slug]):
            pos[r["k"]] = (slug, j)
    return groups, pos

def is_target(r):
    text = (r.get("text") or "").strip()
    if kind_of(r) == "message":
        return len(text) >= 2  # matches the filler floor: media-only / 「ん」 never translate
    return bool(text)

PLACEHOLDER_RE = re.compile(r"[%％]{3}")

def has_placeholder(text):
    return bool(PLACEHOLDER_RE.search(text or ""))

def repair_placeholder(src, en):
    """Restore one unambiguous leading/trailing %%% the model dropped.

    Returns the repaired completion, or None when the source has no placeholder,
    already has one, or the placeholder is embedded mid-message (where inserting
    it without translating the sentence is not safe)."""
    if not has_placeholder(src) or has_placeholder(en):
        return en
    matches = PLACEHOLDER_RE.findall(src or "")
    if len(matches) != 1:
        return None
    token = matches[0]
    s = (src or "").strip()
    e = (en or "").strip()
    if s.startswith(token):
        return f"{token} {e}"
    if s.endswith(token):
        return f"{e} {token}"
    return None

def looks_leaked(en, src):
    """Cheap guard against the window's failure mode — the model translating the
    context along with the target. Gemma preserves the target's line count (all
    1,142 measured message translations: en lines == src lines), and the window
    adds one line per neighbour, so a completion with two more non-blank lines
    than the target has swallowed the context. Strict on purpose: the fallback is
    a context-free retry, i.e. the pre-window behaviour, so a false positive
    costs one request rather than a merged row. (Measured on the 237 exported
    messages with existing translations: 0 false positives.)"""
    nonblank = lambda s: sum(1 for line in s.splitlines() if line.strip())
    return nonblank(en) > nonblank(src) + 1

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
    ap.add_argument("in_file", help="input JSONL: {k, title?, text} posts / {k, kind, at, type, text} messages")
    ap.add_argument("out_file", help="output JSONL: {k, en} (appended, resumable)")
    ap.add_argument("--endpoint", default="http://127.0.0.1:8099/v1/chat/completions")
    ap.add_argument("--workers", type=int, default=8, help="concurrent requests (match llama-server slots)")
    ap.add_argument("--context", type=int, default=6,
                    help="neighbouring messages on each side as translation context (0 = off)")
    ap.add_argument("--context-chars", type=int, default=2500,
                    help="cap on the context characters per request, farthest neighbours dropped first (0 = no cap)")
    ap.add_argument("--max-tokens", type=int, default=8192)
    ap.add_argument("--retries", type=int, default=3)
    ap.add_argument("--dump-prompts", action="store_true",
                    help="print the prompt for every pending target and exit (no server needed)")
    args = ap.parse_args()

    with open(args.in_file, encoding="utf-8") as f:
        items = [json.loads(line) for line in f if line.strip()]
    groups, pos = msg_groups(items)
    done = load_done(args.out_file)
    todo = [r for r in items if r["k"] not in done and is_target(r)]
    skipped = sum(1 for r in items if r["k"] not in done and not is_target(r))
    order = {r["k"]: i for i, r in enumerate(items)}
    # slug-grouped, chronological: neighbouring windows share a prompt prefix,
    # so llama-server's cache_prompt turns the overlapping context into a cache hit
    todo.sort(key=lambda r: (slug_of(r["k"]), order[r["k"]]))
    print(f"{len(items)} items, {len(done)} already done, {len(todo)} to translate"
          + (f" ({skipped} context-only rows skipped)" if skipped else ""), flush=True)

    nctx = max(0, args.context)

    def window(r):
        hit = pos.get(r["k"])
        if not hit or not nctx:
            return [], []
        rows = groups[hit[0]]
        j = hit[1]
        return trim_window(rows[max(0, j - nctx):j], rows[j + 1:j + 1 + nctx], args.context_chars)

    def prompt_with(r, use_ctx):
        return request_messages(r, window(r) if use_ctx else ([], []))

    if args.dump_prompts:
        for r in todo:
            print(f"### {r['k']}", flush=True)
            for m in prompt_with(r, True):
                print(f"[{m['role']}]\n{m['content']}\n", flush=True)
        return 0

    lock = threading.Lock()
    count = [0]
    retried = [0]
    repaired = [0]
    t0 = time.time()

    def work(r):
        src = (r.get("text") or "").strip()
        use_ctx = bool(nctx and kind_of(r) == "message" and any(window(r)))
        for attempt in range(args.retries):
            body = json.dumps({"messages": prompt_with(r, use_ctx),
                               "temperature": 0.0, "max_tokens": args.max_tokens,
                               "cache_prompt": True}).encode()
            try:
                req = urllib.request.Request(args.endpoint, data=body,
                                             headers={"Content-Type": "application/json"})
                resp = json.loads(urllib.request.urlopen(req, timeout=1800).read())
                en = resp["choices"][0]["message"]["content"].strip()
                if not en:
                    raise ValueError("empty translation")
                if use_ctx and looks_leaked(en, src):
                    raise ValueError("completion looks like the context leaked in")
                if has_placeholder(src) and not has_placeholder(en):
                    if use_ctx:
                        raise ValueError("completion dropped the %% placeholder")
                    fixed = repair_placeholder(src, en)
                    if fixed is None:
                        raise ValueError("completion dropped the %% placeholder")
                    en = fixed
                    with lock:
                        repaired[0] += 1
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
                if use_ctx:
                    use_ctx = False  # retry on the target alone before giving up
                    with lock:
                        retried[0] += 1
                        print(f"  ~ {r['k']}: {str(e)[:80]} — retrying without context", flush=True)
                    continue
                if attempt == args.retries - 1:
                    with lock:
                        print(f"FAIL {r['k']}: {str(e)[:100]}", flush=True)
                else:
                    time.sleep(5 * (attempt + 1))

    with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
        list(ex.map(work, todo))
    print(f"DONE ({retried[0]} retried without context, {repaired[0]} placeholder(s) restored)", flush=True)

if __name__ == "__main__":
    sys.exit(main())
