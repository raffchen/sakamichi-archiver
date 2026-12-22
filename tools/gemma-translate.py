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

  1. Export the corpus. Posts: `node viewer/scripts/export-posts.mjs
     [out.jsonl]` queries the viewer DB for the backlog (no post_trans row,
     a non-gemma4 filler row, or a stale body_md5) and writes
     {k: "<member_key>/<post_id>", kind, title, text} JSONL; `--all` exports
     every post, `--src e4b` selects one filler, `--db` overrides the DB path.
     Messages: `node viewer/scripts/export-messages.mjs [out.jsonl]` (every
     message, chronologically per slug — media-only and sub-2-char rows are
     included as context but never targets).
  2. Serve the model (8 slots; --jinja + --reasoning-budget 0). Note that on
     the gemma-4 E-family (E2B/E4B) `--reasoning-budget 0` alone does NOT stop
     the model thinking: the template's thinking mode is enabled by --jinja and
     the completion opens with "The user wants me to translate…". The client
     therefore sends `chat_template_kwargs: {enable_thinking: false}` with every
     request (and rejects a trace that still comes back), and the server flag is
     kept for the 26B:

       ~/llama.cpp/llama-b11552/llama-server \
         -m ~/models/gguf-26b/gemma-4-26B-A4B-it-UD-IQ4_XS.gguf \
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
     tag each row with "src": "gemma4" (the 26B is the file tier; the sidecar
     then never re-translates them), and append to the server's translation
     file (en.jsonl for posts, messages.jsonl for messages; the trans_sig /
     msg_file_sig gate is stat-based, so any change triggers the next boot
     build to mirror + embed it). Re-translating a corpus is the same move:
     write a fresh output file and append it — loadTranslations keeps the LAST
     row per key, so the newer pass wins without deduping.

Prompt conventions (matching the original 36,112-post backfill): title
translated first, then a blank line, then the body, no "Title:" label,
member names romanized, emoji/kaomoji preserved, %%% kept as-is (the app's
reader-name placeholder), greedy decoding. The client enforces the placeholder:
a dropped %%% triggers a context-free retry, and an unambiguous leading/trailing
placeholder is restored automatically if the retry still drops it.

Member names (--names, default viewer/archive.config.json, merged with
--generations, default viewer/public/blog-generations.json): the prompt carries
the canonical romanization of every same-site member, including blog-only
members absent from the message config, and per request the author's own name
+ surname/given forms (a message thread is written by one member, so 愛季/谷口
can be resolved without guessing). Generation names are unspaced for some
sites; corpus slugs (which are surname_given) resolve them into surname/given
parts before the prompt is built. After a
completion the client checks the names that actually occur in the target: a missing expected
romanization triggers one retry with the *source* pre-romanized (longest form
first), so the model copies "Airi" instead of inventing "Aiki"/"Aki". This is
the repair for the 2026-12 finding that Gemma rendered 谷口 愛季 three different
wrong ways within one thread; the glossary + pre-romanization fallback are
deterministic where the prompt alone was not.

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
              "labels like 'Title:'. Use a member name only if it already appears in the "
              "post; never add a name that isn't there. Keep member names romanized, "
              "keep emoji and kaomoji as-is, keep the casual tone and the line breaks. "
              "Output only the translation.")

# member names for the romanization glossary (see --names)
NAME_CONFIG_DEFAULT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "viewer", "archive.config.json")
GENERATIONS_DEFAULT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "viewer", "public", "blog-generations.json")
SONGS_DEFAULT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "viewer", "public", "song-titles.json")

INSTR_MSG = ("Translate ONE message from a Japanese idol fan-message app into natural "
             "English. Anything above the --- line is other messages from the same "
             "conversation: reference material only, do not translate it, use it solely "
             "to work out what the target message refers to. Translate only the message "
             "after the --- line. Use a member name only if it already appears in the "
             "target message or the context; never add a name that isn't there, and "
             "translate implicit subjects naturally (I/we/they) without naming anyone. "
             "Keep member names romanized, keep emoji and kaomoji as-is, keep %%% "
             "exactly as-is (it is the reader's name), keep the casual tone and the "
             "line breaks. Output only the translation.")

