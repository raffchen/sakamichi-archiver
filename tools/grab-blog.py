#!/usr/bin/env python3
"""tools/grab-blog.py — archive the members' official blogs (Blog tab).

The Message app's Blog tab mirrors the official sites' member diaries, which
expose a PUBLIC JSON API (no auth, no session — safe to run anywhere):

    GET /v2/blog-sources?organization_id=1   (message API; needs Bearer token)
      -> members_latest_url / update_url / member_url templates pointing at
         www.nogizaka46.com / sakurazaka46.com  .../api/json/diary?...

Per member we fetch pages (newest first) until we hit already-archived ids,
download thumbnails + inline images, and rewrite the HTML to local paths.

Storage (group-first layout, mirrors grab-media.py):
    <MEDIA_DIR>/<site>/<member_name>/blog/_blogs.json   entries, oldest first
    <MEDIA_DIR>/<site>/<member_name>/blog/files/*       images
Every member lands under its site (so members without a message
subscription get archive dirs too; the viewer serves the tree under /media).

Member identity: --all archives EVERY blog member (GET /v2/blog-members,
token required — cached under LOGS so later runs work without a token).
Default (no flags) archives the members configured in
viewer/archive.config.json, matched by `roman` name. Nogizaka display names
come from the official site's public JSONP (romaji -> kanji).

Relay blogs (期生リレー — one shared diary per generation, authors rotate via
the entry creator field) run only during a generation's first year upstream:
they are archived once with `--relays` (e.g. the backfill after opting them in
via "relay": true in viewer/public/blog-generations.json) and then excluded
from the recurring sync like the other unranked accounts — currently the
nogizaka 5th/6th-gen relays, both finished.

Usage:
    python3 tools/grab-blog.py                 # configured members only
    python3 tools/grab-blog.py --all           # every blog member, both sites
    python3 tools/grab-blog.py --all --relays  # also the (finished) relay diaries
    python3 tools/grab-blog.py --all --site sakurazaka46
    python3 tools/grab-blog.py --member 山川_宇衣
    python3 tools/grab-blog.py --full          # refetch everything (no skip)
"""
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MEDIA = Path(os.environ.get("MEDIA_DIR") or ROOT / "media")
# per-member roots are MEDIA/<site>/blogs/<member>/blog — site first, then
# the blogs segment (grab_member adds both)
BLOGS = MEDIA
LOGS = Path(os.environ.get("LOGS_DIR") or ROOT / "logs")
CONFIG = Path(os.environ.get("BLOG_CONFIG") or ROOT / "viewer" / "archive.config.json")
# viewer/public — the wiki-sourced generation map lives there (committed);
# the syncer mounts it read-only, local runs use the sibling checkout
PUB = Path(os.environ.get("PUB_DIR") or ROOT / "viewer" / "public")


def load_generations():
    """{ site: { member_uuid: {name, gen, graduated, ...} } } — empty map if absent
    (older checkouts); skipping then degrades to no-op rather than blocking."""
    f = PUB / "blog-generations.json"
    try:
        data = json.loads(f.read_text())
        return {k: v for k, v in data.items() if not k.startswith("_")}
    except FileNotFoundError:
        print(f"[warn] {f} not found — no graduation/other filtering")
        return {}


def skip_reason(site_key: str, uuid: str, name: str, gens: dict,
                include_relays: bool = False) -> str | None:
    """Sync policy: current generation members only. Graduated members' blogs
    are erased from the official site (their images 404 — the sync would just
    hammer dead URLs) and stay in the archive for a future re-source; unranked
    accounts (運営スタッフ, 研究生, generation placeholders) are out of scope
    entirely. Relay diaries (relay: true in the map — nogizaka 5th/6th-gen) run
    only during a gen's first year upstream: archive them once with --relays,
    after which the recurring sync leaves the finished archive alone."""
    g = gens.get(site_key, {}).get(str(uuid))
    if g is not None and g.get("relay"):
        # finished relays keep their archived posts; only an explicit
        # --relays run touches them again (checked before the gen gate —
        # relay entries carry a gen label for the viewer's directory)
        return None if include_relays else "relay (finished upstream)"
    if g is None or not g.get("gen"):
        return "no generation (staff/relay/other)"
    if g.get("graduated"):
        return "graduated"
    return None

PAGE = 50          # entries per diary page
SLEEP = 1.0        # polite gap between requests to the official sites

SITES = {
    "nogizaka46": {
        "api": "https://api.message.nogizaka46.com/v2",
        "app_id": "jp.co.sonymusic.communication.nogizaka 2.5",
        "token_file": LOGS / "api-token.txt",
        "members_cache": LOGS / "blog-members-nogizaka46.json",
        # fallback templates (refreshed from /v2/blog-sources when a token works)
        "member_url": ("https://www.nogizaka46.com/s/n46/api/json/diary"
                       "?cd=MEMBER&get=B&member_id=${member_id}&getnum=${count}&st=${start}"),
    },
    "sakurazaka46": {
        "api": "https://api.message.sakurazaka46.com/v2",
        "app_id": "jp.co.sonymusic.communication.sakurazaka 2.5",
        "token_file": LOGS / "sakura-token.txt",
        "members_cache": LOGS / "blog-members-sakurazaka46.json",
        "member_url": ("https://sakurazaka46.com/s/s46app/api/json/diary"
                       "?cd=blog&get=B&member_id=${member_id}&getnum=${count}&st=${start}"),
    },
    # hinatazaka has NO message app — the official site exposes the diary JSON
    # directly (no auth): members from /api/list/member, diaries from
    # /api/json/diary?cd=member (cd=blog / cd=all 404; member_id is the list
    # id, and st is the offset from newest). Names are kanji natively.
    # The group account (日向坂46, list id "00") is the mascot's blog,
    # ポカ 公式ブログ — its diary API id is "000", not "00".
    "hinatazaka46": {
        "members_url": "https://www.hinatazaka46.com/s/official/api/list/member?callback=res",
        "members_cache": LOGS / "blog-members-hinatazaka46.json",
        "member_url": ("https://www.hinatazaka46.com/s/official/api/json/diary"
                       "?cd=member&get=B&member_id=${member_id}&getnum=${count}&st=${start}"),
        "diary_id_map": {"00": "000"},
    },
}

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) sakamichi-archiver"}


