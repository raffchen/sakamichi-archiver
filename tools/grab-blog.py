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
    req = urllib.request.Request(url, headers=headers or UA)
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


def norm_name(s: str) -> str:
    # sites mix romaji and kanji; also normalize the 﨑/崎 variant (川﨑/山﨑)
    return s.replace("_", " ").replace("﨑", "崎").replace(" ", "").casefold()


def nogi_official_members() -> dict[str, dict]:
    """code (== member_uuid) -> {name, img} from the official site's public
    JSONP — blog-members returns romaji for nogizaka, and the archive dirs
    should be kanji like the messages tree. img is the official portrait,
    the ⚙ chip mirror's face (public CDN, covers graduated members)."""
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
            # group account (日向坂46) = the mascot's blog, ポカ 公式ブログ —
            # archived like a member; its diary API id is "000", not "00"
            m["name"] = display = "ポカ"
        # the official portrait for the chip mirror: the JSONP/scrape cover all
        # sites; hinatazaka's member source IS the official JSONP (image_src)
        img = (official.get(uuid) or {}).get("img") or saku_imgs.get(uuid) \
            or (m.get("image_src") if site_key == "hinatazaka46" else None)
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


def grab_single(site_key: str, key: str, url: str | None) -> bool:
    """mirror the member's official portrait under blogs/<key>/single — the ⚙
    chip's face for members the messages tree can't cover (no subscription,
    graduated). Same-name dedup like grab-media's download, so a sync only
    downloads when the portrait actually changed. False = skipped/unchanged."""
    if not url:
        return False
    base = url.split("?")[0].rsplit("/", 1)[-1]
    if not base:
        return False
    dest = BLOGS / site_key / "blogs" / key / "single" / base
    if dest.exists():
        return False
    try:
        data = fetch(url)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(dest)
        return True
    except Exception as e:
        print(f"    single: {base}: {e}")
        return False


def sync_singles(site_key: str, members: dict[str, dict]) -> int:
    """portrait pass over the whole member list — skipped members included,
    their future chips still want a face. Runs on every blog sync; the dedup
    makes a steady-state pass two GETs per site (JSONP/scrape only)."""
    got = 0
    for info in members.values():
        key = info["display"].replace(" ", "_")
        if grab_single(site_key, key, info.get("img")):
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
            return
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


def main() -> None:
    only = None
    if "--member" in sys.argv:
        only = sys.argv[sys.argv.index("--member") + 1]
    full = "--full" in sys.argv
    grab_all = "--all" in sys.argv
    relays = "--relays" in sys.argv   # one-off: include relay diaries (backfill-only)
    singles_only = "--singles-only" in sys.argv  # backfill the portrait mirror, no blogs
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
            except SystemExit as e:
                print(e)
                continue
            print(f"=== {site_key}: {len(members)} blog member(s) ===")
            got = sync_singles(site_key, members)
            if got:
                print(f"  [singles] {site_key}: {got} new portrait(s)")
            if singles_only:
                continue
            for info in members.values():
                key = info["display"].replace(" ", "_")
                why = skip_reason(site_key, info["uuid"], key, gens, include_relays=relays)
                if why:
                    print(f"  {key}: skipped ({why})")
                    continue
                try:
                    grab_member(site_key, site, members, key, info, only_new=not full)
                except Exception as e:
                    print(f"  {key}: FAILED ({e}) — continuing")
                time.sleep(SLEEP)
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
            except SystemExit as e:
                print(e)
                continue
            sync_singles(site_key, members)
            if singles_only:
                continue
            for name in names:
                info = members.get(norm_name(members_cfg[name]["roman"])) or members.get(norm_name(name))
                if info is None:
                    print(f"  {name}: no blog member match — skipped")
                    continue
                why = skip_reason(site_key, info["uuid"], name, gens, include_relays=relays)
                if why:
                    print(f"  {name}: skipped ({why})")
                    continue
                grab_member(site_key, site, members, name, info, only_new=not full)
                time.sleep(SLEEP)
    print("done.")


if __name__ == "__main__":
    main()