def load_names(path, generations_path=None):
    """slug -> canonical name pieces from archive.config.json, merged with the
    wiki-sourced blog generations map.

    Config/slug keys already carry surname_given. Generation names may be
    spaced or unspaced (sakurazaka/hinatazaka): spaced names become the slug
    immediately; unspaced names are matched against corpus slugs later
    (`resolve_loose_names`) so the surname/given split comes from the archive
    key. Missing/unreadable files just disable that source."""
    out = {}

    def add_config(data):
        for slug, m in (data.get("members") or {}).items():
            if not isinstance(m, dict):
                continue
            roman = (m.get("roman") or "").strip()
            if not roman:
                continue
            surname, _, given = slug.partition("_")
            words = roman.split()
            out[slug] = {
                "name": f"{surname} {given}".strip(), "roman": roman,
                "surname": surname, "given": given,
                "surname_ro": " ".join(words[1:]) if len(words) > 1 else roman,
                "given_ro": words[0],
                "site": (m.get("site") or "").strip(),
            }

    def add_generations(data):
        for site, members in data.items():
            if str(site).startswith("_") or not isinstance(members, dict):
                continue
            for _uuid, g in members.items():
                if not isinstance(g, dict) or g.get("relay"):
                    continue
                roman = (g.get("roman") or "").strip()
                name = (g.get("name") or "").strip()
                if not roman or not name:
                    continue
                clean = re.sub(r"\s+", "_", name)
                if "_" in clean:
                    surname, _, given = clean.partition("_")
                    words = roman.split()
                    out[clean] = {
                        "name": name.replace("_", " "), "roman": roman,
                        "surname": surname, "given": given,
                        "surname_ro": words[-1] if len(words) > 1 else roman,
                        "given_ro": " ".join(words[:-1]) if len(words) > 1 else words[0],
                        "site": str(site),
                    }
                else:
                    # unspaced wiki name: keep as a loose full-name form until
                    # a corpus slug supplies its surname/given boundary
                    loose = f"\u0000{name}"
                    out.setdefault(loose, {
                        "name": name, "roman": roman, "site": str(site),
                        "surname": "", "given": "", "surname_ro": "",
                        "given_ro": "", "loose": True,
                    })

    if path and os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("members"), dict):
                add_config(data)
            elif isinstance(data, dict):
                add_generations(data)
        except Exception:
            pass
    if generations_path and os.path.exists(generations_path):
        try:
            with open(generations_path, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("members"), dict):
                add_generations(data.get("generations") or {})
            elif isinstance(data, dict):
                add_generations(data)
        except Exception:
            pass
    return out


def resolve_loose_names(names, slugs):
    """Bind unspaced generation names to corpus slugs (surname_given)."""
    by_norm = {}
    for slug in slugs:
        key = re.sub(r"[\s_]+", "", slug)
        if key:
            by_norm.setdefault(key, slug)
    for key in list(names):
        n = names[key]
        if not n.get("loose"):
            continue
        norm = re.sub(r"[\s_]+", "", n.get("name") or key.lstrip("\u0000"))
        slug = by_norm.get(norm)
        if not slug or "_" not in slug:
            continue
        surname, _, given = slug.partition("_")
        words = n["roman"].split()
        names.pop(key, None)
        names[slug] = {
            "name": f"{surname} {given}", "roman": n["roman"],
            "surname": surname, "given": given,
            "surname_ro": words[-1] if len(words) > 1 else n["roman"],
            "given_ro": " ".join(words[:-1]) if len(words) > 1 else words[0],
            "site": n.get("site") or "",
        }



# ---------------------------------------------------------------------------
# Canonical song titles (viewer/public/song-titles.json, wiki page titles)
# ---------------------------------------------------------------------------

