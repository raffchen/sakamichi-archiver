FROM node:26.14-slim

# ffmpeg: poster/thumb generation at container startup (index build needs it).
# Nothing else is installed at build time — the image contains no data.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# dependency layer: cached unless the lockfile changes
COPY package.json package-lock.json ./
RUN npm ci

# source + build (devDependencies included — vite is needed for the build)
COPY . .
# index.json is deliberately NOT built here: the media volume doesn't exist at
# image build time. server.mjs builds the index on startup and re-indexes on
# change. (vite still copies the empty public/ into dist/ — harmless.)
# D4: drop devDependencies afterwards — playwright/vitest/jsdom/happy-dom/
# typescript/vite/svelte are build-time only; the runtime needs sirv, sharp,
# sqlite-vec, @huggingface/transformers, kuromoji, dompurify (all in
# "dependencies"; the fontawesome CSS ships inside the vite bundle).
RUN npx vite build && npm prune --omit=dev

ENV PORT=8080 \
    MEDIA_DIR=/data/media

# D4: run as non-root. State dirs are created + chowned at build time — a
# FRESH named volume inherits the ownership of its image-side mountpoint on
# first mount, so first boot works unprivileged. EXISTING volumes (deploys
# onto a running stack) need a ONE-TIME chown before upgrading:
#   docker run --rm -v <stack>_viewer-db:/v alpine chown -R 1000:1000 /v
#   (same for _viewer-model, _viewer-thumbs, _secrets; media volumes are
#   already node-owned via the syncer). Documented in docs/runbook.md.
# /app/public must be writable too: server.mjs writes index.json (+ .tmp)
# there at boot, and the thumbs volume mounts under it.
RUN mkdir -p /data/db /data/model /data/logs /data/media \
    && chown -R node:node /data /app/public

USER node

EXPOSE 8080
VOLUME ["/data/media"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
