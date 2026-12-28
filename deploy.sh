#!/usr/bin/env bash
# Deploy to the OMV server.
#
#   ./deploy.sh                    # push origin (CI builds the images) → wait
#                                  # for the :<sha> images (watching the CI run
#                                  # so a red/cancelled run fails fast) → converge
#                                  # the box; docs/CI-only commits skip the wait
#   ./deploy.sh --no-push          # converge the box to origin/main now (waits
#                                  # for that commit's images)
#   ./deploy.sh --local-build      # EMERGENCY: build on the server from the
#                                  # tree as-is, bypassing GHCR and CI
#   ./deploy.sh --install-deployer # one-time: install/refresh the deployer
#
# What actually deploys is the `deployer` container on the server
# (deployer-compose.yml + deploy/server/once.sh): it ff-merges origin/main,
# pulls the :<sha> images CI published, `up -d`s, health-polls and rolls the
# images back on failure. This script only pushes, waits and pokes it.
#
# Machine-specific targets (server, app dir, public URL) live in deploy.env —
# gitignored, this machine only; deploy.env.example is the tracked template.
set -euo pipefail

MODE=push
case "${1:-}" in
    ""|--push)           MODE=push ;;
    --no-push)           MODE=no-push ;;
    --local-build)       MODE=local-build ;;
    --install-deployer)  MODE=install ;;
    -h|--help)           sed -n '3,20p' "$0"; exit 0 ;;
    *) echo "ERROR: unknown argument: $1 (try --help)" >&2; exit 2 ;;
esac

if [[ ! -f deploy.env ]]; then
    echo "ERROR: deploy.env not found — copy deploy.env.example and fill in this machine's targets" >&2
    exit 1
fi
# shellcheck source=deploy.env
source deploy.env
: "${SSH_TARGET:?set SSH_TARGET in deploy.env}"
: "${APP_DIR:?set APP_DIR in deploy.env}"
: "${HEALTH_URL:?set HEALTH_URL in deploy.env}"
VIEWER_PORT="${VIEWER_PORT:-8484}"
IMAGE_BASE="ghcr.io/raffchen/sakamichi-archiver"
DEPLOYER=sakamichi-deployer

if [[ "$MODE" == install ]]; then
    echo "==> installing the deployer on the server"
    ssh "$SSH_TARGET" "APP_DIR='$APP_DIR' sh -s" < deploy/server/install.sh
    exit 0
fi

SHA=""
if [[ "$MODE" == local-build ]]; then
    echo "WARN: --local-build bypasses CI and GHCR — building on the server from the tree as-is" >&2
    ssh "$SSH_TARGET" "cd '$APP_DIR' &&
        cp docker-compose.yml 'Sakamichi Archive.yml' &&
        cp docker-compose.yml compose.yml &&
        docker compose build &&
        docker compose up -d"
