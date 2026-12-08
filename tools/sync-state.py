#!/usr/bin/env python3
"""tools/sync-state.py — write the syncer's schedule snapshot for the viewer.

The syncer loop (tools/entrypoint.sh) owns the cadence: full Message rounds,
optional probe rounds between them, and the blog pass that piggybacks on a
full round when its own interval is due. This helper turns the loop's
in-memory counters into logs/sync-state.json, which the viewer's /status page
reads to answer "when did each tab last sync, and when is the next one?".

The file is advisory: it carries timestamps, not outcomes. The per-tab
outcome for the last Talk/Blog pass lives in the existing session-status and
blog-status records next to it.

Usage (from entrypoint.sh, after every round and before sleeping):
    python sync-state.py --file "$LOGS_DIR/sync-state.json" \
        --sites "$SYNC_SITES" \
        --full "$FULL_SECS" --probe "$PROBE_SECS" --blog "$BLOG_SECS" \
        --last-full "$last_full" --last-probe "$last_probe" --last-blog "$last_blog"
"""
import argparse
import json
import os
import time
from pathlib import Path


def iso(ts: int) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


def stamp(ts: int) -> str | None:
    """0 = "not yet run" — JSON null, not 1970."""
    return iso(ts) if ts > 0 else None


def secs_arg(value: str) -> int:
    return max(0, int(value or 0))


def schedule(*, full: int, probe: int, blog: int,
             last_full: int, last_probe: int, last_blog: int, now: int) -> dict:
    """The loop's next wake times, derived exactly like entrypoint.sh.

    A due event runs on the loop's next wake, so "next" is the due time,
    clamped to now when the loop is already overdue (a long round can push
    it past its own deadline). Blog only runs during a full round, so its
    next run is the first full-round slot at or after its due time.
    """
    next_full = (last_full + full) if last_full > 0 else now
    next_full = max(next_full, now)  # an overdue round runs on the next wake
    next_probe = None
    if probe > 0:
        next_probe = (last_probe + probe) if last_probe > 0 else now
        next_probe = max(next_probe, now)

    next_blog = None
    if blog > 0:
        due = (last_blog + blog) if last_blog > 0 else now
        if due <= next_full:
            next_blog = next_full
        else:
            # blog runs only during a full round — first full slot after due
            steps = (due - next_full + full - 1) // full
            next_blog = next_full + steps * full

    return {
        "full": iso(next_full),
        "probe": iso(next_probe) if next_probe is not None else None,
        "blog": iso(next_blog) if next_blog is not None else None,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--file", required=True, help="sync-state.json path")
    ap.add_argument("--sites", default="", help="space-separated site keys")
    ap.add_argument("--full", default="0", help="full-round interval, seconds")
    ap.add_argument("--probe", default="0", help="probe interval, seconds (0 = disabled)")
    ap.add_argument("--blog", default="0", help="blog interval, seconds (0 = disabled)")
    ap.add_argument("--last-full", default="0", type=int)
    ap.add_argument("--last-probe", default="0", type=int)
    ap.add_argument("--last-blog", default="0", type=int)
    args = ap.parse_args()

    full = secs_arg(args.full)
    probe = secs_arg(args.probe)
    blog = secs_arg(args.blog)
    now = int(time.time())
    next_ = schedule(
        full=full, probe=probe, blog=blog,
        last_full=args.last_full, last_probe=args.last_probe,
        last_blog=args.last_blog, now=now,
    )
    state = {
        "updated_at": iso(now),
        "sites": [s for s in args.sites.split() if s],
        "intervals": {
            "full": full,
            "probe": probe or None,
            "blog": blog or None,
        },
        "last": {
            "full": stamp(args.last_full),
            "probe": stamp(args.last_probe) if probe else None,
            "blog": stamp(args.last_blog) if blog else None,
        },
        "next": next_,
    }

    path = Path(args.file)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)
    if os.environ.get("SYNC_STATE_VERBOSE"):
        print(f"[syncer] state: next full={next_['full']} probe={next_['probe']} blog={next_['blog']}")


if __name__ == "__main__":
    main()