AMBIGUOUS_SONG_ALIASES = {
    "これから", "ってか", "きっかけ", "日常", "自分のこと", "キュン", "編集",
    "隙間", "曖昧", "夏桜", "空扉", "標識", "断絶", "元凶", "無念", "光源",
    "桜月", "鈴花", "君と生きる", "ひらがなけやき", "夕陽1/3", "アンダー",
}
SONG_QUOTE_PAIRS = [
    ("「", "」"), ("『", "』"), ("“", "”"), ('"', '"'), ("【", "】"),
    ("〔", "〕"), ("｢", "｣"),
]
SONG_AFTER_STRICT_RE = re.compile(
    r"^(?:[」』”\"】〕]|｣)?\s*の?(?:MV|Music Video|ミュージックビデオ|ミュージック・ビデオ|歌詞|曲|シングル|"
    r"カップリング|アルバム|収録|を聴|を聞|聴いて|聞いて|を歌|歌って|歌った|歌う|を踊|踊って|"
    r"の?センター|ダンス|振付|振り付け|のMV|ミーグリ|握手会)", re.I)
SONG_AFTER_ANY_RE = re.compile(
    r"^(?:[」』”\"】〕]|｣)?\s*の?(?:MV|Music Video|ミュージックビデオ|ミュージック・ビデオ|歌詞|曲|シングル|"
    r"カップリング|アルバム|タイトル|センター|ダンス|振付|振り付け|サビ|イントロ|アウトロ|音源|世界観|"
    r"リリース|配信|発売|披露|収録|再生|歌唱|カバー|ミーグリ|握手会|を聴|を聞|聴いて|聞いて|が流れ|"
    r"を歌|歌って|歌った|歌う|を踊|踊って|の歌|の曲|の振付|の振り付け|のミュージック)", re.I)
SONG_BEFORE_STRICT_RE = re.compile(
    r"(?:曲名|新曲|楽曲|表題曲|リード曲|シングル|カップリング|アルバム|タイトル|収録曲)"
    r"\s*[「『“\"【〔｢]?\s*$", re.I)
SONG_BEFORE_ANY_RE = re.compile(
    r"(?:曲名|新曲|楽曲|表題曲|リード曲|シングル|カップリング|アルバム|タイトル|という|収録曲)"
    r"(?:の)?\s*[「『“\"【〔｢]?\s*$", re.I)
SONG_NEAR_KW_RE = re.compile(
    r"(?:MV|Music Video|ミュージックビデオ|ミュージック・ビデオ|歌詞|シングル|カップリング|アルバム|"
    r"表題曲|リード曲|楽曲|新曲|収録|披露|歌唱|カバー|リリース|配信|発売|音源|ライブ|LIVE|"
    r"コンサート|YouTube|ミーグリ|握手会|センター|振付|振り付け)", re.I)

def load_songs(path=None):
    """Load the wiki-sourced canonical song roster; missing/broken disables."""
    if not path or not os.path.exists(path):
        return []
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    except Exception:
        return []
    items = raw.get("songs") if isinstance(raw, dict) else raw
    if not isinstance(items, list):
        return []
    out, seen = [], set()
    for it in items:
        if not isinstance(it, dict):
            continue
        title = str(it.get("title") or "").strip()
        if not title or title.lower() in seen:
            continue
        seen.add(title.lower())
        out.append({
            "title": title,
            "sites": [str(s) for s in (it.get("sites") or []) if s],
            "jp": [str(j).strip() for j in (it.get("jp") or []) if str(j).strip()],
        })
    out.sort(key=lambda x: x["title"])
    return out

def _song_ambiguous(alias):
    return len(alias) <= 2 or alias in AMBIGUOUS_SONG_ALIASES

def _song_occurrence_evidence(text, start, end, alias):
    before = text[max(0, start - 32):start]
    after = text[end:end + 32]
    b_trim = before.rstrip()
    a_trim = after.lstrip()
    quoted = any(b_trim.endswith(o) and a_trim.startswith(c) for o, c in SONG_QUOTE_PAIRS)
    if _song_ambiguous(alias):
        if SONG_AFTER_STRICT_RE.search(after):
            return "adj-after"
        if SONG_BEFORE_STRICT_RE.search(before):
            return "adj-before"
        return None
    if quoted:
        return "quote"
    if SONG_AFTER_ANY_RE.search(after):
        return "adj-after"
    if SONG_BEFORE_ANY_RE.search(before):
        return "adj-before"
    for seg in (after[:14], before[-14:]):
        if re.search(r"[。！？!?\n]", seg):
            continue
        if SONG_NEAR_KW_RE.search(seg):
            return "near-kw"
    return None

