#!/bin/sh
# The deploy loop. Restart policy (`restart: unless-stopped` in
# deployer-compose.yml) is what survives reboots — there is no timer or cron.
set -u

: "${POLL_SECONDS:=600}"

log() { printf '%s %s\n' "$(date -Is)" "$*"; }

log "deployer up — polling every ${POLL_SECONDS}s (repo: ${REPO:-?}, app: ${APP_DIR:-?})"
while :; do
    /deploy/once.sh || log "run exited nonzero (see above; a failed deploy is marked, not retried)"
    sleep "$POLL_SECONDS"
done