def fetch(url: str, headers: dict | None = None, timeout: int = 30) -> bytes:
    # callers pass per-request extras (Accept overrides) — the UA always rides
    # along; replacing it entirely gets 403'd by the official sites
    req = urllib.request.Request(url, headers={**UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def fetch_json(url: str, headers: dict | None = None) -> dict | list:
    return json.loads(fetch(url, headers).decode("utf-8", "replace"))


def api_get(site: dict, path: str) -> object:
    token = site["token_file"].read_text().strip() if site["token_file"].exists() else ""
    hdrs = dict(UA)
    if token:
        hdrs |= {
            "Authorization": token if token.startswith("Bearer ") else "Bearer " + token,
            "X-Talk-App-ID": site["app_id"],
            "X-Talk-App-Platform": "web",
        }
    return fetch_json(site["api"] + path, hdrs)


def atomic_write(path: Path, data: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(data, encoding="utf-8")
    tmp.replace(path)


def record_blog_status(site_key: str, ok: bool, error: str | None = None,
                       new_posts: int = 0) -> None:
    """Per-site blog-pass outcome for the viewer's /status page.

    Same shape as grab-media's <site>-session-status.json, so the server can
    present Talk and Blog side by side. The syncer writes these into the
    shared logs volume; a missing file simply means no pass has finished yet.
    """
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    atomic_write(LOGS / f"{site_key}-blog-status.json", json.dumps({
        "site": site_key,
        "ok": ok,
        "checked_at": now,
        "last_error": error,
        "new_posts": new_posts,
    }, ensure_ascii=False))
    state = "OK" if ok else "FAILED"
    detail = f" ({error})" if error else ""
    print(f"[status] {site_key}: blog {state}{detail}, +{new_posts} post(s)")


def norm_name(s: str) -> str:
    # sites mix romaji and kanji; also normalize the 﨑/崎 variant (川﨑/山﨑)
    return s.replace("_", " ").replace("﨑", "崎").replace(" ", "").casefold()


def nogi_official_members() -> dict[str, dict]:
    """code (== member_uuid) -> {name, img} from the official site's public
    JSONP — blog-members returns romaji for nogizaka, and the archive dirs
    should be kanji like the messages tree. img is the official portrait,
    the filter sheet's chip face (public CDN, covers graduated members)."""
    try:
        raw = fetch("https://www.nogizaka46.com/s/n46/api/list/member?callback=res")
        data = json.loads(re.search(r"res\((.*)\)\s*;?\s*$", raw.decode("utf-8", "replace"), re.S).group(1))["data"]
        return {str(x["code"]): {"name": x["name"], "img": x.get("img")}
                for x in data if x.get("name")}
    except Exception as e:
        print(f"  [names] official JSONP unavailable ({e}) — romaji dirs will be used")
        return {}


def saku_official_images() -> dict[str, str]:
    """member_uuid -> official portrait, scraped off the members search page —
    sakurazaka's official site has no JSON API at all; the page pairs each
    artist link (artist/<id>, and the id == member_uuid) with its img. No
    URL means the member has no portrait (graduated members aren't listed)."""
    try:
        page = fetch("https://www.sakurazaka46.com/s/s46/search/artist").decode("utf-8", "replace")
    except Exception as e:
        print(f"  [imgs] sakurazaka member page unavailable ({e})")
        return {}
    out = {}
    for m in re.finditer(r'artist/(\d+)\?[\s\S]{0,600}?<img[^>]*src="([^"]*)"', page):
        url = m.group(2)
        out[m.group(1)] = ("https://www.sakurazaka46.com" + url) if url.startswith("/") else url
    return out


def load_members(site_key: str, site: dict, gens: dict) -> dict[str, dict]:
    """name key (romaji or japanese, normalized) -> {member_uuid, group_id};
    cached so later runs work without a token"""
    cache = site["members_cache"]
    try:
        if "members_url" in site:
            # official-site JSONP: plain JSON despite the callback param —
            # {"member": [{"id", "name" (kanji, space-separated), "image_src"}]}
            members = fetch_json(site["members_url"]).get("member") or []
        else:
            members = api_get(site, "/blog-members")
        atomic_write(cache, json.dumps(members, ensure_ascii=False))
        print(f"  [members] {len(members)} from API (cached to {cache.name})")
    except Exception as e:
        if not cache.exists():
            raise SystemExit(f"  [members] no token and no cache ({e}) — run once with a valid token")
        members = json.loads(cache.read_text())
        print(f"  [members] API unavailable ({e}) — using cached {len(members)}")
    official = nogi_official_members() if site_key == "nogizaka46" else {}
    jp_names = {u: v["name"] for u, v in official.items()}
    saku_imgs = saku_official_images() if site_key == "sakurazaka46" else {}
    out = {}
    for m in members:
        uuid = str(m.get("member_uuid") or m["id"])
        # relay accounts (期生リレー: rotating authors, one shared diary) are
        # not real members and default to out of scope — unless the generation
        # map opts the account in (relay: true); older relays stay stale
        relay_name = (gens.get(site_key, {}).get(uuid) or {}).get("relay") \
            and (gens.get(site_key, {}).get(uuid) or {}).get("name")
        if (m.get("name") or "").endswith("リレー") and not relay_name:
            continue  # relay accounts, not real members
        display = relay_name or jp_names.get(uuid) or m.get("name") or uuid
        if site_key == "hinatazaka46" and uuid == "00":
            # group account (日向坂46) = the mascot's blog, ポカ 公式ブログ
            # (https://www.hinatazaka46.com/s/official/diary/member/list
            # ?ima=0000&ct=000) — archived like a member; its diary API id
            # is "000", not "00"
            m["name"] = display = "ポカ"
        # the official portrait for the chip mirror: the JSONP/scrape cover all
        # sites; hinatazaka's member source IS the official JSONP (image_src)
        img = (official.get(uuid) or {}).get("img") or saku_imgs.get(uuid) \
            or (m.get("image_src") if site_key == "hinatazaka46" else None)
        if site_key == "hinatazaka46" and uuid == "00":
            # the JSONP's image_src for the group account is a 400x320 logo;
            # the mascot's real square portrait lives on the same CDN under
            # its own path. The site's ポカ page is an SPA that 404s to plain
            # fetches, so the URL (found once via the browser) is pinned here
            # — the size in the filename is manipulable like every other
            # hinata image, and the standard bump serves the full 774x774
            img = ("https://cdn.hinatazaka46.com/images/14/488/"
                   "e31f813b44fc08051c4c8bbfeec17/400_320_102400.jpg")
        out[norm_name(m.get("name") or "")] = {
            "uuid": uuid, "blog_id": m.get("id"), "group_id": m.get("group_id"),
            "name": m.get("name"), "display": display, "img": img,
        }
    return out


def member_url(site: dict, uuid: str, count: int, start: int) -> str:
    if site.get("api"):  # message-app sites: refresh the template from the API
        try:
            src = api_get(site, "/blog-sources?organization_id=1")
            if isinstance(src, list) and src:
                site["member_url"] = src[0].get("member_url") or site["member_url"]
        except Exception:
            pass  # fall back to the known template
    uuid = site.get("diary_id_map", {}).get(uuid, uuid)
    return (site["member_url"].replace("${member_id}", uuid)
            .replace("${count}", str(count)).replace("${start}", str(start)))


def local_image_name(eid: str, base: str) -> str:
    """<eid>_<base>, but hashed when the name would blow past the 255-byte
    filename limit (hinatazaka posts embed percent-encoded Japanese banner
    names that decode to ~300 chars — stat/write fails on the Windows drive
    and WSL /mnt/c alike). Same URL -> same name, so dedup still works."""
    name = f"{eid}_{base}"
    if len(name.encode()) > 240:
        stem, dot, ext = base.rpartition(".")
        digest = hashlib.sha1(base.encode()).hexdigest()[:16]
        name = f"{eid}_{digest}{dot}{ext}"
    return name


def download_images(member_dir: Path, eid: str, content: str,
                    thumbnail: str) -> tuple[str, list[str], str | None]:
    """download content <img> + thumbnail; rewrite HTML to local files/ paths

    Local filenames are prefixed with the entry id: the official CDNs do NOT
    give every image a unique basename (old nogizaka posts use 0000.jpeg,
    0001.jpeg, … inside a per-post directory), so caching by bare basename
    made every colliding post silently display the first post's images.
    """
    files_dir = member_dir / "files"
    files_dir.mkdir(parents=True, exist_ok=True)
    saved = []
    thumb_local: str | None = None

    def local_name(url: str) -> str | None:
        base = url.split("?")[0].rstrip("/").rsplit("/", 1)[-1]
        if not base or "." not in base:
            return None
        name = local_image_name(eid, base)
        dest = files_dir / name
        for attempt in (1, 2, 3):  # WSL/office networks flake; retry a bit
            if dest.exists():
                return name
            try:
                dest.write_bytes(fetch(url, timeout=60))
                saved.append(name)
                return name
            except Exception as e:
                if attempt == 3:
                    print(f"    [img] skip {base}: {e}")
                    return None
                time.sleep(2 * attempt)

    mapping: dict[str, str] = {}

    def repl(m: re.Match) -> str:
        url = html.unescape(m.group(2))
        n = local_name(url)
        if n:
            mapping[m.group(2)] = f"files/{n}"
            return m.group(1) + f"files/{n}" + m.group(3)
        return m.group(0)

    content = re.sub(r'(src\s*=\s*["\'])([^"\']+)(["\'])', repl, content or "")

    # Thumbnail: prefer the post's own first content image — the API's
    # listing thumbnail is a 160x160 square that looks blurry on cards
    # next to the full-res body images. Fall back to the listing thumb
    # only for posts whose body carries no images at all.
    first = re.search(r'src="(files/[^"]+)"', content)
    if first:
        thumb_local = first.group(1)
    elif thumbnail:
        n = local_name(thumbnail)  # ensure the thumb is archived too
        # store with the files/ prefix — blogMedia()/build-index join the
        # thumbnail onto …/blog/ directly, same as content <img> refs
        thumb_local = f"files/{n}" if n else None
    return content, saved, thumb_local


def _image_size(data: bytes) -> tuple[int, int] | None:
    """(w, h) straight from the image header — JPEG SOF0/2 markers or the
    PNG IHDR; no decoder dependency."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) > 24:
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
        if 0xD8 <= marker <= 0xD9 or marker == 0x01:
            i += 2
            continue
        i += 2 + int.from_bytes(data[i + 2:i + 4], "big")
    return None


def grab_single(site_key: str, key: str, url: str | None, name: str | None = None) -> bool:
    """mirror the member's official portrait under blogs/<key>/single — the
    filter sheet's chip face for members the messages tree can't cover (no
    subscription, graduated). False = skipped/unchanged.

    Dedup is by the upstream file name recorded in _source.json — the stored
    file's name can't serve (saku/hinata portraits get their <w>_<h> prefix
    rewritten to the SERVED image's real size, which the CDN decides at
    request time; hinata's 800x1360 request comes back 640x640)."""
    if not url:
        return False
    # third-party URLs don't end in a usable file name (fandom's .../revision/
    # latest) — the caller names the file from the source page's image field
    base = name or url.split("?")[0].rsplit("/", 1)[-1]
    if not base:
        return False
    dest_dir = BLOGS / site_key / "blogs" / key / "single"
    marker = dest_dir / "_source.json"
    try:
        if json.loads(marker.read_text()) == base and dest_dir.exists() \
                and any(f.suffix.lower() in (".jpg", ".jpeg", ".png", ".gif", ".webp")
                        for f in dest_dir.iterdir()):
            return False
    except (OSError, ValueError):
        pass
    try:
        # the sakura/hinata CDNs size their images in the filename (400_320 =
        # listing thumb) — the same path serves the full-size portrait under
        # a bigger <w>_<h> (~8x the pixels, what the chips downscale from)
        fetch_url = url.split("?")[0]
        if re.fullmatch(r"\d+_\d+_102400\.jpg", base):
            fetch_url = re.sub(r"/\d+_\d+_102400\.jpg$", "/800_1360_102400.jpg", fetch_url)
        else:
            fetch_url = url   # third-party URLs may carry format/content hints
        data = fetch(fetch_url, headers={"Accept": "image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5"})
        # name by what actually landed: the image header carries the real
        # dimensions (the CDN may ignore the requested size entirely)
        size = _image_size(data)
        name = base if not size else re.sub(r"^\d+_\d+_", f"{size[0]}_{size[1]}_", base)
        dest = dest_dir / name
        dest_dir.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(dest)
        atomic_write(marker, json.dumps(base))
        # the variant filename changes with every size upgrade — drop whatever
        # an older sync left so the dir holds exactly one portrait (+ marker)
        for old in dest_dir.iterdir():
            if old != dest and old.is_file() and not old.name.startswith("_"):
                old.unlink()
        return True
    except Exception as e:
        print(f"    single: {base}: {e}")
        return False


WIKI_API = "https://akb48.fandom.com/api.php"
# the fan wiki covers every sakamichi group; keyed per site for future gaps
WIKI_GROUPS = {
    "nogizaka46": "Nogizaka46",
    "sakurazaka46": "Sakurazaka46",
    "hinatazaka46": "Hinatazaka46",
}
WIKI_PAGES = {
    "nogizaka46": "Nogizaka46 Members",
    "sakurazaka46": "Sakurazaka46 Members",
    "hinatazaka46": "Hinatazaka46 Members",
}


def _wiki_file_url(fname: str) -> str | None:
    """full-res original of a fandom file — imageinfo gives the canonical
    static URL; format=original defeats static.wikia's webp negotiation"""
    try:
        j = fetch_json(f"{WIKI_API}?action=query&format=json&formatversion=2"
                       f"&prop=imageinfo&iiprop=url&titles=File:{urllib.parse.quote(fname)}")
        url = j.get("query", {}).get("pages", [{}])[0].get("imageinfo", [{}])[0].get("url")
        return url + ("&format=original" if "?" in url else "?format=original") if url else None
    except Exception as e:
        print(f"    wiki file {fname}: {e}")
        return None


def _last_group_profile(content: str, group: str) -> str:
    """file name of the member's newest profile image for <group> in the
    page's Profile Images gallery. The infobox lead image can't be trusted
    for graduates — it often shows them at their post-group agency (宮田
    愛萌's is a Farm.inc shot) — while the gallery lists the group-era
    profiles newest-first, so its first entry under the group header is the
    last one from their time in the group. The tabber label varies
    ("Profile Image=" / "Profile Images=")."""
    # two layouts: a <tabber> labeled "Profile Image(s)=" (group sections as
    # ";Sakurazaka46" lines), or plain headings "==Gallery== / === Nogizaka46
    # === / <gallery>" (北川 悠理's page has no tabber at all)
    m = re.search(r"Profile Image[s]?=(.*?)(?=$)", content, re.S)
    if m:
        seg = m.group(1)[:max(m.end(1), 0)]
        cut = seg.find("|-|")   # next tabber tab
        if cut > 0:
            seg = seg[:cut]
        gm = re.search(rf";\s*{group}\s*$", seg, re.M)
        if gm:
            rest = seg[gm.end():]
            nxt = re.search(r"\n;\s*\w", rest)
            if nxt:
                rest = rest[:nxt.start()]
        else:
            rest = seg   # pre-transfer graduates: no group section, first gallery
    else:
        hm = re.search(rf"={2,4}\s*{group}\s*={2,4}", content)
        if hm:
            rest = content[hm.end():]
        else:
            g = re.search(r"=+\s*Gallery\s*=+", content)
            rest = content[g.end():] if g else content
    fm = re.search(r"^\s*([^\n|]+?\.(?:jpe?g|png|gif|webp))\s*\|", rest, re.M | re.I)
    return fm.group(1).strip().replace(" ", "_") if fm else ""


WIKI_CACHE_VERSION = 2
WIKI_MONTHS = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
    "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}


def _strip_comments_refs(value: str) -> str:
    s = re.sub(r"<!--.*?-->", "", str(value or ""), flags=re.S)
    s = re.sub(r"<ref\b[^>]*?/>", "", s, flags=re.I)
    s = re.sub(r"<ref\b[^>]*>.*?</ref>", "", s, flags=re.S | re.I)
    return s


def _link_labels(value: str) -> str:
    s = re.sub(r"\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", str(value or ""))
    s = re.sub(r"\[\[([^\]]+)\]\]", r"\1", s)
    s = re.sub(r"\[https?://[^\s\]]+\s+([^\]]+)\]", r"\1", s)
    s = re.sub(r"\[https?://[^\]]+\]", "", s)
    return s


def _strip_templates(value: str) -> str:
    """Remove simple {{templates}} (one level); used after specific template
    handling so leftover formatting markup doesn't leak into fact strings."""
    s = str(value or "")
    prev = None
    while prev != s:
        prev = s
        s = re.sub(r"\{\{[^{}]*\}\}", "", s)
    return s


def _plain_markup(value: str) -> str:
    s = _strip_comments_refs(value)
    s = re.sub(r"<br\s*/?>", " / ", s, flags=re.I)
    s = _link_labels(s)
    s = _strip_templates(s)
    s = re.sub(r"<[^>]+>", "", s)
    s = s.replace("'''", "").replace("''", "")
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s)
    return s.strip(" /,;")


def _extract_infobox(content: str) -> str:
    m = re.search(r"\{\{\s*Member\s+infobox\b", content or "", re.I)
    if not m:
        return ""
    i = m.start()
    depth = 0
    j = i
    while j < len(content):
        if content.startswith("{{", j):
            depth += 1
            j += 2
            continue
        if content.startswith("}}", j):
            depth -= 1
            j += 2
            if depth == 0:
                return content[i + 2:j - 2]
            continue
        j += 1
    return content[i + 2:]  # unbalanced/malformed infobox: parse what is there


def _split_top_level(value: str, sep: str = "|") -> list[str]:
    out, buf = [], []
    i = 0
    tdepth = ldepth = 0
    while i < len(value):
        if value.startswith("{{", i):
            tdepth += 1
            buf.append("{{")
            i += 2
            continue
        if value.startswith("}}", i):
            tdepth = max(0, tdepth - 1)
            buf.append("}}")
            i += 2
            continue
        if value.startswith("[[", i):
            ldepth += 1
            buf.append("[[")
            i += 2
            continue
        if value.startswith("]]", i):
            ldepth = max(0, ldepth - 1)
            buf.append("]]")
            i += 2
            continue
        c = value[i]
        if c == sep and tdepth == 0 and ldepth == 0:
            out.append("".join(buf))
            buf = []
            i += 1
            continue
        buf.append(c)
        i += 1
    out.append("".join(buf))
    return out


def _infobox_params(content: str) -> dict[str, str]:
    body = _extract_infobox(content)
    if not body:
        return {}
    params: dict[str, str] = {}
    parts = _split_top_level(body)
    # parts[0] is the template name + preamble; the remaining segments are
    # top-level "| key = value" entries. A malformed line with an embedded
    # "|key =" (seen on real pages) becomes its own parameter instead of
    # corrupting the previous field's value.
    for seg in parts[1:]:
        if "=" not in seg:
            continue
        k, v = seg.split("=", 1)
        key = re.sub(r"<!--.*?-->", "", k, flags=re.S).strip().lower()
        if key and key not in params:
            params[key] = v.strip()
    return params


def _parse_date(value: str | None) -> str | None:
    if not value:
        return None
    raw = _strip_comments_refs(value)
    m = re.search(
        r"\{\{\s*(?:birth\s*date\s*and\s*age|birthday|birth\s*date)\s*\|\s*(\d{4})\s*\|\s*(\d{1,2})\s*\|\s*(\d{1,2})",
        raw, re.I,
    )
    if m:
        y, mo, d = map(int, m.groups())
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    plain = _plain_markup(raw)
    m = re.search(r"^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})", plain)
    if m:
        mo = WIKI_MONTHS.get(m.group(1).lower())
        if mo:
            return f"{int(m.group(3)):04d}-{mo:02d}-{int(m.group(2)):02d}"
    m = re.search(r"^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", plain)
    if m:
        mo = WIKI_MONTHS.get(m.group(2).lower())
        if mo:
            return f"{int(m.group(3)):04d}-{mo:02d}-{int(m.group(1)):02d}"
    m = re.search(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})", plain)
    if m:
        y, mo, d = map(int, m.groups())
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return None


def _clean_place(value: str) -> str | None:
    if not value:
        return None

    def repl(m):
        args = [a.strip() for a in m.group(1).split("|") if a.strip() and "=" not in a]
        return ", ".join(args)

    s = re.sub(r"\{\{\s*residence2?\s*\|([^{}]*)\}\}", repl, value, flags=re.I)
    s = _plain_markup(s)
    s = re.sub(r"\s*,\s*", ", ", s)
    s = re.sub(r"(?:,\s*){2,}", ", ", s).strip(" ,")
    return s or None


def _parse_height(value: str | None) -> int | float | None:
    if not value:
        return None
    raw = str(value)
    m = re.search(r"\{\{\s*height\s*\|\s*([0-9]+(?:\.[0-9]+)?)", raw, re.I)
    if not m:
        m = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*cm", raw, re.I)
    if not m:
        return None
    try:
        val = float(m.group(1))
    except ValueError:
        return None
    if not (50 <= val <= 250):
        return None
    return int(val) if val.is_integer() else round(val, 1)


def _clean_list(value: str | None) -> list[str]:
    if not value:
        return []
    out: list[str] = []
    for piece in re.split(r"<br\s*/?>|\n", value, flags=re.I):
        clean = _plain_markup(piece)
        if clean and clean not in out:
            out.append(clean)
    return out


def _parse_nicknames(value: str | None) -> list[str]:
    if not value:
        return []
    out: list[str] = []
    for piece in re.split(r"<br\s*/?>|\n", value, flags=re.I):
        piece = piece.strip()
        if not piece:
            continue
        found = False
        for m in re.finditer(r"\{\{\s*nihongo\s*\|\s*([^|}]+)", piece, re.I):
            found = True
            name = _plain_markup(m.group(1))
            if name and name not in out:
                out.append(name)
        if found:
            continue
        clean = _plain_markup(piece)
        # plain nickname lists often carry kana in parentheses: "Manatsu (まなつ)"
        clean = re.sub(r"\s*[（(][^)）]*[\u3040-\u30ff\u4e00-\u9fff][^)）]*[)）]", "", clean).strip()
        if clean and clean not in out:
            out.append(clean)
    return out


def _parse_active(value: str | None) -> dict:
    out: dict = {}
    if not value:
        return out
    raw = _strip_comments_refs(value)
    joined = None
    m = re.search(r"\{\{\s*AgeinYMD\s*\|([^}]*)\}\}", raw, re.I)
    if m:
        args = [a.strip() for a in m.group(1).split("|")]
        if len(args) >= 3 and all(a.isdigit() for a in args[:3]):
            y, mo, d = int(args[0]), int(args[1]), int(args[2])
            if 1 <= mo <= 12 and 1 <= d <= 31:
                joined = f"{y:04d}-{mo:02d}-{d:02d}"
    plain = _plain_markup(re.sub(r"\{\{.*?\}\}", "", raw, flags=re.S))
    ym = re.search(r"(\d{4})\s*[-–—~]\s*(\d{4}|present|now|current)", plain, re.I)
    years = {}
    if ym:
        years["start"] = int(ym.group(1))
        end = ym.group(2).lower()
        years["end"] = None if end in ("present", "now", "current") else int(end)
    if joined:
        out["joined"] = joined
        if "start" not in years:
            years["start"] = int(joined[:4])
    if years:
        out["active_years"] = years
    return out


def _parse_singles_a_sides(content: str) -> list[dict]:
    out: list[dict] = []
    lines = (content or "").split("\n")
    in_participation = False
    in_asides = False
    for line in lines:
        hm = re.match(r"^(={2,4})\s*(.*?)\s*\1\s*$", line)
        if hm:
            level = len(hm.group(1))
            title = hm.group(2).strip()
            if level == 2:
                in_participation = bool(re.fullmatch(r"Singles?\s+Participation", title, re.I))
                in_asides = False
            elif level == 3 and in_participation:
                in_asides = bool(re.search(r"\bA[\s-]?Sides\b", title, re.I))
            elif level <= 3:
                in_asides = False
            continue
        if not in_asides:
            continue
        text = line.strip()
        if not text.startswith("*"):
            continue
        text = text.lstrip("*").strip()
        if not text:
            continue
        lm = re.search(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]", text)
        if lm:
            title = (lm.group(2) or lm.group(1)).strip()
        else:
            title = re.split(r"<small|\s*\(", text, maxsplit=1, flags=re.I)[0].strip()
        title = _plain_markup(title)
        if not title:
            continue
        role_raw = None
        sm = re.search(r"<small>\s*(.*?)\s*</small>", text, re.I | re.S)
        if sm:
            role_raw = sm.group(1)
        else:
            pm = re.search(r"\(([^()]*)\)\s*$", _strip_comments_refs(text))
            if pm and re.search(r"center|fukujin|senbatsu|selected", pm.group(1), re.I):
                role_raw = pm.group(1)
        role = _plain_markup(role_raw) if role_raw else None
        while role and role.startswith("(") and role.endswith(")"):
            role = role[1:-1].strip()
        if role == "":
            role = None
        if any(x["title"] == title for x in out):
            continue
        out.append({"title": title, "role": role})
    return out


def parse_member_facts(content: str) -> dict:
    """Parse the frozen v1 career-facts fields out of a member's wikitext
    (infobox + Singles Participation A-Sides). Missing/unparseable fields are
    omitted rather than placeholder-filled; malformed lines are tolerated."""
    params = _infobox_params(content)
    facts: dict = {}
    bd = _parse_date(params.get("birthdate"))
    if bd:
        facts["birthdate"] = bd
    bp = _clean_place(params.get("birthplace"))
    if bp:
        facts["birthplace"] = bp
    ht = _clean_place(params.get("hometown"))
    if ht:
        facts["hometown"] = ht
    bt = _plain_markup(params.get("bloodtype")).upper().replace(" ", "")
    if bt in ("A", "B", "O", "AB"):
        facts["blood_type"] = bt
    height = _parse_height(params.get("height"))
    if height is not None:
        facts["height_cm"] = height
    gen = _plain_markup(params.get("generation"))
    if gen:
        facts["generation"] = gen
    active = _parse_active(params.get("active"))
    if active.get("joined"):
        facts["joined"] = active["joined"]
    if active.get("active_years"):
        facts["active_years"] = active["active_years"]
    grad = _parse_date(params.get("graduate"))
    if grad:
        facts["graduated"] = grad
    teams = _clean_list(params.get("team"))
    if teams:
        facts["teams"] = teams
    groups = _clean_list(params.get("acts"))
    if groups:
        facts["groups"] = groups
    agency = _plain_markup(params.get("agency"))
    if agency and agency not in ("**", "-", "Unknown"):
        facts["agency"] = agency
    nicknames = _parse_nicknames(params.get("nickname"))
    if nicknames:
        facts["nicknames"] = nicknames
    singles = _parse_singles_a_sides(content)
    if singles:
        facts["singles_a_sides"] = singles
    return facts


def wiki_member_index(site_key: str, refresh: bool = False) -> dict[str, dict]:
    """romaji wiki page title -> {jp, img, group_img, rev, facts} for every
    member the fan wiki's roster page lists (graduated included). One crawl,
    cached to logs/wiki-members-<site>.json (v2 sentinel + facts; old caches
    recrawl once). Steady-state syncs never touch the wiki unless the cache is
    deleted or refresh=True (--refresh-wiki)."""
    cache = LOGS / f"wiki-members-{site_key}.json"
    if cache.exists() and not refresh:
        try:
            data = json.loads(cache.read_text())
            if isinstance(data, dict) and isinstance(data.get("_meta"), dict) and data["_meta"].get("v") == WIKI_CACHE_VERSION:
                data.pop("_meta", None)
                return data
        except (ValueError, OSError):
            pass
    page = WIKI_PAGES.get(site_key)
    if not page:
        return {}
    try:
        wikitext = fetch_json(f"{WIKI_API}?action=parse&page={urllib.parse.quote(page)}"
                              "&format=json&prop=wikitext")["parse"]["wikitext"]["*"]
    except Exception as e:
        print(f"  [wiki] roster page unavailable: {e}")
        return {}
    # the roster lines ("Members (n): ...", "Now Graduated ...", "Still part
    # of ...") name only members — other wiki links live elsewhere
    titles: list[str] = []
    for line in wikitext.split("\n"):
        if not re.search(r"Members? \(\d+\):|Now Graduated|Still part of", line):
            continue
        for m in re.finditer(r"\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]", line):
            t = m.group(1).strip()
            if t and t not in titles and not re.fullmatch(r"Sakurazaka46|Keyakizaka46|Sakamichi Kenshusei", t):
                titles.append(t)
    # batch the member pages: the infobox jpname maps romaji back to the
    # kanji name the blog roster uses; ids carry the revision for facts hashing
    out: dict[str, dict] = {}
    for i in range(0, len(titles), 10):
        batch = titles[i:i + 10]
        try:
            j = fetch_json(f"{WIKI_API}?action=query&format=json&formatversion=2&prop=revisions"
                           f"&rvprop=content|ids&rvslots=main&titles={urllib.parse.quote('|'.join(batch))}")
        except Exception as e:
            print(f"  [wiki] batch unavailable: {e}")
            continue
        for page_j in j.get("query", {}).get("pages", []):
            title = page_j.get("title", "")
            content = ""
            revid = None
            for rev in page_j.get("revisions", []):
                revid = rev.get("revid")
                slots = rev.get("slots", {})
                main = slots.get("main", {})
                content = main.get("content", main.get("*", ""))
            m = re.search(r"\|\s*jpname\s*=\s*([^\n]+)", content)
            if not m:
                continue
            # fandom writes the reading template as {{kana|…}} or {{Kana|…}}
            jp = re.sub(r"\{\{[Kk]ana\|([^|}]+)\|[^}]*\}\}", r"\1", m.group(1)).strip()
            img_m = re.search(r"\|\s*image\s*=\s*([^\n|]+)", content)
            out[title] = {
                "jp": jp,
                "img": img_m.group(1).strip().replace(" ", "_") if img_m else "",
                "group_img": _last_group_profile(content, WIKI_GROUPS.get(site_key, "")),
                "rev": revid,
                "facts": parse_member_facts(content),
            }
        time.sleep(SLEEP)
    if out:
        cache.parent.mkdir(parents=True, exist_ok=True)
        doc = {
            "_meta": {
                "v": WIKI_CACHE_VERSION,
                "refreshed_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            },
            **out,
        }
        cache.write_text(json.dumps(doc, ensure_ascii=False, indent=1))
    return out


def sync_singles(site_key: str, members: dict[str, dict], refresh_wiki: bool = False) -> int:
    """portrait pass over the whole member list — skipped members included,
    their future chips still want a face. Runs on every blog sync; the dedup
    makes a steady-state pass two GETs per site (JSONP/scrape only)."""
    # members archived before their graduation (or before leaving the API's
    # current roster) have no roster entry but their blog dirs — and their
    # chips — are still live: pick their display names out of _blogs.json
    extra: dict[str, dict] = {}
    roster_norms = {norm_name(i["display"]) for i in members.values()}
    root = BLOGS / site_key / "blogs"
    if root.exists():
        for d in root.iterdir():
            state_file = d / "blog" / "_blogs.json"
            if not state_file.exists():
                continue
            try:
                name = json.loads(state_file.read_text()).get("member")
            except (OSError, ValueError):
                continue
            if name and norm_name(name) not in roster_norms and d.name not in extra:
                extra[d.name] = {"display": name, "key": d.name, "img": None}
        if extra:
            print(f"  [singles] +{len(extra)} archived member(s) not in the roster")
    members = {**members, **extra}
    got = 0
    for info in members.values():
        # extras carry their blog dir's key (roster members key off display)
        key = info.get("key") or info["display"].replace(" ", "_")
        if grab_single(site_key, key, info.get("img")):
            got += 1
            time.sleep(SLEEP)
    # official sources don't cover everyone — the saku artist page's regex
    # misses its graduated entries, hinata's JSONP ships no image_src for
    # graduates, and a handful of nogi graduates' img fields fail too. The
    # fan wiki fills every gap, matched back to the roster through the
    # infobox's jpname
    def _has_portrait(k: str) -> bool:
        try:
            d = BLOGS / site_key / "blogs" / k / "single"
            return any(not f.name.startswith("_")
                       and f.suffix.lower() in (".jpg", ".jpeg", ".png", ".gif", ".webp")
                       for f in d.iterdir())
        except OSError:
            return False

    missing = [i for i in members.values()
               if not _has_portrait(i.get("key") or i["display"].replace(" ", "_"))]
    wiki = wiki_member_index(site_key, refresh=refresh_wiki)
    if wiki:
        by_jp = {norm_name(v["jp"]): romaji for romaji, v in wiki.items() if v.get("jp")}
        unmatched = []
        for info in missing:
            key = info.get("key") or info["display"].replace(" ", "_")
            romaji = by_jp.get(norm_name(info["display"]))
            if not romaji:
                unmatched.append(info)
                continue
            # prefer the gallery's last group profile over the infobox lead
            # image — for graduates the lead often shows the post-group agency
            fname = wiki[romaji].get("group_img") or wiki[romaji].get("img")
            if not fname:
                unmatched.append(info)
                continue
            src = _wiki_file_url(fname)
            if src and grab_single(site_key, key, src, name=fname):
                got += 1
                time.sleep(SLEEP)
        if unmatched:
            print(f"    [wiki] no portrait source for: {', '.join(i['display'] for i in unmatched)}")
            # nogi shows its relay/ops accounts (期生リレー, 運営スタッフ,
            # 研究生) a placeholder icon on the official blog list — mirror
            # it for them HERE, after the wiki had its chance, so real
            # members with a failing img field still resolve through the
            # wiki instead of being painted with the placeholder
            if site_key == "nogizaka46":
                for info in unmatched:
                    if grab_single(site_key, info.get("key") or info["display"].replace(" ", "_"),
                                   "https://www.nogizaka46.com/files/46/assets/img/blog/none.png"):
                        got += 1
                        time.sleep(SLEEP)
        # portraits already sourced from the wiki's infobox may show a
        # graduated member at their post-group agency — refresh them with the
        # gallery's last group profile when the two differ (the _source marker
        # holds the infobox file name exactly when the wiki sourced it)
        for info in members.values():
            key = info.get("key") or info["display"].replace(" ", "_")
            romaji = by_jp.get(norm_name(info["display"]))
            wiki_e = wiki.get(romaji) if romaji else None
            if not wiki_e or not wiki_e.get("group_img"):
                continue
            try:
                marker = json.loads((BLOGS / site_key / "blogs" / key / "single"
                                     / "_source.json").read_text())
            except (OSError, ValueError):
                continue
            g_img = wiki_e["group_img"]
            if marker == wiki_e.get("img") and g_img != marker:
                src = _wiki_file_url(g_img)
                if src and grab_single(site_key, key, src, name=g_img):
                    got += 1
                    time.sleep(SLEEP)
    return got


def grab_member(site_key: str, site: dict, members: dict[str, dict],
                member_key: str, info: dict, only_new: bool = True) -> None:
    print(f"  {member_key}: blog member {info['name']} (uuid {info['uuid']})")
    member_dir = BLOGS / site_key / "blogs" / member_key / "blog"
    state_file = member_dir / "_blogs.json"
    state = {"site": site_key, "member": info.get("display") or member_key,
             "member_uuid": info["uuid"], "updated": None, "entries": []}
    if state_file.exists():
        try:
            state = json.loads(state_file.read_text())
        except Exception:
            pass
    known = {str(e["id"]) for e in state["entries"]}
    if only_new and known:
        print(f"  {member_key}: {len(known)} archived, checking for new…")

    entries: dict[str, dict] = {str(e["id"]): e for e in state["entries"]}
    start, new_total = 0, 0
    while True:
        url = member_url(site, info["uuid"], PAGE, start)
        try:
            data = fetch_json(url)
        except Exception as e:
            print(f"  {member_key}: diary fetch failed ({e})")
            return -1
        items = data.get("blog") or []
        if not items:
            break
        new_here, saved = 0, []
        for it in items:
            eid = str(it.get("id"))
            if eid in known and only_new:
                continue
            content, saved, thumb = download_images(
                member_dir, eid, it.get("content") or "", it.get("thumbnail") or "")
            entries[eid] = {
                "id": it.get("id"),
                "title": it.get("title"),
                "creator": it.get("creator"),
                "at": it.get("pubdate"),
                "link": it.get("link"),
                "thumbnail": thumb,
                "content": content,
                "fetched": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            known.add(eid)
            new_here += 1
        new_total += new_here
        print(f"    page st={start}: {len(items)} entries, {new_here} new, {len(saved)} images")
        # stop when a full page yields nothing new (we've reached the archive) —
        # or when the page is short (last page)
        if only_new and new_here == 0:
            break
        if len(items) < PAGE:
            break
        start += PAGE
        time.sleep(SLEEP)

    if new_total:
        ordered = sorted(entries.values(), key=lambda e: e.get("at") or "")
        state["entries"] = ordered
        state["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        atomic_write(state_file, json.dumps(state, ensure_ascii=False, indent=1))
        print(f"  {member_key}: +{new_total} -> {len(ordered)} total (blog/_blogs.json)")
    else:
        print(f"  {member_key}: up to date")
    return new_total


def main() -> None:
    only = None
    if "--member" in sys.argv:
        only = sys.argv[sys.argv.index("--member") + 1]
    full = "--full" in sys.argv
    grab_all = "--all" in sys.argv
    relays = "--relays" in sys.argv   # one-off: include relay diaries (backfill-only)
    singles_only = "--singles-only" in sys.argv  # backfill the portrait mirror, no blogs
    refresh_wiki = "--refresh-wiki" in sys.argv  # recrawl the fan-wiki facts/portrait cache (v2)
    site_filter = None
    if "--site" in sys.argv:
        site_filter = sys.argv[sys.argv.index("--site") + 1]
        if site_filter not in SITES:
            raise SystemExit(f"--site must be one of: {', '.join(SITES)}")

    gens = load_generations()
    if grab_all:
        for site_key, site in SITES.items():
            if site_filter and site_key != site_filter:
                continue
            try:
                members = load_members(site_key, site, gens)
            except (SystemExit, Exception) as e:
                print(e)
                record_blog_status(site_key, False, str(e))
                continue
            print(f"=== {site_key}: {len(members)} blog member(s) ===")
            try:
                got = sync_singles(site_key, members, refresh_wiki=refresh_wiki)
            except Exception as e:
                print(f"  [singles] {site_key}: FAILED ({e})")
                record_blog_status(site_key, False, f"portraits: {e}")
                continue
            if got:
                print(f"  [singles] {site_key}: {got} new portrait(s)")
            if singles_only:
                continue  # portrait backfill, not a blog pass — leave status alone
            failed, first_error, new_posts = 0, None, 0
            for info in members.values():
                key = info["display"].replace(" ", "_")
                why = skip_reason(site_key, info["uuid"], key, gens, include_relays=relays)
                if why:
                    print(f"  {key}: skipped ({why})")
                    continue
                try:
                    n = grab_member(site_key, site, members, key, info, only_new=not full)
                    if n < 0:
                        failed += 1
                        first_error = first_error or f"{key}: diary fetch failed"
                    else:
                        new_posts += n
                except Exception as e:
                    failed += 1
                    first_error = first_error or f"{key}: {e}"
                    print(f"  {key}: FAILED ({e}) — continuing")
                time.sleep(SLEEP)
            record_blog_status(site_key, failed == 0, first_error, new_posts)
    else:
        cfg = json.loads(CONFIG.read_text())
        members_cfg = cfg.get("members", {})
        by_site: dict[str, list[str]] = {}
        for name, m in members_cfg.items():
            by_site.setdefault(m.get("site"), []).append(name)

        for site_key, names in by_site.items():
            if only:
                names = [n for n in names if n == only]
                if not names:
                    continue
            site = SITES[site_key]
            print(f"=== {site_key}: {len(names)} member(s) ===")
            try:
                members = load_members(site_key, site, gens)
            except (SystemExit, Exception) as e:
                print(e)
                record_blog_status(site_key, False, str(e))
                continue
            try:
                sync_singles(site_key, members, refresh_wiki=refresh_wiki)
            except Exception as e:
                print(f"  [singles] {site_key}: FAILED ({e})")
                record_blog_status(site_key, False, f"portraits: {e}")
                continue
            if singles_only:
                continue  # portrait backfill, not a blog pass — leave status alone
            failed, first_error, new_posts = 0, None, 0
            for name in names:
                info = members.get(norm_name(members_cfg[name]["roman"])) or members.get(norm_name(name))
                if info is None:
                    print(f"  {name}: no blog member match — skipped")
                    continue
                why = skip_reason(site_key, info["uuid"], name, gens, include_relays=relays)
                if why:
                    print(f"  {name}: skipped ({why})")
                    continue
                try:
                    n = grab_member(site_key, site, members, name, info, only_new=not full)
                    if n < 0:
                        failed += 1
                        first_error = first_error or f"{name}: diary fetch failed"
                    else:
                        new_posts += n
                except Exception as e:
                    failed += 1
                    first_error = first_error or f"{name}: {e}"
                    print(f"  {name}: FAILED ({e}) — continuing")
                time.sleep(SLEEP)
            record_blog_status(site_key, failed == 0, first_error, new_posts)
    print("done.")


if __name__ == "__main__":
    main()
