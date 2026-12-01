#!/usr/bin/env python3
"""tools/split-relay-posts.py — move relay-era posts into the relay archive.

The 期生リレー shared diaries ran during a generation's first year; when a
member graduates, their posts (relay era included) vanish upstream, while
the current members' relay posts survive in the relay account's official
diary API. The sakamichi.co backfills fold a member's relay-era posts into
their OWN blog archive — this tool splits them out per the archive's
layout rule: posts before the generation's individual-blog start date
belong to the relay blog list, everything after stays in the member's
individual list.

    python3 tools/split-relay-posts.py [--dry-run] [--member 松尾_美佑 ...]

For every graduated member of the relay's generation (from
viewer/public/blog-generations.json) — or exactly the members named by
repeatable --member flags (dir keys like 松尾_美佑; needed when the relay
writers are still active or when a gen-wide sweep would overreach) —
entries dated before --cutoff (JST) are moved into
<MEDIA>/<site>/blogs/<relay>/blog/_blogs.json. Entry ids are the official
diary detail ids, so an entry already fetched from the relay API is
skipped — reruns are safe. Referenced images are copied into the relay's
files/ dir (sakamichi.co backfills use unique ULID basenames, so
collisions can't happen); the member's copies stay in place (harmless
orphans, and the member's tree keeps working if a move is ever reverted).

NOT part of the sync loop — run once per relay generation after the relay
API grab (grab-blog.py --all --relays) has created the relay archive.
"""
import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MEDIA = Path(os.environ.get("MEDIA_DIR") or ROOT / "media")
PUB = Path(os.environ.get("PUB_DIR") or ROOT / "viewer" / "public")

args = sys.argv[1:]
dry = "--dry-run" in args


def arg_of(flag, default):
    return args[args.index(flag) + 1] if flag in args else default

SITE = arg_of("--site", "nogizaka46")
RELAY = arg_of("--relay", "4期生リレー")
RELAY_UUID = arg_of("--uuid", "40005")
GEN = arg_of("--gen", "4期生")
# JST; first day of individual blogs
CUTOFF = arg_of("--cutoff", "2020/04/27")


def load_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None


def atomic_write(path: Path, data: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(data, encoding="utf-8")
    tmp.replace(path)


gens = load_json(PUB / "blog-generations.json") or {}
members = gens.get(SITE, {})

# repeatable --member DIRKEY: process only these archive keys (resolved to
# (uuid, display name) through the generations map) instead of the whole
# graduated generation
dirkey_to_uuid = {
    v["name"].replace(" ", "_"): k
    for k, v in members.items()
    if v.get("name") and not v.get("relay")
}
member_keys = [args[i + 1] for i, a in enumerate(args) if a == "--member"]
if member_keys:
    grad = []
    for dk in member_keys:
        uuid = dirkey_to_uuid.get(dk)
        if not uuid:
            sys.exit(f"--member {dk}: not a known {SITE} member in {PUB}/blog-generations.json")
        grad.append((uuid, members[uuid]["name"]))
else:
    grad = sorted(
        (k, v["name"]) for k, v in members.items()
        if v.get("gen") == GEN and v.get("graduated")
    )
if not grad:
    sys.exit(f"no members selected — pass --member or check GEN={GEN!r} in {PUB}/blog-generations.json")

relay_blog = MEDIA / SITE / "blogs" / RELAY / "blog"
relay_state = load_json(relay_blog / "_blogs.json")
if relay_state is None:
    sys.exit(f"{relay_blog}/_blogs.json missing — run grab-blog.py --relays first")
entries = {str(e["id"]): e for e in relay_state["entries"]}
print(f"relay {RELAY} (uuid {RELAY_UUID}): {len(entries)} entries from the API grab")

moved_total = dup_total = 0
for uuid, name in grad:
    key = name.replace(" ", "_")
    member_blog = MEDIA / SITE / "blogs" / key / "blog"
    state = load_json(member_blog / "_blogs.json")
    if state is None:
        print(f"  {key}: no archive yet — skipped (backfill it first if wanted)")
        continue
    es = state.get("entries") or []
    move = [e for e in es if (e.get("at") or "") < CUTOFF]
    if not move:
        print(f"  {key}: {len(es)} entries, none before {CUTOFF} — up to date")
        continue
    files_src = member_blog / "files"
    files_dst = relay_blog / "files"
    fresh = [e for e in move if str(e["id"]) not in entries]
    dups = len(move) - len(fresh)
    copied = 0
    for e in fresh:
        entries[str(e["id"])] = e  # register BEFORE any write so a later
        # member's failure can't lose this one on a rerun
    if not dry:
        files_dst.mkdir(parents=True, exist_ok=True)
        for e in fresh:
            refs = set(re.findall(r'files/([^"\'()\\]+)', e.get("content") or ""))
            if e.get("thumbnail"):
                refs.add(e["thumbnail"].split("/", 1)[-1])
            for f in refs:
                src, dst = files_src / f, files_dst / f
                if src.exists() and not dst.exists():
                    shutil.copy2(src, dst)
                    copied += 1
                elif not src.exists():
                    print(f"    [warn] {key}: missing image files/{f}")
        # drop ALL pre-cutoff entries from the member (moved ones and
        # duplicates alike — they belong to the relay list only)
        moved_ids = {str(e["id"]) for e in move}
        state["entries"] = [e for e in es if str(e["id"]) not in moved_ids]
        state["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        atomic_write(member_blog / "_blogs.json", json.dumps(state, ensure_ascii=False, indent=1))
    moved_total += len(fresh)
    dup_total += dups
    print(f"  {key}: {len(move)}/{len(es)} entries before {CUTOFF} "
          f"({len(fresh)} new to relay, {dups} duplicates), {copied} images copied")

if dry:
    print(f"[dry-run] would move {moved_total} entries into {RELAY} "
          f"({dup_total} duplicates skipped) — rerun without --dry-run")
elif moved_total or dup_total:
    ordered = sorted(entries.values(), key=lambda e: e.get("at") or "")
    relay_state["entries"] = ordered
    relay_state["member"] = relay_state.get("member") or RELAY
    relay_state["member_uuid"] = relay_state.get("member_uuid") or RELAY_UUID
    relay_state["updated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    atomic_write(relay_blog / "_blogs.json", json.dumps(relay_state, ensure_ascii=False, indent=1))
    print(f"[done] {RELAY}: +{moved_total} moved, {dup_total} duplicates skipped "
          f"-> {len(ordered)} total")
else:
    print("nothing to do")
