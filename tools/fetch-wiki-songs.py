#!/usr/bin/env python3
"""Fetch canonically romanized Sakamichi song titles from the fan wiki.

Source: https://akb48.fandom.com — the per-site song categories
(Category:Nogizaka46 Songs, Category:Sakurazaka46 Songs,
Category:Hinatazaka46 Songs, plus Category:Keyakizaka46 Songs for the
pre-rename Sakurazaka catalogue).  A wiki page title is the canonical song
name; the trailing " (Song)" disambiguator (used when a single CD shares the
name) is stripped.  Japanese titles are collected from the infobox fields
(`Japanese title` / `Kanji title`, `Title: {{nihongo|...}}`) and the lead
sentence as matching aliases for translation prompts/guards, not as canon.

The committed output is viewer/public/song-titles.json, like
blog-generations.json a wiki-sourced reference file (no network at build).

Usage: python3 tools/fetch-wiki-songs.py [--out viewer/public/song-titles.json]
"""
import argparse
import datetime
import json
import os
import re
import sys
import urllib.parse
import urllib.request

WIKI_API = "https://akb48.fandom.com/api.php"
WIKI_HOST = "https://akb48.fandom.com"
CATEGORIES = {
    "nogizaka46": ["Category:Nogizaka46 Songs"],
    "sakurazaka46": ["Category:Sakurazaka46 Songs", "Category:Keyakizaka46 Songs"],
    "hinatazaka46": ["Category:Hinatazaka46 Songs"],
}
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DEFAULT = os.path.join(ROOT, "viewer", "public", "song-titles.json")
JAPANESE_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")
LINK_RE = re.compile(r"\[\[([^\]|]*?)\|([^\]]+)\]\]|\[\[([^\]]+)\]\]")
TEMPLATE_RE = re.compile(r"\{\{[^{}]*\}\}")
REF_RE = re.compile(r"<ref[^>]*>.*?</ref>|<ref[^>/]*/>", re.S | re.I)
COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
HTML_RE = re.compile(r"<[^>]+>")
COMMA_RE = re.compile(r"\s*,\s*")


def fetch_json(url: str, timeout: int = 40) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": "sakamichi-archiver-wiki-songs/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def api(params: dict) -> dict:
    q = {**params, "format": "json", "formatversion": "2"}
    return fetch_json(f"{WIKI_API}?{urllib.parse.urlencode(q)}")


def clean_markup(value: str) -> str:
    s = COMMENT_RE.sub("", value or "")
    s = REF_RE.sub("", s)
    s = LINK_RE.sub(lambda m: m.group(2) or (m.group(3).split("#")[0] if not m.group(3).startswith(("File:", "Image:", "Category:")) else ""), s)
    s = re.sub(r"\[https?://\S+\s+([^\]]+)\]", r"\1", s)
    s = re.sub(r"\[https?://\S+\]", "", s)
    s = re.sub(r"<br\s*/?>", " ", s, flags=re.I)
    s = HTML_RE.sub(" ", s)
    s = TEMPLATE_RE.sub(" ", s)
    s = s.replace("'''", "").replace("''", "")
    s = re.sub(r"\s+", " ", s).strip()
    return s.strip(" ,;/")


def parse_nihongo(value: str) -> dict:
    """Extract values from {{nihongo|romanization(s)|Japanese|English}}."""
    out = {"romaji": [], "jp": [], "english": []}
    for m in re.finditer(r"\{\{\s*nihongo\s*\|([^{}]*)\}\}", value or "", re.I):
        parts = [p.strip() for p in m.group(1).split("|")]
        while parts and not parts[-1]:
            parts.pop()
        for i, part in enumerate(parts):
            part = clean_markup(part)
            if not part or part == "-":
                continue
            if i == 0:
                out["romaji"] += [x.strip() for x in part.split("/") if x.strip()]
            elif i == 1:
                out["jp"] += [x.strip() for x in part.split(",") if x.strip()]
            elif i == 2:
                out["english"] += [x.strip() for x in part.split("/") if x.strip()]
    return out


def extract_fields(wikitext: str) -> list[tuple[str, str]]:
    """Extract label/value pairs from the infobox bullet and ; / : forms."""
    out = []
    lines = (wikitext or "").splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].rstrip()
        # * '''Label:''' value  /  * '''Label''': value  /  * '''Label''' value
        m = re.match(r"^\*\s*(?:\*\s*)?'''(.*?)'''(.*)$", line)
        if m:
            label = m.group(1).strip()
            rest = m.group(2).strip()
            if label.endswith(":"):
                label = label[:-1].strip()
                val = rest
            elif rest.startswith(":") or rest.startswith("："):
                val = rest[1:].strip()
            else:
                val = rest
            out.append((label, val))
            i += 1
            continue
        # * Label: value
        m = re.match(r"^\*\s*(?:\*\s*)?([A-Za-z][A-Za-z /&.-]{0,50}?)\s*:\s*(.*)$", line)
        if m:
            out.append((m.group(1).strip(), m.group(2).strip()))
            i += 1
            continue
        # ; Label on one line, : value on the next
        m = re.match(r"^;\s*(?:''')?(.*?)(?:''')?\s*$", line)
        if m:
            label = m.group(1).strip().rstrip(":").strip()
            val = ""
            if i + 1 < len(lines):
                m2 = re.match(r"^\s*:\s*(.*)$", lines[i + 1])
                if m2:
                    val = m2.group(1).strip()
                    i += 1
            out.append((label, val))
            i += 1
            continue
        i += 1
    return out


def canonical_page_title(title: str) -> str:
    return re.sub(r"\s*\(Song\)\s*$", "", str(title or "").strip(), flags=re.I).strip()


