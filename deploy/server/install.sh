#!/bin/sh
# One-time (idempotent) install of the deployer on the app host.
# ./deploy.sh --install-deployer pipes this over ssh with APP_DIR set.
set -eu

: "${APP_DIR:?run with APP_DIR=<app dir>}"
cd "$APP_DIR"

touch .env
add_env() { grep -q "^$1=" .env || printf '%s="%s"\n' "$1" "$2" >> .env; }

# 1. the box pulls the source from GitHub now — the old `omv` remote was the
#    push target and is no longer part of the deploy
if ! git remote get-url origin >/dev/null 2>&1; then
    git remote add origin "${REPO_URL:-https://github.com/raffchen/sakamichi-archiver.git}"
    echo "added origin -> $(git remote get-url origin)"
fi
git fetch --quiet origin main
git branch --set-upstream-to=origin/main main >/dev/null 2>&1 || true
# the deployer files we are about to build come from that commit, and this is
# the same fast-forward the deployer does itself; a dirty tree fails loudly
[ -z "$(git status --porcelain -uno)" ] || { echo "ERROR: $APP_DIR has tracked changes — commit/stash them first" >&2; exit 1; }
git merge --ff-only --quiet origin/main

# 2. the machine-local values deployer-compose.yml interpolates from .env
add_env APP_DIR "$APP_DIR"
# the app's compose project name is derived from the directory name
add_env APP_PROJECT "$(basename "$APP_DIR" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9')"
add_env DOCKER_GID "$(stat -c %g /var/run/docker.sock)"

# 3. build + start
docker compose -f deployer-compose.yml up -d --build
echo
docker compose -f deployer-compose.yml ps
echo
echo "deployer installed."
echo "  logs:             docker logs -f sakamichi-deployer"
echo "  converge now:     docker exec sakamichi-deployer /deploy/once.sh"
echo "  pause auto-deploy: touch /var/lib/docker/volumes/sakamichi-deployer_deploy-state/_data/hold"