def song_spans(text, songs, site=None):
    text = text or ""
    if not text or not songs:
        return []
    aliases = {}
    for song in songs:
        for jp in song.get("jp", []):
            aliases.setdefault(jp, []).append(song)
    spans = []
    for alias, candidates in aliases.items():
        if alias not in text:
            continue
        from_i = 0
        while True:
            start = text.find(alias, from_i)
            if start < 0:
                break
            end = start + len(alias)
            ev = _song_occurrence_evidence(text, start, end, alias)
            if ev:
                preferred = next(
                    (s for s in candidates if not site or not s.get("sites") or site in s["sites"]),
                    candidates[0],
                )
                spans.append({"song": preferred, "alias": alias, "start": start, "end": end, "evidence": ev})
            from_i = start + max(1, len(alias))
    spans.sort(key=lambda sp: (sp["start"], -(sp["end"] - sp["start"])))
    out, last_end = [], -1
    for sp in spans:
        if sp["start"] < last_end:
            continue
        out.append(sp)
        last_end = sp["end"]
    return out

def song_glossary(text, songs, site=None):
    pairs, seen = [], set()
    for hit in song_spans(text, songs, site):
        title = hit["song"]["title"]
        alias = hit["alias"]
        key = (alias, title)
        if key in seen:
            continue
        seen.add(key)
        pairs.append(f"{alias} = {title}")
    if not pairs:
        return ""
    return ("Song titles — when these Japanese titles appear, use exactly these "
            "canonical romanized wiki titles verbatim (never translate or rephrase them): "
            + "; ".join(pairs) + ".")

def missing_songs(src, en, songs, site=None):
    out, seen = [], set()
    low_en = en or ""
    for hit in song_spans(src, songs, site):
        title = hit["song"]["title"]
        if title in seen:
            continue
        seen.add(title)
        if title in low_en:
            continue
        out.append((hit["alias"], title))
    return out

def romanize_songs(text, songs, site=None):
    src = text or ""
    spans = song_spans(src, songs, site)
    out = src
    for sp in reversed(spans):
        out = out[:sp["start"]] + sp["song"]["title"] + out[sp["end"]:]
    return out

def song_site(names, slug):
    n = names.get(slug) or {}
    return (n.get("site") or "").strip() or None

def name_prompt(names, slug):
    """Compact glossary for the system prompt: members of the author's site,
    plus the author's own surname/given forms (threads are written by one
    member, so a bare 愛季 in that thread is the author). Cross-group names
    are omitted: E4B once filled an implicit Nogizaka subject with a Sakurazaka
    member from an unscoped roster. No site metadata keeps all names."""
    if not names:
        return ""
    author = names.get(slug)
    site = (author or {}).get("site") or ""
    pool = [(s, n) for s, n in names.items() if not site or n.get("site") == site]
    lines = []
    if author:
        lines.append(f"The author is {author['name']} = {author['roman']}"
                     + (f" ({author['surname']} = {author['surname_ro']}, "
                        f"{author['given']} = {author['given_ro']})" if author['given'] else "")
                     + ".")
    others = [n for s, n in pool if s != slug]
    if others:
        lines.append("Member names — use exactly these romanizations: "
                     + "; ".join(f"{n['name']} = {n['roman']}" for n in others) + ".")
    return " ".join(lines)

