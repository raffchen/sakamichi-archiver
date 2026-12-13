# The deployer (deployer-compose.yml): a long-running sidecar that converges
# this host to origin/main. It never builds app images — CI does that — so it
# needs only git (source sync), curl (health poll + notifications) and the
# docker CLI with its compose plugin (pull/up against the host daemon).
#
# util-linux provides flock; busybox has no flock and the deploy lock must
# release on process death, so it can't be a mkdir lock.
FROM docker:27-cli

RUN apk add --no-cache git curl util-linux

# context = deploy/server (loop.sh, once.sh, install.sh)
COPY . /deploy/
RUN mkdir -p /state \
    && chown -R 1000:1000 /state \
    && chmod +x /deploy/*.sh

# git/curl scratch (e.g. .docker) stays on the state volume
ENV HOME=/state

ENTRYPOINT ["/deploy/loop.sh"]