else
    if [[ "$MODE" == push ]]; then
        echo "==> pushing origin main (CI builds the images)"
        git push origin main
    fi
    git fetch --quiet origin main
    SHA=$(git rev-parse origin/main)

    # CI ignores docs/markdown/.github-only pushes (ci.yaml paths-ignore), so
    # their :<sha> images will never exist. Mirror the deployer's docs-only
    # check against the server's current HEAD and skip the image wait.
    deployed=$(ssh "$SSH_TARGET" "cd '$APP_DIR' && git rev-parse HEAD" 2>/dev/null || true)
    docs_only=0
    if [[ -n "$deployed" && "$deployed" != "$SHA" ]] &&
        git cat-file -e "$deployed^{commit}" 2>/dev/null; then
        changed=$(git diff --name-only "$deployed" "$SHA" -- . ':!docs' ':!*.md' ':!.github' || true)
        [[ -z "$changed" ]] && docs_only=1
    fi

    if [[ "$docs_only" == 1 ]]; then
        echo "==> docs/CI-only change — skipping CI image wait"
    else
        echo "==> waiting for CI to publish ${SHA:0:8}"
        # ~1 min of tests + ~2-3 min of image build/push. The deployer would
        # also just poll, but then a red run would surface 10+ min later.
        published() {
            docker manifest inspect "$IMAGE_BASE-viewer:$SHA" >/dev/null 2>&1 &&
            docker manifest inspect "$IMAGE_BASE-syncer:$SHA"  >/dev/null 2>&1
        }
        # Watch the commit's CI run with gh so a failed/cancelled run aborts now
        # instead of burning the full 10-minute image poll. Returns 0 only when
        # the run is completed with a non-success conclusion; no run yet or an
        # in-progress run returns 1 (keep waiting). Missing gh falls back to the
        # image poll with a warning.
        gh_watch=0
        if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
            gh_watch=1
        else
            echo "WARN: gh CLI unavailable or unauthenticated — cannot watch CI status; falling back to the image poll" >&2
        fi
        ci_failed() {
            local line status conclusion url id
            line=$(gh run list --workflow CI --commit "$SHA" --limit 1 \
                --json status,conclusion,url,databaseId \
                --jq 'if length == 0 then "" else "\(.[0].status)\t\(.[0].conclusion // "")\t\(.[0].url)\t\(.[0].databaseId)" end' \
                2>/dev/null) || return 1
            [[ -z "$line" ]] && return 1
            IFS=$'\t' read -r status conclusion url id <<< "$line"
            if [[ "$status" == "completed" && "$conclusion" != "success" ]]; then
                echo "ERROR: CI run for ${SHA:0:8} finished '${conclusion:-unknown}' — no images will be published:" >&2
                echo "       $url" >&2
                echo "       Inspect failures: gh run view $id --log-failed" >&2
                return 0
            fi
            return 1
        }
        for _ in $(seq 1 60); do
            published && break
            if (( gh_watch )) && ci_failed; then
                exit 1
            fi
            sleep 10
        done
        if ! published; then
            echo "ERROR: no images for ${SHA:0:8} after 10 min — check the run:" >&2
            echo "       gh run list --commit $SHA" >&2
            echo "       (private GHCR package? the box and this host need docker login ghcr.io)" >&2
            exit 1
        fi
        echo "==> images published — converging the server"
    fi
    ssh "$SSH_TARGET" "docker exec $DEPLOYER /deploy/once.sh" || {
        echo "ERROR: the deployer run failed. Logs:" >&2
        ssh "$SSH_TARGET" "docker logs --tail 30 $DEPLOYER" >&2 || true
        echo "       (container missing? ./deploy.sh --install-deployer)" >&2
        exit 1
    }
fi

echo "==> waiting for viewer health"
healthy=0
for _ in $(seq 1 72); do   # 72 x 5s = 6 min: a boot with pending filler work is slow
    if ssh "$SSH_TARGET" "curl -fsS http://172.17.0.1:$VIEWER_PORT/api/health" >/dev/null 2>&1; then
        healthy=1
        break
    fi
    sleep 5
done
[[ "$healthy" == 1 ]] \
    || { echo "ERROR: viewer not healthy after 6 min — ssh '$SSH_TARGET' docker logs --tail 50 $DEPLOYER" >&2; exit 1; }

# the container answering on the docker bridge does not prove the public path
# (Caddy/TLS/DNS/GeoIP) still serves it
curl -fsS --max-time 15 "$HEALTH_URL/api/health" >/dev/null \
    || { echo "ERROR: container healthy but $HEALTH_URL is not serving" >&2; exit 1; }

echo "==> deployed ${SHA:-current tree} — healthy (public URL: $HEALTH_URL)"

# releases are manual (workflow: release.yaml), so show the drift here rather
# than letting a tag fall months behind like v1.0.0 did
last_tag=$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true)
if [[ -n "$last_tag" ]]; then
    unreleased=$(git rev-list --count "$last_tag..${SHA:-HEAD}" 2>/dev/null || echo 0)
    if [[ "${unreleased:-0}" -gt 0 ]]; then
        echo "    releases: $last_tag · $unreleased commit(s) unreleased (task release)"
    fi
fi