def name_forms(names, slug):
    """(kanji, roman) pairs that matter for one target: every member's full
    name (all spacing variants) and, for the author, the standalone surname and
    given name when long enough to be unambiguous (a 1-char given name like 桜
    is also the word "cherry blossom", so it stays prompt-only)."""
    forms = {}
    for s, n in names.items():
        if n["surname"] and n["given"]:
            for sep in ("", " ", "　"):
                forms[f"{n['surname']}{sep}{n['given']}"] = n["roman"]
        elif n.get("name"):
            forms[re.sub(r"[\s_]+", "", n["name"])] = n["roman"]
        if s == slug and n.get("surname") and n.get("given"):
            if len(n["surname"]) >= 2:
                forms[n["surname"]] = n["surname_ro"]
            if len(n["given"]) >= 2:
                forms[n["given"]] = n["given_ro"]
    return sorted(forms.items(), key=lambda kv: -len(kv[0]))

def romanize_names(text, forms):
    """Replace known kanji names with their canonical romanization, longest
    form first, so the model has nothing left to romanize."""
    for kanji, roman in forms:
        text = text.replace(kanji, roman)
    return text

def missing_names(src, en, forms):
    """Names present in the source whose canonical romanization is absent from
    the English. Only the names in `forms` (full names + author's own) are
    checked, so a common word that happens to be another member's given name
    cannot trigger a false repair."""
    low = (en or "").lower()
    return [(kanji, roman) for kanji, roman in forms
            if kanji in (src or "") and roman.lower() not in low]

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

def post_prompt(r, names, romanize=False, songs=None, site=None):
    slug = slug_of(r["k"])
    forms = name_forms(names, slug)
    title = (r.get("title") or "").strip()
    text = (r.get("text") or "").strip()
    if romanize:
        title = romanize_names(romanize_songs(title, songs or [], site), forms)
        text = romanize_names(romanize_songs(text, songs or [], site), forms)
    hits_text = f"{title}\n{text}"
    glossary = " ".join(x for x in (name_prompt(names, slug),
                                    song_glossary(hits_text, songs or [], site)) if x)
    head = f"{INSTR_POST} {glossary}" if glossary else INSTR_POST
    return (f"{head}\n\n---\nTitle: {title}\n\n{text}" if title
            else f"{head}\n\n---\n{text}")

def msg_messages(r, before, after, names, romanize=False, songs=None, site=None):
    """Messages always travel as [system = instructions, user = context + target]:
    the role boundary is what keeps a window from being translated along with the
    target (a flat prompt relies on the model obeying a '---' marker)."""
    slug = slug_of(r["k"])
    forms = name_forms(names, slug)
    text = (r.get("text") or "").strip()
    if romanize:
        text = romanize_names(romanize_songs(text, songs or [], site), forms)
    hits_text = (r.get("text") or "").strip()
    glossary = " ".join(x for x in (name_prompt(names, slug),
                                    song_glossary(hits_text, songs or [], site)) if x)
    system = f"{INSTR_MSG} {glossary}" if glossary else INSTR_MSG
    if not (before or after):
        return [{"role": "system", "content": system},
                {"role": "user", "content": text}]
    def ctx(x):
        line = ctx_line(x)
        return romanize_names(romanize_songs(line, songs or [], site), forms) if romanize else line
    block = "\n".join([f"[earlier] {ctx(x)}" for x in before]
                      + [f"[later] {ctx(x)}" for x in after])
    return [{"role": "system", "content": system},
            {"role": "user", "content": f"Context — other messages from the same "
                                         f"conversation, in chronological order "
                                         f"(reference only, do not translate):\n"
                                         f"{block}\n\n---\n{text}"}]

def request_messages(r, ctx, names, romanize=False, songs=None):
    """chat-completions `messages` for one target; ctx = (before, after) neighbours."""
    site = song_site(names, slug_of(r["k"]))
    if kind_of(r) != "message":
        return [{"role": "user", "content": post_prompt(r, names, romanize, songs, site)}]
    return msg_messages(r, *ctx, names=names, romanize=romanize, songs=songs, site=site)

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
    # exporters (scripts/export-messages.mjs, the eval harness) ship the whole
    # conversation so the client can build ±N windows, and mark the rows that
    # actually need translating. Without this an explicit `false` was ignored
    # and every context-only row got re-translated.
    if r.get("target") is False:
        return False
    text = (r.get("text") or "").strip()
    if kind_of(r) == "message":
        # matches the filler floor: media-only / 「ん」 never translate, and
        # no-Japanese rows (URL-only, emoji, ASCII/digits) are not targets
        return len(text) >= 2 and has_japanese(text)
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

CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]")
# real Japanese letters (kana + ideographs) — punctuation-only kaomoji such as
# "(՞˶･֊･˶՞)" contain a halfwidth katakana dot but have nothing to translate;
# halfwidth katakana words like "ｳﾏｰ" / "ｸﾋﾞｶﾞﾅｲ" do.
JAPANESE_RE = re.compile(
    r"[\u3041-\u3096\u30a1-\u30fa\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9d]")

def has_japanese(text):
    return bool(JAPANESE_RE.search(text or ""))

THINKING_RE = re.compile(
    r"(the user wants me to|target translation|drafting the translation|"
    r"^\s*analysis:|^\s*source (message|text):|let me (translate|break))", re.I)

def looks_like_thinking(en):
    """A completion that is the model's reasoning trace instead of a translation.

    Seen when the chat template's thinking mode is left on: gemma-4 answers with
    "The user wants me to translate… / Analysis: … / Drafting…". The English-only
    text defeats looks_untranslated (no CJK), so check the opening explicitly."""
    return bool(THINKING_RE.search((en or "")[:600]))

def looks_untranslated(en, src):
    """A completion that is still (mostly) the Japanese source is a real Gemma
    failure mode seen in the 2026-12 re-run (the model occasionally echoes the
    user turn instead of translating it; temperature 0 is not bit-deterministic
    across llama.cpp slots). An English translation may keep a name in kanji,
    but not this much CJK, so reject and let the caller retry."""
    if not en or not has_japanese(src):
        return False  # nothing Japanese to translate (emoji/kaomoji/ASCII)
    if en.strip() == (src or "").strip():
        return True
    chars = [c for c in en if not c.isspace()]
    return not chars or sum(1 for c in chars if CJK_RE.match(c)) / len(chars) > 0.35

ECHOED_SEPARATOR_RE = re.compile(r"^\s*-{3,}\s*$", re.M)

def has_echoed_separator(en):
    """An echoed `---` prompt delimiter is never a valid translation, even
    when no context window was sent (the 183503 URL hallucination carried one
    through the no-context path)."""
    return bool(ECHOED_SEPARATOR_RE.search(en or ""))

def looks_invented(en, src):
    """A completion for a source with no Japanese text that is not just the
    source passed through — E4B invented a Japanese message and its English
    translation for a bare Kouhaku URL (production msg 菅原_咲月/183503)."""
    s = (src or "").strip()
    if not s or has_japanese(s):
        return False
    return (en or "").strip() != s