def uniq_song_values(values) -> list[str]:
    out = []
    for raw in values:
        v = clean_markup(raw).strip(" ,/;")
        if not v or v in ("-", "TBA", "?", "—", "N/A"):
            continue
        if v not in out:
            out.append(v)
    return out


def parse_song_page(title: str, wikitext: str) -> dict:
    """Return the page's canonical song name and Japanese title aliases."""
    canonical = canonical_page_title(title)
    jp = []
    for label, val in extract_fields(wikitext):
        lab = label.lower().strip()
        if lab in ("japanese title", "kanji title"):
            parsed = parse_nihongo(val)
            if any(parsed.values()):
                jp += parsed["jp"]
            else:
                c = clean_markup(val)
                if JAPANESE_RE.search(c) and c not in ("-", "TBA"):
                    jp.append(c.strip("/").strip())
        elif lab in ("romaji title", "romanji title", "title"):
            parsed = parse_nihongo(val)
            if parsed["jp"]:
                jp += parsed["jp"]
    lead = re.split(r"^==", wikitext or "", maxsplit=1, flags=re.M)[0].replace("{{PAGENAME}}", canonical)
    lv = parse_nihongo(lead)
    jp += lv["jp"]
    jp = uniq_song_values(jp)
    if not jp:
        # Fallback for pages with no Japanese title field: the lead's
        # <small>(Japanese title)</small> after the bold page name.
        m = re.search(r"'''[^']+'''\s*<small>\s*\(([^)]+)\)\s*</small>", lead)
        if m:
            c = clean_markup(m.group(1))
            if JAPANESE_RE.search(c):
                jp = [c]
    return {"title": canonical, "jp": jp}


def fetch_category_members(category: str) -> list[str]:
    titles = []
    cont = {}
    while True:
        data = api({
            "action": "query",
            "list": "categorymembers",
            "cmtitle": category,
            "cmlimit": "500",
            "cmnamespace": "0",
            **cont,
        })
        titles += [m["title"] for m in data.get("query", {}).get("categorymembers", [])]
        if "continue" not in data:
            return titles
        cont = data["continue"]


def fetch_pages(titles: list[str]) -> dict[str, str]:
    pages = {}
    for i in range(0, len(titles), 40):
        batch = titles[i:i + 40]
        data = api({
            "action": "query",
            "prop": "revisions",
            "rvprop": "content",
            "rvslots": "main",
            "titles": "|".join(batch),
            "redirects": "1",
        })
        query = data.get("query", {})
        redirects = {r["from"]: r["to"] for r in query.get("redirects", [])}
        normalized = {n["from"]: n["to"] for n in query.get("normalized", [])}
        # resolve chains (normalization + redirects)
        resolved = {}
        for original in batch:
            t = normalized.get(original, original)
            seen = set()
            while t in redirects and t not in seen:
                seen.add(t)
                t = redirects[t]
            resolved[original] = t
        titles_by_norm = {p.get("title"): p for p in query.get("pages", [])}
        for original, target in resolved.items():
            p = titles_by_norm.get(target)
            if not p or p.get("missing"):
                continue
            revs = p.get("revisions") or []
            if not revs:
                continue
            wt = (revs[0].get("slots", {}).get("main", {}) or {}).get("content", "")
            pages[target] = wt
    return pages


def fetch_all_songs() -> dict:
    title_sites = {}
    for site, categories in CATEGORIES.items():
        for category in categories:
            for title in fetch_category_members(category):
                title_sites.setdefault(title, set()).add(site)
    pages = fetch_pages(sorted(title_sites))
    # a category member may redirect/normalize; resolve its site set to the target title
    # (fetch_pages keys are resolved page titles; retry mapping by matching pages titles)
    by_canonical = {}
    for title, wt in pages.items():
        rec = parse_song_page(title, wt)
        canonical = rec["title"] or title
        sites = sorted(title_sites.get(title, set()))
        if not sites:
            # category listed a redirect/normalized form: attach sites from the matching original
            for orig, ss in title_sites.items():
                if canonical_page_title(orig) == canonical or orig == title:
                    sites = sorted(set(sites) | ss)
        prev = by_canonical.get(canonical)
        if prev:
            prev["sites"] = sorted(set(prev["sites"]) | set(sites))
            for j in rec["jp"]:
                if j not in prev["jp"]:
                    prev["jp"].append(j)
            prev["pages"] = sorted(set(prev.get("pages", [prev.get("page", canonical)])) | {title})
            prev["page"] = prev["pages"][0]
        else:
            by_canonical[canonical] = {
                "title": canonical,
                "sites": sites,
                "jp": rec["jp"],
                "page": title,
            }
    songs = []
    for title in sorted(by_canonical):
        rec = by_canonical[title]
        # keep the canonical page title as the name; drop the helper page field
        # unless it differs (diagnostics only)
        item = {"title": rec["title"], "sites": rec["sites"], "jp": rec["jp"]}
        if rec.get("pages"):
            item["pages"] = rec["pages"]
        songs.append(item)
    return {
        "_provenance": {
            "source": WIKI_HOST,
            "categories": CATEGORIES,
            "rule": "canonical title = wiki page title with trailing ' (Song)' stripped; jp = Japanese title fields/lead aliases; sites from song categories (Keyakizaka46 mapped to sakurazaka46)",
            "fetched_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "count": len(songs),
        },
        "songs": songs,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=OUT_DEFAULT, help="output JSON path (default: viewer/public/song-titles.json)")
    args = ap.parse_args(argv)
    data = fetch_all_songs()
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(tmp, args.out)
    print(f"wrote {len(data['songs'])} songs ({sum(1 for s in data['songs'] if s['jp'])} with Japanese aliases) -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
