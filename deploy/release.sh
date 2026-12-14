#!/usr/bin/env bash
# Cut a release for the commit at HEAD.
#
# Run on demand, never per push (`task release` -> .github/workflows/release.yaml).
# A tag names a commit that already passed every test and is already shipped by
# the deployer; nothing on the server writes git state, and a release never
# gates or triggers a deploy.
#
#   ./deploy/release.sh             # tag + retag images + publish the release
#   DRY_RUN=1 ./deploy/release.sh   # print the version and the notes, write nothing
#
# Needs `gh` authenticated (GH_TOKEN in CI, or a local `gh auth login`) plus a
# docker login that can push to the registry; CI supplies both.
#
# Version rule, from the commits since the last v* tag:
#   minor — any `feat`, and also a `!:` subject, a `BREAKING CHANGE:` footer, a
#           search-DB SCHEMA_VERSION bump or a changed default embedding model
#           (those are announced in the notes' "Deploy cost" section instead —
#           the version number is reserved for the viewer being overhauled)
#   patch — everything else
#   major — only when asked: `gh variable set RELEASE_MAJOR 1` before pushing
#           the overhaul, `gh variable delete RELEASE_MAJOR` after. A major
#           means the app itself was reworked, not that a diff touched a schema.
set -euo pipefail

: "${IMAGE_BASE:?set IMAGE_BASE (e.g. ghcr.io/raffchen/sakamichi-archiver)}"
SHA="${SHA:-$(git rev-parse HEAD)}"
MAJOR="${MAJOR:-}"   # "" or "0" = no major; anything else forces one
DRY_RUN="${DRY_RUN:-}"
if [ -z "$DRY_RUN" ]; then
    if [ -z "${GH_TOKEN:-}" ] && ! gh auth status >/dev/null 2>&1; then
        echo "ERROR: set GH_TOKEN (CI) or run 'gh auth login' (local)" >&2
        exit 1
    fi
fi

cd "$(git rev-parse --show-toplevel)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || { echo "ERROR: HEAD != SHA ($SHA)" >&2; exit 1; }

# ---- which commits are in this release ------------------------------------
existing=$(git describe --exact-match --tags HEAD 2>/dev/null || true)
if [ -n "$existing" ] && [ -z "$DRY_RUN" ] && gh release view "$existing" >/dev/null 2>&1; then
    echo "already released as $existing — nothing to do"
    exit 0
fi
if [ -n "$existing" ] && [ -n "$DRY_RUN" ]; then
    echo "HEAD is already tagged $existing — a real run skips it (or finishes the release if it is missing)"
    exit 0
fi
if [ -n "$existing" ]; then
    # a tag without a release (a retried or half-finished run): finish it
    next=$existing
    last=$(git describe --tags --abbrev=0 --match 'v[0-9]*' "${existing}^" 2>/dev/null || echo "")
else
    last=$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || echo "")
fi
range=${last:+$last..}HEAD
if [ -z "$existing" ]; then
    [ "$(git rev-list --count "$range")" -gt 0 ] || { echo "no commits since ${last:-the beginning} — no release"; exit 0; }
fi

# ---- version -------------------------------------------------------------
if [ -z "$existing" ]; then
    bump=patch
    # the log is read once into variables: `git log | grep -q` under pipefail
    # exits 141 when grep stops reading after its first match (git gets
    # SIGPIPE), so the match has to be made against a here-string
    subjects=$(git log --format='%s' "$range")
    bodies=$(git log --format='%b' "$range")
    # a `!:` subject or a BREAKING CHANGE: footer (anchored: prose that merely
    # mentions the phrase must not count) makes this a minor, not a major
    if grep -qE '^[a-z]+(\([^)]*\))?!:' <<< "$subjects"; then bump=minor; fi
    if grep -qE '^BREAKING[ -]CHANGE:' <<< "$bodies"; then bump=minor; fi

    # read one value at the last release vs now (empty when there is no last tag)
    at() { [ -n "$last" ] && git show "$last:$1" 2>/dev/null || true; }
    schema_old=$(at viewer/scripts/db.mjs | grep -oE 'SCHEMA_VERSION = [0-9]+' | grep -oE '[0-9]+$' || true)
    schema_new=$(grep -oE 'SCHEMA_VERSION = [0-9]+' viewer/scripts/db.mjs | grep -oE '[0-9]+$' || true)
    model_pat="process\.env\.EMBED_MODEL \|\| '[^']*'"
    model_old=$(at viewer/scripts/embed.mjs | grep -oE "$model_pat" | grep -oE "'[^']*'" | tr -d "'" || true)
    model_new=$(grep -oE "$model_pat" viewer/scripts/embed.mjs | grep -oE "'[^']*'" | tr -d "'" || true)
    if [ -n "$schema_old" ] && [ "$schema_old" != "$schema_new" ]; then bump=minor; fi
    if [ -n "$model_old" ] && [ "$model_old" != "$model_new" ]; then bump=minor; fi
    if grep -qE '^feat(\(|:)' <<< "$subjects"; then bump=minor; fi
    # the only path to a major, and it is a human decision
    if [ -n "$MAJOR" ] && [ "$MAJOR" != 0 ]; then bump=major; fi

    if [ -n "$last" ]; then
        IFS=. read -r major minor patch <<< "${last#v}"
    else
        major=0; minor=0; patch=0
    fi
    case "$bump" in
        major) major=$((major + 1)); minor=0; patch=0 ;;
        minor) minor=$((minor + 1)); patch=0 ;;
        *)     patch=$((patch + 1)) ;;
    esac
    next="v$major.$minor.$patch"