def looks_leaked(en, src):
    """Cheap guard against the window's failure mode — the model translating the
    context along with the target. Gemma preserves the target's line count (all
    1,142 measured message translations: en lines == src lines), and the window
    adds one line per neighbour, so a completion with two more non-blank lines
    than the target has swallowed the context. Strict on purpose: the fallback is
    a context-free retry, i.e. the pre-window behaviour, so a false positive
    costs one request rather than a merged row. (Measured on the 237 exported
    messages with existing translations: 0 false positives.)"""
    if has_echoed_separator(en):
        return True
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
    ap.add_argument("--generations", default=GENERATIONS_DEFAULT,
                    help="blog-generations.json merged into the name roster")
    ap.add_argument("--names", default=NAME_CONFIG_DEFAULT,
                    help="member names for the romanization glossary (default: viewer/archive.config.json; empty disables)")
    ap.add_argument("--songs", default=SONGS_DEFAULT,
                    help="canonical song titles JSON (default: viewer/public/song-titles.json; empty disables)")
    ap.add_argument("--max-tokens", type=int, default=8192)
    ap.add_argument("--retries", type=int, default=3)
    ap.add_argument("--dump-prompts", action="store_true",
                    help="print the prompt for every pending target and exit (no server needed)")
    args = ap.parse_args()

    names = load_names(args.names, args.generations)
    if args.names or args.generations:
        print(f"names: {len(names)} members from {args.names} + {args.generations}", flush=True)
        if not names:
            print("! no names loaded — continuing without the name glossary", flush=True)
    songs = load_songs(args.songs)
    if args.songs:
        print(f"songs: {len(songs)} canonical titles from {args.songs}", flush=True)
        if not songs:
            print("! no songs loaded — continuing without the song glossary", flush=True)

    with open(args.in_file, encoding="utf-8") as f:
        items = [json.loads(line) for line in f if line.strip()]
    groups, pos = msg_groups(items)
    done = load_done(args.out_file)
    resolve_loose_names(names, {slug_of(r["k"]) for r in items})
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

    def prompt_with(r, use_ctx, romanize=False):
        return request_messages(r, window(r) if use_ctx else ([], []), names, romanize, songs)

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
    renamed = [0]
    t0 = time.time()

    def work(r):
        src = (r.get("text") or "").strip()
        slug = slug_of(r["k"])
        site = song_site(names, slug)
        kind = kind_of(r)
        song_src = (f"{(r.get('title') or '').strip()}\n{src}" if kind != "message" else src)
        forms = name_forms(names, slug)
        use_ctx = bool(nctx and kind == "message" and any(window(r)))
        romanize = False
        for attempt in range(args.retries):
            body = json.dumps({"messages": prompt_with(r, use_ctx, romanize),
                               "temperature": 0.0, "max_tokens": args.max_tokens,
                               "cache_prompt": True,
                               # gemma-4 E-family: llama-server's --jinja leaves the
                               # template's thinking mode ON and --reasoning-budget 0
                               # only *bounds* it, so the completion opens with a
                               # visible "The user wants me to translate…" analysis.
                               # Turn it off per request (harmless for the 26B).
                               "chat_template_kwargs": {"enable_thinking": False}}).encode()
            try:
                req = urllib.request.Request(args.endpoint, data=body,
                                             headers={"Content-Type": "application/json"})
                resp = json.loads(urllib.request.urlopen(req, timeout=1800).read())
                en = resp["choices"][0]["message"]["content"].strip()
                if not en:
                    raise ValueError("empty translation")
                if looks_like_thinking(en):
                    raise ValueError("completion is a thinking trace, not a translation")
                if looks_untranslated(en, src):
                    raise ValueError("completion looks untranslated")
                if has_echoed_separator(en):
                    raise ValueError("completion echoed the prompt --- separator")
                if use_ctx and looks_leaked(en, src):
                    raise ValueError("completion looks like the context leaked in")
                if looks_invented(en, src):
                    raise ValueError("completion invented text for a non-Japanese source")
                if has_placeholder(src) and not has_placeholder(en):
                    if use_ctx:
                        raise ValueError("completion dropped the %% placeholder")
                    fixed = repair_placeholder(src, en)
                    if fixed is None:
                        raise ValueError("completion dropped the %% placeholder")
                    en = fixed
                    with lock:
                        repaired[0] += 1
                if not romanize:
                    missing = missing_names(src, en, forms)
                    bad_songs = missing_songs(song_src, en, songs, site)
                    if missing or bad_songs:
                        romanize = True  # deterministic fallback: replace the kanji in the source
                        parts = []
                        if missing:
                            parts.append("names " + ", ".join(f"{k}→{v}" for k, v in missing))
                        if bad_songs:
                            parts.append("songs " + ", ".join(f"{k}→{v}" for k, v in bad_songs))
                        with lock:
                            renamed[0] += 1
                            print(f"  ~ {r['k']}: not canonically romanized ({'; '.join(parts)})"
                                  + " — retrying with pre-romanized source", flush=True)
                        continue
                else:
                    still = missing_songs(song_src, en, songs, site)
                    if still:
                        raise ValueError(
                            "song title missing after pre-romanization: "
                            + ", ".join(v for _, v in still))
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
    print(f"DONE ({retried[0]} retried without context, {repaired[0]} placeholder(s) restored, "
          f"{renamed[0]} name(s) repaired with pre-romanized sources)", flush=True)

if __name__ == "__main__":
    sys.exit(main())
