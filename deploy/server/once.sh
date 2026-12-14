#!/bin/sh
# Converge this box to origin/main — but only to a commit CI has published
# images for. Runs inside the `deployer` container (deployer-compose.yml):
# loop.sh calls it every POLL_SECONDS, and `./deploy.sh` calls it on demand.
#
# Exit status: 0 = converged / nothing to do, 1 = deploy failed (rolled back).
set -eu

: "${APP_DIR:?set APP_DIR (docs/runbook.md §3.1)}"
: "${REPO:?set REPO}"
: "${IMAGE_BASE:?set IMAGE_BASE}"

PORT="${VIEWER_PORT:-8484}"
# the docker bridge gateway: the viewer port is deliberately not public, and
# 172.17.0.1 is a host address, reachable from the deployer's own bridge too
HEALTH_HOST="${HEALTH_HOST:-172.17.0.1}"
STATE="${STATE_DIR:-/state}"
KEEP_IMAGES="${KEEP_IMAGES:-3}"
# 72 x 5 s = 6 min: a boot build with pending filler work legitimately takes
# minutes; a normal boot answers in seconds
HEALTH_TRIES="${HEALTH_TRIES:-72}"

short() { printf '%.8s' "$1"; }
log() { printf '%s %s\n' "$(date -Is)" "$*"; }
notify() {
    [ -n "${KUMA_PUSH:-}" ] || return 0
    curl -fsS --max-time 10 -o /dev/null "$KUMA_PUSH?status=$1&msg=$2" || true
}
is_sha() {
    [ "${#1}" -eq 40 ] || return 1
    case "$1" in *[!0-9a-f]*) return 1 ;; esac
    return 0
}

prune_images() {
    # keep the last KEEP_IMAGES deployed tags on disk so a rollback has its
    # images locally (a viewer image is ~0.7 GB); drop older sha tags
    tail -n "$KEEP_IMAGES" "$STATE/history" 2>/dev/null | sort -u > "$STATE/history.keep" || true
    mv "$STATE/history.keep" "$STATE/history"
    docker image ls --format '{{.Repository}}:{{.Tag}}' \
        | grep -F "$IMAGE_BASE-" \
        | while read -r ref; do
            tag=${ref##*:}
            is_sha "$tag" || continue
            grep -qx "$tag" "$STATE/history" || docker image rm "$ref" >/dev/null 2>&1 || true
        done
}

pin_image_tag() {
    # persist the running tag so a hand-rolled `docker compose up -d` keeps the
    # current release instead of silently falling back to :latest. It is also
    # the documented rollback lever (set it back to a previous sha).
    [ -f "$APP_DIR/.env" ] || return 0
    if grep -q '^IMAGE_TAG=' "$APP_DIR/.env"; then
        sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" "$APP_DIR/.env"
    else
        printf 'IMAGE_TAG=%s\n' "$1" >> "$APP_DIR/.env"
    fi
}

mkdir -p "$STATE"
exec 9>"$STATE/lock"
flock -n 9 || { log "another deploy is running — skip"; exit 0; }
[ -e "$STATE/hold" ] && { log "hold file present ($STATE/hold) — skip"; exit 0; }

cd "$APP_DIR"
# the appdata dir itself is root-owned (OMV) while the checkout is not, so git
# refuses the tree unless it is listed — the deploy user's ~/.gitconfig carries
# the same exception on the host; HOME here is the state volume, so it persists
if ! git config --global --get-all safe.directory 2>/dev/null | grep -qxF "$APP_DIR"; then
    git config --global --add safe.directory "$APP_DIR"
fi
git fetch --quiet --prune origin main
want=$(git rev-parse origin/main)
here=$(git rev-parse HEAD)

# already live
[ "$want" = "$(cat "$STATE/deployed" 2>/dev/null || true)" ] && exit 0
# this exact commit already broke here — don't rebuild it every poll
if [ "$want" = "$(cat "$STATE/failed" 2>/dev/null || true)" ]; then
    log "$(short "$want") failed before — not retrying (push a fix, or rm $STATE/failed)"
    exit 0
fi

# A docs/markdown/CI-only commit can't change the image or the compose file:
# merge it and leave the running stack alone (the old deploy restarted
# everything for a README tweak). Only for a real advance — `here == want` must
# fall through, otherwise a freshly installed deployer would mark the current
# commit "deployed" without ever pulling the image for it.
if [ "$here" != "$want" ] && [ -z "$(git diff --name-only "$here" "$want" -- . ':!docs' ':!*.md' ':!.github')" ]; then
    git merge --ff-only --quiet "$want"
    echo "$want" > "$STATE/deployed"
    log "docs-only $(short "$want") — merged, nothing to restart"
    exit 0
fi

# The gate. CI pushes the :<sha> tags only after check/unit/a11y passed, so the
# tags ARE the test result — no API call, no token, nothing to drift. Both
# images are required: a red image job can only ever leave the earlier of the
# two behind. Pull rather than inspect because they're needed anyway, syncer
# first so a half-published run costs MBs instead of GBs.
for svc in syncer viewer; do
    if ! docker pull --quiet "$IMAGE_BASE-$svc:$want" >/dev/null 2>&1; then
        log "no $svc image for $(short "$want") yet — CI still running (or red)"
        exit 0
    fi
done

# Only tracked changes matter (updateInstead already refused a dirty tree on
# push), but say it plainly: an uncommitted edit here would be silently
# clobbered by the merge.
[ -z "$(git status --porcelain -uno)" ] \
    || { log "server tree has tracked changes — refusing"; notify down tree-dirty; exit 1; }

prev=$(cat "$STATE/deployed" 2>/dev/null || true)
git merge --ff-only --quiet "$want"
# OMV regenerates its compose copy from its DB; compose.yml is a symlink to it
# on this box, so both writes land on the same file
cp docker-compose.yml 'Sakamichi Archive.yml'
cp docker-compose.yml compose.yml

log "deploying $(short "$want") (was $(short "${prev:-none}"))"
if IMAGE_TAG="$want" docker compose up -d --no-build; then
    i=0
    while [ "$i" -lt "$HEALTH_TRIES" ]; do
        if curl -fsS "http://$HEALTH_HOST:$PORT/api/health" >/dev/null 2>&1; then
            echo "$want" > "$STATE/deployed"
            rm -f "$STATE/failed"
            echo "$want" >> "$STATE/history"
            pin_image_tag "$want"
            log "deployed $(short "$want")"
            notify up "deployed-$(short "$want")"
            prune_images
            exit 0
        fi
        i=$((i + 1))
        sleep 5
    done
    log "health check failed after $((HEALTH_TRIES * 5))s"
else
    log "docker compose up failed"
fi

# Roll the images back. A broken *compose* change is not undone here — that
# needs `git checkout <prev> -- docker-compose.yml` by hand (runbook §3.2).
if [ -n "$prev" ] && [ "$prev" != "$want" ] && is_sha "$prev"; then
    log "rolling back to $(short "$prev")"
    IMAGE_TAG="$prev" docker compose up -d --no-build || true
fi
echo "$want" > "$STATE/failed"
notify down "deploy-failed-$(short "$want")"
log "DEPLOY FAILED $(short "$want") — docker compose logs"
exit 1