fi

# ---- notes ---------------------------------------------------------------
if [ -n "$last" ]; then diffargs=("$last" HEAD); else diffargs=("$(git hash-object -t tree /dev/null)" HEAD); fi
changed=$(git diff --name-only "${diffargs[@]}")

cost=""
add_cost() { cost="${cost}- $1"$'\n'; }
if [ -n "${schema_old:-}" ] && [ "${schema_old:-}" != "${schema_new:-}" ]; then
    add_cost "**search DB schema ${schema_old} → ${schema_new}**: the next boot migrates in place (~2-4 min on the server); readers stay on the old WAL until it commits (runbook §4)."
fi
if [ -n "${model_old:-}" ] && [ "${model_old:-}" != "${model_new:-}" ]; then
    add_cost "**default embedding model ${model_old} → ${model_new}**: the full corpus re-embeds — the slow boot path (runbook §3.3)."
fi
if grep -qE '^(build/.*Dockerfile|viewer/\.dockerignore|viewer/package(-lock)?\.json)$' <<< "$changed"; then
    add_cost "**image layers changed**: the next pull is bigger than a code-only delta."
fi
if grep -qx 'docker-compose.yml' <<< "$changed"; then
    add_cost "**compose changed**: the deployer applies it with \`up -d\`; check for new variables the server \`.env\` may need."
fi

notes=$(mktemp)
{
    if [ -n "$cost" ]; then
        printf '## Deploy cost\n\n%s\n' "$cost"
    fi
    printf '## Changes\n\n'
    for sha in $(git rev-list --reverse "$range"); do
        printf -- '- **%s** (`%s`)\n\n' "$(git show -s --format=%s "$sha")" "$(git show -s --format=%h "$sha")"
        body=$(git show -s --format=%b "$sha")
        if [ -n "$body" ]; then
            printf '%s\n\n' "$body" | sed 's/^[[:space:]]*$/  /; s/^/  /'
        fi
    done
    printf 'Images: `%s-viewer:%s`, `%s-syncer:%s` (same digest as `%s`).\n' \
        "$IMAGE_BASE" "$next" "$IMAGE_BASE" "$next" "${SHA:0:8}"
    printf '\nThe deployer picks this up within ~10 min of a green run (runbook §3.1).\n'
} > "$notes"

if [ -n "$DRY_RUN" ]; then
    echo "would release $next (bump: ${bump:-retry}, previous: ${last:-none})"
    echo "----------------------------------------------------------------"
    cat "$notes"
    exit 0
fi

# ---- publish -------------------------------------------------------------
# version tags first: if the registry rejects them, nothing has claimed a
# version number yet (a re-run re-points the same tags at the same digest)
for svc in viewer syncer; do
    docker buildx imagetools create -t "$IMAGE_BASE-$svc:$next" "$IMAGE_BASE-$svc:$SHA"
done
git config user.name 'github-actions[bot]'
git config user.email 'github-actions[bot]@users.noreply.github.com'
git tag -a "$next" -m "Release $next" "$SHA"
git push origin "$next"
gh release create "$next" --title "$next" --notes-file "$notes"
rm -f "$notes"
echo "released $next"
