# Two stages: the build stage installs devDependencies (vite/svelte/tsc) and
# produces dist/ + a pruned node_modules; the runtime stage copies only what
# server.mjs needs at boot.
#
# The split is not tidiness — it decides how big a deploy is. CI builds and
# pushes this image (ghcr.io/raffchen/sakamichi-archiver-viewer:<sha>) and the
# server pulls it, so every layer that changes per commit is shipped over the
# wire. In the single-stage layout the `npm prune` and `chown -R` layers were
# ~600 MB each and were rewritten by *every* commit; here they live in the
# discarded stage, and each COPY below is its own layer, so a code change only
# reships dist/ + scripts/ + server.mjs (tens of MB) while node_modules stays
# cached. Keep the COPYs separate for that reason.
FROM node:26.14-slim AS build

WORKDIR /app

# dependency layer: cached unless the lockfile changes
COPY package.json package-lock.json ./
RUN npm ci

# source + build (devDependencies included — vite is needed for the build)
COPY . .
# index.json is deliberately NOT built here: the media volume doesn't exist at
# image build time. server.mjs builds the index on startup and re-indexes on
# change. (vite still copies the empty public/ into dist/ — harmless.)
RUN npx vite build && npm prune --omit=dev

FROM node:26.14-slim

# ffmpeg: poster/thumb generation at container startup (index build needs it).
# Nothing else is installed at build time — the image contains no data.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# D4: run as non-root. --chown applies ownership as the files land, so there is
# no separate chown layer over node_modules/dist to re-push on every commit.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json /app/server.mjs /app/archive.config.json ./
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/public ./public

ENV PORT=8080 \
    MEDIA_DIR=/data/media

# State dirs are created + chowned at build time — a FRESH named volume
# inherits the ownership of its image-side mountpoint on first mount, so a new
# install needs nothing. EXISTING volumes (deploys onto a running stack) need a
# ONE-TIME chown before upgrading:
#   docker run --rm -v <stack>_viewer-db:/v alpine chown -R 1000:1000 /v
#   (same for _viewer-model, _viewer-thumbs, _secrets; media volumes are
#   already node-owned via the syncer). Documented in docs/runbook.md §3.4.
# /app/public must be writable too: server.mjs writes index.json (+ .tmp)
# there at boot, and the thumbs volume mounts under it — the COPY above already
# puts it under node:node.
RUN mkdir -p /data/db /data/model /data/logs /data/media \
    && chown -R node:node /data

USER node

EXPOSE 8080
VOLUME ["/data/media"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
